import { useEffect, useRef, useState, type FormEvent } from "react";
import { t } from "@/lib/i18n";
import { api } from "@/state/api";
import { ZaloOaRuntimeControls } from "./ZaloOaRuntimeControls";
import { Select } from "./Select";

const path = "/api/zalo-oa/connection";
const localRequest = { mode: "same-origin", redirect: "error", cache: "no-store" } as const;
type Review = { id: string; identity: { accountId: string; name: string } };
type Connection = { appId: string; accountId: string };

/** A local owner-only experiment; it never enables message sending. */
export function ZaloOaPilot() {
  const appId = useRef<HTMLInputElement>(null), appSecret = useRef<HTMLInputElement>(null);
  const webhookSecret = useRef<HTMLInputElement>(null), redirectUri = useRef<HTMLInputElement>(null), callback = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null), started = useRef(false), expectedRedirect = useRef(""), selectedApp = useRef("");
  const [available, setAvailable] = useState(false), [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const [link, setLink] = useState(""), [review, setReview] = useState<Review>(), [confirmed, setConfirmed] = useState(false);
  const [saved, setSaved] = useState<Connection>(), [connections, setConnections] = useState<Connection[]>([]), [removeConfirmed, setRemoveConfirmed] = useState(false);
  const [refreshed, setRefreshed] = useState(false), [removed, setRemoved] = useState(false);
  useEffect(() => {
    if (!["127.0.0.1", "localhost", "[::1]"].includes(window.location.hostname)) return;
    const controller = new AbortController();
    // A disabled pilot returns 403; use fetch here so that does not invalidate the owner's session.
    void fetch(path, { ...localRequest, signal: controller.signal }).then(async res => {
      if (!res.ok) return;
      const data: unknown = await res.json();
      if (!data || typeof data !== "object" || !("connections" in data) || !Array.isArray(data.connections) || data.connections.length > 32 ||
        data.connections.some((row: Connection) => !row || typeof row.appId !== "string" || typeof row.accountId !== "string" ||
          !/^[0-9]{1,32}$/.test(row.appId) || !/^[0-9]{1,32}$/.test(row.accountId))) return;
      const list = data.connections.map((row: Connection) => ({ appId: row.appId, accountId: row.accountId }));
      if (!controller.signal.aborted) { setConnections(list); setSaved(list[0]); setAvailable(true); }
    }).catch(() => {});
    return () => {
      controller.abort(); pending.current?.abort();
      if (started.current) void fetch(path, { ...localRequest, method: "POST", keepalive: true,
        headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "cancel" }) }).catch(() => {});
    };
  }, []);
  async function send<T>(body: object): Promise<T> {
    if (pending.current) throw Error("busy");
    const controller = new AbortController(); pending.current = controller; setBusy(true); setFailed(false);
    try { return await api<T>(path, { ...localRequest, method: "POST", body: JSON.stringify(body), signal: controller.signal, timeoutMs: 30_000 }); }
    finally { pending.current = null; if (!controller.signal.aborted) setBusy(false); }
  }
  async function start(event: FormEvent) {
    event.preventDefault();
    if (!appId.current || !appSecret.current || !webhookSecret.current || !redirectUri.current) return;
    const body = { action: "start", appId: appId.current.value.trim(), appSecret: appSecret.current.value,
      webhookSecret: webhookSecret.current.value, redirectUri: redirectUri.current.value.trim() };
    appSecret.current.value = ""; webhookSecret.current.value = "";
    try {
      const result = await send<{ authorizationUrl: string }>(body), url = new URL(result.authorizationUrl);
      started.current = true;
      const redirect = new URL(body.redirectUri).href;
      if (url.origin !== "https://oauth.zaloapp.com" || url.pathname !== "/v4/oa/permission" ||
        url.searchParams.get("redirect_uri") !== redirect || url.searchParams.get("app_id") !== body.appId ||
        !url.searchParams.get("state") || !url.searchParams.get("code_challenge")) throw Error("invalid-provider");
      expectedRedirect.current = redirect; selectedApp.current = body.appId; setRemoved(false); setLink(url.href);
    } catch {
      if (started.current) { try { await send({ action: "cancel" }); started.current = false; } catch {} }
      setFailed(true);
    }
  }
  async function check(event: FormEvent) {
    event.preventDefault();
    if (!callback.current) return;
    const raw = callback.current.value.trim(); callback.current.value = "";
    try {
      const url = new URL(raw);
      if (url.origin + url.pathname !== expectedRedirect.current || url.hash) throw Error("invalid-callback");
      const result = await send<Review>({ action: "prepare", callback: url.search });
      if (!result.id || !result.identity?.accountId || !result.identity.name) throw Error("invalid-account");
      setLink(""); setReview(result);
    } catch { setFailed(true); }
  }
  async function approve() {
    if (!review || !confirmed) return;
    try {
      const result = await send<{ accountId: string }>({ action: "approve", id: review.id, accountId: review.identity.accountId });
      if (result.accountId !== review.identity.accountId) throw Error("invalid-account");
      const connection = { appId: selectedApp.current, accountId: result.accountId };
      started.current = false; setConnections(current => [...current, connection]); setSaved(connection); setReview(undefined);
    } catch { setFailed(true); }
  }
  async function cancel() {
    try { await send({ action: "cancel" }); } catch { setFailed(true); return; }
    started.current = false; setLink(""); setReview(undefined); setConfirmed(false); setSaved(undefined);
  }
  async function refresh() {
    if (!saved) return;
    try {
      const result = await send<{ state: string }>({ action: "refresh", ...saved });
      if (result.state !== "rotated") throw Error("refresh-unavailable");
      setRefreshed(true);
    } catch { setFailed(true); }
  }
  async function remove() {
    if (!saved || !removeConfirmed) return;
    try {
      const result = await send<{ state: string }>({ action: "disconnect", ...saved, confirmed: true });
      if (result.state !== "removed") throw Error("remove-unavailable");
      const remaining = connections.filter(row => row.appId !== saved.appId || row.accountId !== saved.accountId);
      setConnections(remaining); setSaved(remaining[0]); setRemoveConfirmed(false); setRefreshed(false); setRemoved(true);
    } catch { setFailed(true); }
  }
  if (!available) return null;
  const field = "w-full min-w-0 rounded-md border border-hairline bg-card px-2 py-1 text-ink";
  return <section className="rounded-xl bg-card p-4 grid gap-2">
    <h3 className="text-sm font-medium text-ink">{t("zaloOaPilot.title")}</h3>
    <p className="text-xs text-ink-secondary">{t("zaloOaPilot.intro")}</p>
    {!link && !review && !saved && <form onSubmit={start} autoComplete="off" className="grid gap-2">
      <label>{t("zaloOaPilot.appId")}<input ref={appId} required className={field} /></label>
      <label>{t("zaloOaPilot.appSecret")}<input ref={appSecret} type="password" autoComplete="off" required className={field} /></label>
      <label>{t("zaloOaPilot.webhookSecret")}<input ref={webhookSecret} type="password" autoComplete="off" required className={field} /></label>
      <label>{t("zaloOaPilot.redirect")}<input ref={redirectUri} type="url" required className={field} /></label>
      <button className="ui-button" disabled={busy}>{t("zaloOaPilot.start")}</button>
    </form>}
    {link && <form onSubmit={check} autoComplete="off" className="grid gap-2">
      <a className="ui-button" href={link} target="_blank" rel="noopener noreferrer">{t("zaloOaPilot.open")}</a>
      <label>{t("zaloOaPilot.callback")}<input ref={callback} type="url" autoComplete="off" required className={field} /></label>
      <button className="ui-button" disabled={busy}>{t("zaloOaPilot.check")}</button>
    </form>}
    {review && <div className="grid gap-2"><p>{review.identity.name} ({review.identity.accountId})</p>
      <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> {t("zaloOaPilot.confirm")}</label>
      <button type="button" className="ui-button" disabled={busy || !confirmed} onClick={() => void approve()}>{t("zaloOaPilot.save")}</button>
    </div>}
    {saved && <div className="grid gap-2"><p role="status">{t("zaloOaPilot.saved")}</p>
      <label>{t("zaloOaPilot.account")}<Select className="w-full min-w-0" value={JSON.stringify([saved.appId, saved.accountId])} onChange={event => {
        const selection = connections.find(row => JSON.stringify([row.appId, row.accountId]) === event.target.value);
        setSaved(selection); setRemoveConfirmed(false); setRefreshed(false);
      }}>{connections.map(row => <option key={JSON.stringify([row.appId, row.accountId])} value={JSON.stringify([row.appId, row.accountId])}>
        {row.accountId} ({row.appId})</option>)}</Select></label>
      <ZaloOaRuntimeControls key={`${saved.appId}:${saved.accountId}`} {...saved} />
      <button type="button" className="ui-button" disabled={busy} onClick={() => void refresh()}>{t("zaloOaPilot.refresh")}</button>
      {refreshed && <p role="status">{t("zaloOaPilot.refreshed")}</p>}
      <label><input type="checkbox" checked={removeConfirmed} onChange={event => setRemoveConfirmed(event.target.checked)} /> {t("zaloOaPilot.removeConfirm")}</label>
      <button type="button" className="ui-button" disabled={busy || !removeConfirmed} onClick={() => void remove()}>{t("zaloOaPilot.remove")}</button>
    </div>}
    {removed && <p role="status">{t("zaloOaPilot.removed")}</p>}
    {failed && <p role="alert">{t("zaloOaPilot.failed")}</p>}
    {(link || review) && <button type="button" className="ui-button" disabled={busy} onClick={() => void cancel()}>{t("zaloOaPilot.cancel")}</button>}
  </section>;
}
