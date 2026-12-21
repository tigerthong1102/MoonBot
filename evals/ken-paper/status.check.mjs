import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { storage, variants, supportedDecision } from "./company.mjs";
import { initial, settle, review } from "./portfolio.mjs";
import { instructions, recordChange, policyForReview, executionLimits } from "./owner-status.mjs";
import { renderStatus } from "./status.mjs";
import { openStatus } from "./status-local.mjs";
import { candidates } from "./paper-candidates.mjs";
const date = "2026-12-21",
  t0 = Date.parse(date + "T16:00Z"),
  main = "strong-both";
const org = {
  watch: ["AAA", "BBB"],
  maxNamePct: 20,
  minCashPct: 20,
  freezePct: 10,
  drawdownPct: 20,
  desks: [],
  board: [],
};
const seed = {
  capitalUSD: 50000,
  market: "crypto",
  start: date,
  end: "2027-06-01",
  companies: Object.fromEntries(variants.map((k) => [k, org])),
};
const mandate = {
  action: "target",
  reason: "Rotate",
  grounds: { AAA: "Sell recall", BBB: "Breakout" },
  weights: { BBB: 10 },
  invalidation: "Break below support",
  execution: "Slice",
  shortTerm: "short",
  longTerm: "long",
  nextWatch: [],
};
const note = {
  subject: "portfolio",
  market: "crypto",
  version: 0,
  text: "Private <script>note</script>",
  kind: "note",
  ticker: "",
};
function profile(t) {
  const root = mkdtempSync(join(tmpdir(), "paper-status-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const store = storage(root);
  store.put("seed.json", seed);
  store.put("owner.json", {});
  return store;
}
function example(limits) {
  const l = initial();
  for (const id of variants) Object.assign(l.books[id], { cash: 48000, positions: { AAA: 20 } });
  const q = { bid: 99.99, ask: 100, at: t0, bids: [[99.99, 1000]], asks: [[100, 1000]] };
  const m = {
    day: date,
    benchmark: "BTC",
    at: t0 - 300,
    ttl: 60000,
    feeBps: 40,
    whole: false,
    limits,
    facts: { AAA: { eligible: false }, BBB: { eligible: true }, BTC: { eligible: false } },
  };
  return settle(
    l,
    seed,
    m,
    Object.fromEntries(variants.map((id) => [id, { ...mandate, at: t0 - 50 }])),
    { AAA: q, BBB: { ...q, asks: [[100, 2]] }, BTC: q },
    t0,
  );
}
test("a target requires reasons for purchases and omitted exits", () => {
  const check = supportedDecision({ AAA: 20 });
  assert.throws(() => check.parse({ ...mandate, grounds: { BBB: "enter" } }));
  assert.throws(() => check.parse({ ...mandate, grounds: { AAA: "exit", BBB: " " } }));
  assert.deepEqual(check.parse(mandate), mandate);
});
test("immutable decision, partial fill, confirmed demo receipt and scoped notes", (t) => {
  const s = profile(t),
    l = example();
  s.put("journal.json", l);
  const [sell, buy] = l.history[0].accounts[main].trades;
  assert.equal(sell.side, "sell");
  assert.equal(sell.after, 0);
  assert.equal(sell.reason, "Sell recall");
  assert.equal(buy.side, "buy");
  assert.equal(buy.partial, "depth");
  assert.equal(buy.qty, 2);
  recordChange(s, { ...note, subject: date + "/" + main + "/1" });
  let h = renderStatus(s);
  for (const text of ["Sell recall", "Breakout", "Khớp một phần", "Chưa có xác nhận", "&lt;script&gt;note"])
    assert.ok(h.includes(text));
  assert.ok(!h.includes("<script>note"));
  s.put("paper-" + date + ".json", {
    orders: [
      {
        client_order_id: "ken6-crypto-" + date + "-BBB-1",
        symbol: "BBB/USD",
        side: "buy",
        status: "partially_filled",
        filled_qty: "1",
        filled_avg_price: "100.12",
      },
    ],
  });
  assert.ok(renderStatus(s).includes("Alpaca Paper · partially_filled"));
  assert.deepEqual(s.get("journal.json"), JSON.parse(JSON.stringify(l)));
  assert.throws(() => recordChange(s, { ...note, version: 1, subject: date + "/" + main + "/15" }));
});
test("only guidance reaches AI. Reopening the same day keeps the existing policy", async (t) => {
  const s = profile(t);
  recordChange(s, note);
  recordChange(s, { ...note, kind: "guidance", version: 1, text: "Prioritize cash" });
  const l = initial();
  for (const id of variants) l.books[id].positions = { AAA: 1 };
  const market = { day: date, at: t0, facts: { AAA: { bid: 99 } } };
  let calls = 0;
  const run = () =>
    review(s, seed, l, market, async (_m, p) => {
      calls++;
      assert.ok(!p.includes("Private"));
      assert.ok(p.includes("Prioritize cash"));
      return JSON.stringify(mandate);
    });
  await run();
  assert.equal(calls, variants.length);
  recordChange(s, { ...note, kind: "clear", version: 2 });
  await run();
  assert.equal(calls, variants.length);
  assert.equal(policyForReview(s, seed, date).guidance, "Prioritize cash");
  assert.equal(policyForReview(s, seed, "2026-12-22").guidance, "");
});
test("a late veto stops purchases, keeps exits, never modifies the benchmark or restores a blocked buy", (t) => {
  const s = profile(t);
  policyForReview(s, seed, date);
  recordChange(s, { ...note, kind: "avoid", ticker: "BBB" });
  const limits = executionLimits(s, seed, date);
  const a = example(limits).history[0].accounts;
  assert.equal(a[main].trades.length, 1);
  assert.equal(a[main].trades[0].side, "sell");
  assert.equal(a[main].attempts[0].blocked, "owner");
  assert.deepEqual(a.benchmark, example().history[0].accounts.benchmark);
  assert.deepEqual(candidates(seed, example(), t0, limits), []);
  policyForReview(s, seed, "2026-12-22");
  recordChange(s, { ...note, kind: "allow", ticker: "BBB", version: 1 });
  assert.deepEqual(executionLimits(s, seed, "2026-12-22").avoid, ["BBB"]);
  assert.deepEqual(executionLimits(s, seed, "2026-12-23").avoid, []);
});
test("no edits to another market, unknown symbol, stale version or locked journal", (t) => {
  const s = profile(t);
  for (const invalid of [
    { market: "us" },
    { kind: "avoid", ticker: "XX" },
    { version: 1 },
    { text: " " },
    { kind: "resume" },
  ])
    assert.throws(() => recordChange(s, { ...note, ...invalid }));
  const lock = join(s.root, "review.lock");
  mkdirSync(lock);
  assert.throws(() => recordChange(s, note));
  rmdirSync(lock);
  recordChange(s, note);
  assert.throws(() => recordChange(s, note));
  assert.equal(instructions(s, seed).changes.length, 1);
});
test("local Status saves once and refreshes after an edit", async (t) => {
  const s = profile(t),
    { server, url } = await openStatus(s);
  t.after(() => server.close());
  const page = await fetch(url);
  assert.equal(page.status, 200);
  assert.ok((await page.text()).includes("editor"));
  const post = () =>
    fetch(url, {
      method: "POST",
      headers: { origin: new URL(url).origin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(note),
      redirect: "manual",
    });
  assert.equal((await post()).status, 303);
  assert.equal((await post()).status, 409);
  assert.equal(instructions(s, seed).changes.length, 1);
  assert.ok(s.has("status.html"));
});

test("the US view of a synthetic sale preserves the ticker, time and reason separately from demo fills", (t) => {
  const s = profile(t);
  s.put("seed.json", { ...seed, market: "us" });
  const l = example();
  s.put("journal.json", l);
  const h = renderStatus(s);
  assert.ok(h.includes("Chứng khoán Mỹ") && h.includes("Bán AAA") && h.includes("Mua BBB"));
  assert.ok(h.includes("Chưa có xác nhận từ Alpaca Paper"));
  assert.throws(() => recordChange(s, note));
  recordChange(s, { ...note, market: "us", kind: "pause" });
  assert.ok(instructions(s, s.get("seed.json")).current.paused);
});
for (const [block, lift, ticker] of [
  ["pause", "resume", ""],
  ["avoid", "allow", "BBB"],
]) {
  test("a temporary " + block + " also vetoes cached purchases and pending paper candidates", (t) => {
    const s = profile(t);
    policyForReview(s, seed, date);
    const original = executionLimits(s, seed, date);
    const before = example(original);
    recordChange(s, { ...note, kind: block, ticker });
    recordChange(s, { ...note, kind: lift, ticker, version: 1 });
    const limits = executionLimits(s, seed, date, original);
    assert.equal(example(limits).history[0].accounts[main].attempts[0].blocked, "owner");
    assert.deepEqual(candidates(seed, before, t0, limits), []);
    const tomorrow = "2026-12-22";
    policyForReview(s, seed, tomorrow);
    const next = executionLimits(s, seed, tomorrow);
    assert.equal(next.paused, false);
    assert.deepEqual(next.avoid, []);
    assert.equal(example(next).history[0].accounts[main].trades[1].side, "buy");
  });
}
