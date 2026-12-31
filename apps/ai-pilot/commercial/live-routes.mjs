import { kenCapabilities } from "./ken-routing.mjs";
import { Fault } from "../ledger.mjs";

// Local route selection only. A provider failure with the same text is never
// sufficient evidence that dispatch did not happen.
export class InputTooLarge extends Fault {
  constructor(status) { super(status, "invalid_work"); }
}

// Only ordinary text routes can be metered by this gateway. Don't substitute a
// router alias, a batch endpoint or an image model for the user's selection.
export function routeId(value) {
  return (
    typeof value === "string" &&
    value.length <= 256 &&
    /^~?[\w-][\w.-]*\/[\w-][\w.+~-]*(?::[\w-]+)?$/.test(value)
  );
}

function check(ok) {
  if (!ok) throw new Fault(409, "model_unavailable");
}

export function policyFor(data, id, environment) {
  const list = (items, valid) =>
    Array.isArray(items) && items.every(valid) && items.length === new Set(items).size;
  const { allowed_models: versions, allowed_providers: providers } = data?.config ?? {};
  if (
    data?.id !== id ||
    data.policy_type !== "model_availability" ||
    !list(versions, routeId) ||
    // OpenRouter treats an empty list as unrestricted. A live workspace must
    // explicitly select both the reviewed model versions and their providers.
    (environment === "live" && (!versions.length || !providers?.length)) ||
    !list(providers, (tag) => typeof tag === "string" && /^[\w.-]+(?:\/[\w.-]+)?$/.test(tag))
  )
    throw new Fault(409, "policy_review");
  return {
    version: (pin) => !versions.length || versions.includes(pin),
    provider: (tag) => !providers.length || providers.includes(tag) || providers.includes(tag.split("/")[0]),
  };
}

function rate(value) {
  check(
    (typeof value === "number" || typeof value === "string") &&
      /^\d+(?:\.\d+)?(?:e-\d+)?$/.test(String(value)),
  );
  const [decimal, exponent = "0"] = String(value).split("e");
  const result = Number(decimal + "e" + (Number(exponent) + 6));
  check(
    Number.isFinite(result) &&
      result >= 0 &&
      result <= 1e6 &&
      (result > 0 || /^0(?:\.0+)?$/.test(String(value))),
  );
  return result;
}

// Keep price ceilings distinct from the reserve. Cache writes can cost more
// than ordinary prompt tokens. This path never submits media or web plugins.
function rates(pricing) {
  const prompt = rate(pricing?.prompt),
    completion = rate(pricing?.completion);
  check(rate(pricing.request ?? 0) === 0);
  const result = { prompt, completion, input: prompt, output: completion };
  for (const tier of [pricing, ...(pricing.overrides ?? [])]) {
    if (Number.isSafeInteger(tier.min_prompt_tokens) && tier.min_prompt_tokens > 15000) continue;
    check(rate(tier.request ?? 0) === 0);
    result.prompt = Math.max(result.prompt, rate(tier.prompt ?? pricing.prompt));
    result.completion = Math.max(result.completion, rate(tier.completion ?? pricing.completion));
    result.input = Math.max(
      result.input,
      result.prompt,
      ...["input_cache_read", "input_cache_write", "input_cache_write_1h"].map((k) => rate(tier[k] ?? 0)),
    );
    result.output = Math.max(
      result.output,
      result.completion + rate(tier.internal_reasoning ?? pricing.internal_reasoning ?? 0),
    );
  }
  return result;
}

export function liveCatalog(rows, policy) {
  check(Array.isArray(rows));
  const visible = new Map(),
    seen = new Set();
  for (const row of rows) {
    const id = row?.id;
    if (!routeId(id)) continue;
    if (seen.has(id)) {
      visible.delete(id);
      continue;
    }
    seen.add(id);
    const pin = row.canonical_slug;
    if (
      !routeId(pin) ||
      !policy.version(pin) ||
      id.endsWith(":batch") ||
      id.startsWith("openrouter/") ||
      !row.architecture?.input_modalities?.includes("text") ||
      !row.architecture?.output_modalities?.includes("text") ||
      !row.supported_parameters?.includes("max_tokens") ||
      !Number.isSafeInteger(row.context_length) ||
      row.context_length < 1536
    )
      continue;
    try {
      visible.set(id, { id, pin, context: row.context_length, capabilities: kenCapabilities(row), ...rates(row.pricing) });
    } catch {
      continue;
    }
  }
  return visible;
}

export async function liveRoute(api, item, policy, requestFor) {
  check(item && routeId(item.id));
  const { data } = await api("models/" + item.id + "/endpoints");
  check(data?.id === item.id && Array.isArray(data.endpoints));
  const routes = [];
  for (const e of data.endpoints) {
    if (
      e.model_id !== item.id ||
      e.status !== 0 ||
      typeof e.tag !== "string" ||
      !/^[\w.-]+(?:\/[\w.-]+)?$/.test(e.tag) ||
      !policy.provider(e.tag) ||
      typeof e.provider_name !== "string" ||
      !e.provider_name ||
      !(e.context_length >= 1536) ||
      !e.supported_parameters?.includes("max_tokens")
    )
      continue;
    try {
      const price = rates(e.pricing);
      if (
        price.prompt > item.prompt ||
        price.completion > item.completion ||
        price.input > item.input ||
        price.output > item.output
      )
        continue;
      routes.push({
        ...item,
        tag: e.tag,
        provider: e.provider_name,
        context: Math.min(item.context, e.context_length),
        maxPrompt: e.max_prompt_tokens ?? 15000,
        maxCompletion: e.max_completion_tokens ?? 768,
        handoffEffort: e.supported_parameters.includes("reasoning") ? item.capabilities?.handoffEffort : undefined,
      });
    } catch {
      continue;
    }
  }
  check(routes.length);
  const fitting = [];
  let exceedsInput = false;
  for (const route of routes) {
    const request = requestFor?.(route);
    const output = request?.body.max_tokens ?? 768;
    const maxInput = Math.min(15000, route.context - output, route.maxPrompt);
    if (output <= route.maxCompletion && (request?.input ?? 768) <= maxInput)
      fitting.push({ ...route, maxInput });
    else if (output <= route.maxCompletion && request?.input > maxInput) exceedsInput = true;
  }
  if (!fitting.length && exceedsInput) throw new InputTooLarge(409);
  if (!fitting.length) throw new Fault(409, requestFor ? "invalid_work" : "model_unavailable");
  return fitting.find((r) => r.tag === item.id.split("/")[0]) ?? fitting[0];
}
