import { ActionIcon } from "@/components/ActionIcon";
import { serverFetch } from "@/lib/relay-server";
import { useEffect, useRef, useState } from "react";
import { t } from "@/lib/i18n";
import { api, ApiError } from "@/state/api";
import { ZaloPersonalRuntime } from "./ZaloPersonalRuntime";

const path = "/api/zalo-personal/login";
const request = { mode: "same-origin", cache: "no-store", redirect: "error", timeoutMs: 15000 } as const;
type Status = { state: "waiting" | "scanned" | "review" | "saving" | "saved" | "expired" | "failed"; qr?: string; accountId?: string; name?: string };

export function ZaloPersonalLogin() {
  const [available, setAvailable] = useState(false), [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState<string>(), [status, setStatus] = useState<Status>(), [confirmed, setConfirmed] = useState(false);
  const [accounts, setAccounts] = useState<string[]>([]), [removeTarget, setRemoveTarget] = useState<string>();
  const id = useRef<string | undefined>(undefined), active = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    if (!["127.0.0.1", "localhost", "[::1]"].includes(window.location.hostname)) return;
    const controller = new AbortController();
    void serverFetch(path, { ...request, signal: controller.signal }).then(async response => {
      if (!response.ok) return;
      const data: unknown = await response.json();
      if (!data || typeof data !== "object" || !("accounts" in data) || !Array.isArray(data.accounts) || data.accounts.length > 32 ||
        data.accounts.some(account => typeof account !== "string" || !/^[1-9][0-9]{0,31}$/.test(account))) return;
      if (!controller.signal.aborted) { setAccounts(data.accounts); setAvailable(true); }
    }).catch(() => {});
    return () => { controller.abort(); active.current?.abort();
      if (id.current) void api(path, { ...request, method: "POST", body: JSON.stringify({ action: "cancel", id: id.current }) }).catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (!attempt || status?.state === "review" || status?.state === "saved" || status?.state === "failed" || status?.state === "expired") return;
    const controller = new AbortController(); let timer: number;
    const check = () => { void api<Status>(path, { ...request, signal: controller.signal, method: "POST", body: JSON.stringify({ action: "status", id: attempt }) })
      .then(value => {
        if (controller.signal.aborted || id.current !== attempt) return;
        if (value.qr && (value.qr.length > 256022 || !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(value.qr))) throw Error();
        if (value.accountId && !/^[1-9][0-9]{0,31}$/.test(value.accountId)) throw Error();
        if (value.name && (typeof value.name !== "string" || value.name.length > 128 || /[\p{Cc}\p{Cf}]/u.test(value.name))) throw Error();
        setFailed(false); setStatus(value);
        if (value.state === "waiting" || value.state === "scanned") timer = window.setTimeout(check, 2000);
      }).catch(error => {
        if (controller.signal.aborted || id.current !== attempt) return;
        setFailed(true);
        if (error instanceof ApiError && (error.status === 403 || error.status === 409)) setStatus({ state: error.status === 409 ? "expired" : "failed" });
        else timer = window.setTimeout(check, 2000);
      }); };
    check(); return () => { controller.abort(); window.clearTimeout(timer); };
  }, [attempt, status?.state]);
  async function begin() {
    if (busy) return;
    const controller = new AbortController(); active.current = controller; setBusy(true); setFailed(false); setConfirmed(false);
    try {
      const result = await api<{ id: string }>(path, { ...request, signal: controller.signal, method: "POST", body: JSON.stringify({ action: "begin" }) });
      if (controller.signal.aborted) return;
      if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(result.id)) throw Error();
      id.current = result.id; setAttempt(result.id); setStatus({ state: "waiting" });
    } catch { if (!controller.signal.aborted) setFailed(true); }
    finally { if (active.current === controller) active.current = undefined; if (!controller.signal.aborted) setBusy(false); }
  }
  async function save() {
    if (!attempt || !status?.accountId || !confirmed || busy) return;
    const controller = new AbortController(); active.current = controller; setBusy(true); setFailed(false);
    try {
      await api(path, { ...request, signal: controller.signal, method: "POST", body: JSON.stringify({ action: "save", id: attempt, accountId: status.accountId }) });
      if (!controller.signal.aborted) { setAccounts(current => [...new Set([...current, status.accountId!])]); setStatus({ state: "saved", accountId: status.accountId }); }
    } catch {
      if (!controller.signal.aborted) {
        try {
          const next = await api<Status>(path, { ...request, signal: controller.signal, method: "POST", body: JSON.stringify({ action: "status", id: attempt }) });
          if (controller.signal.aborted) return;
          if (next.state === "saved" && next.accountId === status.accountId) setAccounts(current => [...new Set([...current, status.accountId!])]);
          if ((next.state === "review" || next.state === "saved") && next.accountId === status.accountId) setStatus(next);
          else if (next.state === "failed" || next.state === "expired") setStatus(next);
          else setStatus({ state: "failed" });
          setFailed(next.state !== "saved" || next.accountId !== status.accountId);
        } catch { if (!controller.signal.aborted) { setStatus({ state: "failed" }); setFailed(true); } }
        if (!controller.signal.aborted) setConfirmed(false);
      }
    }
    finally { if (active.current === controller) active.current = undefined; if (!controller.signal.aborted) setBusy(false); }
  }
  function cancel() {
    if (busy) return;
    const previous = id.current; id.current = undefined; setAttempt(undefined); setStatus(undefined); setConfirmed(false); setFailed(false);
    if (previous) void api(path, { ...request, method: "POST", body: JSON.stringify({ action: "cancel", id: previous }) }).catch(() => {});
  }
  async function remove(accountId: string) {
    if (removeTarget !== accountId || busy) return;
    setBusy(true); setFailed(false);
    try {
      await api(path, { ...request, method: "POST", body: JSON.stringify({ action: "remove", accountId, confirmed: true }) });
      setAccounts(current => current.filter(row => row !== accountId)); setRemoveTarget(undefined);
      if (status?.accountId === accountId) { id.current = undefined; setAttempt(undefined); setStatus(undefined); setConfirmed(false); }
    } catch { setFailed(true); } finally { setBusy(false); }
  }
  if (!available) return null;
  return <section className="mt-3 grid gap-2 border-t border-hairline pt-3 text-sm" aria-busy={busy}>
    <h4 className="font-medium">{t("zaloPersonal.title")}</h4><p>{t("zaloPersonal.notice")}</p>
    {accounts.length > 0 && <><p>{t("zaloPersonal.savedAccounts")}</p><p>{t("zaloPersonal.removeNotice")}</p>
      {accounts.map(accountId => <div key={accountId} className="flex flex-wrap items-center gap-2"><span>{accountId}</span>
        <label><input type="checkbox" checked={removeTarget === accountId} onChange={event => setRemoveTarget(event.target.checked ? accountId : undefined)} /> {t("zaloPersonal.removeConfirm")} {accountId}</label>
        <button type="button" className="ui-button" disabled={busy || removeTarget !== accountId} onClick={() => void remove(accountId)} aria-label={`${t("zaloPersonal.remove")} ${accountId}`}>{t("zaloPersonal.remove")}</button></div>)}</>}
    {failed && <p role="alert">{t("zaloPersonal.failed")}</p>}
    {!attempt && <button type="button" className="ui-button justify-self-start" disabled={busy} onClick={() => void begin()}>{t("zaloPersonal.begin")}</button>}
    {status?.qr && <img className="w-48 rounded-lg bg-white p-2" src={status.qr} alt={t("zaloPersonal.qr")} />}
    {(status?.state === "waiting" || status?.state === "scanned") && <p role="status">{t("zaloPersonal.waiting")}</p>}
    {status?.state === "review" && <><p>{status.name && <strong>{status.name} </strong>}{t("zaloPersonal.account")} {status.accountId}</p>
      <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> {t("zaloPersonal.confirm")}</label>
      <button type="button" className="ui-button justify-self-start" disabled={busy || !confirmed} onClick={() => void save()}>{t("zaloPersonal.save")}</button></>}
    {status?.state === "saved" && <p role="status">{t("zaloPersonal.saved")}</p>}
    {!failed && (status?.state === "failed" || status?.state === "expired") && <p role="alert">{t("zaloPersonal.failed")}</p>}
    {attempt && <button type="button" className="ui-button justify-self-start" disabled={busy} onClick={cancel} title={t("zaloPersonal.close")}><ActionIcon label={t("zaloPersonal.close")} name="X" /></button>}
    {accounts.length > 0 && <ZaloPersonalRuntime accounts={accounts} />}
  </section>;
}
