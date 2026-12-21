import { executionLimits } from "./owner-status.mjs";
import { pathToFileURL } from "node:url";
import { capitalUSD, storage } from "./company.mjs";
import { initial, review, settle } from "./portfolio.mjs";
import { depth, research } from "./coinbase.mjs";
import { mkdirSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

export function due(seed, journal, now) {
  const day = new Date(now).toISOString().slice(0, 10);
  if (day < seed.start || day > seed.end || journal.history.at(-1)?.day === day) return false;
  const prior = journal.history.at(-1)?.day;
  assert.ok(
    prior ? Date.parse(day) - Date.parse(prior) === 86400000 : day === seed.start,
    "Missing UTC session",
  );
  const org = seed.companies["adaptive-both"];
  if (prior) assert.ok(new Date(now).getUTCHours() === org.hourUTC, "Outside Ken's observation hour");
  return true;
}
export async function session(store) {
  const lock = join(store.root, "review.lock");
  mkdirSync(lock);
  try {
    const seed = store.get("seed.json");
    assert.ok(seed.market === "crypto" && seed.capitalUSD === capitalUSD);
    const journal = store.has("journal.json") ? store.get("journal.json") : initial();
    assert.equal(journal.capitalUSD, capitalUSD);
    const start = Date.now(),
      day = new Date(start).toISOString().slice(0, 10);
    if (!due(seed, journal, start)) return;
    const org = seed.companies["adaptive-both"];
    assert.ok(org.reviewSessions === 1, "Pilot requires a daily review");
    for (const p of Object.values(seed.companies))
      Object.assign(p, { maxPositions: 4, maxSpreadBps: 20, unfreezePct: 5 });
    const key = day + "_research.json";
    const market = store.has(key) ? store.get(key) : await research(org);
    assert.ok(market.day === day && Date.now() - market.at < 3600000, "Expired research");
    if (!store.has(key)) store.put(key, market);
    Object.assign(market, { ttl: 60000, feeBps: 40, whole: false });
    const answers = await review(store, seed, journal, market);
    const tickers = Object.keys(market.facts);
    const last = Math.max(...Object.values(answers).map((a) => a.at));
    for (let tries = 0; tries < 3; tries++) {
      const q = await depth(tickers);
      if (tickers.some((k) => q[k].at < last || Date.now() - q[k].at > 60000)) continue;
      const now = Date.now();
      assert.equal(new Date(now).toISOString().slice(0, 10), day);
      market.limits = executionLimits(store, seed, day);
      const next = settle(journal, seed, market, answers, q, now);
      store.put(day + "_book.json", q);
      store.put("journal.json", next);
      console.log("Recorded Coinbase USD paper session", day);
      return;
    }
    throw Error("Fresh post-decision books unavailable");
  } finally {
    rmdirSync(lock);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await session(storage(process.env.KEN_FUND));
