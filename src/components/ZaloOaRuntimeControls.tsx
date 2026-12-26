import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "@/lib/i18n";
import { api } from "@/state/api";
import { ZaloOaReplyControls } from "./ZaloOaReplyControls";

type Grant = { grantId: string; senderId: string; retentionDays: number };
type Status = { url: string; candidates: string[]; grants: Grant[]; replyAvailable?: boolean; replyHeld?: boolean };
type Event = { messageId: string; text: string; timestamp: number };

/** Explicitly activated local test receiver, scoped to one verified OA. */
export function ZaloOaRuntimeControls({ appId, accountId }: { appId: string; accountId: string }) {
  const pending = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<Status>();
  const [consent, setConsent] = useState(false), [loss, setLoss] = useState(false);
  const [candidate, setCandidate] = useState(""), [approved, setApproved] = useState(false);
  const [grantId, setGrantId] = useState(""), [revoke, setRevoke] = useState(false);
  const [events, setEvents] = useState<Event[]>(), [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const send = useCallback(async <T,>(action: string, extra: object = {}): Promise<T> => {
    if (pending.current) throw Error("busy");
    const controller = new AbortController(); pending.current = controller; setBusy(true); setFailed(false);
    try { const result = await api<T>("/api/zalo-oa/runtime", { method: "POST", mode: "same-origin", redirect: "error", cache: "no-store",
      body: JSON.stringify({ action, appId, accountId, ...extra }), signal: controller.signal, timeoutMs: 30000 });
      controller.signal.throwIfAborted();
      return result;
    }
    finally { if (pending.current === controller) { pending.current = null; if (!controller.signal.aborted) setBusy(false); } }
  }, [appId, accountId]);
  const check = useCallback(async () => {
    const result = await send<Status | { state: string }>("status");
    setStatus("url" in result ? result : undefined);
  }, [send]);
  useEffect(() => {
    let active = true;
    void check().catch(() => { if (active) setFailed(true); });
    return () => { active = false; pending.current?.abort(); pending.current = null; setBusy(false); };
  }, [check]);
  useEffect(() => {
    if (grantId && !status?.grants.some(grant => grant.grantId === grantId)) {
      setGrantId(""); setEvents(undefined); setRevoke(false);
    }
    if (candidate && !status?.candidates.includes(candidate)) { setCandidate(""); setApproved(false); }
  }, [status, grantId, candidate]);
  useEffect(() => {
    function hide() {
      if (document.visibilityState !== "hidden") return;
      pending.current?.abort(); pending.current = null;
      setBusy(false); setGrantId(""); setEvents(undefined); setRevoke(false);
      setCandidate(""); setApproved(false); setConsent(false); setLoss(false);
    }
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, []);
  async function act(action: string, extra: object = {}) {
    try {
      await send(action, extra);
      if (action === "stop") { setStatus(undefined); setEvents(undefined); }
      else { await check(); if (action === "approve") { setCandidate(""); setApproved(false); } }
    } catch { setFailed(true); }
  }
  async function read(next = false) {
    const last = next ? events?.at(-1) : undefined;
    setEvents(undefined);
    try { const result = await send<{ events: Event[] }>("read", { grantId, ...(last ? { after: { timestamp: last.timestamp, messageId: last.messageId } } : {}) }); setEvents(result.events); }
    catch { setFailed(true); }
  }
  return <section className="grid gap-2 rounded-md border border-hairline p-3">
    <h4 className="font-medium">{t("zaloOaRuntime.title")}</h4>
    <p className="text-xs text-ink-secondary">{t("zaloOaRuntime.intro")}</p>
    {!status ? <>
      <label><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} /> {t("zaloOaRuntime.consent")}</label>
      <label><input type="checkbox" checked={loss} onChange={e => setLoss(e.target.checked)} /> {t("zaloOaRuntime.loss")}</label>
      <button type="button" className="ui-button" disabled={busy || !consent || !loss} onClick={() => void act("activate", { consent: true, acceptFirstMessageLoss: true })}>{t("zaloOaRuntime.activate")}</button>
    </> : <>
      <p className="break-all">{t("zaloOaRuntime.address")}: {status.url}</p>
      <button type="button" className="ui-button" disabled={busy} onClick={() => void check().catch(() => setFailed(true))}>{t("zaloOaRuntime.check")}</button>
      <p>{t("zaloOaRuntime.pending")}</p>
      {status.candidates.length === 0 && <p>{t("zaloOaRuntime.noPending")}</p>}
      {status.candidates.map(id => <label key={id}><input type="radio" name={`oa-candidate-${appId}`} checked={candidate === id} onChange={() => { setCandidate(id); setApproved(false); }} /> {id}</label>)}
      {candidate && status.candidates.includes(candidate) && <><label><input type="checkbox" checked={approved} onChange={e => setApproved(e.target.checked)} /> {t("zaloOaRuntime.approveConfirm")}</label>
        <button type="button" className="ui-button" disabled={busy || !approved} onClick={() => void act("approve", { senderId: candidate, retentionDays: 7, confirmed: true })}>{t("zaloOaRuntime.approve")} (7 {t("zaloOaRuntime.days")})</button></>}
      <p>{t("zaloOaRuntime.grants")}</p>
      {status.grants.map(grant => <label key={grant.grantId}><input type="radio" name={`oa-grant-${appId}`} disabled={busy} checked={grantId === grant.grantId} onChange={() => { setGrantId(grant.grantId); setEvents(undefined); setRevoke(false); }} /> {grant.senderId} ({grant.retentionDays} {t("zaloOaRuntime.days")})</label>)}
      {grantId && status.grants.some(grant => grant.grantId === grantId) && <><button type="button" className="ui-button" disabled={busy} onClick={() => void read()}>{t("zaloOaRuntime.read")}</button>
        {events && <ul>{events.map(event => <li className="whitespace-pre-wrap break-words" key={event.messageId}>{event.text}</li>)}</ul>}
        {status.replyHeld && <p role="alert">{t("zaloOaReply.unknown")}</p>}
        {status.replyAvailable && !status.replyHeld && events && events.length > 0 && <ZaloOaReplyControls key={grantId}
          {...{ appId, accountId, grantId, events }} onResult={() => { void check().catch(() => setFailed(true)); }} />}
        {events?.length === 100 && <button type="button" className="ui-button" disabled={busy} onClick={() => void read(true)}>{t("zaloOaRuntime.next")}</button>}
        <label><input type="checkbox" checked={revoke} onChange={e => setRevoke(e.target.checked)} /> {t("zaloOaRuntime.revokeConfirm")}</label>
        <button type="button" className="ui-button" disabled={busy || !revoke} onClick={() => { void act("revoke", { grantId, confirmed: true }); setGrantId(""); setEvents(undefined); setRevoke(false); }}>{t("zaloOaRuntime.revoke")}</button></>}
      <button type="button" className="ui-button" disabled={busy} onClick={() => void act("stop")}>{t("zaloOaRuntime.stop")}</button>
    </>}
    {!status && <p className="text-xs">{t("zaloOaRuntime.stopped")}</p>}
    {failed && <p role="alert">{t("zaloOaRuntime.failed")}</p>}
  </section>;
}
