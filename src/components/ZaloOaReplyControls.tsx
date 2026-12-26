import { useEffect, useRef, useState } from "react";
import { t } from "@/lib/i18n";
import { api } from "@/state/api";

type Event = { messageId: string; text: string; timestamp: number };
type Preview = { actionId: string; digest: string; text: string; source: { sourceId: string; senderId: string; sourceText: string } };

/** Explicit owner approval is required for every outbound OA message. */
export function ZaloOaReplyControls({ appId, accountId, grantId, events, onResult }: { appId: string; accountId: string; grantId: string; events: Event[]; onResult?: () => void }) {
  const pending = useRef<AbortController | null>(null);
  const [sourceId, setSourceId] = useState(""), [text, setText] = useState(""), [preview, setPreview] = useState<Preview>();
  const [confirmed, setConfirmed] = useState(false), [busy, setBusy] = useState(false), [notice, setNotice] = useState<"" | "zaloOaReply.unavailable" | "zaloOaReply.unknown" | "zaloOaReply.acknowledged">("");
  const [locked, setLocked] = useState(false);
  useEffect(() => () => { pending.current?.abort(); }, []);
  async function send<T>(action: string, extra: object): Promise<T> {
    if (pending.current) throw Error("busy");
    const controller = new AbortController(); pending.current = controller; setBusy(true);
    try { return await api<T>("/api/zalo-oa/runtime", { method: "POST", mode: "same-origin", redirect: "error", cache: "no-store",
      body: JSON.stringify({ action, appId, accountId, grantId, ...extra }), signal: controller.signal, timeoutMs: 30000 }); }
    finally { if (pending.current === controller) { pending.current = null; if (!controller.signal.aborted) setBusy(false); } }
  }
  async function review() {
    if (!sourceId || !events.some(event => event.messageId === sourceId) || !text.trim()) return;
    try {
      const result = await send<Preview>("previewReply", { sourceId, text });
      if (result.source.sourceId !== sourceId || result.source.sourceText !== events.find(event => event.messageId === sourceId)?.text ||
          result.text !== text || !result.actionId || !result.digest) throw Error("changed");
      setPreview(result); setConfirmed(false); setNotice("");
    } catch { setNotice("zaloOaReply.unavailable"); }
  }
  async function approve() {
    if (!preview || !confirmed || locked) return;
    setLocked(true);
    try {
      const result = await send<{ state: string }>("sendReply", { sourceId: preview.source.sourceId, text: preview.text,
        actionId: preview.actionId, digest: preview.digest, confirmed: true, acknowledgePossibleFees: true });
      setNotice(result.state === "acknowledged" ? "zaloOaReply.acknowledged" : result.state === "unknown" ? "zaloOaReply.unknown" : "zaloOaReply.unavailable");
      if (result.state === "changed" || result.state === "identity-failed") setLocked(false);
    } catch { setNotice("zaloOaReply.unknown"); }
    setPreview(undefined);
    onResult?.();
  }
  return <section className="grid gap-2 rounded-md border border-hairline p-3">
    <h5 className="font-medium">{t("zaloOaReply.title")}</h5>
    <p className="text-xs text-ink-secondary">{t("zaloOaReply.fees")}</p>
    {!preview && !locked && <>
      <p>{t("zaloOaReply.choose")}</p>
      {events.map(event => <label key={event.messageId} className="break-words"><input type="radio" name={`oa-source-${grantId}`}
        disabled={busy} checked={sourceId === event.messageId} onChange={() => setSourceId(event.messageId)} /> {event.text}</label>)}
      <label>{t("zaloOaReply.message")}<textarea className="w-full min-w-0 rounded-md border border-hairline bg-card px-2 py-1 text-ink"
        maxLength={2000} value={text} disabled={busy} onChange={event => setText(event.target.value)} /></label>
      <button type="button" className="ui-button" disabled={busy || !sourceId || !text.trim()} onClick={() => void review()}>{t("zaloOaReply.review")}</button>
    </>}
    {preview && <><p>{t("zaloOaReply.recipient")}: {preview.source.senderId}</p>
      <p className="whitespace-pre-wrap break-words">{t("zaloOaReply.source")}: {preview.source.sourceText}</p>
      <p className="whitespace-pre-wrap break-words">{preview.text}</p>
      <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> {t("zaloOaReply.confirm")}</label>
      <button type="button" className="ui-button" disabled={busy || !confirmed} onClick={() => void approve()}>{t("zaloOaReply.send")}</button>
      <button type="button" className="ui-button" disabled={busy} onClick={() => { setPreview(undefined); setConfirmed(false); }}>{t("zaloOaReply.edit")}</button>
    </>}
    {notice && <p role={notice === "zaloOaReply.acknowledged" ? "status" : "alert"}>{t(notice)}</p>}
    {notice === "zaloOaReply.acknowledged" && <button type="button" className="ui-button" disabled={busy} onClick={() => {
      setSourceId(""); setText(""); setNotice(""); setLocked(false);
    }}>{t("zaloOaReply.another")}</button>}
  </section>;
}
