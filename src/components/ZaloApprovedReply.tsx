import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ZaloReplyPreview, ZaloReplySource } from "../../shared/zalo-approved-send";
import { t } from "@/lib/i18n";
import { api, ApiError } from "@/state/api";

const path = "/api/zalo-official/reply";
const request = { mode: "same-origin", cache: "no-store", redirect: "error", timeoutMs: 15_000 } as const;
const statusKeys = {
  unknown: "zaloSend.unknown", acknowledged: "zaloSend.acknowledged", changed: "zaloSend.changed",
  "identity-failed": "zaloSend.identityFailed", unavailable: "zaloSend.unavailable", empty: "zaloSend.empty",
  "local-failure": "zaloSend.localFailure",
  "local-busy": "zaloSend.localBusy", "local-rejected": "zaloSend.localRejected",
  "already-replied": "zaloSend.alreadyReplied",
} as const;

export function ZaloApprovedReply({ ownerLocalReplyPilot = false, connectionId }: { ownerLocalReplyPilot?: boolean; connectionId?: string }) {
  const pending = useRef<{ controller: AbortController; sending: boolean } | null>(null);
  const secret = useRef<HTMLInputElement>(null);
  const localSecret = useRef<HTMLInputElement>(null);
  const [source, setSource] = useState<ZaloReplySource>();
  const [ownerLocalEligible, setOwnerLocalEligible] = useState(false);
  const [preview, setPreview] = useState<ZaloReplyPreview>();
  const [text, setText] = useState("");
  const [notice, setNotice] = useState<keyof typeof statusKeys>();
  const [receipt, setReceipt] = useState<string>();
  const [busy, setBusy] = useState(false);
  function clear() {
    if (secret.current) secret.current.value = "";
    if (localSecret.current) localSecret.current.value = "";
    setSource(undefined); setOwnerLocalEligible(false); setPreview(undefined); setText(""); setReceipt(undefined);
  }
  function invalidate(notice?: "changed") {
    const active = pending.current;
    pending.current = null;
    active?.controller.abort();
    clear(); setBusy(false); setNotice(active?.sending ? "unknown" : notice);
  }
  useEffect(() => {
    function hide() { if (document.visibilityState === "hidden") invalidate(); }
    function scopeChanged() { invalidate("changed"); }
    window.addEventListener("startupbot-zalo-scope-changed", scopeChanged);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("startupbot-zalo-scope-changed", scopeChanged);
      document.removeEventListener("visibilitychange", hide);
      pending.current?.controller.abort();
    };
  }, []);
  useEffect(() => {
    if (!source) return;
    const until = Math.min(source.sourceExpires, preview?.expires ?? Infinity);
    const timer = window.setTimeout(() => invalidate("changed"), Math.max(0, Math.min(300_000, until - Date.now())));
    return () => window.clearTimeout(timer);
  }, [source, preview]);

  async function run(operation: (signal: AbortSignal) => Promise<void>, sending = false) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = { controller, sending };
    setBusy(true); setNotice(undefined);
    try { await operation(controller.signal); }
    catch { if (!controller.signal.aborted) { clear(); setNotice(sending ? "unknown" : "unavailable"); } }
    finally { if (pending.current?.controller === controller) pending.current = null; if (!controller.signal.aborted) setBusy(false); }
  }
  function read() {
    void run(async signal => {
      clear();
      const value = await api<{ source: ZaloReplySource | null; ownerLocalEligible?: boolean }>(path, { ...request, signal });
      if (signal.aborted) return;
      if (!value.source || value.source.sourceExpires <= Date.now()) return setNotice("empty");
      setSource(value.source); setOwnerLocalEligible(value.ownerLocalEligible === true);
      setReceipt(value.source.receiptId); setNotice(value.source.accountHeld ? "unknown" : value.source.delivery);
    });
  }
  function prepare(event: FormEvent) {
    event.preventDefault();
    if (!source || !text.trim()) return;
    void run(async signal => {
      const value = await api<ZaloReplyPreview>(path, { ...request, signal, method: "POST",
        body: JSON.stringify({ action: "preview", grantId: source.grantId, sourceId: source.sourceId, text }) });
      if (signal.aborted) return;
      if (value.text !== text || value.source?.grantId !== source.grantId || value.source.sourceId !== source.sourceId ||
          value.source.accountId !== source.accountId || value.source.senderId !== source.senderId ||
          value.source.conversationId !== source.conversationId || !value.digest || Math.min(value.expires, value.source.sourceExpires) <= Date.now()) throw Error();
      setPreview(value); setSource(value.source);
    });
  }
  function send(event: FormEvent) {
    event.preventDefault();
    const token = secret.current?.value.trim();
    if (secret.current) secret.current.value = "";
    if (!token || !preview || preview.expires <= Date.now()) return;
    const approved = preview;
    void run(async signal => {
      clear();
      const result = await api<{ status: "acknowledged" | "unknown" | "changed" | "identity-failed"; receiptId?: string }>(
        path, { ...request, signal, method: "POST", body: JSON.stringify({
          action: "send", approvedByOwner: true, token, grantId: approved.source.grantId, sourceId: approved.source.sourceId,
          actionId: approved.actionId, digest: approved.digest, text: approved.text,
        }) });
      if (signal.aborted) return;
      setNotice(Object.hasOwn(statusKeys, result.status) ? result.status : "unknown");
      if (result.status === "acknowledged") setReceipt(result.receiptId);
    }, true);
  }

  function sendLocal(event: FormEvent) {
    event.preventDefault();
    const token = localSecret.current?.value.trim();
    if (localSecret.current) localSecret.current.value = "";
    if ((!token && !connectionId) || !source) return;
    if (source.sourceExpires <= Date.now()) { invalidate("changed"); return; }
    const selected = source;
    void run(async signal => {
      clear();
      let result: { status: string; receiptId?: string };
      try {
        result = await api("/api/zalo-official/owner-local-reply", {
          ...request, timeoutMs: 75_000, signal, method: "POST", body: JSON.stringify({ ...(connectionId ? { connectionId } : { token }), approvedByOwner: true,
            grantId: selected.grantId, sourceId: selected.sourceId }),
        });
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ApiError && error.status === 409 && error.body?.error === "busy") return setNotice("local-busy");
        if (error instanceof ApiError && ["pilot-unavailable", "unconfigured", "invalid-action", "json-required", "connection-unavailable"].includes(String(error.body?.error)) &&
            [400, 403, 409, 415].includes(error.status)) return setNotice("local-rejected");
        throw error;
      }
      if (signal.aborted) return;
      const status = result.status === "unavailable" || result.status === "draft-unavailable" ? "local-failure" :
        Object.hasOwn(statusKeys, result.status) ? result.status as keyof typeof statusKeys : "unavailable";
      setNotice(status);
      if (result.status === "acknowledged" || result.status === "already-replied") setReceipt(result.receiptId);
    }, true);
  }

  return <section className="mt-2 grid gap-2 border-t border-hairline pt-3 text-sm" aria-busy={busy}>
    <h5 className="font-medium">{t("zaloSend.title")}</h5>
    <button type="button" className="ui-button justify-self-start" disabled={busy} onClick={read}>{t("zaloSend.open")}</button>
    {notice && <p role="status">{t(statusKeys[notice])}</p>}
    {receipt && <p>{t("zaloSend.receipt", { id: receipt })}</p>}
    {source && <div className="grid gap-1">
      <p>{t("zaloSend.destination", { bot: source.accountId, sender: source.senderId, chat: source.conversationId })}</p>
      <p>{t("zaloSend.source", { id: source.sourceId, time: new Date(source.sourceTime).toLocaleString() })}</p>
      <blockquote className="whitespace-pre-wrap break-words border-s-2 border-hairline ps-2">{source.sourceText}</blockquote>
    </div>}
    {source && !source.delivery && !source.accountHeld && !preview && <form onSubmit={prepare} className="grid gap-2">
      <label className="grid gap-1">{t("zaloSend.draft")}
        <textarea className="rounded-md border border-hairline bg-card p-2" maxLength={2000} required value={text}
          disabled={busy} onChange={e => setText(e.target.value)} /></label>
      <button className="ui-button justify-self-start" type="submit" disabled={busy || !text.trim()}>{t("zaloSend.preview")}</button>
    </form>}
    {ownerLocalReplyPilot && ownerLocalEligible && source && !source.delivery && !source.accountHeld && !preview && !text && <form onSubmit={sendLocal} autoComplete="off" className="grid gap-2 border-t border-hairline pt-2">
      <p>{t("zaloSend.localNotice")}</p>
      {!connectionId && <label className="grid gap-1">{t("zaloOfficial.token")}<input type="password" ref={localSecret} autoComplete="off" spellCheck={false}
        maxLength={289} required disabled={busy} className="rounded-md border border-hairline bg-card px-2 py-1" /></label>}
      <button type="submit" className="ui-button justify-self-start" disabled={busy}>{t("zaloSend.localSend")}</button>
    </form>}
    {preview && <form onSubmit={send} autoComplete="off" className="grid gap-2">
      <p>{t("zaloSend.review")}</p>
      <pre className="whitespace-pre-wrap break-words rounded border border-hairline p-2">{preview.text}</pre>
      <p>{t("zaloSend.expires", { time: new Date(preview.expires).toLocaleString(), id: preview.actionId })}</p>
      <label className="grid gap-1">{t("zaloOfficial.token")}<input type="password" ref={secret} autoComplete="off" spellCheck={false}
        maxLength={289} required className="rounded-md border border-hairline bg-card px-2 py-1" /></label>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="ui-button" onClick={() => setPreview(undefined)}>{t("zaloSend.edit")}</button>
        <button type="submit" className="ui-button" disabled={busy}>{t("zaloSend.confirm")}</button>
      </div>
    </form>}
  </section>;
}
