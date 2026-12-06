import { useEffect, useState } from "react";
import { t } from "@/lib/i18n";
import { api, ApiError } from "@/state/api";
import { Switch } from "./SettingsPrimitives";

type Grant = { scope: string; version: string | null; enabled: boolean };

export function PhoneTwinGrant({ device, name }: { device: string; name: string }) {
  const path = "/api/ai-twin/owner-phones/" + encodeURIComponent(device);
  const [state, setState] = useState<Grant>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setState(undefined);
    setFailed(false);
    void api<Grant>(path, { signal: controller.signal, background: true }).then(next => {
      if (!controller.signal.aborted) setState(next);
    }).catch(error => {
      if (!controller.signal.aborted && !(error instanceof ApiError && error.status === 404)) setFailed(true);
    });
    return () => controller.abort();
  }, [path, retry]);
  if (failed) return <button type="button" className="settings-quiet" onClick={() => setRetry(n => n + 1)}>{t("remote.devices.twinRetry")}</button>;
  if (!state) return null;
  async function toggle() {
    if (!state || busy) return;
    setBusy(true);
    try { setState(await api<Grant>(path, { method: "POST", body: JSON.stringify({ ...state, enabled: !state.enabled }) })); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  }
  return <div className="flex items-center justify-between gap-3">
    <div>
      <div className="text-[13px] leading-[18px] text-ink">{t("remote.devices.twinOwner")}</div>
      <div className="text-[12px] leading-4 text-ink-secondary">{t("remote.devices.twinOwnerDetail")}</div>
    </div>
    <Switch checked={state.enabled} disabled={busy} aria-label={t("remote.devices.twinOwnerAria", { name })} onClick={() => void toggle()} />
  </div>;
}
