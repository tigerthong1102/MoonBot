import { useEffect, useRef, useState } from "react";
import { t } from "@/lib/i18n";
import { api, ApiError } from "@/state/api";

export function MessagesAccess({ path, busy, onDenied }: { path: string; busy: boolean; onDenied?(): void }) {
  const [result, setResult] = useState<"ready" | "unavailable" | "unsupported" | "checking" | "denied">();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function inspect() {
    if (busy || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setResult("checking");
    try {
      const { access } = await api<{ access: string }>(path, { method: "POST", signal: controller.signal,
        headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "sms-access" }) });
      if (!controller.signal.aborted) setResult(access === "ready" || access === "unsupported" ? access : "unavailable");
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError && error.status === 403) {
        onDenied?.();
        setResult("denied");
      } else setResult("unavailable");
    } finally { if (request.current === controller) request.current = null; }
  }
  const description = {
    ready: onDenied ? "imessage.accessReady" : "sms.accessReady",
    denied: "imessage.ownerOnly",
    checking: "settings.customThemes.loading",
    unavailable: onDenied ? "imessage.access" : "sms.access",
    unsupported: "sms.unsupported",
  } as const;
  return <div className="flex flex-wrap items-center gap-2">
    <button type="button" className="ui-button" disabled={busy || result === "checking"} onClick={() => void inspect()}>
      {t("sms.checkAccess")}</button>
    {result && <span role="status" className="text-ink-secondary">
      {t(description[result])}</span>}
  </div>;
}
