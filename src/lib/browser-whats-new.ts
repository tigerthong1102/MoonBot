import { discoveryRequest, type Profile, type Subject } from "./discovery";
import { localePacks } from "@/locales";
import regions from "../../shared/browser-regions.json";
import labels from "../../shared/browser-whats-new.json";

export type Edition = keyof typeof labels;
export type Story = { topic?: Subject; guide?: number; reason?: string; title: string; href: string };
export type Bulletin = {
  signIn?: boolean;
  tip?: string;
  tipKind?: string;
  questionHint?: boolean;
  profile?: Profile;
  detected: string | null;
  blog: Story[];
  news: Story[];
};
const localKey = "startupbot.whats-new.region";
export function copyFor(locale: string): Edition {
  const lang = localePacks[locale] ?? locale;
  return Object.hasOwn(labels, lang) ? (lang as Edition) : "en";
}
export const siteHome = (site: "blog" | "news", lang: Edition) =>
  "https://" + site + ".startupbot.ai/" + (lang === "zh" ? "zh-cn" : lang) + "/";

export function readRegion() {
  try {
    const saved = localStorage.getItem(localKey);
    if (saved && (saved === "world" || regions.includes(saved))) return saved;
  } catch {
    /* storage can be blocked */
  }
  return "auto";
}

export function rememberRegion(region: string) {
  try {
    if (region === "auto") localStorage.removeItem(localKey);
    else localStorage.setItem(localKey, region);
  } catch {
    /* keep the in-memory selection */
  }
}

export function isArticle(href: string, base: string) {
  try {
    const url = new URL(href);
    return (
      url.href.startsWith(base) &&
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password &&
      /^[^/]+\/?$/.test(decodeURIComponent(url.href.slice(base.length)))
    );
  } catch {
    return false;
  }
}
function stories(value: unknown, base: string): Story[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (item) =>
        typeof item?.title === "string" &&
        typeof item.href === "string" &&
        item.href.startsWith(base) &&
        isArticle(item.href, base) &&
        item.title.trim(),
    )
    .slice(0, 5);
}

// Only public guest editions may be reused between sessions.
let last: { url: string; data: Bulletin; until: number } | undefined;
export async function getBulletin(lang: Edition, region: string, signal: AbortSignal): Promise<Bulletin> {
  const web = import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1";
  const signed = (await discoveryRequest({ action: "read", lang, region }, signal).catch(() => null)) as
    | (Profile & Bulletin)
    | null;
  if (signal.aborted) throw new DOMException("Aborted", "AbortError");
  if (signed?.settings && typeof signed.owner === "string" && typeof signed.revision === "string") {
    return {
      questionHint: signed.questionHint === true,
      tipKind: typeof signed.tipKind === "string" ? signed.tipKind : undefined,
      tip: typeof signed.tip === "string" ? signed.tip : undefined,
      profile: { owner: signed.owner, revision: signed.revision, settings: signed.settings },
      detected: regions.includes(signed.detected ?? "") ? signed.detected : null,
      news: stories(signed.news, siteHome("news", lang) + "news/"),
      blog: stories(signed.blog, siteHome("blog", lang) + "blog/"),
    };
  }
  if (!web) return { signIn: true, blog: [], news: [], detected: null };
  const url = "/api/web/whats-new?lang=" + lang + "&region=" + encodeURIComponent(region);
  if (last && last.url === url && last.until > Date.now()) return last.data;
  const response = await fetch(url, { signal, credentials: "omit", redirect: "error" });
  if (!response.ok) throw Error("Unavailable");
  const body = await response.json();
  const data = {
    detected: regions.includes(body.detected) ? (body.detected as string) : null,
    blog: stories(body.blog, siteHome("blog", lang) + "blog/"),
    news: stories(body.news, siteHome("news", lang) + "news/"),
  };
  if (!signal.aborted && data.blog.length && data.news.length) last = { url, data, until: Date.now() + 60_000 };
  return data;
}
