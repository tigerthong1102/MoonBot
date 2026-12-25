// Modified for StartupBot.
import { languageAliases, languageCandidates } from "../shared/localization/languages.ts";

/** The entry for the language set in Settings, else for its parent ("pt-br" → "pt"), else English. */
export function byLanguage<T>(table: { en: T } & Partial<Record<string, T>>, language: string | undefined): T {
  for (const candidate of languageCandidates(language)) {
    const code = Object.hasOwn(languageAliases, candidate) ? languageAliases[candidate]! : candidate;
    if (Object.hasOwn(table, code) && table[code] !== undefined) return table[code];
  }
  return table.en;
}

/** The locale dates and times are formatted in: the language set in Settings, else US English. */
export function intlLocale(language: string | undefined): string {
  try {
    return Intl.getCanonicalLocales(language?.trim() || "en-US")[0] ?? "en-US";
  } catch {
    return "en-US";
  }
}
