import { ownerPass, conditions } from "./ownership.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { capitalUSD, company, estimate, top, variants, storage } from "./company.mjs";
import { initial, mark, settle, trade, validateQuote } from "./portfolio.mjs";
import { waves } from "./waves.mjs";
import {
  priorSession,
  beforeSession,
  closing,
  sessionAt,
  quotesFor,
  indicators,
  examine,
} from "./equities.mjs";
import { researchDate, cycle, reconcileApprovals } from "./us-run.mjs";
import {
  eventsReviewed,
  applyResearch,
  gate,
  preference,
  assess,
  policySchema,
  value,
} from "./underwrite.mjs";
import { currentReports, amendmentsClear, coverage, years } from "./annual.mjs";
import { comparable } from "./filings.mjs";
import { publish } from "./report.mjs";
import { candidates } from "./paper-candidates.mjs";

const at = Date.parse("2026-12-21T15:10:00Z"),
  day = "2026-12-21";
const q = { at, bid: 99.95, ask: 100, bids: [[99.95, 900]], asks: [[100, 900]] };
const org = {
  maxNamePct: 15,
  firstPct: 5,
  sectorPct: 25,
  minCashPct: 10,
  freezePct: 5,
  drawdownPct: 8,
  sectors: { AAA: "ONE", BBB: "ALL" },
  watch: ["AAA", "BBB"],
  minDollarVolume: 1000000,
  reviewSessions: 3,
};
const seed = {
  market: "us",
  capitalUSD,
  start: day,
  end: "2027-06-21",
  companies: Object.fromEntries(variants.map((id) => [id, org])),
};
const facts = { AAA: { eligible: true }, BBB: { eligible: true, mature: true }, SPY: { eligible: false } };
const market = { day, at: at - 50, ttl: 120000, facts, benchmark: "SPY", whole: true, feeBps: 0 };
const quotes = { AAA: q, BBB: q, SPY: q };
const target = { action: "target", at: at - 5, weights: { AAA: 5 } };
const intents = Object.fromEntries(variants.map((id) => [id, target]));
const first = () => settle(initial(), seed, market, intents, quotes, at);
function profile(t) {
  const path = mkdtempSync(join(tmpdir(), "ken-paper-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const s = storage(path);
  s.put("seed.json", seed);
  return s;
}
test("separate alternatives share one allocation, no independent spend", () => {
  const prev = initial(),
    ledger = settle(prev, seed, market, intents, quotes, at);
  assert.equal(variants.length, 8);
  assert.equal(capitalUSD * 2, 100000);
  for (const id of variants) {
    assert.equal(ledger.books[id].positions.AAA, 25);
    assert.equal(prev.books[id].cash, 50000);
    assert.ok(ledger.books[id].nav < 50000);
  }
  assert.equal(ledger.books.benchmark.positions.SPY, 499);
  assert.throws(() => settle(ledger, seed, market, intents, quotes, at));
  assert.throws(() => settle({ ...prev, capitalUSD: 1 }, seed, market, intents, quotes, at));
  assert.throws(() =>
    settle(prev, seed, market, { ...intents, "strong-ken": { ...target, at: at + 1 } }, quotes, at),
  );
});
test("only the selected book produces expiring, stable paper candidates", () => {
  const ledger = first(),
    list = candidates(seed, ledger, at);
  assert.equal(list.length, 1);
  assert.equal(list[0].qty, "25");
  assert.deepEqual(list, candidates(seed, ledger, at + 1));
  assert.equal(list[0].time_in_force, "ioc");
  assert.deepEqual(candidates(seed, ledger, at + 120001), []);
  ledger.history[0].closed = at;
  assert.deepEqual(candidates(seed, ledger, at), []);
});
test("reject stale, incomplete, crossed, pre-decision, nonnumeric or unsorted books", () => {
  for (const patch of [
    { at: at - 130000 },
    { at: at + 1 },
    { ask: 98 },
    { bid: "99.95" },
    { asks: [] },
    {
      asks: [
        [100, 2],
        [99, 3],
      ],
    },
  ]) {
    assert.throws(() => validateQuote({ ...q, ...patch }, at, at - 10, 120000));
  }
  assert.throws(() => settle(initial(), seed, market, intents, { ...quotes, AAA: { ...q, at: at - 8 } }, at));
});
test("sector look-through, max name, scope, fill size, freeze and hard stop", () => {
  const b = initial().books["strong-both"],
    policy = { ...org, whole: true, feeBps: 0, firstPct: 15 };
  for (const weights of [{ AAA: 16 }, { AAA: 14, BBB: 15 }, { UNKNOWN: 1 }, { SPY: 2 }, { BBB: -1 }]) {
    assert.ok(trade(b, { ...target, weights }, quotes, policy, market)[0].refused);
    assert.equal(b.cash, 50000);
    assert.deepEqual(b.positions, {});
  }
  const fills = trade(b, target, { ...quotes, AAA: { ...q, asks: [[100, 2]] } }, policy, market);
  assert.equal(fills[0].qty, 2);
  assert.equal(fills[0].unfilled, 23);
  b.peak = 53000;
  mark(b, quotes, policy);
  assert.ok(b.frozen);
  assert.deepEqual(trade(b, target, quotes, policy, market), []);
  b.peak = 55000;
  mark(b, quotes, policy);
  assert.ok(b.stopped);
  assert.ok(trade(b, { ...target, weights: {} }, quotes, policy, market)[0].refused);
  assert.equal(b.positions.AAA, 2);
});
test("NYSE open and DST, holidays, shortened session, quote shares", () => {
  const open = (s) => sessionAt(Date.parse(s)).open;
  assert.ok(!open("2026-12-21T14:29Z") && open("2026-12-21T14:30Z"));
  assert.ok(open("2027-03-15T13:30Z") && !open("2027-03-15T20:00Z"));
  assert.ok(!open("2026-12-24T18:00Z") && !open("2026-12-25T17:00Z"));
  assert.ok(!open("2027-06-18T15:00Z") && !open("2027-06-22T15:00Z"));
  const rows = { AAA: { t: new Date(at).toISOString(), bp: 9.99, ap: 10, as: 10, bs: 5 } };
  assert.equal(quotesFor(["AAA"], rows, at).AAA.asks[0][1], 10);
  assert.throws(() => quotesFor(["AAA"], rows, at + 130000));
});
test("no look ahead at the newest swing or filing", () => {
  const rows = Array.from({ length: 90 }, (_, i) => ({ c: 100 - i, h: 101 - i, l: 99 - i, v: 100 }));
  rows[1].h = 150;
  rows[4].h = 130;
  rows[10].h = 120;
  const w = waves(rows);
  assert.deepEqual(
    w.highs.map((p) => p.ago),
    [4, 10],
  );
  assert.equal(w.resistance, 150);
  assert.equal(w.structure, "unconfirmed");
  const entry = {
    end: "2026-09-30",
    start: "2026-07-01",
    filed: "2026-11-15",
    form: "10-Q",
    accn: "0000001111-26-000001",
    val: 12,
  };
  const prior = { ...entry, start: "2025-07-01", end: "2025-09-30", val: 10 };
  assert.equal(comparable([entry, prior], "2026-11-15"), null);
  assert.equal(comparable([entry, prior], day).yoyPct, 20);
  assert.equal(comparable([entry, { ...prior, accn: "0000001111-25-000001" }], day), null);
});
test("adjusted history requires 127 aligned sessions ending at prior close", () => {
  let cursor = day;
  const bars = Array.from({ length: 127 }, (_, i) => ({
    t: (cursor = priorSession(cursor)) + "T15:00:00Z",
    h: 201 - i,
    l: 199 - i,
    c: 200 - i,
    v: 200000,
  }));
  assert.ok(indicators(bars, day).signal.returns[126] > 0);
  assert.throws(() => indicators(bars.slice(1), day));
  assert.throws(() =>
    indicators(
      bars.map((r, i) => (i === 2 ? { ...r, t: "2026-12-13T15:00:00Z" } : r)),
      day,
    ),
  );
  assert.throws(() =>
    indicators(
      [...bars.slice(0, 44), ...bars.slice(45), { ...bars.at(-1), t: priorSession(cursor) + "T15:00:00Z" }],
      day,
    ),
  );
  assert.throws(() => indicators([{ ...bars[0], t: new Date(at).toISOString() }, ...bars], day));
  const source = {
    feed: "iex",
    day,
    marketOpen: true,
    adjustment: "all",
    bars: { AAA: bars, BBB: bars, SPY: bars },
    quotes: Object.fromEntries(
      Object.keys(facts).map((k) => [k, { t: new Date(at).toISOString(), bp: 9, ap: 10, as: 10, bs: 5 }]),
    ),
  };
  assert.equal(examine(seed, initial(), source, at).facts.AAA.eligible, false);
  assert.throws(() => examine(seed, initial(), { ...source, adjustment: "raw" }, at));
});
test("cash dividends on a split date require the documented share basis, independent of feed order", () => {
  const book = first(), through = "2026-12-22", pay = "2026-12-23";
  book.books["strong-both"].positions.AAA = 10;
  const original = structuredClone(book);
  const split = { ticker: "AAA", id: "s", ex: through, detail: { kind: "split", ratio: 2 } };
  const dividend = { ticker: "AAA", id: "d", ex: through, detail: { kind: "dividend", usd: 1, pay } };
  const apply = (events) => beforeSession(book, through, { from: day, through, complete: true, events });
  assert.throws(() => apply([split, { ...split, id: "s2" }]), /multiple same-day splits/);
  assert.throws(() => apply([{ ...dividend, detail: { ...dividend.detail, basis: "postSplit" } }]), /matching split/);
  assert.throws(() => apply([split, { ...dividend, detail: { ...dividend.detail, basis: "unknown" } }]));
  for (const order of [[split, dividend], [dividend, split]]) {
    assert.throws(() => apply(order), /share basis/);
  }
  assert.deepEqual(book, original);
  assert.equal(apply([dividend, { ...split, ticker: "XYZ" }]).books["strong-both"].accruals[0].amount, 10);
  for (const [basis, amount] of [["preSplit", 10], ["postSplit", 20]]) {
    const ev = { ...dividend, detail: { ...dividend.detail, basis } };
    const next = apply([split, ev]);
    assert.deepEqual(next, apply([ev, split]));
    const held = next.books["strong-both"];
    assert.equal(held.positions.AAA, 20);
    assert.equal(held.accruals[0].amount, amount);
    next.history.push({ day: through });
    const paid = beforeSession(next, pay, { from: through, through: pay, complete: true, events: [ev, split] });
    assert.equal(paid.books["strong-both"].cash, held.cash + amount);
    assert.deepEqual(paid.books["strong-both"].accruals, []);
  }
  assert.deepEqual(book, original);
});
test("close once, dividend accrual and payment, split, no duplicate actions", () => {
  const ledger = first(),
    end = at + 7 * 3600000;
  const source = {
    day,
    feed: "iex",
    adjustment: "raw",
    bars: Object.fromEntries(["AAA", "SPY"].map((t) => [t, { t: new Date(at).toISOString(), c: 100 }])),
  };
  assert.throws(() => closing(ledger, seed, source, at));
  const closed = closing(ledger, seed, source, end);
  assert.throws(() => closing(closed, seed, source, end));
  const through = "2026-12-22",
    pay = "2026-12-23";
  const ev = { ticker: "AAA", id: "a", ex: through, detail: { kind: "dividend", usd: 1, pay } };
  const batch = { from: day, through, complete: true, events: [ev] };
  assert.throws(() => beforeSession(closed, through, { ...batch, complete: false }));
  assert.throws(() => beforeSession(closed, through, { ...batch, events: [ev, ev] }));
  const next = beforeSession(closed, through, batch);
  assert.equal(next.books["strong-both"].accruals[0].amount, 25);
  next.history.push({ day: through });
  for (const events of [[], [{ ...ev, id: "late" }], [{ ...ev, detail: { ...ev.detail, usd: 2 } }]]) {
    assert.throws(() => beforeSession(next, pay, { from: through, through: pay, complete: true, events }));
  }
  const paid = beforeSession(next, pay, {
    from: through,
    through: pay,
    complete: true,
    events: [ev, { ticker: "AAA", ex: pay, id: "d", detail: { kind: "split", ratio: 2 } }],
  });
  assert.equal(paid.books["strong-both"].cash, closed.books["strong-both"].cash + 25);
  assert.equal(paid.books["strong-both"].positions.AAA, 50);
});
test("idempotent settlement and private dashboard with escaped prose", async (t) => {
  const s = profile(t);
  s.put(day + "_input.json", { actions: { from: day, through: day, complete: true, events: [] } });
  s.put(day + "_research.json", { ...market, policy: preference(s) });
  s.put(day + "_plans.json", { ...intents, "strong-both": { ...target, reason: "<script>test</script>" } });
  const source = {
    feed: "iex",
    day,
    marketOpen: true,
    quotes: Object.fromEntries(
      Object.keys(facts).map((k) => [
        k,
        { t: new Date(at).toISOString(), bp: q.bid, ap: q.ask, as: 900, bs: 900 },
      ]),
    ),
  };
  await assert.rejects(cycle(s, "research", { ...source, day: "2026-12-22" }, at + 86400000));
  await cycle(s, "settle", source, at);
  assert.equal(s.get("journal.json").books["strong-both"].cash, capitalUSD);
  await assert.rejects(cycle(s, "settle", source, at));
  publish(s);
  const h = readFileSync(join(s.root, "dashboard.html"), "utf8");
  assert.ok(!h.includes("<script>") && h.includes("&lt;script&gt;"));
  assert.throws(() => s.get("../seed.json"));
});
test("only authorized Twin context, independent directors and metered model routing", async (t) => {
  const s = profile(t);
  s.put("owner.json", { lesson: "OWNER-ONLY" });
  const seat = { role: "Analyst", job: "Audit", model: "gpt-6.2-sol" };
  for (const id of variants) {
    const calls = [];
    const generate = async (model, prompt, report) => {
      calls.push(model);
      assert.equal(prompt.includes("OWNER-ONLY"), /-(twin|both)$/.test(id));
      report({ model, input: 100, cachedInput: 80, output: 1 });
      return JSON.stringify(
        prompt.includes("As Ken, decide")
          ? {
              action: "hold",
              weights: {},
              nextWatch: [],
              reason: "Wait",
              invalidation: "Review",
              shortTerm: "Down",
              longTerm: "Up",
              execution: "Cash",
            }
          : { thesis: "Watch", objection: "Costs", changeIf: "Fall" },
      );
    };
    const firm = company(id, s, generate),
      board = /-(both|council)$/.test(id) ? [seat, seat] : [];
    await firm.decide(day, { desks: [seat], board }, {});
    await firm.decide(day, { desks: [seat], board }, {});
    assert.equal(calls.length, 2 + 2 * board.length);
    assert.equal(calls.at(-1), top);
    assert.equal(calls[0], id.startsWith("strong") ? top : seat.model);
  }
  assert.equal(estimate(top, { input: 10, cachedInput: 11, output: 1 }), null);
  assert.equal(estimate(top, { input: 10, cachedInput: 5, output: 1 }), 0.000082);
});
test("a 10-K with fiscal Q4 is annual, continuing CFO disclosed separately", () => {
  const r = {
    start: "2018-09-03",
    end: "2019-09-01",
    filed: "2019-10-11",
    accn: "0000909832-19-000019",
    fp: "Q4",
    form: "10-K",
    val: 12,
  };
  const unit = (x) => ({ units: { USD: [x] } });
  const data = {
    facts: {
      "us-gaap": {
        NetIncomeLoss: unit(r),
        NetCashProvidedByUsedInOperatingActivitiesContinuingOperations: unit({ ...r, val: 15 }),
      },
    },
  };
  assert.equal(years(data, "1", r.filed).length, 0);
  const result = years(data, "1", day);
  assert.equal(result.length, 1);
  assert.equal(result[0].cashFlowScope, "continuing");
  assert.equal(result[0].cashFlow, 15);
  assert.equal(result[0].fcfProxy, null);
});
test("a positive technical signal cannot override the fundamental gate", () => {
  const rows = Array.from({ length: 5 }, (_, i) => ({
    end: 2021 + i + "-12-31",
    filed: 2022 + i + "-02-10",
    assets: 100,
    equity: 70,
    revenue: 100,
    net: 20,
    cashFlow: 18,
    dilutedShares: 2,
    eps: 10,
    text: ["test"],
  }));
  assert.equal(coverage(rows, day), true);
  assert.equal(coverage(rows.slice(1), day), false);
  assert.equal(coverage(rows.slice(1), day, true), true);
  assert.equal(coverage([...rows.slice(0, 3), rows[4]], day, true), false);
  assert.equal(coverage(rows, "2027-06-10"), false);
  const zeros = [0, 0, 0, 0, 0],
    policy = policySchema.parse({});
  assert.ok(Math.abs(value(10, zeros, 10) - 100) < 1e-6);
  const a = { quality: "pass", downside: zeros, base: zeros, upside: zeros, ownerEPS: 14 },
    b = { vote: "support", ownerEPSCap: 11 };
  const owner = { understands: true, durable: true, resilient: true, stewardship: true, resolution: "agree" };
  const valuation = assess({ years: rows, complete: true }, policy, a, b, owner);
  assert.equal(valuation.cap, 10);
  assert.equal(
    assess(
      { years: rows, complete: true, young: true, filings: { "S-1": { accn: "S", text: ["IPO"] } } },
      policy,
      a,
      b,
    ).ceiling,
    0,
  );
  assert.ok(Math.abs(valuation.ceiling - 75) < 1e-6);
  const result = {
    currentReports: [],
    analyst: a,
    review: b,
    owner,
    valuation,
    model: top,
    effort: "high",
    date: day,
    policy,
  };
  const fact = { eligible: true, ask: 70 };
  assert.ok(gate(fact, result, policy, day).eligible);
  assert.equal(gate({ ...fact, ask: 75 }, result, policy, day).eligible, false);
  assert.equal(gate(fact, null, policy, day).eligible, false);
  assert.equal(gate(fact, result, policy, "2027-03-01").eligible, false);
  assert.equal(gate(fact, result, { ...policy, marginPct: 40 }, day).eligible, false);
  assert.equal(assess({ years: rows, complete: true }, policy, a, { ...b, vote: "challenge" }).ceiling, 0);
  assert.throws(() => policySchema.parse({ style: "custom" }));
  assert.throws(() => policySchema.parse({ historyYears: 1 }));
  const changed = { ...market, facts: { ...facts, AAA: gate(fact, result, policy, day) } };
  assert.equal(settle(initial(), seed, changed, intents, quotes, at).books["strong-both"].cash, capitalUSD);
});
test("the mandatory financial gate blocks missing research, never the SPY control", (t) => {
  const s = profile(t),
    m = structuredClone(market);
  applyResearch(s, m, day);
  assert.equal(m.facts.SPY.priceCeiling, 0);
  const row = settle(initial(), seed, m, intents, quotes, at);
  assert.ok(row.books.benchmark.positions.SPY > 0);
  assert.ok(variants.every((id) => row.books[id].cash === capitalUSD));
});
test("interim amendments and splits invalidate unresolved financial evidence", (t) => {
  const forms = { "10-Q": { date: "2026-10-16" }, "10-Q/A": { date: "2026-11-01" } };
  assert.equal(amendmentsClear(forms), false);
  assert.equal(amendmentsClear({ "10-Q/A": forms["10-Q/A"] }), false);
  assert.equal(amendmentsClear({ ...forms, "10-Q": { date: "2027-01-27" } }), true);
  const s = profile(t),
    policy = preference(s);
  const record = {
    ticker: "AAA",
    model: top,
    effort: "high",
    date: "2026-12-18",
    policy,
    shareBasis: "2026-06-30",
    owner: { understands: true, durable: true, resilient: true, stewardship: true, resolution: "agree" },
    currentReports: [],
    valuation: { verified: true, ceiling: 75 },
    analyst: { quality: "pass" },
    review: { vote: "support" },
  };
  s.put("companies.json", { AAA: record });
  const sample = () => ({ ...market, facts: { ...facts, AAA: { eligible: true, ask: 50 } } });
  const current = sample();
  applyResearch(s, current, day, false, []);
  assert.ok(current.facts.AAA.eligible);
  const adjusted = sample();
  applyResearch(s, adjusted, day, false, [{ ticker: "AAA", ex: day, detail: { kind: "split", ratio: 2 } }]);
  assert.equal(adjusted.facts.AAA.priceCeiling, 0);
  assert.equal(adjusted.facts.AAA.eligible, false);
});

test("after the New York close the research cutoff follows UTC without shifting exchange sessions", () => {
  const ms = Date.parse("2026-12-19T02:00:00Z");
  assert.equal(researchDate(ms), "2026-12-19");
  assert.equal(sessionAt(ms).day, "2026-12-18");
});
test("stress prompts selective owner review, never an automatic dip purchase", (t) => {
  const s = profile(t),
    policy = preference(s);
  const analyst = { quality: "pass" },
    review = { vote: "challenge" };
  const owner = { understands: true, durable: true, resilient: true, stewardship: true, resolution: "rebut" };
  assert.ok(ownerPass(owner, analyst, review));
  assert.equal(ownerPass({ ...owner, resilient: false }, analyst, review), false);
  assert.equal(ownerPass(owner, analyst, { vote: "insufficient" }), false);
  const approved = {
    ticker: "AAA",
    date: day,
    model: top,
    effort: "high",
    analyst,
    review,
    owner,
    policy,
    currentReports: [],
    valuation: { verified: true, ceiling: 60, scenarios: { base: 100, downside: 60 } },
  };
  s.put("companies.json", { AAA: approved });
  const sample = (ask, change20) => ({
    benchmark: "SPY",
    rule: "",
    filings: { AAA: { values: { earnings: 10 } } },
    facts: {
      SPY: { waves: { change20 } },
      AAA: { eligible: false, liquid: true, mature: false, spreadBps: 8, ask, waves: { change20: -28 } },
    },
  });
  for (const [px, move, ok] of [
    [50, -12, true],
    [60, -12, false],
    [50, -3, false],
    [85, -25, false],
  ]) {
    const m = sample(px, move);
    applyResearch(s, m, day);
    assert.equal(m.facts.AAA.eligible, ok);
    assert.equal(m.facts.AAA.mature, false);
  }
  assert.equal(conditions({ ask: 99 }, {}, approved, false).broadStress, false);
});
test("collect every 8-K and amendment since the periodic report including exhibits, with no lookahead", async () => {
  const base = "https://www.sec.gov/Archives/edgar/data/1/";
  const id = "0000000001-26-000001",
    amend = "0000000001-26-000002";
  const rows = {
    form: ["8-K/A", "8-K", "8-K", "8-K"],
    filingDate: ["2026-12-15", "2026-12-11", "2026-12-10", "2026-12-16"],
    accessionNumber: [amend, id],
    primaryDocument: ["a.htm", "b.htm"],
  };
  const fake = async (url) => {
    if (url.endsWith("-index.html")) {
      const folder = url.slice(base.length).split("/")[0];
      const name = url.includes(amend) ? "a.htm" : "b.htm";
      return (
        '<table summary="Document Format Files"><tr><td><a href="/' +
        name +
        '">current</a></td></tr><tr><td><a href="/Archives/edgar/data/1/' +
        folder +
        '/release.htm">release</a></td><td>EX-99.1</td></tr></table>'
      );
    }
    return url.endsWith("release.htm")
      ? "X".repeat(5000) + " material impairment recorded"
      : "Financing risk. ".repeat(12);
  };
  const events = await currentReports(rows, "0000000001", "2026-12-11", "2026-12-16", fake);
  assert.deepEqual(
    events.map((r) => r.accn),
    [amend, id],
  );
  assert.ok(events.every((r) => r.exhibits[0].excerpted && r.exhibits[0].text.includes("impairment")));
  await assert.rejects(
    currentReports(rows, "0000000001", "2026-12-11", "2026-12-16", async (url) =>
      url.endsWith("release.htm") ? "" : fake(url),
    ),
  );
  const full = { evidence: [id, amend] },
    partial = { evidence: [id] };
  const result = { currentReports: [amend, id], analyst: full, review: full, owner: full };
  assert.ok(eventsReviewed(result));
  assert.equal(eventsReviewed({ ...result, currentReports: undefined }), false);
  for (const key of ["analyst", "review", "owner"])
    assert.equal(eventsReviewed({ ...result, [key]: partial }), false);
});
test("a cached buy respects withdrawals, missing event citations and lower ceilings at settlement", (t) => {
  const s = profile(t);
  const record = {
    ticker: "AAA",
    date: day,
    model: top,
    effort: "high",
    currentReports: ["8K"],
    policy: preference(s),
    analyst: { quality: "pass", evidence: ["8K"] },
    review: { vote: "support", evidence: ["8K"] },
    owner: {
      understands: true,
      durable: true,
      resilient: true,
      stewardship: true,
      resolution: "agree",
      evidence: ["8K"],
    },
    valuation: { verified: true, ceiling: 125 },
  };
  s.put("companies.json", { AAA: record });
  const original = { ...market, rule: "", facts: { ...facts, AAA: { eligible: true, ask: 85 } } };
  applyResearch(s, original, day);
  assert.ok(original.facts.AAA.eligible);
  const refreshed = (rows) => {
    s.put("companies.json", rows);
    const m = structuredClone(original);
    reconcileApprovals(s, m, day, []);
    return settle(initial(), seed, m, intents, quotes, at).books["strong-both"].cash;
  };
  assert.ok(refreshed({ AAA: record }) < capitalUSD);
  assert.equal(refreshed({}), capitalUSD);
  assert.equal(refreshed({ AAA: { ...record, review: { vote: "support", evidence: [] } } }), capitalUSD);
  assert.equal(refreshed({ AAA: { ...record, valuation: { verified: true, ceiling: 90 } } }), capitalUSD);
  delete original.facts.AAA.business.currentReports;
  assert.equal(refreshed({ AAA: record }), capitalUSD);
});
