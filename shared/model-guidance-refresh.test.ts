import { test } from "vitest";
import assert from "node:assert/strict";
import {
  createGuidancePriceStore, GUIDANCE_SOURCES, parseOfficialGuidancePrices, PRICE_REFRESH_MS, PRICE_EXPIRY_MS,
  type GuidanceRoute, type GuidancePriceSnapshot,
} from "./model-guidance-refresh.ts";
import checked from "./model-guidance/prices.json" with {type: "json"};

const start = Date.parse("2026-12-25T07:30:00Z");
function markdown(head: string[], rows: string[][]) {
  return [head, head.map(() => "---"), ...rows].map(row => "| " + row.join(" | ") + " |").join("\n");
}
const cells = (values: string[]) => "<tr>" + values.map(s => "<td>" + s + "</td>").join("") + "</tr>";
const usd = (n: number | string) => "$" + n;
function sample(route: GuidanceRoute) {
  const pairs = Object.entries(checked[route]) as [string, (number | string)[]][];
  if (route === "openai") return "Prices per 1M tokens. Short is up to 272,000 input tokens.\n### Standard pricing data\n" +
    markdown(["Model", "Short context input", "Short context output", "Short context cached input", "Long context input", "Long context output"],
      pairs.map(([id, [i, o]]) => [id, usd(i), usd(o), "$0.01", usd(Number((Number(i) * 2).toFixed(6))), usd(Number((Number(o) * 1.5).toFixed(6)))])) +
    "\n### Fast pricing data\n" + markdown(["Model", "Short context input", "Short context output"], [["gpt-6.3-astra", "$999", "$888"]]);
  if (route === "anthropic") return "All prices are in USD.\n## Model pricing\n" + markdown(["Model", "Base input tokens", "5m cache writes", "Output tokens"], pairs.flatMap(([id, [i, o, cap]]) => {
    const [, name, v, minor] = id.split("-"), display = "Claude " + name[0].toUpperCase() + name.slice(1) + " " + v + "." + minor;
    const base = [display + (cap ? " (for prompts up to 100,000 tokens)" : ""), usd(i) + " / MTok", "$0.01 / MTok", usd(o) + " / MTok"];
    return cap ? [base, [display + " (for prompts over 100,000 tokens)", "$0.50 / MTok", "$0.25 / MTok", "$2.50 / MTok"]] : [base];
  }));
  if (route === "gemini") return pairs.map(([id, [i, o]]) => "## Any title {#" + id + "}\n*[\u0060" + id + "\u0060](/docs/models/" + id + ")*\nStandard\n<table>" +
    [cells(["Feature", "Free Tier", "Paid Tier, per 1M tokens in USD"]), cells(["Input price", "Free of charge", usd(i)]),
    cells(["Output price (including thinking tokens)", "Free of charge", usd(o)])].join("") + "</table>\nBatch\n<table></table>").join("\n");
  if (route === "grok") return "All prices are in USD\n### Text API Pricing\n" + markdown(["Model", "Input / 1M tokens", "Cached input / 1M tokens", "Output / 1M tokens"], pairs.flatMap(([id, [i, o]]) => [
    [id + " (< 200k prompt tokens)", usd(i), "$0.01", usd(o)], [id + " (≥ 200k prompt tokens)", usd(Number((Number(i) * 2).toFixed(6))), "$0.03", usd(Number((Number(o) * 1.5).toFixed(6)))]
  ]));
  return "per 1M tokens <table>" + [
    ["MODEL", "deepseek-flash<sup>(1)</sup>", "deepseek-v4-pro"],
    ["PRICING", "1M INPUT TOKENS (CACHE HIT)", "OFF-PEAK", "$0.003", "$0.022"], ["PEAK", "$0.006", "$0.044"],
    ["1M INPUT TOKENS<br>(CACHE MISS)", "OFF-PEAK", "$0.15", "$0.66"], ["PEAK", "$0.30", "$1.32"],
    ["1M OUTPUT TOKENS", "OFF-PEAK", "$0.60", "$1.98"], ["PEAK", "$1.20", "$3.96"]
  ].map(cells).join("") + "</table>";
}

