import { useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { t } from "@/lib/i18n";
import { api } from "@/state/api";

const path = "/api/zalo-official/owner-qr";
const request = { mode: "same-origin", cache: "no-store", redirect: "error", timeoutMs: 15_000 } as const;
type Pending = { id: string; loginUrl: string; expires: number };

export function ZaloOwnerQr({ onConnection }: { onConnection: (id: string | undefined) => void }) {
  const [pending, setPending] = useState<Pending>();
  const [verifiedUntil, setVerifiedUntil] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const id = useRef<string | undefined>(undefined);
  const active = useRef<AbortController | null>(null);

  function cancel() {
    active.current?.abort(); active.current = null;
    const previous = id.current; id.current = undefined;
    setPending(undefined); setVerifiedUntil(undefined); setBusy(false); onConnection(undefined);
    if (previous) void api(path, { ...request, method: "POST", body: JSON.stringify({ action: "cancel", id: previous }) }).catch(() => {});
  }
  useEffect(() => {
    const hide = () => { if (document.visibilityState === "hidden") cancel(); };
    const scopeChanged = () => cancel();
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("startupbot-zalo-scope-changed", scopeChanged);
    return () => { document.removeEventListener("visibilitychange", hide); window.removeEventListener("startupbot-zalo-scope-changed", scopeChanged); active.current?.abort();
      const previous = id.current; id.current = undefined;
      if (previous) void api(path, { ...request, method: "POST", body: JSON.stringify({ action: "cancel", id: previous }) }).catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (!verifiedUntil) return;
    const timer = window.setTimeout(() => { cancel(); setFailed(true); }, Math.max(0, verifiedUntil - Date.now()));
    return () => window.clearTimeout(timer);
  }, [verifiedUntil]);
  useEffect(() => {
    if (!verifiedUntil || !id.current) return;
    const verifiedId = id.current;
    let stopped = false;
    let timer: number;
    let controller: AbortController;
    const check = () => {
      controller = new AbortController(); active.current = controller;
      void api<{ state: string; id?: string; expires?: number }>(path, { ...request, signal: controller.signal, method: "POST",
        body: JSON.stringify({ action: "check", id: verifiedId }) }).then(result => {
        if (stopped || controller.signal.aborted) return;
        if (result.state !== "verified" || result.id !== verifiedId || result.expires !== verifiedUntil) { cancel(); setFailed(true); return; }
        timer = window.setTimeout(check, 5000);
      }).catch(() => { if (!stopped && !controller.signal.aborted) { cancel(); setFailed(true); } })
        .finally(() => { if (active.current === controller) active.current = null; });
    };
    timer = window.setTimeout(check, 5000);
    return () => { stopped = true; window.clearTimeout(timer); controller?.abort(); };
  }, [verifiedUntil]);
  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(() => { cancel(); setFailed(true); }, Math.max(0, pending.expires - Date.now()));
    return () => window.clearTimeout(timer);
  }, [pending?.id, pending?.expires]);
  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(() => {
      if (Date.now() >= pending.expires) { cancel(); setFailed(true); return; }
      const controller = new AbortController(); active.current = controller;
      void api<{ state: string; id?: string; expires?: number }>(path, { ...request, signal: controller.signal, method: "POST",
        body: JSON.stringify({ action: "check", id: pending.id }) }).then(result => {
        if (controller.signal.aborted || id.current !== pending.id || Date.now() >= pending.expires) return;
        if (result.state === "verified" && result.id === pending.id && result.expires === pending.expires) {
          setPending(undefined); setVerifiedUntil(pending.expires); onConnection(pending.id);
          return;
        }
        if (result.state === "pending" || result.state === "busy") { setPending({ ...pending }); return; }
        cancel(); setFailed(true);
      }).catch(() => { if (!controller.signal.aborted) { cancel(); setFailed(true); } })
        .finally(() => { if (active.current === controller) active.current = null; });
    }, Math.min(2500, Math.max(0, pending.expires - Date.now())));
    return () => window.clearTimeout(timer);
  }, [pending]);

  async function begin() {
    if (busy || id.current) return;
    const controller = new AbortController(); active.current = controller;
    setBusy(true); setFailed(false);
    try {
      const result = await api<{ state: string; id: string; loginUrl: string; expires: number }>(path, {
        ...request, method: "POST", signal: controller.signal, body: JSON.stringify({ action: "begin" }),
      });
      if (controller.signal.aborted) return;
      const url = new URL(result.loginUrl);
      if (result.state !== "pending" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(result.id) ||
          !Number.isFinite(result.expires) || result.expires <= Date.now() || result.expires > Date.now() + 300_000 ||
          new TextEncoder().encode(result.loginUrl).length > 2000 || url.protocol !== "https:" || url.username || url.password || url.port ||
          !["zalo.me", "zaloapp.com", "zaloplatforms.com"].some(host => url.hostname === host || url.hostname.endsWith(`.${host}`))) throw Error();
      id.current = result.id;
      setPending({ id: result.id, loginUrl: result.loginUrl, expires: result.expires });
    } catch { if (!controller.signal.aborted) setFailed(true); }
    finally { if (active.current === controller) active.current = null; if (!controller.signal.aborted) setBusy(false); }
  }

  return <section className="mt-3 grid gap-2 border-t border-hairline pt-3 text-sm" aria-busy={busy}>
    <h4 className="font-medium">{t("zaloOwnerQr.title")}</h4>
    <p>{t("zaloOwnerQr.notice")}</p>
    {failed && <p role="alert">{t("zaloOwnerQr.failed")}</p>}
    {!pending && !verifiedUntil && <button type="button" className="ui-button justify-self-start" disabled={busy} onClick={() => void begin()}>{t("zaloOwnerQr.begin")}</button>}
    {pending && <><div className="w-fit rounded-lg bg-white p-3" aria-label={t("zaloOwnerQr.code")}><QRCodeSVG value={pending.loginUrl} size={180} /></div>
      <p role="status">{t("zaloOwnerQr.waiting")}</p></>}
    {verifiedUntil && <p role="status">{t("zaloOwnerQr.verified")}</p>}
    {(pending || verifiedUntil) && <button type="button" className="ui-button justify-self-start" onClick={cancel}>{t("zaloOwnerQr.cancel")}</button>}
  </section>;
}
