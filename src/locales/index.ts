// Modified for StartupBot.
import { shippedLanguages } from "../../shared/localization/languages.ts";
import registry from "../../shared/localization/registry.json";
import en from "./en.json";

export { en };
export type LocaleKey = keyof typeof en;
export type LocalePack = Partial<Record<LocaleKey, string>>;

const packLoaders = {
  de: () => import("./de.json"),
  es: () => import("./es.json"),
  fr: () => import("./fr.json"),
  hi: () => import("./hi.json"),
  id: () => import("./id.json"),
  ja: () => import("./ja.json"),
  "pt-br": () => import("./pt-br.json"),
  zh: () => import("./zh.json"),
  "zh-tw": () => import("./zh-tw.json"),
  uk: () => import("./uk.json"),
  vi: () => import("./vi.json"),
  tr: () => import("./tr.json"),
  pl: () => import("./pl.json"),
  ru: () => import("./ru.json"),
  it: () => import("./it.json"),
  ko: () => import("./ko.json"),
  th: () => import("./th.json"),
  fa: () => import("./fa.json"),
} satisfies Record<string, () => Promise<{ default: LocalePack }>>;

// Keep preview languages isolated from native apps. Missing browser strings
// continue to resolve to the English original via t().
const browserPreview = import.meta.env?.VITE_STARTUPBOT_BROWSER_APP === "1";
const languages = browserPreview ? registry : shippedLanguages;
const previewLoaders = browserPreview ? import.meta.glob<{ default: LocalePack }>("./browser/*.json") : {};
const reportLoaders = browserPreview
  ? import.meta.glob<{ default: { desktop: LocalePack } }>("../../shared/business-reports/*.json")
  : {};
export type PackName = "en" | keyof typeof packLoaders | (string & {});

/** Every language tag the app answers to, and the pack it shows. */
export const localePacks: Readonly<Record<string, PackName>> = Object.fromEntries(
  languages.flatMap(({ id, aliases }) => [id, ...aliases].map(tag => [tag, id as PackName])),
);

/** The packs this page has loaded, under every tag that shows them: English, and each one loadLocalePack fetched. */
export const locales: Record<string, LocalePack> = { en };

export async function loadLocalePack(tag: string): Promise<LocalePack | undefined> {
  const name = localePacks[tag];
  if (!Object.hasOwn(localePacks, tag)) return undefined;
  if (locales[tag] || name === "en") return locales[tag];
  const load = Object.hasOwn(packLoaders,name) ? packLoaders[name as keyof typeof packLoaders] : previewLoaders[`./browser/${name}.json`];
  if (!load) return undefined;
  const reports = !Object.hasOwn(packLoaders, name) && reportLoaders[`../../shared/business-reports/${name}.json`];
  const [base, overlay] = await Promise.all([load(), reports ? reports() : undefined]);
  const pack: LocalePack = overlay ? { ...overlay.default.desktop, ...base.default } : base.default;
  for (const [alias, shown] of Object.entries(localePacks)) if (shown === name) locales[alias] ??= pack;
  return pack;
}

export const localeChoices = languages.map(({ id, native, english, aliases, tag, shipping }) => ({
  code: id, label: shipping ? native : native + " · Beta", english, tag, search: [native, english, id, tag, ...aliases],
}));
