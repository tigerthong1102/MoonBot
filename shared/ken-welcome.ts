import { languageAliases, languageCandidates } from "./localization/languages.ts";
import bundled from "../announcements/ken-welcome.json" with { type: "json" };

export type WelcomeText = { greeting: string; question: string };
export type WelcomeFeed = { schema: 1; updatedAt: string; languages: Record<string, WelcomeText> };

export const KEN_WELCOME_URL = "https://startupbot.ai/updates/ken-welcome.json";
export const KEN_WELCOME_LIMIT = 64 * 1024;

function fields(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function plain(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.trim() === value && value.length > 0 && value.length <= limit
    && !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069<>[\]@]|:\/\/|www\.|[\p{L}\d-]+\.[\p{L}]{2,}/iu.test(value);
}

export function parseWelcome(raw: unknown, now = Date.now()): WelcomeFeed | undefined {
  if (!fields(raw, ["schema", "updatedAt", "languages"]) || raw.schema !== 1 || typeof raw.updatedAt !== "string") return;
  const timestamp = Date.parse(raw.updatedAt);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== raw.updatedAt || timestamp > now + 300_000) return;
  const entries = raw.languages;
  if (!entries || typeof entries !== "object" || Array.isArray(entries) || !Object.hasOwn(entries, "en")) return;
  const languages: Record<string, WelcomeText> = {};
  for (const [code, pair] of Object.entries(entries)) {
    if (!Object.hasOwn(bundled.languages, code) || !fields(pair, ["greeting", "question"])) return;
    const { greeting, question } = pair;
    if (!plain(greeting, 140) || !plain(question, 240) || !greeting.includes("{name}")
      || /[{}]/.test(greeting.replace("{name}", "")) || /[{}]/.test(question)) return;
    languages[code] = { greeting, question };
  }
  return { schema: 1, updatedAt: raw.updatedAt, languages };
}

export const DEFAULT_WELCOME: WelcomeFeed = { ...bundled, schema: 1 };

export function welcomeLines(name: string, locale: string, feed?: WelcomeFeed): [string, string] {
  const tag = languageCandidates(locale).find(code => Object.hasOwn(DEFAULT_WELCOME.languages, code) || Object.hasOwn(languageAliases, code)) ?? "en";
  const code = languageAliases[tag] ?? tag;
  const pair = feed?.languages[code] ?? DEFAULT_WELCOME.languages[code]!;
  return [pair.greeting.replace("{name}", () => name), pair.question];
}
