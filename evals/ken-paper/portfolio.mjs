import { policyForReview } from "./owner-status.mjs";
import assert from "node:assert/strict";
import { capitalUSD as start, company, variants, supportedDecision } from "./company.mjs";

export const empty = () => ({
  cash: start,
  positions: {},
  peak: start,
  nav: start,
  drawdown: 0,
  maxDrawdown: 0,
  frozen: false,
  fees: 0,
  friction: 0,
});
export function initial() {
  return {
    capitalUSD: start,
    books: Object.fromEntries([...variants, "benchmark"].map((id) => [id, empty()])),
    history: [],
  };
}
export function mark(book, quotes, policy) {
  const value = Object.entries(book.positions).reduce(
    (sum, [k, n]) => sum + n * quotes[k].bid,
    book.cash + (book.accruals ?? []).reduce((a, v) => a + v.amount, 0),
  );
  assert.ok(Number.isFinite(value) && value > 0);
  book.nav = value;
  book.peak = Math.max(book.peak, value);
  book.drawdown = 100 * (1 - value / book.peak);
  book.maxDrawdown = Math.max(book.maxDrawdown, book.drawdown);
  book.frozen =
    book.drawdown >= policy.freezePct ||
    (book.frozen && book.drawdown >= (policy.unfreezePct ?? policy.freezePct));
  if (book.drawdown >= policy.drawdownPct) book.stopped = true;
}
export function validateQuote(q, now, after, ttl) {
  assert.ok(
    Number.isFinite(q?.bid) &&
      q.bid > 0 &&
      q.ask >= q.bid &&
      Number.isFinite(q.ask) &&
      Number.isFinite(q.at) &&
      q.at <= now &&
      q.at >= after &&
      now - q.at <= ttl,
    "Missing, stale or pre-decision quote",
  );
  for (const side of ["asks", "bids"]) {
    let prior = side === "asks" ? q.ask : q.bid;
    assert.equal(q[side]?.[0]?.[0], prior);
    for (const [price, size] of q[side] ?? []) {
      assert.ok(
        Number.isFinite(price) &&
          Number.isFinite(size) &&
          price > 0 &&
          size > 0 &&
          Number.isFinite(size * price) &&
          (side === "asks" ? price >= prior : price <= prior),
      );
      prior = price;
    }
  }
}

