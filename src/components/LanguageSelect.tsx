import { useActiveLocale } from "@/lib/use-active-locale";
import { localeChoices } from "@/locales";
import { effectiveLanguage, setLanguageChoice, useLanguageChoice } from "@/lib/language-preference";
import { Select } from "./Select";
import { sameFields, useStoreSelector } from "@/state/store-select";
import { t } from "@/lib/i18n";

const hints = new Map(localeChoices.map(choice => [choice.code, choice.tag]));
const terms = new Map(localeChoices.map(choice => [choice.code, choice.search]));

export function LanguageSelect({ simple = false }: { simple?: boolean }) {
  useActiveLocale();
  const state = useStoreSelector((s) => ({ config: s.config }), sameFields);
  const current = effectiveLanguage(useLanguageChoice(), state.config?.language);

  return (
    <Select size="sm" variant={simple ? "ghost" : "field"} className={simple ? undefined : "w-full max-w-[240px]"}
      value={current}
      search={{ label: t("settings.search"), empty: t("chat.find.noResults"), terms, hints }}
      aria-label={t("settings.language.aria")}
      onChange={(event) => setLanguageChoice(event.target.value)}
    >
      <option value="">{t(simple ? "settings.simple.language.system" : "settings.language.system")}</option>
      {localeChoices.map(({ code, label }) => (
        <option key={code} value={code}>
          {label}
        </option>
      ))}
    </Select>
  );
}
