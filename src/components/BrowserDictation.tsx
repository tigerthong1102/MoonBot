import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { localePacks } from "@/locales";
import { activeLocale, t } from "@/lib/i18n";
import { serverFetch } from "@/lib/relay-server";
import { tinyLanguage, tinyLanguageKey } from "@/lib/tiny-dictation";
import { Select } from "./Select";

interface Catalog {
  routes: Record<string, { label: string; model: string }>;
  models: Record<string, { bytes: number }>;
  system: Record<string, string>;
}

export function useBrowserDictation(enabled: boolean) {
  const [spoken, select] = useState(tinyLanguage);
  const [catalog, setCatalog] = useState<Catalog | null>();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const deadline = window.setTimeout(() => {
      controller.abort();
      setCatalog(null);
    }, 8000);
    void serverFetch("/tinyasr/tinyasr-catalog.json", { signal: controller.signal, credentials: "omit" })
      .then(response => {
        if (!response.ok) throw Error("TinyASR catalog");
        return response.json();
      })
      .then((data: Catalog) => {
        if (controller.signal.aborted) return;
        if (!data.routes || !data.models || !data.system) throw Error("TinyASR catalog");
        setCatalog(data);
      })
      .catch(() => { if (!controller.signal.aborted) setCatalog(null); })
      .finally(() => window.clearTimeout(deadline));
    return () => { window.clearTimeout(deadline); controller.abort(); };
  }, [enabled]);
  const choice = catalog && (Object.hasOwn(catalog.routes, spoken) || Object.hasOwn(catalog.system, spoken)) ? spoken : "";
  const locale = activeLocale();
  return { catalog, choice, select, appLanguage: localePacks[locale] ?? locale };
}

export function dictationService(catalog: Catalog | null | undefined, id: string, native: boolean) {
  if (!catalog) return;
  if (Object.hasOwn(catalog.routes, id)) {
    const model = catalog.routes[id]?.model;
    return model && catalog.models[model]?.bytes > 0 ? "tiny" : undefined;
  }
  if (native && Object.hasOwn(catalog.system, id)) return "native";
}

export function BrowserDictation({ native, settings, start }: {
  native: boolean;
  settings: ReturnType<typeof useBrowserDictation>;
  start: () => void;
}) {
  const { catalog, choice, select, appLanguage } = settings;
  if (catalog === undefined) return <p role="status">TinyASR · {t("settings.customThemes.loading")}</p>;
  if (!catalog) return <p role="alert">TinyASR · {t("browserVoice.unavailable")}</p>;
  const { routes, system, models } = catalog;
  const id = choice || appLanguage;
  const route = Object.hasOwn(routes, id) ? routes[id] : undefined;
  const bytes = route && models[route.model]?.bytes;
  return <div className="space-y-2">
    <label className="block">{t("voice.hearLanguage")}
      <Select native size="lg" className="w-full max-w-full" value={choice} onChange={event => {
        const value = event.target.value;
        select(value);
        try { localStorage.setItem(tinyLanguageKey, value); } catch { /* Browsers can deny local storage. */ }
      }}>
        <option value="">{t("settings.language.aria")} · {routes[appLanguage]?.label ?? system[appLanguage] ?? appLanguage}</option>
        {Object.entries(routes).map(([key, item]) => <option key={key} value={key} dir="auto">{item.label}</option>)}
        {Object.entries(system).map(([key, name]) =>
          <option key={key} value={key} dir="auto">{name} · {t("call.live.device.web")}</option>)}
      </Select>
    </label>
    {bytes ? <button type="button" data-voice-tiny="" onClick={start}
      className="ui-button min-h-11! w-full flex-wrap whitespace-normal break-words bg-ink text-app">
      TinyASR · {t("settings.account.onThisDevice")}
      <span className="inline-flex items-center gap-1 text-xs">
        <Download size={13} aria-hidden="true" />
        {new Intl.NumberFormat(undefined, { style: "unit", unit: "megabyte", maximumFractionDigits: 1 }).format(bytes / 1e6)}
      </span>
    </button> : !native && <p role="status">{t("browserVoice.keyboard")}</p>}
  </div>;
}
