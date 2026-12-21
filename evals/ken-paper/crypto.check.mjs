import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { metrics, screen } from "./coinbase.mjs";
import { due, session } from "./crypto-run.mjs";
import { initial, settle, trade, mark } from "./portfolio.mjs";
import { variants, storage, capitalUSD } from "./company.mjs";
import { candidates } from "./paper-candidates.mjs";
const now = Date.parse("2026-12-19T16:10:00Z");
const day = "2026-12-19";
const midnight = Date.parse(day) / 1000;
const org = {
  reviewSessions: 1,
  hourUTC: 16,
  watch: ["AAA"],
  maxNamePct: 20,
  minCashPct: 20,
  freezePct: 8,
  unfreezePct: 5,
  drawdownPct: 12,
  maxSpreadBps: 20,
  maxPositions: 4,
  feeBps: 40,
  whole: false,
};
const seed = {
  market: "crypto",
  start: day,
  end: "2027-06-19",
  capitalUSD,
  companies: Object.fromEntries(variants.map((id) => [id, org])),
};
const market = {
  at: now - 2000,
  day,
  benchmark: "BTC",
  ttl: 60000,
  feeBps: 40,
  whole: false,
  facts: { AAA: { eligible: true }, BTC: { eligible: false } },
};
const q = {
  bid: 99.99,
  ask: 100,
  at: now,
  bids: [[99.99, 1000]],
  asks: [
    [100, 3],
    [100.02, 1200],
  ],
};
const quotes = { AAA: q, BTC: q };
const intents = Object.fromEntries(
  variants.map((id) => [id, { action: "target", weights: { AAA: 20 }, at: now - 10 }]),
);
const first = () => settle(initial(), seed, market, intents, quotes, now);
test("180 days of strictly closed UTC candles, no look-ahead", () => {
  const bars = Array.from({ length: 181 }, (_, i) => [
    midnight - (i + 1) * 86400,
    200 - i,
    202 - i,
    201 - i,
    201 - i,
    1000000,
  ]);
  const signal = metrics(bars, now);
  assert.equal(signal.last, "2026-12-18");
  assert.deepEqual(metrics([[midnight, 1, 1, 1, 1, 1], ...bars], now), signal);
  assert.throws(() => metrics(bars.slice(1), now));
  assert.throws(() => metrics([bars[0], ...bars], now));
  assert.equal(screen(signal, q).eligible, true);
  for (const changed of [
    { drawdown: 26 },
    { medianUSD: 19999999 },
    { volatility: 0 },
    { returns: { 30: 10, 60: -1 } },
  ]) {
    assert.equal(screen({ ...signal, ...changed }, q).eligible, false);
  }
  assert.equal(screen(signal, { bid: 1, ask: 1.01 }).eligible, false);
});
test("daily window and start, skipped days, duplicates, six-month stop", () => {
  const ledger = first();
  assert.ok(due(seed, initial(), now));
  assert.equal(due(seed, ledger, now), false);
  assert.ok(due(seed, ledger, now + 86400000));
  assert.throws(() => due(seed, ledger, now + 86400000 - 3600000));
  assert.throws(() => due(seed, ledger, now + 2 * 86400000));
  assert.throws(() => due(seed, initial(), now + 86400000));
  assert.equal(due(seed, ledger, Date.parse("2027-06-20")), false);
});
test("walks depth, charges both sides and never duplicates benchmark", () => {
  const ledger = first(),
    b = ledger.books["strong-both"];
  assert.equal(b.positions.AAA, 100);
  assert.ok(b.fees > 40 && b.friction > 5);
  assert.ok(Math.abs(50000 - b.nav - b.fees - b.friction - 1) < 0.0001);
  const list = candidates(seed, ledger, now);
  assert.equal(list.length, 1);
  assert.equal(list[0].symbol, "AAA/USD");
  const out = trade(b, { action: "target", weights: {} }, quotes, org, market);
  assert.deepEqual(b.positions, {});
  assert.ok(b.fees > 79 && out[0].side === "sell");
  assert.equal(b.cash, b.nav);
  assert.ok(ledger.books.benchmark.positions.BTC > 0);
});
test("no increase on frozen or wide market, hysteresis and incomplete coverage", () => {
  const book = initial().books["strong-both"];
  book.cash = 45000;
  mark(book, quotes, org);
  assert.ok(book.frozen);
  book.cash = 47000;
  mark(book, quotes, org);
  assert.ok(book.frozen);
  book.cash = 48000;
  mark(book, quotes, org);
  assert.equal(book.frozen, false);
  const wide = { AAA: { ...q, ask: 110, asks: [[110, 10000]] } };
  assert.deepEqual(trade(book, intents["strong-both"], wide, org, market), []);
  assert.throws(() =>
    settle(initial(), seed, market, intents, { ...quotes, BTC: { ...q, at: now - 20 } }, now),
  );
});
test("completed sessions and foreign budgets never reach a provider", async (t) => {
  const p = mkdtempSync(join(tmpdir(), "paper-coin-"));
  t.after(() => rmSync(p, { recursive: true, force: true }));
  const s = storage(p);
  s.put("seed.json", { ...seed, capitalUSD: 1 });
  await assert.rejects(session(s));
  s.put("seed.json", { ...seed, end: "2000-01-01" });
  s.put("journal.json", first());
  await session(s);
  assert.equal(s.get("journal.json").history.length, 1);
});
