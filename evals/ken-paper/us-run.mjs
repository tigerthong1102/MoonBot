import assert from "node:assert/strict";
import { mkdirSync, rmdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { executionLimits } from "./owner-status.mjs";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { capitalUSD, company, storage, variants } from "./company.mjs";
import { initial, review, settle, mark } from "./portfolio.mjs";
import {
  priorSession,
  beforeSession,
  closing,
  examine,
  quotesFor,
  screenStocks,
  sessionAt,
} from "./equities.mjs";
import { applyResearch, preference } from "./underwrite.mjs";
import { operatingEvidence } from "./annual.mjs";
import { filings } from "./filings.mjs";

export const researchDate = (ms) => new Date(ms).toISOString().slice(0, 10);
async function supplement(market, news, asOf, now, store) {
  const profiles = store.has("companies.json") ? store.get("companies.json") : {};
  market.operatingEvidence = {};
  for (const [k, r] of Object.entries(profiles)) {
    if (Object.hasOwn(market.facts, k) && r.date <= asOf) {
      market.operatingEvidence[k] = await operatingEvidence(
        store,
        store.get(k + "-" + r.date + "-history.json"),
      );
    }
  }
  const observations = z
    .array(z.object({ at: z.number(), title: z.string().max(180), url: z.url({ protocol: /^https$/ }) }))
    .max(30)
    .parse(news ?? []);
  market.filings = await filings(Object.keys(market.facts), asOf);
  market.sources = [
    { id: "Alpaca", items: observations.filter((x) => x.at <= now && now - x.at <= 3 * 86400000) },
  ];
  market.rule +=
    " Read the latest operating evidence by reporting period. Do not conflate customer renewal with employee retention. Evidence cutoff is UTC, trading date is New York. Only ask for missing metrics, never request read permissions already granted. SEC facts are historical USD, year or quarter as specified. Compare only like periods from the same filing. Distinguish stale data, earnings quality and unverified headlines from forward growth. Do not add different revenue tags. No ETF look-through or live valuation multiples.";
}

// Plans may survive a failed or revised underwriting run. A new review can
// revoke or tighten an existing buy, never authorize a new one on an old plan.
export function reconcileApprovals(store, market, asOf, actions) {
  const check = structuredClone(market);
  for (const fact of Object.values(check.facts)) fact.eligible = fact.technicalEligible === true;
  applyResearch(store, check, asOf, false, actions);
  for (const [symbol, cached] of Object.entries(market.facts)) {
    const live = check.facts[symbol];
    const prior = cached.business;
    const approved =
      cached.eligible &&
      live.eligible &&
      cached.priceCeiling > 0 &&
      Array.isArray(prior?.currentReports) &&
      prior.asOf === live.business.asOf &&
      JSON.stringify(prior.currentReports) === JSON.stringify(live.business.currentReports);
    cached.eligible = Boolean(approved);
    cached.priceCeiling = approved ? Math.min(cached.priceCeiling, live.priceCeiling) : 0;
    if (!approved) cached.contrarian = false;
  }
}

export async function cycle(store, op, source, now = Date.now(), generate) {
  const seed = store.get("seed.json");
  const ledger = store.has("journal.json") ? store.get("journal.json") : initial();
  assert.ok(seed.market === "us" && seed.capitalUSD === capitalUSD && ledger.capitalUSD === capitalUSD);
  const { open, day } = sessionAt(now),
    last = ledger.history.at(-1);
  for (const mandate of Object.values(seed.companies)) mandate.maxSpreadBps = 20;
  const org = seed.companies["adaptive-both"];
  if (op === "preview") {
    assert.ok(!last && day < seed.start && !open, "Preview only before inception");
    if (store.has("outlook-quality.json")) return;
    const market = {
      day,
      at: now,
      benchmark: "SPY",
      facts: screenStocks(org, ledger, source.bars, seed.start),
      rule: "Market is closed. Initial analysis using prior adjusted IEX bars only. No current quotes, no execution. Only hold with empty weights. Name prospective candidates, downside, price structure, long and short catalysts and evidence that could reverse your view. Daily bars. Support and resistance exclude latest bar.",
    };
    await supplement(market, source.news, researchDate(now), now, store);
    applyResearch(store, market, researchDate(now), true);
    store.put("preview-quality.json", market);
    const plan = await company("strong-both", store, generate).decide(
      "preview-quality",
      seed.companies["strong-both"],
      { book: ledger.books["strong-both"], market },
    );
    assert.ok(plan.action === "hold" && !Object.keys(plan.weights).length);
    store.put("outlook-quality.json", plan);
    return;
  }
  assert.ok(day >= seed.start && day <= seed.end && source.day === day);
  if (op === "close") {
    const next = closing(ledger, seed, source, now);
    store.put(day + "_close.json", source);
    store.put("journal.json", next);
    return;
  }
  assert.ok(
    open &&
      source.marketOpen === true &&
      source.feed === "iex" &&
      (last ? last.closed && last.day === priorSession(day) : day === seed.start),
  );
  const key = day + "_research.json",
    state = day + "_input.json",
    plans = day + "_plans.json";
  if (op === "research" && !store.has(key)) {
    const previous = beforeSession(ledger, day, source.actions);
    const market = examine(seed, previous, source, now);
    const lastReview = ledger.history.findLastIndex((r) => r.review);
    market.review =
      market.facts.SPY.waves.change20 <= -10 ||
      lastReview < 0 ||
      ledger.history.length - lastReview >= org.reviewSessions ||
      variants.some((id) => {
        const b = structuredClone(previous.books[id]);
        mark(b, market.facts, seed.companies[id]);
        return b.frozen || b.stopped;
      });
    if (market.review) await supplement(market, source.news, researchDate(now), now, store);
    applyResearch(store, market, researchDate(now), false, previous.applied);
    store.put(state, source);
    store.put(key, market);
  }
  const market = store.get(key),
    previous = beforeSession(ledger, day, store.get(state).actions);
  assert.deepEqual(market.policy, preference(store));
  assert.ok(market.day === day && market.at <= now && now - market.at < 3600000);
  if (op === "research") {
    if (store.has(plans)) return;
    const intents = market.review
      ? await review(store, seed, previous, market, generate)
      : Object.fromEntries(
          variants.map((id) => [
            id,
            {
              action: "hold",
              weights: {},
              at: now,
              reason: "Giữa hai kỳ đánh giá. Đã kiểm tra giới hạn rủi ro.",
            },
          ]),
        );
    store.put(plans, intents);
    return;
  }
  assert.equal(op, "settle");
  const intents = store.get(plans);
  const fresh = quotesFor(
    Object.keys(market.facts),
    source.quotes,
    now,
    Math.max(...Object.values(intents).map((v) => v.at)),
  );
  reconcileApprovals(store, market, researchDate(now), previous.applied);
  market.limits = executionLimits(store, seed, day);
  const next = settle(previous, seed, market, intents, fresh, now);
  store.put(day + "_book.json", fresh);
  store.put("journal.json", next);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const s = storage(process.env.KEN_FUND);
  const lock = join(s.root, "review.lock");
  mkdirSync(lock);
  try {
    await cycle(s, process.argv[2], JSON.parse(readFileSync(process.argv[3], "utf8")));
    console.log("US paper step completed", process.argv[2]);
  } finally {
    rmdirSync(lock);
  }
}
