import { requireState as check } from "./periods.mjs";
import { Fault } from "../ledger.mjs";
import { InputTooLarge, liveRoute } from "./live-routes.mjs";

export const draftBytes = 64 * 1024;
export const smartAuto = "openrouter/auto";

// A paid default is a preference, never an entitlement. Only advertise the
// router when the account's inventory includes an eligible concrete model.
export function paidDefault(models) {
  return models.includes(smartAuto) ? smartAuto : undefined;
}

export function streamFailure(error) {
  return {error:error instanceof InputTooLarge ? "too_large" : "unavailable"};
}

export function replyInfo(result) {
  return {
    ...(result.model && result.provider ? { model: result.model, provider: result.provider } : {}),
    ...(result.truncated === true ? { truncated: true } : {}),
    ...(result.historyTruncated === true ? { historyTruncated: true } : {}),
  };
}

export function checkHistory(history) {
  check(Array.isArray(history) && Buffer.byteLength(JSON.stringify(history)) <= draftBytes &&
    history.every(t => typeof t?.question === "string" && typeof t.answer === "string"), "invalid_history");
}

export async function readAutoEndpoints(api, ids) {
  return new Map(await Promise.all(ids.map(async id => {
    try {
      return [id, await api("models/" + id + "/endpoints")];
    } catch (error) {
      if (error instanceof Fault && error.message === "router_404") return [id, null];
      throw error;
    }
  })));
}

// One Auto Router dispatch, no model fallback array or local substitution.
// Bound the pool before sending any user text. A provider filter applies to
// every model in the pool, so also exclude unreviewed cross-pairs and variants.
export async function autoRoute(ids, endpoints, catalog, prices, policy, requestFor, remaining) {
  const routes = [];
  for (const id of ids) {
    const item = catalog.get(id), previous = prices.get(id), endpoint = endpoints.get(id);
    if (!item || !endpoint || item.pin !== previous?.pin ||
      ["input", "output", "prompt", "completion"].some(k => item[k] > previous[k]) ||
      item.input > 10 || item.output > 40) continue;
    try {
      const route = await liveRoute(async () => endpoint, item, policy);
      if (endpoint.data.endpoints.filter(e => e.status === 0 && e.tag === route.tag).length !== 1) continue;
      if (!Array.isArray(endpoint.data.otherTags)) continue;
      const other = [...endpoint.data.otherTags,
        ...endpoint.data.endpoints.filter(e => e.status === 0 && e.tag !== route.tag).map(e => e.tag)];
      if (!other.every(tag => typeof tag === "string" && /^[\w.-]+(?:\/[\w.-]+)*$/.test(tag))) continue;
      if (other.includes(route.tag) || routes.some(r => other.includes(r.tag) || r.other.includes(route.tag))) continue;
      routes.push({ ...route, other });
    } catch (error) {
      if (!(error instanceof Fault) || error.message !== "model_unavailable") throw error;
    }
  }
  check(routes.length, "model_unavailable");
  // For small remaining balances narrow the pool before submission. Prefer
  // retaining low-cost models over silently retrying an expensive request.
  routes.sort((a,b) => a.input + a.output - b.input - b.output);
  while (routes.length) {
    const max = field => Math.max(...routes.map(r => r[field]));
    const only = [...new Set(routes.map(r => r.tag))];
    const ignore = [...new Set(routes.flatMap(r => r.other).filter(tag => only.some(t => tag.startsWith(t + "/"))))];
    const maxOutput = Math.min(2048, ...routes.map(r => r.maxCompletion));
    const selected = {
      candidates: routes, only, ignore, maxOutput,
      maxInput: Math.min(15000, ...routes.map(r => Math.min(r.context - maxOutput, r.maxPrompt))),
      prompt: max("prompt"), completion: max("completion"), input: max("input"), output: max("output"),
    };
    const { input } = requestFor(selected);
    if (input <= selected.maxInput && Math.ceil(input * selected.input + maxOutput * selected.output) <= remaining)
      return selected;
    routes.pop();
  }
  throw new Fault(409, "allowance_exhausted");
}

// The gateway prices the byte upper bound plus framing, including the provider
// constraints and the system prompt. Keep the newest contiguous complete pairs.
// The 15k ceiling is where live-routes stops validating longer-context prices.
export function fitHistory(body, pairs, candidate, remaining, mediaTokens=0) {
  const ceiling = Math.min(15000, candidate.maxInput ?? 15000,
    (candidate.context ?? Infinity) - body.max_tokens, candidate.maxPrompt ?? Infinity);
  const input = Buffer.byteLength(JSON.stringify(body)) + 32 * body.messages.length + 256 + mediaTokens;
  let budget = ceiling - input;
  if (candidate.input > 0)
    budget = Math.min(budget, Math.floor((remaining - body.max_tokens * candidate.output) / candidate.input) - input);
  let start = pairs.length;
  while (start > 0) {
    const [question, answer] = pairs[start - 1];
    const bytes = Buffer.byteLength(JSON.stringify(question)) + Buffer.byteLength(JSON.stringify(answer)) + 2 + 64;
    if (bytes > budget) break;
    budget -= bytes;
    start--;
  }
  body.messages.splice(1, 0, ...pairs.slice(start).flat());
}

// Never treat a router slug or an unconfirmed provider as a model identity.
// Some final usage packets omit an already established identity.
export function autoProof(candidates) {
  let selected, usageSeen = false;
  return event => {
    if (!selected) {
      const matching=candidates.filter(r=>[r.id,r.pin].includes(event.model) && r.provider===event.provider);
      const first=matching[0];
      check(first && matching.every(r=>r.id===first.id && r.pin===first.pin), "pending_reconciliation");
      selected={...first,matching};
    }
    const route=selected;
    check(route && (!selected || event.model === undefined || [route.id, route.pin].includes(event.model)) &&
      (!selected || event.provider === undefined || event.provider === route.provider) &&
      (event.usage?.is_byok === undefined || event.usage.is_byok === false) &&
      !usageSeen, "pending_reconciliation");
    if (event.usage != null) usageSeen = true;
    selected = route;
    return route;
  };
}

export function autoUsage(usage, route, reported, input, maxOutput) {
  const prompt = usage?.prompt_tokens, completion = usage?.completion_tokens;
  check(Number.isSafeInteger(prompt) && prompt > 0 && prompt <= input &&
    Number.isSafeInteger(completion) && completion >= 0 && completion <= maxOutput &&
    (usage.total_tokens == null || usage.total_tokens === prompt + completion) &&
    Number.isSafeInteger(reported) && reported >= 0 &&
    (route.matching ?? [route]).some(r=>reported <= Math.ceil(prompt*r.input + completion*r.output)), "pending_reconciliation");
  return { prompt, completion };
}
