import { useEffect, useRef, useState } from "react";
import { t } from "@/lib/i18n";
import { api } from "@/state/api";

const path = "/api/zalo-official/owner-runtime";
type Props = { accountId: string; grantId: string; connectionId?: string };

/** This control is available only while the desktop owner has an explicitly verified session. */
export function ZaloOwnerRuntimeControls({ accountId, grantId, connectionId }: Props) {
  const [status, setStatus] = useState("checking");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const revision = useRef(0);
  const changing = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => {
      if (changing.current) return;
      const started = ++revision.current;
      void api<{ state: string }>(path, { method: "POST", mode: "same-origin", cache: "no-store", redirect: "error",
        signal: controller.signal, timeoutMs: 5000, body: JSON.stringify({ action: "status", accountId }) })
        .then(value => { if (!controller.signal.aborted && revision.current === started) { setStatus(value.state); setFailed(false); } })
        .catch(() => { if (!controller.signal.aborted && revision.current === started) setFailed(true); });
    };
    refresh(); const timer = window.setInterval(refresh, 3000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [accountId]);
  async function change(action: "start" | "stop") {
    if (changing.current || (action === "start" && !consent)) return;
    changing.current = true; revision.current++; setBusy(true); setFailed(false);
    try {
      const result = await api<{ state: string }>(path, { method: "POST", mode: "same-origin", cache: "no-store", redirect: "error", timeoutMs: action === "start" ? 20_000 : 5000,
        body: JSON.stringify(action === "start" ? { action, accountId, grantId, ...(connectionId ? { connectionId } : {}), consent: true } : { action, accountId }) });
      setStatus(result.state); setConsent(false);
    } catch { setFailed(true); }
    finally { changing.current = false; revision.current++; setBusy(false); }
  }
  const active = status === "running" || status === "stopping";
  const attention = !["checking", "stopped", "disabled", "running", "stopping"].includes(status);
  return <div className="grid gap-2 rounded-lg border border-hairline p-3">
    <p>{t(connectionId ? "zaloRuntime.limit" : "zaloRuntime.savedLimit")}</p>
    <p role="status">{t(status === "checking" ? "zaloOfficial.checking" : active ? "zaloRuntime.running" : attention ? "zaloRuntime.attention" : "zaloRuntime.stopped")}</p>
    {failed && <p role="alert">{t("zaloRuntime.failed")}</p>}
    {!active && <label className="flex items-start gap-2"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />{t("zaloRuntime.consent")}</label>}
    <button type="button" className="ui-button justify-self-start" disabled={busy || status === "checking" || status === "stopping" || (!active && !consent)}
      onClick={() => void change(active ? "stop" : "start")}>{t(active ? "zaloRuntime.stop" : "zaloRuntime.start")}</button>
  </div>;
}
