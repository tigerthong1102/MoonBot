import { test } from "vitest";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { communityDisplayRate, instanceGuidancePrices } from "./instance-price-guidance.ts";
import type { ModelCatalog } from "./catalog.ts";
import { GUIDANCE_SOURCES, PRICE_REFRESH_MS, PRICE_EXPIRY_MS } from "../../shared/model-guidance-refresh.ts";
import checked from "../../shared/model-guidance/prices.json" with {type: "json"};
import review from "../../shared/model-guidance/review.json" with {type: "json"};

const start = Date.parse(review.verifiedAt) + 5000;
const models = {
default: "gpt-6.3-astra", options: [
    { id: "gpt-6.3-astra", label: "Astra" }, { id: "gpt-6.2-sol", orgBlocked: true },
    { id: "gpt-6.1-terra", needsCliUpdate: "9" }, { id: "gpt-6-luna", unavailableInChat: true },
    { id: "custom-project-private-id" }, { id: "gpt-6.2-astra", tokenRates: { inputUsdPerMillion: 9, outputUsdPerMillion: 44, expiresAt: start + PRICE_EXPIRY_MS } },
  ]
};
const direct = { instanceId: "openai", driverKind: "codex", access: "api", snapshot: { state: "available", authenticated: true, billing: "metered" }, models };
const openaiDoc = "Prices per 1M tokens. Short is up to 272,000 input tokens.\n### Standard pricing data\n" +
  "| Model | Short context input | Short context output | Long context input | Long context output |\n| --- | --- | --- | --- | --- |\n" +
  Object.entries(checked.openai).map(([id, [i, o]]) => "| " + [id, "$" + i, "$" + o, "$20", "$100"].join(" | ") + " |").join("\n");
