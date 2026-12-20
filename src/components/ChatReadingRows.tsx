import { useEffect, useRef, useState } from "react";
import { Check, ImagePlus, RotateCcw } from "lucide-react";
import { t } from "@/lib/i18n";
import { applyZoom, choosePaper, paperColors, zoomSteps, type Paper } from "@/lib/chat-paper";
import { SettingRow } from "./SettingsPrimitives";
import { Select } from "./Select";

export function AppZoomRow() {
  const zoom = window.ogb?.appZoom;
  const [percent, setPercent] = useState(() => zoom?.() ?? 100);
  useEffect(() => {
    const update = () => setPercent(zoom?.() ?? 100);
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [zoom]);
  if (!zoom) return null;
  return <SettingRow title={t("native.role.zoom")}>
    <Select size="sm" className="w-full max-w-[240px]" value={percent} aria-label={t("native.role.zoom")}
      onChange={event => { applyZoom(Number(event.target.value)); setPercent(zoom()); }}>
      {!zoomSteps.includes(percent) && <option disabled value={percent}>{percent}%</option>}
      {zoomSteps.map(step => <option key={step} value={step}>{step}%</option>)}
    </Select>
  </SettingRow>;
}

export function ChatPaperRow() {
  const input = useRef<HTMLInputElement>(null);
  const read = () => document.documentElement.dataset.chatPaper ?? "default";
  const [paper, setPaper] = useState(read);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const sync = () => setPaper(read());
    window.addEventListener("startupbot-reading", sync);
    sync();
    return () => window.removeEventListener("startupbot-reading", sync);
  }, []);
  async function choose(value: Exclude<Paper, "photo"> | File) {
    setError("");
    setSaving(true);
    try { await choosePaper(value); }
    catch (cause) {
      const reason = cause instanceof Error ? cause.message : "";
      setError(t(reason === "tooLarge" ? "settings.profile.avatar.tooLarge" : reason === "tooLargeDimensions"
        ? "settings.profile.avatar.tooLargeDimensions" : "settings.profile.avatar.saveError"));
    } finally { setSaving(false); }
  }
  return <>
    <SettingRow className="[&_[data-settings-control]]:max-w-full" title={t("settings.customThemes.canvas")} message={error || undefined}>
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-1">
        <div className="flex flex-wrap">
        {(Object.keys(paperColors) as (keyof typeof paperColors)[]).map(name => (
          <button type="button" key={name} aria-label={t(`mascotColor.${name}`)} title={t(`mascotColor.${name}`)}
            aria-pressed={name === paper} className="flex size-9 items-center justify-center rounded-full" disabled={saving}
            onClick={() => void choose(name)}>
            <span className="grid size-6 place-items-center rounded-full" style={{ backgroundColor: paperColors[name] }}>
              {name === paper && <Check size={16} className="rounded-full bg-panel text-ink" />}
            </span>
          </button>
        ))}
        </div>
        <div className="flex flex-wrap items-center gap-1">
        <input ref={input} type="file" hidden accept="image/png,image/jpeg,image/webp" onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void choose(file);
        }} />
        <button type="button" className="ui-button ui-button-sm" disabled={saving} onClick={() => input.current?.click()}>
          <ImagePlus size={16} />{t("settings.profile.avatar.choose")}
        </button>
        <button type="button" className="ui-button ui-button-sm" disabled={saving || paper === "default"}
          aria-label={t("engines.reset")} title={t("engines.reset")} onClick={() => void choose("default")}><RotateCcw size={16} /></button>
        </div>
      </div>
    </SettingRow>
    <div className="p-3"><div data-reading-preview="" className="rounded-xl bg-app p-4 text-ink">
      <div className="w-fit rounded-2xl bg-panel px-4 py-2" style={{ maxWidth: "var(--chat-bubble-pct, 100%)" }}>{t("settings.chatTextSize.line")}</div>
    </div></div>
  </>;
}
