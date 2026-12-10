import { twinRecallCandidateCompatible } from "./ai-twin-recall-guards.ts";

const stop = new Set(["a", "an", "and", "are", "at", "cai", "cau", "chinh", "cho", "co", "cua", "den", "for", "from", "gi", "how", "in", "is", "la", "nhu", "on", "policy", "sach", "tai", "the", "thi", "to", "toi", "trong", "tu", "ve", "what", "when", "which", "within"]);
const aliases = new Map([["ko", "khong"], ["k", "khong"], ["ship", "giao"]]);
const measures = new Set(["chang", "chua", "day", "days", "dong", "gio", "hour", "hours", "khong", "min", "minute", "minutes", "month", "months", "nam", "never", "ngay", "no", "not", "phut", "thang", "usd", "vnd", "week", "weeks", "without", "year", "years"]);

function normalize(text: string) {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").replace(/[đĐ]/gu, "d").toLowerCase().replace(/\b(?:ko|k)\b/gu, "khong");
}
const polarity = (text: string) => {
  const negative = /\b(?:khong|chua|chang|no|not|never|without)\b/u;
  const particle = /(?:^|\s)(khong|chua)\s*[?.!？。！]*$/u.exec(text);
  const prefix = particle && text.slice(0, particle.index).trim();
  if (particle && prefix) return `question:${particle[1]}:${negative.test(prefix) ? "negative" : "neutral"}`;
  return negative.test(text) ? "negative" : "neutral";
};
const free = (text: string) => /\b(?:mien\s+phi|free)\b/u.test(text);

export function twinSearchSafetySignature(text: string): string {
  const normalized = normalize(text);
  const quantities = [...normalized.matchAll(/\d+(?:[.,]\d+)*/gu)].map(match => match[0]);
  return JSON.stringify([quantities, polarity(normalized), free(normalized)]);
}

export function twinSearchCandidateCompatible(question: string, candidate: string): boolean {
  const first = normalize(question), second = normalize(candidate);
  return polarity(first) === polarity(second) && free(first) === free(second) && twinRecallCandidateCompatible(first, second);
}

export function twinSearchTokens(text: string): string[] {
  const normalized = normalize(text);
  const found = new Set<string>();
  for (const match of normalized.matchAll(/[\p{L}\p{N}]+/gu)) {
    const token = aliases.get(match[0]) ?? match[0];
    if (token.length > 32 || (token.length < 2 && !/^\d$/u.test(token)) || stop.has(token)) continue;
    found.add(token);
    if (found.size === 32) break;
  }
  return [...found];
}

export function twinSearchTopicToken(token: string): boolean {
  return !/^\d+$/u.test(token) && !measures.has(token);
}