test("read-only picker attaches available standard-price metadata on next open and no external account details or prompts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "startupbot-picker-price-test-")); let time = start, calls = 0;
  try {
    const decorate = instanceGuidancePrices({
dataDir: dir, env: {}, now: () => time, fetch: async (url, init) => {
        calls++; assert.equal(url, GUIDANCE_SOURCES.openai); assert.equal(init?.body, undefined);
        assert.equal(new Headers(init?.headers).get("authorization"), null);
        return new Response(openaiDoc, { headers: { "content-type": "text/markdown", etag: '"test"' } });
      }
});
    const first = decorate([direct]) as typeof direct[]; assert.deepEqual(first, [direct]);
    let ready = false;
    for (let i = 0; i < 15; i++) {
      await new Promise(resolve => setTimeout(resolve, 5));
      const refreshed = decorate([direct]) as { models: { default: string; options: Record<string, unknown>[] } }[];
      if (!refreshed[0].models.options[0].tokenRates) continue;
      ready = true;
      assert.deepEqual(refreshed[0].models.options[0].tokenRates, { inputUsdPerMillion: 8, outputUsdPerMillion: 40, maxContextExclusive: 272001, expiresAt: start + PRICE_EXPIRY_MS });
      assert.deepEqual(refreshed[0].models.options.slice(1), models.options.slice(1));
      assert.equal(refreshed[0].models.default, direct.models.default); break;
    }
    assert.ok(ready); assert.equal(calls, 1); assert.equal("tokenRates" in models.options[0], false);
    const offline = instanceGuidancePrices({ dataDir: dir, env: { OMB_DISABLE_GUIDANCE_PRICE_FETCH: "1" }, now: () => time, fetch: async () => { throw new Error("no network"); } });
    const second = offline([direct]) as { models: { options: Record<string, unknown>[] } }[]; assert.ok(second[0].models.options[0].tokenRates);
    time += PRICE_EXPIRY_MS; const expired = offline([direct]) as typeof direct[]; assert.deepEqual(expired, [direct]);
  } finally { rmSync(dir, { force: true, recursive: true }); }
});
test("no lookups for managed, custom, subscription, non-default, signed-out, local, restricted or proxy routes", async () => {
  let calls = 0; const decorate = instanceGuidancePrices({ dataDir: tmpdir(), env: {}, fetch: async () => { calls++; return new Response(); } });
  const routes = [{ ...direct, access: "subscription" }, { ...direct, access: "custom", url: "https://api.openai.com/v1" }, { ...direct, url: "https://api.openai.com/v1/special-rate" },
  { ...direct, url: "https://api.openai.com.evil.invalid/" }, { ...direct, url: "https://api.openai.com/nonstandard" }, { ...direct, url: "https://token@api.openai.com/v1" },
  { ...direct, customHeaders: {} }, { ...direct, managed: {} }, { ...direct, policy: { organization: "x" } }, { ...direct, trialCredit: {} },
  { ...direct, snapshot: { state: "available", authenticated: false } }, { ...direct, snapshot: { state: "available", billing: "subscription" } },
  { ...direct, instanceId: "codex-account-2" }, { ...direct, driverKind: "ollama" }, { ...direct, models: { default: "no", options: [] } }];
  assert.deepEqual(decorate(routes), routes); await Promise.resolve(); assert.equal(calls, 0);
});
test("unverified availability and unconfirmed catalogs never attach or retain picker rates", async () => {
  let calls = 0;
  const decorate = instanceGuidancePrices({ dataDir: tmpdir(), env: {}, fetch: async () => { calls++; return new Response(openaiDoc); } });
  const quoted = { ...direct, models: { default: models.default, options: [{ id: models.default, priceApplicable: true, tokenRates: { inputUsdPerMillion: 1, outputUsdPerMillion: 2, expiresAt: start + PRICE_EXPIRY_MS } }] } };
  for (const instance of [{ ...quoted, snapshot: { ...quoted.snapshot, unverified: true } }, { ...quoted, modelsUnconfirmed: true }]) {
    const [result] = decorate([instance]) as typeof quoted[];
    assert.deepEqual(result.models.options, [{ id: models.default }]);
    assert.deepEqual(instance.models.options, quoted.models.options);
  }
  await Promise.resolve(); assert.equal(calls, 0);
});
test("already cached models.dev can only corroborate an exact, independently checked flat direct rate; never prolong official review or guess missing/zero", () => {
  const point = { id: "claude-sonnet-5-6", cost: { input: 2, output: 10 } };
  const data = (models: Record<string, unknown>, id = "anthropic", date = start) => ({
origin: "cache", updatedAt: new Date(date).toISOString(),
    providers: { anthropic: { id, models } }
} as unknown as ModelCatalog);
  const accepted = communityDisplayRate(data({ [point.id]: point }), "anthropic", point.id, start);
  assert.ok(accepted?.estimated); assert.equal(accepted.expiresAt, Date.parse(review.validUntil));
  for (const p of [{ ...point, id: "Claude-Sonnet-5-6" }, { ...point, cost: { input: .2, output: 1 } }, { ...point, cost: { input: 0, output: 0 } }, { ...point, cost: {} }]) {
    assert.equal(communityDisplayRate(data({ [point.id]: p }), "anthropic", point.id, start), undefined);
  }
  assert.equal(communityDisplayRate(data({ [point.id]: point }, "bedrock"), "anthropic", point.id, start), undefined);
  assert.equal(communityDisplayRate(data({ [point.id]: point }), "openai", point.id, start), undefined);
  assert.equal(communityDisplayRate(data({ [point.id]: point }), "anthropic", point.id, start + PRICE_EXPIRY_MS), undefined);
  assert.equal(communityDisplayRate(data({ [point.id]: point }, "anthropic", start + PRICE_REFRESH_MS), "anthropic", point.id, start), undefined);
  assert.equal(communityDisplayRate(data({ "claude-haiku-5-5": { id: "claude-haiku-5-5", cost: { input: .1, output: .5 } } }), "anthropic", "claude-haiku-5-5", start), undefined);
});