for (const route of Object.keys(GUIDANCE_SOURCES) as GuidanceRoute[]) {
  test("official standard, uncached exact IDs and scoped prices: " + route, () => {
    const quotes = parseOfficialGuidancePrices(route, sample(route));
    assert.ok(quotes);
    for (const [id, [i, o, scope, highI, highO]] of Object.entries(checked[route]) as [string, (number | string)[]][]) {
      assert.equal(quotes[id].inputUsdPerMillion, i); assert.equal(quotes[id].outputUsdPerMillion, o);
      assert.equal(quotes[id].maxContextExclusive, scope === "≤272k" ? 272001 : scope === "≤100k" ? 100001 : scope === "<200k" ? 200000 : undefined);
      if (scope === "range") { assert.equal(quotes[id].maxInputUsdPerMillion, highI); assert.equal(quotes[id].maxOutputUsdPerMillion, highO); }
    }
    assert.deepEqual(Object.keys(quotes).sort(), Object.keys(checked[route]).sort());
  });
}
test("reject changes of route/tier, region, time, currencies, unit, scope or duplicate row", () => {
  assert.equal(parseOfficialGuidancePrices("openai", sample("openai").replace("### Standard pricing data", "### Fast pricing data")), undefined);
  assert.equal(parseOfficialGuidancePrices("gemini", sample("gemini").replace("Paid Tier, per 1M tokens in USD", "Free Tier")), undefined);
  assert.equal(parseOfficialGuidancePrices("gemini", sample("gemini").replace("$3", "€3")), undefined);
  assert.equal(parseOfficialGuidancePrices("anthropic", sample("anthropic").replace("over 100,000 tokens", "over 200,000 tokens")), undefined);
  assert.equal(parseOfficialGuidancePrices("grok", sample("grok").replace("grok-4.7 (< 200k", "grok-4.6 (< 200k")), undefined);
  assert.equal(parseOfficialGuidancePrices("deepseek", sample("deepseek").replace("1M OUTPUT TOKENS", "1M CACHED TOKENS")), undefined);
  assert.equal(parseOfficialGuidancePrices("deepseek", sample("deepseek").replace("$3.96", "$0.96")), undefined);
  assert.equal(parseOfficialGuidancePrices("openai", sample("openai").replace("| $8 |", "| $0 |")), undefined);
  assert.equal(parseOfficialGuidancePrices("openai", sample("openai").replace("| $8 |", "| $800 |")), undefined);
});
const res = (body: string, etag?: string) => new Response(body, { headers: { "content-type": "text/markdown; charset=utf-8", ...(etag ? { etag } : {}) } });
test("TTL, no identity/secret in requests, unchanged revalidation, new price applied without a rebuild", async () => {
  let time = start, calls = 0; const store = createGuidancePriceStore({
now: () => time, fetch: async (url, init) => {
      assert.equal(url, GUIDANCE_SOURCES.openai); assert.equal(init?.method, "GET"); assert.equal(init?.credentials, "omit"); assert.equal(init?.redirect, "error");
      assert.equal(init?.referrerPolicy, "no-referrer"); assert.ok(init?.signal);
      const headers = new Headers(init?.headers);
      assert.ok([...headers.keys()].every(k => ["accept", "user-agent", "if-none-match"].includes(k)));
      assert.equal(headers.has("authorization"), false);
      calls++;
      if (calls === 2) { assert.equal(headers.get("if-none-match"), '"v1"'); return new Response(null, { status: 304 }); }
      return res(calls === 1 ? sample("openai") : sample("openai").replace("| $8 |", "| $4 |"), calls === 1 ? '"v1"' : '"v2"');
    }
});
  assert.equal(store.get("openai", "gpt-6.3-astra"), undefined); assert.equal(calls, 0);
  assert.equal(await store.refresh("https://evil.example"), "disabled");
  assert.equal(await store.refresh("__proto__"), "disabled"); assert.equal(calls, 0);
  assert.deepEqual(await Promise.all([store.refresh("openai"), store.refresh("openai")]), ["updated", "updated"]);
  assert.equal(await store.refresh("openai"), "fresh"); assert.equal(calls, 1);
  assert.equal(store.get("openai", "gpt-6.3-astra")?.inputUsdPerMillion, 8);
  assert.equal(store.get("openai", "GPT-6.3-ASTRA"), undefined);
  assert.equal(store.get("grok", "gpt-6.3-astra"), undefined);
  time += PRICE_REFRESH_MS; assert.equal(await store.refresh("openai"), "not-modified");
  assert.equal(store.get("openai", "gpt-6.3-astra")?.expiresAt, time + PRICE_EXPIRY_MS);
  time += PRICE_REFRESH_MS; assert.equal(await store.refresh("openai"), "updated");
  assert.equal(store.get("openai", "gpt-6.3-astra")?.inputUsdPerMillion, 4); assert.equal(calls, 3);
});
test("a failed/changed schema does not renew freshness; stale/oversized/partial/error payloads fail closed", async () => {
  let time = start, step = 0; const review: GuidanceRoute[] = [];
  const store = createGuidancePriceStore({
now: () => time, onReviewRequired: route => review.push(route), fetch: async () => {
      if (++step === 1) return res(sample("anthropic"));
      return step === 2 ? res("not published") : new Response("404", { status: 404 });
    }
});
  assert.equal(await store.refresh("anthropic"), "updated");
  time += PRICE_REFRESH_MS; assert.equal(await store.refresh("anthropic"), "review-required");
  assert.deepEqual(review, ["anthropic"]);
  assert.equal(await store.refresh("anthropic"), "backoff");
  assert.equal(store.get("anthropic", "claude-sonnet-5-6")?.expiresAt, start + PRICE_EXPIRY_MS);
  time = start + PRICE_EXPIRY_MS; assert.equal(store.get("anthropic", "claude-sonnet-5-6"), undefined);
  assert.equal(await store.refresh("anthropic"), "failed");
  for (const response of [new Response(null, { status: 304 }), new Response("html login", { headers: { "content-type": "application/json" } }),
  res("x".repeat(512 * 1024 + 1)), new Response("x", { headers: { "content-type": "text/plain", "content-length": "700000" } })]) {
    assert.equal(await createGuidancePriceStore({ fetch: async () => response }).refresh("anthropic"), "failed");
  }
});
test("last good disk snapshot is route/age/schema validated and cannot change preferences or smuggle fields", async () => {
  let state: GuidancePriceSnapshot | undefined;
  const persist = { read: () => state, write: (_r: GuidanceRoute, next: GuidancePriceSnapshot) => { state = structuredClone(next); } };
  const one = createGuidancePriceStore({ cache: persist, now: () => start, fetch: async () => res(sample("grok"), '"v1"') });
  assert.equal(await one.refresh("grok"), "updated"); assert.ok(state);
  const two = createGuidancePriceStore({ cache: persist, disabled: true, now: () => start + 100 });
  assert.equal(two.get("grok", "grok-4.7")?.outputUsdPerMillion, 6); assert.equal(await two.refresh("grok"), "disabled");
  assert.equal(two.get("grok", "constructor"), undefined);
  for (const bad of [{ ...state, source: GUIDANCE_SOURCES.deepseek }, { ...state, checkedAt: start + 2 }, { ...state, version: 2 }, { ...state, route: "openai" },
  { ...state, quotes: { ...state.quotes, "grok-4.7": { ...state.quotes["grok-4.7"], selectedModel: "surprise" } } }]) {
    const three = createGuidancePriceStore({ disabled: true, now: () => start, cache: { read: () => bad, write: () => { } } });
    assert.equal(three.get("grok", "grok-4.7"), undefined);
  }
});

test("Astra Standard text context boundary applies to the complete request",()=>{
  const quote=parseOfficialGuidancePrices("openai",sample("openai"))?.["gpt-6.3-astra"];
  assert.equal(quote?.maxContextExclusive,272001);
  assert.equal(quote?.inputUsdPerMillion,8);
  assert.equal(quote?.outputUsdPerMillion,40);
  // Match the vendor's two published Standard rates; do not use a marginal-tier formula.
  const cost=(n:number)=>n<=272000 ? (n*8+1000*40)/1e6 : (n*16+1000*60)/1e6;
  assert.equal(cost(272000),2.216);
  assert.equal(cost(272001),4.412016);
});
