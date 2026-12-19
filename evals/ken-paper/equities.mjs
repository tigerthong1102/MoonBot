import { waves } from "./waves.mjs";
import assert from "node:assert/strict";
import { z } from "zod";
import { symbol, variants } from "./company.mjs";
import { mark, validateQuote } from "./portfolio.mjs";

const fmt = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/New_York",
  dateStyle: "short",
  timeStyle: "medium",
  hourCycle: "h23",
});
const closed = new Set([
  "2026-06-19",
  "2026-07-03",
  "2026-09-07",
  "2026-11-26",
  "2026-12-25",
  "2027-01-01",
  "2027-01-18",
  "2027-02-15",
  "2027-03-26",
  "2027-05-31",
  "2027-06-18",
]);
export function sessionAt(ms) {
  const [day, time] = fmt.format(ms).split(" ");
  const close = day === "2026-12-24" ? "13:00:00" : "16:00:00";
  const active =
    day >= "2026-12-21" &&
    day <= "2027-06-21" &&
    !closed.has(day) &&
    ![0, 6].includes(new Date(day).getUTCDay());
  return { day, active, open: active && time >= "09:30:00" && time < close, ended: active && time >= close };
}
export const priorSession = (day) => {
  let t = Date.parse(day);
  do {
    t -= 86400000;
  } while ([0, 6].includes(new Date(t).getUTCDay()) || closed.has(new Date(t).toISOString().slice(0, 10)));
  return new Date(t).toISOString().slice(0, 10);
};
const date = z.iso.date();
const action = z.strictObject({
  ticker: symbol,
  id: z.string().min(1),
  ex: date,
  detail: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("dividend"),
      usd: z.number().positive(),
      pay: date,
      basis: z.enum(["preSplit", "postSplit"]).optional(),
    }),
    z.strictObject({ kind: z.literal("split"), ratio: z.number().positive() }),
  ]),
});
// The ex-date alone cannot say whether a per-share amount refers to old or
// new shares. Use the documented basis, never the provider's array order.
function orderedActions(events) {
  const key = (event) => event.ex + ":" + event.ticker;
  const splits = new Set();
  for (const event of events) {
    if (event.detail.kind !== "split") continue;
    assert.ok(!splits.has(key(event)), "Review multiple same-day splits");
    splits.add(key(event));
  }
  for (const event of events) {
    if (event.detail.kind !== "dividend") continue;
    assert.ok(event.detail.pay >= event.ex, "Invalid dividend payment date");
    if (splits.has(key(event))) assert.ok(event.detail.basis, "Review dividend share basis before settlement");
    else assert.ok(!event.detail.basis, "Missing matching split for dividend share basis");
  }
  const phase = ({ detail }) => detail.kind === "split" ? 1 : detail.basis === "postSplit" ? 2 : 0;
  return events.sort((a, b) =>
    a.ex.localeCompare(b.ex) || phase(a) - phase(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}
export function beforeSession(previous, day, input) {
  const copy = structuredClone(previous);
  const last = copy.history.at(-1)?.day;
  assert.ok(!last || last < day);
  const data = z
    .strictObject({ from: date, through: date, complete: z.literal(true), events: z.array(action) })
    .parse(input);
  assert.ok(data.from === (last ?? day) && data.through === day);
  const seen = new Set();
  for (const event of orderedActions(data.events)) {
    assert.ok(event.ex >= data.from && event.ex <= day && !seen.has(event.id));
    seen.add(event.id);
    const recorded = (copy.applied ??= []).find((existing) => existing.id === event.id);
    if (event.ex === last) {
      assert.deepEqual(recorded, event, "Late or changed action at prior close");
      continue;
    }
    assert.ok(!recorded, "Replayed corporate action");
    copy.applied.push(event);
    if (!last) continue;
    const { ticker, detail } = event;
    for (const book of Object.values(copy.books)) {
      const qty = book.positions[ticker] ?? 0;
      if (!qty) continue;
      if (detail.kind === "split") {
        const post = qty * detail.ratio;
        assert.ok(Number.isSafeInteger(post), "Review fractional corporate action");
        book.positions[ticker] = post;
      } else {
        const amount = qty * detail.usd;
        assert.ok(Number.isFinite(amount), "Invalid dividend amount");
        (book.accruals ??= []).push({ pay: detail.pay, amount, id: event.id });
      }
    }
  }
  assert.ok(
    !(copy.applied ?? []).some((event) => event.ex === last && !seen.has(event.id)),
    "Missing previous action",
  );
  for (const book of Object.values(copy.books)) {
    for (const a of book.accruals ?? []) if (a.pay <= day) book.cash += a.amount;
    book.accruals = (book.accruals ?? []).filter((a) => a.pay > day);
  }
  return copy;
}

export function indicators(bars, day, comparisonDays) {
  const rows = bars
    .map(({ t, c, v, h, l }) => ({ h, l, day: fmt.format(Date.parse(t)).split(" ")[0], price: c, volume: v }))
    .sort((a, b) => b.day.localeCompare(a.day))
    .slice(0, 127);
  assert.equal(rows.length, 127);
  let expected = day;
  for (const [i, row] of rows.entries()) {
    expected = priorSession(expected);
    assert.equal(row.day, expected, "Missing or unexpected exchange session");
    assert.ok(Number.isFinite(row.price) && row.price > 0 && Number.isFinite(row.volume) && row.volume > 0);
    assert.ok((!i || row.day < rows[i - 1].day) && (!comparisonDays || row.day === comparisonDays[i]));
  }
  const returns = Object.fromEntries(
    [21, 63, 126].map((d) => [d, 100 * (rows[0].price / rows[d].price - 1)]),
  );
  const v = rows
    .slice(0, 20)
    .map((r) => r.price * r.volume)
    .sort((a, b) => a - b);
  let peak = 0,
    dd = 0;
  for (const r of [...rows].reverse()) {
    peak = Math.max(peak, r.price);
    dd = Math.max(dd, 100 * (1 - r.price / peak));
  }
  return {
    days: rows.map((r) => r.day),
    signal: {
      waves: waves(rows.map(({ price: c, h, l, volume: v }) => ({ c, h, l, v }))),
      returns,
      maxDrawdown: dd,
      medianUSD: (v[9] + v[10]) / 2,
    },
  };
}
export function quotesFor(keys, records, now, after = 0) {
  assert.ok(sessionAt(now).open, "NYSE regular hours only");
  return Object.fromEntries(
    keys.map((k) => {
      const row = records[k];
      const quote = {
        at: Date.parse(row.t),
        bid: row.bp,
        ask: row.ap,
        asks: [[row.ap, row.as]],
        bids: [[row.bp, row.bs]],
      };
      assert.ok(Number.isSafeInteger(row.as) && Number.isSafeInteger(row.bs));
      assert.ok(sessionAt(quote.at).open && sessionAt(quote.at).day === sessionAt(now).day);
      validateQuote(quote, now, after, 120000);
      return [k, quote];
    }),
  );
}

export function examine(seed, book, source, now) {
  const { day, open } = sessionAt(now);
  assert.ok(
    open &&
      source.feed === "iex" &&
      source.marketOpen === true &&
      source.day === day &&
      source.adjustment === "all",
  );
  const org = seed.companies["adaptive-both"];
  const keys = ["SPY", ...org.watch];
  const quotes = quotesFor(keys, source.quotes, now);
  const facts = screenStocks(org, book, source.bars, day);
  for (const key of keys) {
    const { at, bid, ask } = quotes[key];
    const spreadBps = 10000 * (ask / bid - 1);
    Object.assign(facts[key], { at, bid, ask, spreadBps, eligible: facts[key].eligible && spreadBps <= 20 });
  }
  return {
    day,
    at: now,
    venue: "Alpaca IEX USD",
    benchmark: "SPY",
    facts,
    ttl: 120000,
    whole: true,
    feeBps: 0,
    rule: "Only buy eligible names. Spread limit 20 bp. First allocation limited to firstPct until two consecutive qualifying reviews. Median daily USD volume approximated from adjusted closes times volume. SPY held separately. Swing data in prior adjusted units only, not tradable thresholds. 20-session range and relative volume exclude last close, simple ATR14 as % close. Fees approximated by adverse 5bp per side plus spread. Keep room above the required cash balance.",
  };
}
export function closing(journal, seed, source, now) {
  const { day, ended } = sessionAt(now),
    row = journal.history.at(-1);
  assert.ok(
    ended &&
      day === row?.day &&
      source.day === day &&
      !row.closed &&
      source.feed === "iex" &&
      source.adjustment === "raw",
  );
  const next = structuredClone(journal);
  const markRow = next.history.at(-1);
  markRow.intraday = structuredClone(markRow.accounts);
  for (const id of [...variants, "benchmark"]) {
    const book = next.books[id],
      prices = {};
    for (const k of Object.keys(book.positions)) {
      const bar = source.bars[k];
      assert.ok(bar?.c > 0 && Number.isFinite(bar.c) && fmt.format(Date.parse(bar.t)).startsWith(day));
      prices[k] = { bid: bar.c };
    }
    mark(book, prices, seed.companies[id] ?? { freezePct: 101, drawdownPct: 101 });
    Object.assign(markRow.accounts[id], book);
  }
  markRow.closed = now;
  return next;
}

export function screenStocks(org, book, bars, day) {
  const keys = ["SPY", ...org.watch];
  const prior = book.history.filter((r) => r.review).at(-1);
  const base = indicators(bars.SPY, day),
    facts = {};
  for (const key of keys) {
    const { signal } = indicators(bars[key], day, base.days);
    const delta = [21, 63, 126].map((i) => signal.returns[i] - base.signal.returns[i]);
    const liquid = key !== "SPY" && signal.medianUSD >= org.minDollarVolume;
    const eligible =
      liquid && signal.returns[63] > 0 && delta[1] > 0 && delta.filter((x) => x > 0).length >= 2;
    facts[key] = {
      ...signal,
      liquid,
      eligible,
      mature: eligible && !!prior?.eligible.includes(key),
      alphaMean: delta.reduce((a, b) => a + b) / 3,
    };
  }
  return facts;
}
