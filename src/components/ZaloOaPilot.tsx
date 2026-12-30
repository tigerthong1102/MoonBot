import { serverFetch } from "@/lib/relay-server";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { t } from "@/lib/i18n";
import { randomUuid } from "@/lib/random-uuid";
import { api } from "@/state/api";
import { ZaloOaRuntimeControls } from "./ZaloOaRuntimeControls";
import { Select } from "./Select";

const path = "/api/zalo-oa/connection";
const localRequest = { mode: "same-origin", redirect: "error", cache: "no-store" } as const;
const cancelRemote = (startId: string) => serverFetch(path, { ...localRequest, method: "POST", keepalive: true,
  headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "cancel", startId }) }).catch(() => {});
type Review = { id: string; identity: { accountId: string; name: string } };
type Connection = { appId: string; accountId: string; reauthorizeRequired?: boolean };

export function ZaloOaPilot({embedded=false}:{embedded?:boolean}={}) {
  const appId = useRef<HTMLInputElement>(null), appSecret = useRef<HTMLInputElement>(null);
  const webhookSecret = useRef<HTMLInputElement>(null), redirectUri = useRef<HTMLInputElement>(null), callback = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null), started = useRef(false), expectedRedirect = useRef(""), selectedApp = useRef("");
  const mutationVersion = useRef(0);
  const mounted = useRef(true), generation = useRef(0), starting = useRef(false), activeStartId = useRef("");
  const [available, setAvailable] = useState(false), [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const [link, setLink] = useState(""), [review, setReview] = useState<Review>(), [confirmed, setConfirmed] = useState(false);
  const [saved, setSaved] = useState<Connection>(), [connections, setConnections] = useState<Connection[]>([]), [removeConfirmed, setRemoveConfirmed] = useState(false);
  const [refreshed, setRefreshed] = useState(false), [removed, setRemoved] = useState(false);
  const [adding, setAdding] = useState(false);
  const [reauthorizing, setReauthorizing] = useState<Connection>();
  useEffect(() => {
    if (!["127.0.0.1", "localhost", "[::1]"].includes(window.location.hostname)) return;
    mounted.current = true; generation.current++; const controller = new AbortController(); let requestNumber = 0, initial = true;
    // A disabled pilot returns 403; use fetch here so that does not invalidate the owner's session.
    const load = () => { const request = ++requestNumber, version = mutationVersion.current; void serverFetch(path, { ...localRequest, signal: controller.signal }).then(async res => {
      if (!res.ok) return;
      const data: unknown = await res.json();
      if (!data || typeof data !== "object" || !("connections" in data) || !Array.isArray(data.connections) || data.connections.length > 32 ||
        data.connections.some((row: Connection) => !row || typeof row.appId !== "string" || typeof row.accountId !== "string" ||
          !/^[0-9]{1,32}$/.test(row.appId) || !/^[0-9]{1,32}$/.test(row.accountId) ||
          (row.reauthorizeRequired !== undefined && typeof row.reauthorizeRequired !== "boolean"))) return;
      const list = data.connections.map((row: Connection) => ({ appId: row.appId, accountId: row.accountId, reauthorizeRequired: row.reauthorizeRequired === true }));
      if (!controller.signal.aborted && request === requestNumber && version === mutationVersion.current) {
        setConnections(list);
        if (initial) { initial = false; setSaved(list[0]); }
        else setSaved(current => current && (list.find(row => row.appId === current.appId && row.accountId === current.accountId) ?? list[0]));
        setAvailable(true);
      }
    }).catch(() => {}); };
    load(); const timer = setInterval(load, 60_000);
    return () => {
      clearInterval(timer); mounted.current = false; generation.current++; controller.abort(); if (!starting.current) pending.current?.abort();
      if (started.current && activeStartId.current) void cancelRemote(activeStartId.current);
    };
  }, []);
  async function send<T>(body: object): Promise<T> {
    if (pending.current) throw Error("busy");
    mutationVersion.current++;
    const controller = new AbortController(), requestGeneration = generation.current; pending.current = controller; setBusy(true); setFailed(false);
    try { return await api<T>(path, { ...localRequest, method: "POST", body: JSON.stringify(body), signal: controller.signal, timeoutMs: 30_000 }); }
    finally { mutationVersion.current++; if (pending.current === controller) pending.current = null; if (!controller.signal.aborted && mounted.current && generation.current === requestGeneration) setBusy(false); }
  }
  async function start(event: FormEvent) {
    event.preventDefault();
    if (pending.current || starting.current || !appId.current || !appSecret.current || !webhookSecret.current || !redirectUri.current) return;
    const startId = randomUuid(), requestGeneration = generation.current;
    const current = () => mounted.current && generation.current === requestGeneration;
    activeStartId.current = startId; started.current = true; starting.current = true; setConfirmed(false);
    const body = { action: "start", startId, appId: appId.current.value.trim(), appSecret: appSecret.current.value,
      webhookSecret: webhookSecret.current.value, redirectUri: redirectUri.current.value.trim(), ...(reauthorizing ? { expectedAccountId: reauthorizing.accountId } : {}) };
    appSecret.current.value = ""; webhookSecret.current.value = "";
    try {
      const result = await send<{ authorizationUrl: string }>(body), url = new URL(result.authorizationUrl);
      if (!current()) return;
      const redirect = new URL(body.redirectUri).href;
      if (url.origin !== "https://oauth.zaloapp.com" || url.pathname !== "/v4/oa/permission" ||
        url.searchParams.get("redirect_uri") !== redirect || url.searchParams.get("app_id") !== body.appId ||
        !url.searchParams.get("state") || !url.searchParams.get("code_challenge")) throw Error("invalid-provider");
      expectedRedirect.current = redirect; selectedApp.current = body.appId; setRemoved(false); setLink(url.href);
    } catch {
      if (current() && started.current) { try { await send({ action: "cancel", startId }); started.current = false; } catch {} }
      if (current()) setFailed(true);
    } finally { if (activeStartId.current === startId) starting.current = false; if (!current()) void cancelRemote(startId); }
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
    } catch { void cancelRemote(activeStartId.current); started.current = false; setLink(""); setFailed(true); }
  }
  async function approve() {
    if (!review || !confirmed) return;
    try {
      const result = await send<{ accountId: string }>({ action: "approve", id: review.id, accountId: review.identity.accountId });
      if (result.accountId !== review.identity.accountId) throw Error("invalid-account");
      const connection = { appId: selectedApp.current, accountId: result.accountId };
      started.current = false; setConnections(current => [...current.filter(row => row.appId !== connection.appId || row.accountId !== connection.accountId), connection]); setSaved(connection); setReview(undefined); setConfirmed(false);
      setRemoveConfirmed(false); setRefreshed(false); setAdding(false); setReauthorizing(undefined);
    } catch { setFailed(true); }
  }
  async function cancel() {
    try { await send({ action: "cancel", startId: activeStartId.current }); } catch { setFailed(true); return; }
    started.current = false; setLink(""); setReview(undefined); setConfirmed(false); setAdding(false); setReauthorizing(undefined);
  }
  async function refresh() {
    if (!saved) return;
    try {
      const result = await send<{ state: string }>({ action: "refresh", appId: saved.appId, accountId: saved.accountId });
      if (result.state === "outcome-unknown" || result.state === "blocked") setSaved({ ...saved, reauthorizeRequired: true });
      if (result.state !== "rotated") throw Error("refresh-unavailable");
      setRefreshed(true);
    } catch { setFailed(true); }
  }
  async function remove() {
    if (!saved || !removeConfirmed) return;
    try {
      const result = await send<{ state: string }>({ action: "disconnect", appId: saved.appId, accountId: saved.accountId, confirmed: true });
      if (result.state !== "removed") throw Error("remove-unavailable");
      const remaining = connections.filter(row => row.appId !== saved.appId || row.accountId !== saved.accountId);
      setConnections(remaining); setSaved(remaining[0]); setRemoveConfirmed(false); setRefreshed(false); setRemoved(true);
    } catch { setFailed(true); }
  }
  if (!available) return embedded ? <p role="status" className="mt-3 text-ink-secondary">{t("zaloOaPilot.intro")}</p> : null;
  const field = "w-full min-w-0 min-h-12 rounded-lg border border-hairline bg-card px-3 py-2 text-[16px] text-ink";
  return <details className="my-3 border-t border-hairline" open={saved || embedded ? true : undefined}>
    <summary hidden={embedded} className="min-h-12 cursor-pointer py-3 text-[14px] font-medium text-ink">{t("zaloOaPilot.title")}</summary>
    <section className="grid min-w-0 gap-3 pb-3">
    <p className="text-[13px] leading-[19px] text-ink-secondary">{t("zaloOaPilot.intro")}</p>
    {!link && !review && (!saved || adding) && <form onSubmit={start} autoComplete="off" className="grid gap-2">
      <label>{t("zaloOaPilot.appId")}<input ref={appId} required className={field} defaultValue={reauthorizing?.appId} readOnly={!!reauthorizing} /></label>
      <label>{t("zaloOaPilot.appSecret")}<input ref={appSecret} type="password" autoComplete="off" required className={field} /></label>
      <label>{t("zaloOaPilot.webhookSecret")}<input ref={webhookSecret} type="password" autoComplete="off" required className={field} /></label>
      <label>{t("zaloOaPilot.redirect")}<input ref={redirectUri} type="url" required className={field} /></label>
      <button className="ui-button" disabled={busy}>{t("zaloOaPilot.start")}</button>
    </form>}
    {!link && !review && !saved && connections.length > 0 && <button type="button" className="ui-button" disabled={busy}
      onClick={() => setSaved(connections[0])}>{t("zaloOaPilot.existing")}</button>}
    {link && <form onSubmit={check} autoComplete="off" className="grid gap-2">
      <a className="ui-button" href={link} target="_blank" rel="noopener noreferrer">{t("zaloOaPilot.open")}</a>
      <label>{t("zaloOaPilot.callback")}<input ref={callback} type="url" autoComplete="off" required className={field} /></label>
      <button className="ui-button" disabled={busy}>{t("zaloOaPilot.check")}</button>
    </form>}
    {review && <div className="grid gap-2"><p>{review.identity.name} ({review.identity.accountId})</p>
      <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> {t("zaloOaPilot.confirm")}</label>
      <button type="button" className="ui-button" disabled={busy || !confirmed} onClick={() => void approve()}>{t("zaloOaPilot.save")}</button>
    </div>}
    {saved && !adding && !link && !review && <div className="grid gap-2"><p role="status">{t("zaloOaPilot.saved")}</p>
      <button type="button" className="ui-button" disabled={busy} onClick={() => { setReauthorizing(undefined); setAdding(true); }}>{t("zaloOaPilot.addAccount")}</button>
      {saved.reauthorizeRequired && <><p role="alert">{t("zaloOaPilot.reauthorizeNeeded")}</p>
        <button type="button" className="ui-button" disabled={busy} onClick={() => { setReauthorizing(saved); setAdding(true); setRefreshed(false); }}>{t("zaloOaPilot.reauthorize")}</button></>}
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
    {adding && !link && !review && <button type="button" className="ui-button" disabled={busy} onClick={() => { setAdding(false); setReauthorizing(undefined); }}>{t("zaloOaPilot.cancel")}</button>}
    {(link || review) && <button type="button" className="ui-button" disabled={busy} onClick={() => void cancel()}>{t("zaloOaPilot.cancel")}</button>}
    </section>
  </details>;
}
