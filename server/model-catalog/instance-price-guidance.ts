import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../atomic.ts";
import { createGuidancePriceStore, PRICE_EXPIRY_MS, type GuidancePriceSnapshot, type GuidanceRoute } from "../../shared/model-guidance-refresh.ts";
import {approvedTrackerFlatRate,createTrackerPriceStore,trackerBrowserRoute,TRACKER_PRODUCTION_KEY} from "../../shared/startupbot-tracker-prices.ts";
import checked from "../../shared/model-guidance/prices.json" with {type: "json"};
import review from "../../shared/model-guidance/review.json" with {type: "json"};
import type { TokenRates } from "../../shared/openrouter-catalog-price.ts";
import { ModelCatalogStore, type ModelCatalog } from "./catalog.ts";

const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const source: Record<string, GuidanceRoute> = {
  "https://api.openai.com": "openai", "https://api.anthropic.com": "anthropic",
  "https://generativelanguage.googleapis.com": "gemini", "https://api.grok.com": "grok",
  "https://api.x.ai": "grok", "https://api.deepseek.com": "deepseek",
};
const native: Record<string, GuidanceRoute> = { codex: "openai", claudeAgent: "anthropic", antigravityAgent: "gemini", grokAgent: "grok", deepseekAgent: "deepseek" };
function routeFor(instance: Record<string, unknown>): GuidanceRoute | undefined {
  const s = instance.snapshot;
  if (instance.access !== "api" || !record(s) || s.state !== "available" || s.authenticated === false ||
    s.unverified === true || instance.modelsUnconfirmed === true || s.billing === "subscription" || s.chatgptPlan || s.freeFallback || instance.policy || instance.managed ||
    instance.trialCredit || instance.claudeBedrock || instance.managedModels || instance.placeholderKey || instance.customHeaders) return;
  if (instance.url !== undefined) {
    if (typeof instance.url !== "string") return;
    try {
      const url = new URL(instance.url);
      return !url.search && !url.hash && !url.username && !url.password && /^\/(?:v1(?:beta)?\/?)?$/.test(url.pathname)
        && Object.hasOwn(source, url.origin) ? source[url.origin] : undefined;
    } catch { return; }
  }
  const route = typeof instance.driverKind === "string" && Object.hasOwn(native, instance.driverKind) ? native[instance.driverKind] : undefined;
  // Only a canonical, provider-owned preset without an endpoint override can imply a route.
  return route && instance.instanceId === route && !instance.codexEndpoint && !instance.claudeEndpoint ? route : undefined;
}
const catalogProviders: Record<string, string> = { anthropic: "anthropic", gemini: "google" };
function canUseCommunity(route: GuidanceRoute) { return Object.hasOwn(catalogProviders, route); }
/** The trimmed community catalog loses tier scope, so only a current, independently approved FLAT rate can be corroborated. */
export function communityDisplayRate(catalog: ModelCatalog, route: GuidanceRoute, id: string, now: number): TokenRates | undefined {
  if (!canUseCommunity(route) || catalog.origin !== "cache" || !Object.hasOwn(checked[route], id)) return;
  const fetched = Date.parse(catalog.updatedAt), accepted = Date.parse(review.verifiedAt), until = Date.parse(review.validUntil);
  const expiry = Math.min(fetched + PRICE_EXPIRY_MS, until);
  if (!Number.isFinite(expiry) || fetched > now || now < accepted || now >= expiry) return;
  const p = catalog.providers[catalogProviders[route]];
  if (!p || p.id !== catalogProviders[route] || !Object.hasOwn(p.models, id)) return;
  const m = p.models[id], c = m.cost, original = (checked[route] as Record<string, (number | string)[]>)[id];
  if (m.id !== id || original.length !== 2 || c?.input !== original[0] || c.output !== original[1] ||
    typeof c.input !== "number" || typeof c.output !== "number" || c.input <= 0 || c.output <= 0) return;
  return { inputUsdPerMillion: c.input, outputUsdPerMillion: c.output, estimated: true, expiresAt: expiry };
}
export function instanceGuidancePrices(options: { dataDir: string; env?: NodeJS.ProcessEnv; fetch?: typeof fetch; now?: () => number }) {
  const env = options.env ?? process.env, now = options.now ?? Date.now;
  const offline = env.OMB_DISABLE_MODEL_CATALOG_FETCH === "1" || env.OMB_DISABLE_MODEL_MANIFEST_FETCH === "1" ||
    env.OMB_DISABLE_GUIDANCE_PRICE_FETCH === "1" || (!!env.NODE_TEST_CONTEXT && !options.fetch) || (!!env.VITEST && !options.fetch);
  const path = (route: GuidanceRoute) => join(options.dataDir, "providers", "picker-prices-v1", route + ".json");
  const feed = createGuidancePriceStore({
...options, disabled: offline,
    onReviewRequired: route => console.warn("[picker-prices] official price table needs review: " + route), cache: {
      read(route) { const file = path(route); if (!existsSync(file) || statSync(file).size > 32768) return; return JSON.parse(readFileSync(file, "utf8")); },
      write(route, state: GuidancePriceSnapshot) { const file = path(route); mkdirSync(dirname(file), { recursive: true }); writeFileAtomic(file, JSON.stringify(state)); },
    }
});
  const tracker = createTrackerPriceStore({publicKey:TRACKER_PRODUCTION_KEY,fetch:options.fetch,now,disabled:offline});
  const community = new ModelCatalogStore({ ...options, fetchDisabled: offline, readSnapshot: () => undefined, openCodeCachePath: null });
  let cachedCommunity: ModelCatalog | undefined, communityAttempt: number | undefined;
  function pump(route: GuidanceRoute) {
    if (offline) return;
    void feed.refresh(route).then(async status => {
      const t = now();
      if (status !== "failed" || !canUseCommunity(route) || t < Date.parse(review.verifiedAt) || t >= Date.parse(review.validUntil) ||
        (communityAttempt !== undefined && t - communityAttempt < 24 * 3600000)) return;
      communityAttempt = t;
      await community.refresh();
      cachedCommunity = community.get();
    }).catch(() => { });
  }
  return (instances: unknown): unknown => {
    if (!Array.isArray(instances)) return instances;
    return instances.map((instance: unknown) => {
      if (!record(instance) || !record(instance.models) || !Array.isArray(instance.models.options)) return instance;
      // A cached provider option may already contain rates. Do not transmit those as applicable
      // while the provider check or its account-specific model list is unconfirmed.
      if ((record(instance.snapshot) && instance.snapshot.unverified === true) || instance.modelsUnconfirmed === true) {
        let changed = false;
        const options = instance.models.options.map((option: unknown) => {
          if (!record(option) || (!Object.hasOwn(option, "tokenRates") && !Object.hasOwn(option, "priceApplicable"))) return option;
          const { tokenRates: _rates, priceApplicable: _applicable, ...safe } = option;
          changed = true;
          return safe;
        });
        return changed ? { ...instance, models: { ...instance.models, options } } : instance;
      }
      const route = routeFor(instance);
      if (!route) return instance;
      const usable = instance.models.options.filter(o => record(o) && typeof o.id === "string" && Object.hasOwn(checked[route], o.id) && !o.orgBlocked && !o.needsCliUpdate && !o.unavailableInChat && !o.local);
      if (!usable.length) return instance;
      const allowed = new Set(usable);
      pump(route);
      const trackerRoute=trackerBrowserRoute(route);
      if(!offline) void tracker.refresh().catch(()=>{});
      let changed = false;
      const options = instance.models.options.map((o: unknown) => {
        if (!record(o) || !allowed.has(o) || typeof o.id !== "string") return o;
        const prior = o.tokenRates;
        if (record(prior) && typeof prior.expiresAt === "number" && prior.expiresAt > now() &&
          typeof prior.inputUsdPerMillion === "number" && typeof prior.outputUsdPerMillion === "number" &&
          Number.isFinite(prior.inputUsdPerMillion) && Number.isFinite(prior.outputUsdPerMillion) && prior.inputUsdPerMillion >= 0 && prior.outputUsdPerMillion >= 0) return o;
        const rate = feed.get(route, o.id) ?? (trackerRoute && tracker.get(trackerRoute,o.id,approvedTrackerFlatRate(trackerRoute,o.id,now()))) ?? (cachedCommunity && communityDisplayRate(cachedCommunity, route, o.id, now()));
        if (!rate) return o;
        changed = true;
        return { ...o, tokenRates: rate, priceApplicable: true };
      });
      return changed ? { ...instance, models: { ...instance.models, options } } : instance;
    });
  };
}
