// Modified for StartupBot.
import { directionOf, languageCandidates } from "../../shared/localization/languages.ts";
import { PRODUCT_NAME, productName } from "@/lib/brand";
import { en, loadLocalePack, localeChoices, localePacks, locales, type LocaleKey, type LocalePack } from "@/locales";

export function resolveLocale(tag: string | undefined, available: ReadonlySet<string>): string {
  return languageCandidates(tag).find(candidate => available.has(candidate)) ?? "en";
}

/** Every tag a pack is shown for, loaded or not. */
export function knownLocales(): Set<string> {
  return new Set([...Object.keys(localePacks), ...Object.keys(locales)]);
}

/** Shows `tag`'s language when its pack is loaded (loadLocale), English otherwise; returns the locale that took effect. */
export function setLocale(tag: string | undefined): string {
  switches += 1;
  return show(resolveLocale(tag, new Set(Object.keys(locales))));
}

/** Loads `tag`'s pack and shows it, unless another language was asked for meanwhile; until then the page keeps the
 * language it shows. Resolves to the locale shown. */
export async function loadLocale(tag: string | undefined): Promise<string> {
  const asked = ++switches;
  await loadLocalePack(resolveLocale(tag, knownLocales())).catch(() => undefined);
  return asked === switches ? show(resolveLocale(tag, new Set(Object.keys(locales)))) : active;
}

function show(resolved: string): string {
  const changed = resolved !== active || (locales[resolved] ?? en) !== activePack;
  activePack = locales[resolved] ?? en;
  active = resolved;
  if (changed) for (const listener of localeListeners) listener();
  // Screen readers choose pronunciation from <html lang>, and index.html ships "en".
  const root = typeof document === "undefined" ? undefined : document?.documentElement;
  if (root) {
    root.lang = documentLanguage(resolved);
    root.dir = directionOf(root.lang);
  }
  return resolved;
}

export function documentLanguage(code: string): string {
  const pack = localePacks[code];
  if (import.meta.env?.VITE_STARTUPBOT_BROWSER_APP === "1" && pack) {
    const choice = localeChoices.find(item => item.code === pack);
    if (choice) return choice.tag;
  }
  const shown = (pack && localeChoices.find((choice) => localePacks[choice.code] === pack)?.code) || code;
  return shown
    .split("-")
    .map((part, index) =>
      index === 0 ? part.toLowerCase()
        : part.length === 2 ? part.toUpperCase()
          : part.length === 4 ? part[0]!.toUpperCase() + part.slice(1).toLowerCase()
            : part.toLowerCase())
    .join("-");
}

/** React cannot see the module variable t() reads, so memoized subtrees take this as a prop. */
export function activeLocale(): string {
  return active;
}

const localeListeners = new Set<() => void>();

/** Calls `listener` each time the page shows another language; for useActiveLocale. */
export function subscribeLocale(listener: () => void): () => void {
  localeListeners.add(listener);
  return () => { localeListeners.delete(listener); };
}

export function intlLocale(system: string | undefined = globalThis.navigator?.language): string {
  const tag = documentLanguage(active);
  if (tag.includes("-") || !system) return tag;
  let canonical: string | undefined;
  try {
    canonical = Intl.getCanonicalLocales(system)[0];
  } catch {
    return tag;
  }
  return canonical?.toLowerCase().split("-")[0] === tag ? canonical : tag;
}

let active = "en";
let activePack: LocalePack = en;
let switches = 0;

export function tFromServer(key: string | undefined, fallback: string, params?: Record<string, string | number>): string;
export function tFromServer(key: string | undefined, fallback: string | undefined, params?: Record<string, string | number>): string | undefined;
export function tFromServer(key: string | undefined, fallback: string | undefined, params?: Record<string, string | number>): string | undefined {
  if (!key || !Object.hasOwn(en, key)) return fallback;
  const template = activePack[key as LocaleKey] ?? en[key as LocaleKey];
  const unfilled = [...template.matchAll(/\{(\w+)\}/g)].some(([, name]) => !params || !Object.hasOwn(params, name!));
  return unfilled ? fallback : t(key as LocaleKey, params);
}

export function isolateLtr(value: string): string {
  return directionOf(active) === "rtl" ? "\u2066" + value + "\u2069" : value;
}

export function activePackComplete(): boolean {
  return activePack !== en && Object.keys(en).every((key) => Object.hasOwn(activePack, key));
}

/** `{app}` is the product's name as a person reads it (productName) unless `params` names it. A key neither the
 * active pack nor English carries shows itself: a dynamic call site must not unmount the view it renders. */
export function t(key: LocaleKey, params?: Record<string, string | number>): string {
  // Use the translated short scope in packs that predate the two model settings rows.
  if (!activePack[key]) {
    if (key === "botPanel.thisConversation" && activePack["native.accountChat.threads"]) return activePack["native.accountChat.threads"];
    if (key === "model.section.default" && activePack["model.effort.default"]) return activePack["model.effort.default"];
  }
  const template = activePack[key] ?? en[key] ?? key;
  if (!params && !template.includes("{app}")) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string, offset: number) => {
    const value = params && name in params ? String(params[name]) : undefined;
    if (name !== "app") return value ?? match;
    const app = value ?? productName();
    if (directionOf(active) !== "rtl" || app === PRODUCT_NAME || (value !== undefined && app !== productName())) return app;
    const opener = template.charAt(offset - 1);
    const wrapped = /^[\u2066-\u2068][^\u2066-\u2069]*\u2069$/u.test(app);
    if (wrapped && opener === app[0] && template.charAt(offset + match.length) === "\u2069") return app.slice(1, -1);
    if (wrapped || /[\u2066-\u2068]/u.test(opener)) return app;
    return "\u2068" + app + "\u2069";
  });
}
