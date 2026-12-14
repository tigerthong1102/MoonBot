import type { ModelCatalog } from "../contracts.ts";
import { providerModelsUrl } from "../provider-key-check.ts";
import type { ClaudeConfig } from "./claude.ts";
import { CLAUDE_MODEL_ID } from "../model-manifest/schema.ts";

type Option = ModelCatalog["options"][number];
type Row = { id?: unknown; display_name?: unknown; max_input_tokens?: unknown };

export function shareCatalogRefresh(load: () => Promise<void>) {
  let pending: Promise<void> | undefined;
  return () => pending ??= load().finally(() => { pending = undefined; });
}

export function retainDisabledPin(inventory: Set<string>, previous: ModelCatalog, pin?: string) {
  if (pin && previous.otherModels?.some(row => row.id === pin)) inventory.add(pin);
}

export function withInventory(catalog: ModelCatalog, inventory: Set<string>): ModelCatalog {
  for (const option of catalog.options) inventory.delete(option.id);
  return inventory.size ? { ...catalog, otherModels: [...inventory].map(id => ({ id, label: id })) } : catalog;
}

async function accountModels(provider: "anthropic" | "xai", key: string, known: ModelCatalog): Promise<ModelCatalog> {
  const headers: Record<string, string> = provider === "anthropic"
    ? { "x-api-key": key, "anthropic-version": "2023-06-01" }
    : { authorization: `Bearer ${key}` };
  const signal = AbortSignal.timeout(8_000);
  const url = new URL(providerModelsUrl(provider));
  if (provider === "anthropic") url.searchParams.set("limit", "1000");
  const available = new Map<string, Option>();
  const existing = new Map(known.options.map(option => [option.id, option]));
  const inventory = new Set<string>(), cursors = new Set<string>();
  for (;;) {
    const response = await fetch(url.href, { headers, redirect: "error", signal });
    if (!response.ok) throw new Error("Provider catalog unavailable");
    const page = await response.json() as { data?: Row[]; has_more?: boolean; last_id?: string };
    if (!Array.isArray(page.data)) throw new Error("Invalid provider catalog");
    let valid = false;
    for (const row of page.data) {
      const id = row?.id;
      if (typeof id !== "string" || id.length > 256 || !CLAUDE_MODEL_ID.test(id)) continue;
      valid = true;
      if (inventory.has(id)) continue;
      inventory.add(id);
      if (provider === "xai" && /(?:^|-)(?:imagine|image|video|voice|tts|audio|embed|realtime)(?:-|$)/i.test(id)) continue;
      const previous = existing.get(id);
      const label = typeof row.display_name === "string" && row.display_name.trim() ? row.display_name.trim() : previous?.label ?? id;
      const contextWindow = row.max_input_tokens;
      available.set(id, { ...previous, id, label, ...(typeof contextWindow === "number" && Number.isSafeInteger(contextWindow) && contextWindow > 0 ? { contextWindow } : {}) });
    }
    if (!valid && (page.data.length || page.has_more)) throw new Error("Invalid provider catalog page");
    if (!page.has_more) break;
    const cursor = page.last_id;
    if (typeof cursor !== "string" || !cursor || cursor.length > 256 || cursors.has(cursor) || cursors.size >= 100)
      throw new Error("Invalid catalog continuation");
    cursors.add(cursor);
    url.searchParams.set("after_id", cursor);
  }
  const options = [...available.values()];
  const preferred = available.has(known.default) ? known.default : options[0]?.id ?? "";
  return withInventory({ default: preferred, options }, inventory);
}

export function anthropicAccount(config: ClaudeConfig, env: NodeJS.ProcessEnv) {
  const key = env.ANTHROPIC_API_KEY?.trim();
  if (!config.requireApiKey || !key || config.managed || config.managedModels || config.endpointModels || config.bedrock ||
      env.ANTHROPIC_BASE_URL || env.ANTHROPIC_AUTH_TOKEN || env.CLAUDE_CODE_USE_BEDROCK || env.CLAUDE_CODE_USE_VERTEX ||
      env.CLAUDE_CODE_USE_FOUNDRY) return;
  let last: ModelCatalog | undefined;
  let generation = 0;
  return async (known: ModelCatalog): Promise<ModelCatalog> => {
    const request = ++generation;
    try {
      const next = await accountModels("anthropic", key, known);
      if (request === generation) last = next;
    } catch {}
    if (!last) return known;
    const account = last;
    const listed = new Set(account.options.map(option => option.id));
    const retained = known.options.filter(({id, custom}) =>
      !listed.has(id) && (custom || (id.endsWith("[1m]") && listed.has(id.slice(0, -4)))));
    const preferred = retained.some(option => option.id === known.default && option.id.endsWith("[1m]"))
      ? known.default : account.default;
    return { ...account, default: preferred, options: [...account.options, ...retained] };
  };
}

export function xaiAccount(key: string, known: ModelCatalog) {
  return accountModels("xai", key, known);
}
