import verified from "./model-guidance/prices.json" with { type: "json" };
import type { TokenRates } from "./openrouter-catalog-price.ts";

/** Public, standard, uncached text API list prices only. No key, account, prompt or per-user model ID is sent. */
export const GUIDANCE_SOURCES = {
  openai: "https://developers.openai.com/api/docs/pricing.md",
  anthropic: "https://platform.claude.com/docs/en/about-claude/pricing.md",
  gemini: "https://aistudio.google.com/docs/pricing.md",
  grok: "https://docs.grok.com/developers/pricing.md",
  deepseek: "https://api-docs.deepseek.com/quick_start/pricing/",
} as const;
export type GuidanceRoute = keyof typeof GUIDANCE_SOURCES;
export const isGuidanceRoute = (route: unknown): route is GuidanceRoute =>
  typeof route === "string" && Object.hasOwn(GUIDANCE_SOURCES, route);
export const PRICE_REFRESH_MS = 24 * 60 * 60 * 1000;
export const PRICE_EXPIRY_MS = 7 * PRICE_REFRESH_MS;
const RETRY_MS = 15 * 60 * 1000;
const MAX_BYTES = 512 * 1024;

type Quotes = Record<string, TokenRates>;
/** Local, versioned display cache. It must never be used for billing or provider/model selection. */
export interface GuidancePriceSnapshot {
  version: 1; route: GuidanceRoute; source: string; checkedAt: number; quotes: Quotes; etag?: string; modified?: string;
}
interface Cache {
  read(route: GuidanceRoute): unknown;
  write(route: GuidanceRoute, snapshot: GuidancePriceSnapshot): void;
}
type RefreshStatus = "fresh" | "backoff" | "updated" | "not-modified" | "review-required" | "failed" | "disabled";
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const money = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 10000;
const keys = (route: GuidanceRoute) => Object.keys(verified[route]);
const baseline = (route: GuidanceRoute, id: string): readonly (number | string)[] | undefined =>
  Object.hasOwn(verified[route], id) ? (verified[route] as Record<string, (number | string)[]>)[id] : undefined;
