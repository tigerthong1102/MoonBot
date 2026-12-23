import { provider } from "./providers.mjs";
import { prioritized } from "./model-priority.mjs";
import { readBody } from "./auth.mjs";

const baseline = provider("openai").featuredModel;
export function selectFeatured(rows) {
  const candidates = [{ id: baseline }];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (typeof row?.id !== "string" || !/^openai\/gpt-[1-9]\d{0,2}(?:\.\d{1,3})?-astra$/.test(row.id)) continue;
    if (row.architecture?.output_modalities && !row.architecture.output_modalities.includes("text")) continue;
    candidates.push({ id: row.id.slice(7) });
  }
  return prioritized("openai", candidates)[0];
}

// Only public aliases affect the preview. Account selection uses the provider's own list.
let last = baseline, until = 0, loading;
export async function featuredModel() {
  if (Date.now() < until) return last;
  loading ??= refresh().finally(() => { loading = undefined; });
  return loading;
}

async function refresh() {
  try {
    const res = await fetch("https://openrouter.ai/api/v1/models", {
      redirect:"manual", signal:AbortSignal.timeout(3000), cf:{cacheEverything:true,cacheTtl:3600}
    });
    const payload = res.ok && await readBody(res,4*1024*1024);
    if (Array.isArray(payload?.data)) {
      last = selectFeatured(payload.data);
      until = Date.now() + 3600000;
      return last;
    }
  } catch { /* The public list is optional. */ }
  until = Date.now() + 300000;
  return last;
}
