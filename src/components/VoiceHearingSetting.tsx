import { useContext, useEffect, useState } from "react";
import { chineseScript } from "../../shared/localization/languages";
import { api, type ConfigStatus } from "@/state/store";
import { sameFields, useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { intlLocale, t } from "@/lib/i18n";
import { serverFetch } from "@/lib/relay-server";
import { tinyEnabled, tinyLanguage, tinyLanguageKey, tinyPlatform, tinyPreference } from "@/lib/tiny-dictation";
import { ownElevenLabsKey, scribeChosen } from "@/lib/speech";
import { Select } from "./Select";
import { SettingRow, SettingsLook, Switch } from "./SettingsPrimitives";

/** Languages offered for Scribe (ISO 639-1); Scribe hears more, and "" lets it detect the language itself. */
export const HEAR_LANGUAGES = [
  "ar", "bn", "zh", "cs", "da", "nl", "en", "fi", "fr", "de", "el", "he", "hi", "hu", "id", "it", "ja", "ko", "ms",
  "no", "fa", "pl", "pt", "ro", "ru", "es", "sv", "th", "tr", "uk", "ur", "vi",
] as const;

/** The picker's languages, plus the saved code when it is one the list does not offer, so the picker never shows "automatic" for it. */
export function languageOptions(saved = ""): Array<{ code: string; name: string }> {
  const locale = intlLocale();
  let names: Intl.DisplayNames | null = null;
  try {
    names = new Intl.DisplayNames([locale], { type: "language" });
  } catch {
    // Without display names the codes themselves are shown.
  }
  const codes: string[] = [...HEAR_LANGUAGES];
  if (saved && !codes.includes(saved)) {
    const equivalent = chineseScript(saved) ? codes.indexOf("zh") : -1;
    if (equivalent >= 0) codes[equivalent] = saved;
    else codes.push(saved);
  }
  return codes.map((code) => {
    const script = code === "zh" ? undefined : chineseScript(code);
    if (script && /^zh(?:-|$)/i.test(locale)) return { code, name: script.native };
    if (script && /^en(?:-|$)/i.test(locale)) return { code, name: script.english };
    return { code, name: names?.of(script?.tag ?? code) ?? script?.native ?? code };
  }).sort((a, b) => a.name.localeCompare(b.name, locale));
}

export function hearingCode(choice: string): string {
  return chineseScript(choice) ? "zh" : choice;
}

/** "Hear me with ElevenLabs": dictation and Take turns go to Scribe with the person's own key, in the language they pick.
 * Shown only while their own ElevenLabs key is saved; off, every computer keeps its usual way of listening. */
export function VoiceHearingSetting() {
  const { hasKey, on, language } = useStoreSelector((s) => ({
    hasKey: ownElevenLabsKey(s.config),
    on: scribeChosen(s.config),
    language: s.config?.tts?.hearLanguage ?? "",
  }), sameFields);
  const dispatch = useStoreDispatch();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const settings = useContext(SettingsLook);
  if (!hasKey) return null;
  const save = (tts: { hearWith?: "device" | "elevenlabs"; hearLanguage?: string }) => {
    setSaving(true);
    setError(null);
    api("/api/config", { method: "PUT", body: JSON.stringify({ tts }) })
      .then((status: ConfigStatus) => dispatch({ type: "configStatus", config: status }))
      .catch((failure: Error) => setError(failure.message))
      .finally(() => setSaving(false));
  };
  const toggle = <Switch checked={on} disabled={saving} aria-label={t("voice.hearWithEleven")} onClick={() => save({ hearWith: on ? "device" : "elevenlabs" })} />;
  const picker = (
    <Select size="sm" aria-label={t("voice.hearLanguage")} value={language} disabled={saving} onChange={(event) => save({ hearLanguage: hearingCode(event.target.value) })}>
      <option value="">{t("voice.hearLanguage.auto")}</option>
      {languageOptions(language).map(({ code, name }) => <option key={code} value={code}>{name}</option>)}
    </Select>
  );
  const alert = error ? <span role="alert" className="text-danger">{error}</span> : undefined;
  if (settings) {
    return (
      <div data-voice-hearing className="contents">
        <SettingRow title={t("voice.hearWithEleven")} subtitle={t("voice.hearWithEleven.help")} leading={<span aria-hidden="true" />} message={alert}>
          {toggle}
        </SettingRow>
        {on && <SettingRow title={t("voice.hearLanguage")} subtitle={t("voice.hearLanguage.help")} leading={<span aria-hidden="true" />}>{picker}</SettingRow>}
      </div>
    );
  }
  return (
    <div data-voice-hearing className="flex flex-col">
      <div className="flex items-center justify-between gap-4 px-3 py-2.5">
        <div className="min-w-0">
          <div className="text-[14px] font-medium leading-5 text-ink">{t("voice.hearWithEleven")}</div>
          <div className="mt-0.5 text-[12px] leading-4 text-ink-secondary">{t("voice.hearWithEleven.help")}</div>
          {error && <div role="alert" className="mt-1 text-[12px] text-danger">{error}</div>}
        </div>
        {toggle}
      </div>
      {on && (
        <div data-hearing-language="" className="px-3 py-2.5">
          <div className="min-w-0">
            <div className="text-[14px] font-medium leading-5 text-ink">{t("voice.hearLanguage")}</div>
            <div className="mt-0.5 text-[12px] leading-4 text-ink-secondary">{t("voice.hearLanguage.help")}</div>
          </div>
          {picker}
        </div>
      )}
    </div>
  );
}

function TinyLanguagePicker() {
  const [selected, setSelected] = useState(tinyLanguage);
  const [options, setOptions] = useState<Array<[string, string]>>([]);
  useEffect(() => {
    const controller = new AbortController();
    void serverFetch("/tinyasr/tinyasr-catalog.json", { signal: controller.signal })
      .then(response => response.json())
      .then(({ routes, system }: { routes: Record<string, { label: string }>; system: Record<string, string> }) => {
        if (controller.signal.aborted) return;
        const provider = window.ogb?.platform === "darwin" ? "Apple Speech" : "Windows";
        const local: Array<[string, string]> = Object.entries(routes).map(([id, route]) => [id, route.label]);
        for (const [id, name] of Object.entries(system)) local.push([id, name + " · " + provider]);
        setOptions(local);
      }).catch(() => {});
    return () => controller.abort();
  }, []);
  if (!options.length) return null;
  const title = t("voice.hearLanguage");
  const select = (
    <Select size="sm" aria-label={title} value={selected} onChange={event => {
      localStorage.setItem(tinyLanguageKey, event.target.value);
      setSelected(event.target.value);
    }}>
      <option value="">{t("settings.language.aria")}</option>
      {options.map(([id, name]) => <option key={id} value={id} dir="auto">{name}</option>)}
    </Select>
  );
  return <SettingRow title={title} leading={<span aria-hidden="true" />}>{select}</SettingRow>;
}

export function TinyDictationSetting() {
  const [enabled, setEnabled] = useState(tinyEnabled);
  const scribe = useStoreSelector(s => scribeChosen(s.config));
  const settings = useContext(SettingsLook);
  if (!tinyPlatform()) return null;
  const label = "TinyASR · " + t("composer.dictation.start");
  const reason = scribe ? t("voice.hearWithEleven") + " · " + t("botPanel.on") : undefined;
  const toggle = <Switch checked={!scribe && enabled} disabled={scribe} aria-label={label} aria-description={reason} onClick={() => {
    localStorage.setItem(tinyPreference, enabled ? "off" : "on");
    setEnabled(!enabled);
  }} />;
  return <div data-voice-hearing="" className="contents">
    {settings ? <SettingRow title={label} subtitle={reason} leading={<span aria-hidden="true" />}>{toggle}</SettingRow> :
      <div className="flex items-center justify-between gap-3 px-3 py-2.5">
        <div className="min-w-0">
          <div className="text-[14px] font-medium text-ink">{label}</div>
          {reason && <div className="mt-0.5 text-[12px] leading-4 text-ink-secondary">{reason}</div>}
        </div>
        {toggle}
      </div>}
    {enabled && !scribe && <TinyLanguagePicker />}
  </div>;
}