const quoted = (s: string | undefined) => {
  const m = s?.trim().match(/^\$(0|[1-9]\d*)(\.\d{1,9})?(?:\s*\/\s*MTok)?$/);
  return m && money(Number(m[1] + (m[2] ?? ""))) ? Number(m[1] + (m[2] ?? "")) : undefined;
};
const quote = (input?: string, output?: string): TokenRates | undefined => {
  const a = quoted(input), b = quoted(output);
  return a === undefined || b === undefined ? undefined : { inputUsdPerMillion: a, outputUsdPerMillion: b };
};
const unique = <T>(values: T[]) => values.length === 1 ? values[0] : undefined;
const cells = (line: string) => line.trim().slice(1, -1).split("|").map(value => value.trim());
function section(doc: string, start: string) {
  const lines = doc.split(/\r?\n/);
  const index = unique(lines.flatMap((line, i) => line.trim() === start ? [i] : []));
  if (index === undefined) return "";
  const level = start.match(/^#+/)?.[0].length ?? 0;
  const remaining = lines.slice(index + 1);
  const end = remaining.findIndex(line => { const h = line.match(/^(#+) /); return h && h[1].length <= level; });
  return (end < 0 ? remaining : remaining.slice(0, end)).join("\n");
}
function mdTable(doc: string, columns: string[]) {
  const lines = doc.split(/\r?\n/);
  const match = unique(lines.flatMap((line, i) => {
    if (!line.trim().startsWith("|")) return [];
    const header = cells(line);
    return columns.every(name => header.filter(x => x === name).length === 1) ? [{ i, header }] : [];
  }));
  if (!match || !/^\s*\|[\s:|-]+\|\s*$/.test(lines[match.i + 1] ?? "")) return [];
  const rows: Record<string, string>[] = [];
  for (const line of lines.slice(match.i + 2)) {
    if (!line.trim().startsWith("|") || !line.trim().endsWith("|")) break;
    const values = cells(line);
    if (values.length !== match.header.length) break;
    rows.push(Object.fromEntries(match.header.map((c, j) => [c, values[j]])));
  }
  return rows;
}
const htmlText = (value: string) => value.replace(/<sup\b[^>]*>[\s\S]*?<\/sup>/gi, "")
  .replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi, " ").replace(/\s+/g, " ").trim();
const htmlRows = (table: string) => [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)]
  .map(row => [...row[1].matchAll(/<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map(cell => htmlText(cell[2])));
const htmlTables = (doc: string) => [...doc.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)].map(x => htmlRows(x[0]));

function openai(doc: string, ids: string[], result: Quotes) {
  if (!/\bup to 272,000 input tokens\b/i.test(doc) || !/Prices per 1M tokens\./i.test(doc)) return;
  const table = mdTable(section(doc, "### Standard pricing data"), ["Model", "Short context input", "Short context output", "Long context input", "Long context output"]);
  for (const id of ids) {
    const row = unique(table.filter(r => r.Model === id));
    const rate = row && quote(row["Short context input"], row["Short context output"]);
    if (rate && quote(row["Long context input"], row["Long context output"])) result[id] = { ...rate, maxContextExclusive: 272001 };
  }
}
function anthropic(doc: string, ids: string[], result: Quotes) {
  if (!/All prices are in USD/i.test(doc)) return;
  const rows = mdTable(section(doc, "## Model pricing"), ["Model", "Base input tokens", "Output tokens"]);
  for (const id of ids) {
    const m = /^claude-([a-z]+)-(\d+)-(\d+)$/.exec(id);
    if (!m) continue;
    const name = "Claude " + m[1][0].toUpperCase() + m[1].slice(1) + " " + m[2] + "." + m[3];
    const limited = id === "claude-haiku-5-5";
    const row = unique(rows.filter(r => r.Model === name + (limited ? " (for prompts up to 100,000 tokens)" : "")));
    const rate = row && quote(row["Base input tokens"], row["Output tokens"]);
    const long = limited ? unique(rows.filter(r => r.Model === name + " (for prompts over 100,000 tokens)")) : undefined;
    if (rate && (!limited || (long && quote(long["Base input tokens"], long["Output tokens"])))) result[id] = limited ? { ...rate, maxContextExclusive: 100001 } : rate;
  }
}
function gemini(doc: string, ids: string[], result: Quotes) {
  for (const id of ids) {
    const h = unique(doc.split(/\r?\n/).filter(line => line.startsWith("## ") && line.endsWith("{#" + id + "}")));
    if (!h) continue;
    const block = section(doc, h);
    if (!block.includes("[\u0060" + id + "\u0060](/docs/models/" + id + ")")) continue;
    const match = unique([...block.matchAll(/^Standard[ \t]*\r?\n\s*(<table\b[^>]*>[\s\S]*?<\/table>)/gm)]);
    if (!match) continue;
    const rows = htmlRows(match[1]), header = rows.shift() ?? [];
    const paid = header.indexOf("Paid Tier, per 1M tokens in USD");
    if (header[0] !== "Feature" || paid < 1 || header.lastIndexOf(header[paid]) !== paid || rows.some(r => r.length !== header.length)) continue;
    const r = quote(unique(rows.filter(r => r[0] === "Input price"))?.[paid],
      unique(rows.filter(r => r[0] === "Output price (including thinking tokens)"))?.[paid]);
    if (r) result[id] = r;
  }
}
function grok(doc: string, ids: string[], result: Quotes) {
  if (!/All prices are in USD/i.test(doc)) return;
  const rows = mdTable(section(doc, "### Text API Pricing"), ["Model", "Input / 1M tokens", "Output / 1M tokens", "Cached input / 1M tokens"]);
  for (const id of ids) {
    const row = unique(rows.filter(r => r.Model === id + " (< 200k prompt tokens)"));
    const long = unique(rows.filter(r => r.Model === id + " (≥ 200k prompt tokens)"));
    const rate = row && quote(row["Input / 1M tokens"], row["Output / 1M tokens"]);
    if (rate && long && quote(long["Input / 1M tokens"], long["Output / 1M tokens"])) result[id] = { ...rate, maxContextExclusive: 200000 };
  }
}
function deepseek(doc: string, ids: string[], result: Quotes) {
  const rows = unique(htmlTables(doc).filter(t => t.some(r => r[0] === "MODEL" && ids.every(id => r.includes(id)))));
  if (!rows || !/per 1M tokens/i.test(doc)) return;
  const header = unique(rows.filter(r => r[0] === "MODEL"));
  if (!header || new Set(header).size !== header.length) return;
  const pair = (label: string) => {
    const i = unique(rows.flatMap((r, index) => r[0] === label && r[1] === "OFF-PEAK" ? [index] : []));
    if (i === undefined) return;
    const low = rows[i], high = rows[i + 1];
    return high?.[0] === "PEAK" && low.length === header.length + 1 && high.length === header.length ? [low.slice(2), high.slice(1)] : undefined;
  };
  const input = pair("1M INPUT TOKENS (CACHE MISS)"), output = pair("1M OUTPUT TOKENS");
  if (!input || !output) return;
  for (const id of ids) {
    const i = header.indexOf(id) - 1;
    const low = quote(input[0][i], output[0][i]), high = quote(input[1][i], output[1][i]);
    if (low && high) result[id] = { ...low, maxInputUsdPerMillion: high.inputUsdPerMillion, maxOutputUsdPerMillion: high.outputUsdPerMillion };
  }
}
const parsers = { openai, anthropic, gemini, grok, deepseek };
function plausible(next: TokenRates, rule: readonly (number | string)[], previous?: TokenRates) {
  const consistent = (n: number, old: unknown) => money(n) && money(old) && (old === 0 ? n === 0 : n >= old / 4 && n <= old * 4);
  const expectedCap = rule[2] === "≤272k" ? 272001 : rule[2] === "≤100k" ? 100001 : rule[2] === "<200k" ? 200000 : undefined;
  if (next.maxContextExclusive !== expectedCap || !consistent(next.inputUsdPerMillion, previous?.inputUsdPerMillion ?? rule[0])
    || !consistent(next.outputUsdPerMillion, previous?.outputUsdPerMillion ?? rule[1])) return false;
  if (rule[2] !== "range") return next.maxInputUsdPerMillion === undefined && next.maxOutputUsdPerMillion === undefined;
  return next.maxInputUsdPerMillion !== undefined && next.maxOutputUsdPerMillion !== undefined &&
    next.maxInputUsdPerMillion >= next.inputUsdPerMillion && next.maxOutputUsdPerMillion >= next.outputUsdPerMillion &&
    consistent(next.maxInputUsdPerMillion, previous?.maxInputUsdPerMillion ?? rule[3]) &&
    consistent(next.maxOutputUsdPerMillion, previous?.maxOutputUsdPerMillion ?? rule[4]);
}
/** Adapters accept only approved exact model IDs and a complete, unambiguous set of standard, uncached rows. */
export function parseOfficialGuidancePrices(route: GuidanceRoute, document: string, previous?: Readonly<Quotes>): Quotes | undefined {
  if (!isGuidanceRoute(route) || document.length > MAX_BYTES) return;
  const result: Quotes = Object.create(null), ids = keys(route);
  parsers[route](document, ids, result);
  return ids.length > 0 && ids.every(id => result[id] && plausible(result[id], baseline(route, id)!) &&
    (!previous || plausible(result[id], baseline(route, id)!, previous[id]))) ? result : undefined;
}
const validEtag = (v: unknown): v is string => typeof v === "string" && /^(?:W\/)?"[\x21\x23-\x7e]{0,180}"$/.test(v);
const validModified = (v: unknown): v is string => typeof v === "string" && v.length <= 40 && !/[\r\n]/.test(v) && Number.isFinite(Date.parse(v));
const rateKeys = new Set(["inputUsdPerMillion", "outputUsdPerMillion", "maxContextExclusive", "maxInputUsdPerMillion", "maxOutputUsdPerMillion"]);
function restored(route: GuidanceRoute, raw: unknown, now: number): GuidancePriceSnapshot | undefined {
  if (!record(raw) || raw.version !== 1 || raw.source !== GUIDANCE_SOURCES[route] || raw.route !== route || !record(raw.quotes) ||
    typeof raw.checkedAt !== "number" || !Number.isSafeInteger(raw.checkedAt) || raw.checkedAt <= 0 || raw.checkedAt > now ||
    now - raw.checkedAt >= PRICE_EXPIRY_MS || Object.keys(raw.quotes).length !== keys(route).length) return;
  const clean: Quotes = Object.create(null);
  for (const id of keys(route)) {
    const v = raw.quotes[id];
    if (!record(v) || !Object.keys(v).every(key => rateKeys.has(key)) || !money(v.inputUsdPerMillion) || !money(v.outputUsdPerMillion)) return;
    const rate = v as unknown as TokenRates;
    if (!plausible(rate, baseline(route, id)!)) return;
    clean[id] = { ...rate };
  }
  return {
version: 1, route, source: GUIDANCE_SOURCES[route], checkedAt: raw.checkedAt, quotes: clean,
    ...(validEtag(raw.etag) ? { etag: raw.etag } : {}), ...(validModified(raw.modified) ? { modified: raw.modified } : {})
};
}
async function boundedText(res: Response) {
  if (Number(res.headers.get("content-length")) > MAX_BYTES || !res.body) { await res.body?.cancel(); throw new Error("oversized or empty document"); }
  const reader = res.body.getReader(), decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0, text = "";
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) return text + decoder.decode();
      if ((bytes += item.value.byteLength) > MAX_BYTES) throw new Error("oversized document");
      text += decoder.decode(item.value, { stream: true });
    }
  } finally { try { await reader.cancel(); } catch { /* Already closed. */ } }
}
/** In-flight deduplication, once per provider/day; failure never extends a previous observation's expiry. */
export function createGuidancePriceStore(options: { fetch?: typeof fetch; now?: () => number; cache?: Cache; disabled?: boolean; onReviewRequired?: (route: GuidanceRoute) => void } = {}) {
  const snapshots = new Map<GuidanceRoute, GuidancePriceSnapshot>(), booted = new Set<GuidanceRoute>();
  const pending = new Map<GuidanceRoute, Promise<RefreshStatus>>(), attempts = new Map<GuidanceRoute, number>();
  const now = options.now ?? Date.now;
  function load(route: GuidanceRoute) {
    if (!booted.has(route)) {
      booted.add(route);
      try { const state = restored(route, options.cache?.read(route), now()); if (state) snapshots.set(route, state); } catch { /* No cache is required. */ }
    }
    return snapshots.get(route);
  }
  async function update(route: GuidanceRoute, old: GuidancePriceSnapshot | undefined): Promise<RefreshStatus> {
    try {
      const headers: Record<string, string> = { accept: "text/markdown, text/html;q=0.9", "user-agent": "StartupBot/1.0 public price catalog" };
      if (old?.etag) headers["if-none-match"] = old.etag;
      if (old?.modified) headers["if-modified-since"] = old.modified;
      const res = await (options.fetch ?? fetch)(GUIDANCE_SOURCES[route], { method: "GET", headers, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(8_000) });
      const same = res.status === 304 && !!old && !!(old.etag || old.modified);
      if ((!same && res.status !== 200) || (res.url && res.url !== GUIDANCE_SOURCES[route]) ||
        (!same && !/^(?:text\/(?:markdown|plain|html)|application\/(?:markdown|xhtml\+xml))(?:;|$)/i.test(res.headers.get("content-type")?.trim() ?? ""))) {
        await res.body?.cancel(); return "failed";
      }
      const quotes = same ? old.quotes : parseOfficialGuidancePrices(route, await boundedText(res), old?.quotes);
      if (!quotes) { options.onReviewRequired?.(route); return "review-required"; }
      const etag = res.headers.get("etag") ?? (same ? old?.etag : undefined), modified = res.headers.get("last-modified") ?? (same ? old?.modified : undefined);
      const state: GuidancePriceSnapshot = {
version: 1, route, source: GUIDANCE_SOURCES[route], quotes, checkedAt: now(),
        ...(validEtag(etag) ? { etag } : {}), ...(validModified(modified) ? { modified } : {})
};
      snapshots.set(route, state);
      try { options.cache?.write(route, state); } catch { /* A read-only client keeps the validated response in memory. */ }
      return same ? "not-modified" : "updated";
    } catch { return "failed"; }
  }
  return {
    get(route: unknown, id: string): TokenRates | undefined {
      if (!isGuidanceRoute(route) || !baseline(route, id)) return;
      const s = load(route), t = now();
      if (!s || t < s.checkedAt || t - s.checkedAt >= PRICE_EXPIRY_MS) return;
      return { ...s.quotes[id], expiresAt: s.checkedAt + PRICE_EXPIRY_MS };
    },
    refresh(route: unknown): Promise<RefreshStatus> {
      if (!isGuidanceRoute(route) || options.disabled) return Promise.resolve("disabled");
      const inflight = pending.get(route); if (inflight) return inflight;
      const old = load(route), t = now(), last = attempts.get(route);
      if (old && t >= old.checkedAt && t - old.checkedAt < PRICE_REFRESH_MS) return Promise.resolve("fresh");
      if (last !== undefined && t >= last && t - last < RETRY_MS) return Promise.resolve("backoff");
      attempts.set(route, t);
      const job = update(route, old).finally(() => pending.delete(route));
      pending.set(route, job); return job;
    },
  };
}
