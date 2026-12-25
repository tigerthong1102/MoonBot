import { Select } from "./Select";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Globe, X } from "lucide-react";
import { localeChoices } from "@/locales";
import { t } from "@/lib/i18n";
import { setLanguageChoice, useLanguageChoice } from "@/lib/language-preference";

// The compact trigger uses the platform picker over the globe.
// Both pickers use exactly the same preference as Settings.
export function BrowserLanguage({ compact = false }: { compact?: boolean }) {
  const choice = useLanguageChoice();
  const label = t("settings.language.aria");
  const props = {"data-browser-language":"", "aria-label":label, value:choice ?? "",
    onChange:(event:React.ChangeEvent<HTMLSelectElement>) => setLanguageChoice(event.currentTarget.value)};
  const options = <>
      <option value="">{t("settings.simple.language.system")}</option>
      {localeChoices.map(({code,label,tag}) =>
        <option key={code} value={code} lang={tag} dir="auto">{label}</option>)}
  </>;
  return <label className={compact
    ? "relative grid size-10 cursor-pointer place-items-center rounded-full focus-within:ring-2 focus-within:ring-current text-ink-secondary hover:bg-ink/10"
    : "block w-full"} title={label}>
    {compact && <Globe size={18} aria-hidden="true" />}
    {compact ? <select {...props} className="absolute inset-0 size-full cursor-pointer opacity-0">{options}</select>
      : <Select native size="lg" {...props} className="w-full">{options}</Select>}
  </label>;
}

export function BrowserLanguageDialog({ close }: { close(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return createPortal(<dialog ref={ref} aria-label={t("settings.language.aria")}
    onCancel={e => {e.preventDefault();close();}}
    className="fixed inset-0 m-auto w-[min(390px,94vw)] rounded-2xl bg-app px-5 pb-6 pt-3 text-ink shadow-xl backdrop:bg-black/40">
    <div className="mb-3 flex items-center justify-between gap-2">
      <h2 className="text-base font-semibold">{t("settings.language.aria")}</h2>
      <button className="grid size-11 shrink-0 place-items-center rounded-full hover:bg-ink/10"
        type="button" aria-label={t("common.close")} onClick={close}><X size={18}/></button>
    </div>
    <BrowserLanguage />
  </dialog>,document.body);
}