export async function review(store, seed, journal, market, generate) {
  assert.ok(seed.capitalUSD === start && journal.capitalUSD === start);
  const day = market.day;
  if (seed.market === "us" && market.venue === "Alpaca IEX USD")
    for (const fact of Object.values(market.facts)) {
      assert.ok(Number.isFinite(fact.priceCeiling) && fact.priceCeiling >= 0);
    }
  const ownerGuidance = policyForReview(store, seed, day);
  const jobs = variants.slice();
  const answers = {};
  const workers = Array.from({ length: 2 }, async () => {
    while (jobs.length) {
      const id = jobs.shift(),
        file = day + "_" + id + "_intent.json";
      if (store.has(file)) {
        answers[id] = store.get(file);
        const { at, ...plan } = answers[id];
        assert.ok(Number.isFinite(at));
        supportedDecision(journal.books[id].positions).parse(plan);
        continue;
      }
      const org = seed.companies[id],
        book = structuredClone(journal.books[id]);
      mark(book, market.facts, org);
      const last = journal.history
        .filter((r) => r.intents?.[id])
        .slice(-2)
        .map((r) => ({ day: r.day, plan: r.intents[id], result: r.accounts[id] }));
      const context = { book, market, last, ownerGuidance };
      const result = await company(id, store, generate).decide(day, org, context);
      store.put(file, result);
      answers[id] = result;
    }
  });
  const settled = await Promise.allSettled(workers);
  if (settled.some((p) => p.status === "rejected"))
    throw Error("Incomplete round. Keep all books unchanged. Check the usage log.");
  return answers;
}
export function trade(book, order, quotes, org, market, attempts = []) {
  mark(book, quotes, org);
  const original = structuredClone(book);
  if (order.action === "hold") return [];
  if (book.stopped) return [{ refused: true, reason: "drawdown" }];
  assert.equal(order.action, "target");
  const weights = order.weights,
    names = Object.keys(weights);
  const targets = Object.entries(weights).filter(([, w]) => w > 0);
  const denied = (reason = "allocation") => {
    attempts.length = 0;
    Object.assign(book, original);
    return [{ refused: true, reason }];
  };
  if (
    names.some((k) => !org.watch.includes(k) || !Object.hasOwn(quotes, k)) ||
    targets.length > (org.maxPositions ?? names.length) ||
    Object.values(weights).some((w) => !Number.isFinite(w) || w < 0 || w > org.maxNamePct) ||
    targets.reduce((a, v) => a + v[1], 0) > 100 - org.minCashPct + 1e-8
  )
    return denied();
  const floor = (book.nav * org.minCashPct) / 100;
  const lot = org.whole ? 1 : 1e-8;
  const round = (n) => Math.floor(n / lot + 1e-8) * lot;
  const trades = [];
  const before = book.nav;
  const goal = Object.fromEntries(
    [...new Set([...names, ...Object.keys(book.positions)])].map((k) => {
      const q = quotes[k],
        current = book.positions[k] ?? 0;
      const allowed = org.firstPct && !market.facts[k]?.mature ? org.firstPct : org.maxNamePct;
      const requested = weights[k] ?? 0;
      const increase = (requested * before) / 100 > current * q.bid;
      const desired = round(
        ((increase ? Math.min(requested, allowed) : requested) * before) / 100 / (increase ? q.ask : q.bid),
      );
      return [k, increase ? Math.max(current, desired) : desired];
    }),
  );
  for (const buy of [false, true])
    for (const k of Object.keys(goal).sort()) {
      const held = book.positions[k] ?? 0;
      let amount = round(Math.abs(goal[k] - held));
      if (goal[k] > held !== buy || amount < lot / 2) continue;
      const q = quotes[k];
      const blocked = buy && !org.passive && (market.limits?.paused || market.limits?.avoid.includes(k));
      const why = blocked
        ? "owner"
        : buy && book.frozen
          ? "freeze"
          : buy && !org.passive && !market.facts[k]?.eligible
            ? "ineligible"
            : buy && 10000 * (q.ask / q.bid - 1) > (org.maxSpreadBps ?? Infinity)
              ? "spread"
              : null;
      const detail = {
        symbol: k,
        side: buy ? "buy" : "sell",
        reason: org.passive ? "Đối chứng thụ động" : (order.grounds?.[k] ?? order.reason),
        before: held,
        target: weights[k] ?? 0,
        requested: amount,
      };
      if (why) {
        attempts.push({ ...detail, blocked: why });
        continue;
      }
      let limit = "depth";
      let qty = 0,
        value = 0,
        impact = 0;
      const feeRate = org.feeBps / 10000,
        sign = buy ? 1 : -1;
      const levels = buy ? q.asks : q.bids;
      for (const [price, depth] of levels) {
        const fillPrice = price * (1 + sign * 0.0005);
        if (buy && !org.passive && fillPrice > (market.facts[k].priceCeiling ?? Infinity)) {
          limit = "valuation";
          break;
        }
        const affordable = buy
          ? Math.max(0, (book.cash - floor - value * (1 + feeRate)) / (fillPrice * (1 + feeRate)))
          : amount;
        const units = round(Math.min(amount, depth, affordable));
        if (units <= 0) {
          if (affordable < lot) limit = "cash";
          break;
        }
        impact += Math.abs(fillPrice - (buy ? q.ask : q.bid)) * units;
        value += units * fillPrice;
        qty += units;
        amount -= units;
        if (amount < lot / 2) break;
      }
      if (qty <= 0) {
        attempts.push({ ...detail, blocked: limit });
        continue;
      }
      if (!org.passive && market.limits) {
        assert.ok(order.grounds?.[k]?.trim(), "A new fill must have a recorded reason");
      }
      const fee = value * feeRate;
      book.cash -= sign * value + fee;
      book.fees += fee;
      book.friction += impact;
      book.positions[k] = held + sign * qty;
      if (Math.abs(book.positions[k]) < lot / 2) delete book.positions[k];
      assert.ok(book.cash >= -1e-6 && (book.positions[k] ?? 0) >= 0);
      trades.push({
        ...detail,
        after: book.positions[k] ?? 0,
        partial: amount >= lot / 2 ? limit : undefined,
        qty,
        value,
        fee,
        impact,
        price: value / qty,
        bid: q.bid,
        ask: q.ask,
        at: q.at,
        unfilled: amount,
      });
    }
  mark(book, quotes, org);
  const flow = trades.reduce(
    (a, t) => a + (t.side === "buy" ? t.qty * t.bid - t.value : t.value - t.qty * t.bid) - t.fee,
    0,
  );
  assert.ok(Math.abs(book.nav - before - flow) < 1e-5, "Unreconciled NAV");
  if (trades.some((t) => t.side === "buy")) {
    if (org.maxPositions && Object.keys(book.positions).length > org.maxPositions) return denied();
    if (book.cash + 1e-6 < floor) return denied();
    if (org.sectors) {
      const total = {};
      for (const [key, n] of Object.entries(book.positions)) {
        const sector = org.sectors[key];
        if (!sector) return denied("sector");
        total[sector] = (total[sector] ?? 0) + n * quotes[key].bid;
      }
      if (
        (total.ALL ?? 0) +
          Math.max(
            0,
            ...Object.keys(total)
              .filter((k) => k !== "ALL")
              .map((k) => total[k]),
          ) >
        (before * org.sectorPct) / 100 + 1e-6
      )
        return denied("sector");
    }
  }
  return trades;
}
export function settle(prev, seed, market, intents, quotes, now) {
  assert.ok(seed.capitalUSD === start && prev.capitalUSD === start);
  const { day, benchmark } = market;
  assert.ok(day >= seed.start && day <= seed.end && day > (prev.history.at(-1)?.day ?? ""));
  assert.ok(variants.every((id) => intents[id].at >= market.at));
  const after = Math.max(market.at, ...variants.map((id) => intents[id].at));
  assert.ok(after <= now && now - market.at <= 3600000, "Decision window closed");
  for (const k of Object.keys(market.facts)) validateQuote(quotes[k], now, after, market.ttl);
  const ledger = structuredClone(prev),
    accounts = {};
  if (!prev.history.length)
    assert.ok((quotes[benchmark].ask / quotes[benchmark].bid - 1) * 10000 <= 20, "Benchmark spread too wide");
  for (const id of [...variants, "benchmark"]) {
    const book = ledger.books[id],
      bench = id === "benchmark";
    const org = bench
      ? {
          passive: true,
          watch: [benchmark],
          maxNamePct: 100,
          minCashPct: 0,
          feeBps: market.feeBps,
          whole: market.whole,
          drawdownPct: 101,
          freezePct: 101,
        }
      : { ...seed.companies[id], feeBps: market.feeBps, whole: market.whole };
    const order = bench
      ? {
          action:
            !prev.history.length || (book.cash >= quotes[benchmark].ask && market.whole) ? "target" : "hold",
          weights: { [benchmark]: 100 },
        }
      : intents[id];
    if (bench) org.maxSpreadBps = 20;
    const attempts = [];
    const trades = trade(book, order, quotes, org, market, attempts);
    if (bench && !prev.history.length) assert.ok(trades[0]?.qty > 0, "No benchmark execution");
    accounts[id] = { ...structuredClone(book), trades, attempts };
  }
  ledger.history.push({
    day,
    at: now,
    accounts,
    intents,
    venue: market.venue,
    limits: market.limits,
    review: market.review ?? true,
    eligible: Object.keys(market.facts).filter((k) => market.facts[k].eligible),
  });
  return ledger;
}
