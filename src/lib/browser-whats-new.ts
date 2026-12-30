import { discoveryRequest, type Profile, type Subject } from "./discovery";
import { serverFetch } from "./relay-server";
import { edition } from "../../shared/browser-edition.mjs";
import languages from "../../shared/localization/registry.json";
import regions from "../../shared/browser-regions.json";
import labels from "../../shared/browser-whats-new.json";

export type Edition = keyof typeof labels;
export type Story = { pinned?: boolean; topic?: Subject; guide?: number; reason?: string; title: string; href: string };
export type Bulletin = {
  signIn?: boolean;
  tip?: string;
  tipKind?: string;
  questionHint?: boolean;
  profile?: Profile;
  detected: string | null;
  stories: Story[];
};
const localKey = "startupbot.whats-new.region";
export function copyFor(locale: string): Edition {
  const lang = edition(locale);
  return Object.hasOwn(labels, lang) ? (lang as Edition) : "en";
}
export const publicationLabels = (lang: Edition) => labels[lang];
export const editionName = (lang: Edition) => languages.find((l) => l.id === lang)?.native ?? lang;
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
type Feed = { news?: Story[]; blog?: Story[]; stories?: Story[] };
export function headlinesFor(source: Feed, lang: Edition) {
  const news = Array.isArray(source.news) ? source.news : [];
  const blog = Array.isArray(source.blog) ? source.blog : [];
  const rows = Array.isArray(source.stories) ? source.stories : [0, 1, 2, 3, 4].flatMap((i) => [news[i], blog[i]]);
  const seen = new Set<string>();
  const bases = [siteHome("news", lang) + "news/", siteHome("blog", lang) + "blog/"];
  const picked: Story[] = [];
  for (const item of rows) {
    if (
      !item ||
      typeof item.title !== "string" ||
      !item.title.trim() ||
      typeof item.href !== "string" ||
      seen.has(item.href) ||
      seen.has(item.title) ||
      !bases.some((base) => isArticle(item.href, base))
    )
      continue;
    seen.add(item.href);
    seen.add(item.title);
    picked.push({ ...item, pinned: picked.length === 0 && item.pinned === true });
    if (picked.length === 5) break;
  }
  return picked;
}

// Only public guest editions may be reused between sessions.
let last: { url: string; data: Bulletin; until: number } | undefined;
export async function getBulletin(lang: Edition, region: string, signal: AbortSignal, refresh = false): Promise<Bulletin> {
  const web = import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1";
  // A failed preferences read must not replace a filtered list with unfiltered guest stories.
  const signed = (await discoveryRequest({ action: "read", lang, region }, signal)) as
    | (Profile & Bulletin & Feed)
    | null;
  if (signal.aborted) throw new DOMException("Aborted", "AbortError");
  if (signed?.settings && typeof signed.owner === "string" && typeof signed.revision === "string") {
    return {
      questionHint: signed.questionHint === true,
      tipKind: typeof signed.tipKind === "string" ? signed.tipKind : undefined,
      tip: typeof signed.tip === "string" ? signed.tip : undefined,
      profile: { owner: signed.owner, revision: signed.revision, settings: signed.settings },
      detected: regions.includes(signed.detected ?? "") ? signed.detected : null,
      stories: headlinesFor(signed, lang),
    };
  }
  if (signed != null) throw Error("Invalid updates response");
  if (!web) return { signIn: true, stories: [], detected: null };
  const url = "/api/web/whats-new?lang=" + lang + "&region=" + encodeURIComponent(region);
  if (!refresh && last && last.url === url && last.until > Date.now()) return last.data;
  const response = await serverFetch(url, { signal, credentials: "omit", redirect: "error" });
  if (!response.ok) throw Error("Unavailable");
  const body = await response.json();
  const data = {
    detected: regions.includes(body.detected) ? (body.detected as string) : null,
    stories: headlinesFor(body, lang),
  };
  if (!signal.aborted && data.stories.length === 5 && !data.stories[0].pinned)
    last = { url, data, until: Date.now() + 60_000 };
  return data;
}

// Auto and worldwide follow the UI. An explicit market selects its publication.
export function feedEdition(region:string, ui:Edition): Edition | null {
  if(!regions.includes(region)) return ui;
  const defaults:Record<string,string>={TW:"zh-tw",HK:"zh-tw",MO:"zh-tw",CN:"zh",BR:"pt-br",PT:"pt-br",IN:"hi",PK:"ur",PH:"fil",CH:"de",CA:"en",BE:"nl",SG:"en",GB:"en",US:"en",UA:"uk",VN:"vi",JP:"ja",DE:"de",KR:"ko",FR:"fr"};
  const multi:Record<string,string[]>={CA:["fr","en"],CH:["de","fr","it"],BE:["fr","nl","de"],SG:["zh","en","ms","ta"],IN:["en","hi","ta","te","mr","gu","kn","ml","pa","bn","ur"]};
  if(multi[region]?.includes(ui))return ui;
  try {
    const tag=defaults[region]??new Intl.Locale("und-"+region).maximize().language;
    const id=copyFor(tag);
    return id==="en" && tag!=="en" ? null : id;
  }
  catch {return null;}
}
