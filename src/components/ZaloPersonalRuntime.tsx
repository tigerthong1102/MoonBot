import { ActionIcon } from "@/components/ActionIcon";
import { serverFetch } from "@/lib/relay-server";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { t } from "@/lib/i18n";
import { api } from "@/state/api";
import { Select } from "./Select";
import { SETTINGS_INPUT } from "./SettingsPrimitives";

const path = "/api/zalo-personal/runtime";
const request = { mode: "same-origin", cache: "no-store", redirect: "error", timeoutMs: 30000 } as const;
type Grant = { grantId: string; conversationId: string; conversationType: "direct" | "group"; senderId: string };
type Event = { messageId: string; timestamp: number; text: string; needsManualReply?: boolean };
type Friend = { id: string; name: string };
type ReceiverState = "starting" | "connecting" | "listening" | "sending" | "stopping" | "coverage-unknown" | "stopped";
type AutoState = "idle" | "working" | "waiting" | "paused" | "unknown";
type ActiveScope = { grantId: string; automatic: boolean };
const parseActiveScope = (value: ActiveScope | undefined): ActiveScope | undefined => value && /^[0-9a-f-]{36}$/i.test(value.grantId) && typeof value.automatic === "boolean" ? value : undefined;
const parseAutoState = (value: unknown): AutoState | undefined => value === "idle" || value === "working" || value === "waiting" || value === "paused" || value === "unknown" ? value : undefined;
const receiverState = (value: string): ReceiverState => value === "starting" || value === "connecting" || value === "listening" ||
  value === "sending" || value === "stopping" || value === "coverage-unknown" || value === "stopped" ? value : "coverage-unknown";

export function ZaloPersonalRuntime({ accounts }: { accounts: string[] }) {
  const [account, setAccount] = useState(accounts[0] ?? ""), [available, setAvailable] = useState(false), [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const [grants, setGrants] = useState<Grant[]>([]), [selected, setSelected] = useState(""), [events, setEvents] = useState<Event[]>();
  const [conversationId, setConversationId] = useState(""), [senderId, setSenderId] = useState(""), [kind, setKind] = useState<"direct" | "group">("direct");
  const [confirmed, setConfirmed] = useState(false), [state, setState] = useState<ReceiverState>("stopped"), [removeConfirmed, setRemoveConfirmed] = useState(false);
  const [replySource, setReplySource] = useState<Event>(), [reply, setReply] = useState(""), [sendConfirmed, setSendConfirmed] = useState(false);
  const [sendState, setSendState] = useState<"sent" | "already-sent" | "unknown" | "held">();
  const [autoAvailable, setAutoAvailable] = useState(false), [automatic, setAutomatic] = useState(false), [autoState, setAutoState] = useState<AutoState>();
  const [directoryConsent, setDirectoryConsent] = useState(false), [friends, setFriends] = useState<Friend[]>(), [page, setPage] = useState(1), [hasMore, setHasMore] = useState(false);
  const [selfConsent, setSelfConsent] = useState(false);
  const selfSelected = grants.some(row => row.grantId === selected && row.conversationType === "direct" && row.senderId === account);
  const directoryRequest = useRef<AbortController | null>(null);
  const [activeScope, setActiveScope] = useState<ActiveScope>();
  const [manualCount, setManualCount] = useState(0);
  const [grantsLoaded, setGrantsLoaded] = useState(false);
  const [serverHeld, setServerHeld] = useState(false);
  useEffect(() => { if (!accounts.includes(account)) setAccount(accounts[0] ?? ""); }, [accounts, account]);
  useEffect(() => () => { directoryRequest.current?.abort(); directoryRequest.current = null; }, [account]);
  useEffect(() => {
    setAvailable(false); setGrants([]); setGrantsLoaded(false); setSelected(""); setEvents(undefined); setReplySource(undefined); setReply(""); setSendConfirmed(false); setSendState(undefined); setServerHeld(false); setAutomatic(false); setAutoAvailable(false); setAutoState(undefined); setActiveScope(undefined); setManualCount(0); setDirectoryConsent(false); setSelfConsent(false); setFriends(undefined); setPage(1); setHasMore(false); setState("stopped");
    if (!account) return;
    const controller = new AbortController();
    void serverFetch(path, { ...request, method: "POST", signal: controller.signal, headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "status", accountId: account }) }).then(async response => {
      if (!response.ok || controller.signal.aborted) return;
      const result = await response.json() as { state: string; autoAvailable?: boolean; autoState?: unknown; activeScope?: ActiveScope; manualCount?: number; sendHeld?: boolean };
      if (!controller.signal.aborted) { const scope = parseActiveScope(result.activeScope); setState(receiverState(result.state)); setAutoAvailable(result.autoAvailable === true); setAutoState(parseAutoState(result.autoState)); setActiveScope(scope); if (scope) setSelected(scope.grantId); setManualCount(result.manualCount ?? 0); setServerHeld(result.sendHeld === true); setAvailable(true); }
    }).catch(() => {});
    return () => controller.abort();
  }, [account]);
  useEffect(() => {
    if (!available || !account) return;
    const controller = new AbortController();
    void api<{ grants: Grant[] }>(path, { ...request, signal: controller.signal, method: "POST", body: JSON.stringify({ action: "list", accountId: account }) })
      .then(result => {
        if (!Array.isArray(result.grants) || result.grants.length > 32 || result.grants.some(row => !row || typeof row.grantId !== "string" ||
          !/^[0-9a-f-]{36}$/i.test(row.grantId) || !/^[1-9][0-9]{0,31}$/.test(row.conversationId) || !/^[1-9][0-9]{0,31}$/.test(row.senderId) ||
          !["direct", "group"].includes(row.conversationType))) throw Error();
        if (!controller.signal.aborted) { setGrants(result.grants); setGrantsLoaded(true); }
      }).catch(() => { if (!controller.signal.aborted) { setFailed(true); setGrantsLoaded(true); } });
    return () => controller.abort();
  }, [account, available]);
  useEffect(() => {
    if (!available || !account || (!serverHeld && !["starting", "connecting", "listening", "sending", "stopping"].includes(state))) return;
    const controller = new AbortController(); let timer: number;
    const check = () => { void api<{ state: string; autoAvailable?: boolean; autoState?: unknown; activeScope?: ActiveScope; manualCount?: number; sendHeld?: boolean }>(path, { ...request, signal: controller.signal, method: "POST", body: JSON.stringify({ action: "status", accountId: account }) })
      .then(result => { if (!controller.signal.aborted) { setState(receiverState(result.state)); setAutoAvailable(result.autoAvailable === true); setAutoState(parseAutoState(result.autoState)); setActiveScope(parseActiveScope(result.activeScope)); setManualCount(result.manualCount ?? 0); setServerHeld(result.sendHeld === true); timer = window.setTimeout(check, 5000); } })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); }); };
    timer = window.setTimeout(check, 5000);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [account, available, state, serverHeld]);
  async function call<T>(body: object) {
    return api<T>(path, { ...request, method: "POST", body: JSON.stringify(body) });
  }
  async function enroll(event: FormEvent) {
    event.preventDefault(); if (!confirmed || busy || ["starting", "connecting", "listening", "sending", "stopping"].includes(state)) return;
    setBusy(true); setFailed(false);
    try {
      const sender = kind === "direct" ? conversationId : senderId;
      const result = await call<{ grantId: string }>({ action: "enroll", accountId: account, conversationId, senderId: sender, conversationType: kind, confirmed: true });
      setGrants(current => [...current, { grantId: result.grantId, conversationId, conversationType: kind, senderId: sender }]);
      setSelected(result.grantId); setAutomatic(false); setEvents(undefined); setReplySource(undefined); setSendConfirmed(false); setConversationId(""); setSenderId(""); setConfirmed(false);
    } catch { setFailed(true); } finally { setBusy(false); }
  }
  async function control(action: "start" | "stop" | "read" | "revoke") {
    if (busy || (action !== "stop" && !selected) || (action === "revoke" && !removeConfirmed)) return;
    setBusy(true); setFailed(false);
    try {
      const result = await call<{ state?: string; autoState?: unknown; events?: Event[]; sendHeld?: boolean }>({ action, accountId: account,
        ...(action === "stop" ? {} : { grantId: selected }), ...(action === "revoke" ? { confirmed: true } : {}),
        ...(action === "start" && automatic ? { automatic: true, autoConfirmed: true } : {}) });
      if (action === "start" || action === "stop") setState(receiverState(result.state ?? "stopped"));
      if (action === "start") { setAutoState(parseAutoState(result.autoState)); setActiveScope({ grantId: selected, automatic }); setServerHeld(result.sendHeld === true); }
      if (action === "stop" && result.state === "stopped") { setAutoState(undefined); setActiveScope(undefined); setManualCount(0); }
      if (action === "read") {
        if (!Array.isArray(result.events) || result.events.length > 100 || result.events.some(event => !event || typeof event.messageId !== "string" ||
          typeof event.text !== "string" || event.text.length > 8000 || !Number.isSafeInteger(event.timestamp))) throw Error();
        setEvents(result.events);
      }
      if (action === "revoke") { setGrants(current => current.filter(row => row.grantId !== selected)); setSelected(""); setEvents(undefined); setReplySource(undefined); setReply(""); setSendConfirmed(false); setSendState(undefined); setServerHeld(result.sendHeld === true); setState("stopped"); setActiveScope(undefined); setManualCount(0); setAutoState(undefined); setAutomatic(false); setRemoveConfirmed(false); }
    } catch { setFailed(true); } finally { setBusy(false); }
  }
  async function enrollSelf() {
    if (!selfConsent || busy || state !== "stopped") return;
    setBusy(true); setFailed(false);
    try {
      const result = await call<{ grantId: string; conversationId: string }>({ action: "self-enroll", accountId: account, confirmed: true });
      if (!/^[0-9a-f-]{36}$/i.test(result.grantId) || !/^[1-9][0-9]{0,31}$/.test(result.conversationId)) throw Error();
      setGrants(current => current.some(row => row.grantId === result.grantId) ? current : [...current,
        { grantId: result.grantId, conversationId: result.conversationId, conversationType: "direct", senderId: account }]);
      setSelected(result.grantId); setAutomatic(false); setSelfConsent(false); setEvents(undefined); setReplySource(undefined);
    } catch { setFailed(true); } finally { setBusy(false); }
  }
  async function sendReply() {
    if (!replySource || !selected || !sendConfirmed || !reply.trim() || reply.length > (selfSelected ? 1988 : 2000) || state !== "listening" || busy || serverHeld || autoState === "unknown" || sendState === "unknown" || sendState === "held") return;
    setBusy(true); setFailed(false);
    try {
      const result = await call<{ state: string }>({ action: "send", accountId: account, grantId: selected, sourceId: replySource.messageId, text: reply, confirmed: true });
      if (result.state === "unavailable") { setFailed(true); setSendConfirmed(false); return; }
      if (!["sent", "already-sent", "unknown", "held"].includes(result.state)) throw Error();
      setSendState(result.state as "sent" | "already-sent" | "unknown" | "held"); setSendConfirmed(false);
      if (result.state === "sent" || result.state === "already-sent" || result.state === "unknown") {
        setEvents(current => current?.map(event => event.messageId === replySource.messageId ? { ...event, needsManualReply: false } : event));
        setManualCount(current => Math.max(0, current - (replySource.needsManualReply ? 1 : 0)));
      }
      if (result.state === "sent" || result.state === "already-sent") setReply(current => current === reply ? "" : current);
    } catch { setSendState("unknown"); setSendConfirmed(false); } finally { setBusy(false); }
  }
  async function loadDirectory(nextPage: number) {
    if (!directoryConsent || busy || state !== "stopped" || nextPage < 1 || nextPage > 200) return;
    const controller = new AbortController(); directoryRequest.current = controller;
    setBusy(true); setFailed(false);
    try {
      const result = await api<{ friends: Friend[]; hasMore: boolean }>(path, { ...request, method: "POST", signal: controller.signal,
        body: JSON.stringify({ action: "directory", accountId: account, page: nextPage, confirmed: true }) });
      if (controller.signal.aborted || directoryRequest.current !== controller) return;
      if (!Array.isArray(result.friends) || result.friends.length > 100 || typeof result.hasMore !== "boolean" || result.friends.some(row => !row ||
        typeof row.id !== "string" || !/^[1-9][0-9]{0,31}$/.test(row.id) || typeof row.name !== "string" || row.name.length > 128 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(row.name))) throw Error();
      setFriends(result.friends); setPage(nextPage); setHasMore(result.hasMore);
    } catch { if (!controller.signal.aborted) setFailed(true); }
    finally { if (directoryRequest.current === controller) { directoryRequest.current = null; setBusy(false); } }
  }
  if (!available) return null;
  return <section className="grid gap-2 border-t border-hairline pt-3 text-sm" aria-busy={busy}>
    <h4 className="font-medium">{t("zaloPersonalRuntime.title")}</h4><p>{t("zaloPersonalRuntime.notice")}</p>
    <label>{t("zaloPersonalRuntime.account")} <Select value={account} disabled={busy || ["starting", "connecting", "listening", "sending", "stopping"].includes(state)} onChange={event => setAccount(event.target.value)}>{accounts.map(value => <option value={value} key={value}>{value}</option>)}</Select></label>
    {failed && <p role="alert">{t("zaloPersonalRuntime.failed")}</p>}
    <p role="status">{t(`zaloPersonalRuntime.state.${state}`)}</p>
    {autoState && <p role="status">{t(`zaloPersonalRuntime.autoState.${autoState}`)}</p>}
    {serverHeld && <p role="status">{t("zaloPersonalRuntime.sendState.held")}</p>}
    {manualCount > 0 && !serverHeld && sendState !== "unknown" && sendState !== "held" && autoState !== "unknown" && <p role="status">{t("zaloPersonalRuntime.tooLargeNotice")}</p>}
    {activeScope && grantsLoaded && <p role="status">{t(activeScope.automatic ? "zaloPersonalRuntime.activeAuto" : "zaloPersonalRuntime.activeManual")} {grants.filter(row => row.grantId === activeScope.grantId).map(row => `${t(`zaloPersonalRuntime.${row.conversationType}`)}: ${row.conversationId} / ${row.senderId}`).join("") || t("zaloPersonalRuntime.scopeUnavailable")}</p>}
    <label><input type="checkbox" checked={selfConsent} onChange={event => setSelfConsent(event.target.checked)} /> {t("zaloPersonalRuntime.selfConsent")}</label>
    <button type="button" className="ui-button justify-self-start" disabled={busy || !selfConsent || state !== "stopped"} onClick={() => void enrollSelf()}>{t("zaloPersonalRuntime.selfEnroll")}</button>
    <p>{t("zaloPersonalRuntime.directoryNotice")}</p>
    <label><input type="checkbox" checked={directoryConsent} onChange={event => { setDirectoryConsent(event.target.checked); if (!event.target.checked) { if (directoryRequest.current) { directoryRequest.current.abort(); directoryRequest.current = null; setBusy(false); } setFriends(undefined); } }} /> {t("zaloPersonalRuntime.directoryConsent")}</label>
    <button type="button" className="ui-button justify-self-start" disabled={busy || !directoryConsent || state !== "stopped"} onClick={() => void loadDirectory(1)}>{t("zaloPersonalRuntime.directoryLoad")}</button>
    {friends && <><ul className="grid max-h-48 gap-1 overflow-auto">{friends.map(friend => <li key={friend.id}><button type="button" className="ui-button" disabled={busy || state !== "stopped"}
      onClick={() => { setKind("direct"); setConversationId(friend.id); setSenderId(""); setConfirmed(false); }}>{friend.name} ({friend.id})</button></li>)}</ul>
      <div className="flex flex-wrap items-center gap-2"><button type="button" className="ui-button" disabled={busy || state !== "stopped" || page <= 1} onClick={() => void loadDirectory(page - 1)} title={t("zaloPersonalRuntime.previous")}><ActionIcon label={t("zaloPersonalRuntime.previous")} name="ArrowLeft" /></button>
        <span>{t("zaloPersonalRuntime.page")} {page}</span><button type="button" className="ui-button" disabled={busy || state !== "stopped" || !hasMore || page >= 200} onClick={() => void loadDirectory(page + 1)} title={t("zaloPersonalRuntime.next")}><ActionIcon label={t("zaloPersonalRuntime.next")} name="ArrowRight" /></button></div></>}
    <form className="grid gap-2" onSubmit={event => void enroll(event)}>
      <label>{t("zaloPersonalRuntime.kind")} <Select value={kind} onChange={event => setKind(event.target.value === "group" ? "group" : "direct")}>
        <option value="direct">{t("zaloPersonalRuntime.direct")}</option><option value="group">{t("zaloPersonalRuntime.group")}</option></Select></label>
      <label>{t("zaloPersonalRuntime.conversation")} <input className={SETTINGS_INPUT} required pattern="[1-9][0-9]{0,31}" value={conversationId} onChange={event => setConversationId(event.target.value)} /></label>
      {kind === "group" && <label>{t("zaloPersonalRuntime.sender")} <input className={SETTINGS_INPUT} required pattern="[1-9][0-9]{0,31}" value={senderId} onChange={event => setSenderId(event.target.value)} /></label>}
      <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> {t("zaloPersonalRuntime.confirm")}</label>
      <button type="submit" className="ui-button justify-self-start" disabled={busy || !confirmed || ["starting", "connecting", "listening", "sending", "stopping"].includes(state)}>{t("zaloPersonalRuntime.enroll")}</button>
    </form>
    {grants.length > 0 && <><label>{t("zaloPersonalRuntime.scope")} <Select value={selected} disabled={busy || ["starting", "connecting", "listening", "sending", "stopping"].includes(state)} onChange={event => { setSelected(event.target.value); setAutomatic(false); setEvents(undefined); setReplySource(undefined); setReply(""); setSendConfirmed(false); }}>
      <option value="">{t("zaloPersonalRuntime.choose")}</option>{grants.map(row => <option key={row.grantId} value={row.grantId}>{row.senderId === account && row.conversationType === "direct" ? t("zaloPersonalRuntime.selfLabel") : `${row.conversationType}: ${row.conversationId} / ${row.senderId}`}</option>)}</Select></label>
      {selfSelected && <p>{t("zaloPersonalRuntime.selfNotice")}</p>}
      {autoAvailable ? <label><input type="checkbox" checked={automatic} disabled={busy || state !== "stopped"} onChange={event => setAutomatic(event.target.checked)} /> {t("zaloPersonalRuntime.autoConfirm")}</label> : <p>{t("zaloPersonalRuntime.autoUnavailable")}</p>}
      <div className="flex flex-wrap gap-2"><button type="button" className="ui-button" disabled={busy || !selected || state !== "stopped"} onClick={() => void control("start")}>{t("zaloPersonalRuntime.start")}</button>
        <button type="button" className="ui-button" disabled={busy || state === "stopped"} onClick={() => void control("stop")}>{t("zaloPersonalRuntime.stop")}</button>
        <button type="button" className="ui-button" disabled={busy || !selected} onClick={() => void control("read")}>{t("zaloPersonalRuntime.read")}</button></div>
      <label><input type="checkbox" checked={removeConfirmed} onChange={event => setRemoveConfirmed(event.target.checked)} /> {t("zaloPersonalRuntime.revokeConfirm")}</label>
      <button type="button" className="ui-button justify-self-start" disabled={busy || !selected || !removeConfirmed} onClick={() => void control("revoke")}>{t("zaloPersonalRuntime.revoke")}</button></>}
    {events && <ol className="grid gap-2">{events.map(event => <li key={event.messageId} className="whitespace-pre-wrap break-words">{event.text}
      {event.needsManualReply && !serverHeld && sendState !== "unknown" && sendState !== "held" && autoState !== "unknown" && <p>{t("zaloPersonalRuntime.tooLarge")}</p>}
      <button type="button" className="ui-button ml-2" disabled={busy || serverHeld || state !== "listening" || autoState === "unknown" || sendState === "unknown" || sendState === "held"}
        onClick={() => { setReplySource(event); setReply(""); setSendConfirmed(false); setSendState(undefined); }}>{t("zaloPersonalRuntime.reply")}</button></li>)}</ol>}
    {replySource && <div className="grid gap-2"><p>{t("zaloPersonalRuntime.replyTarget")} {grants.find(row => row.grantId === selected)?.conversationId}</p>
      <p className="whitespace-pre-wrap break-words">{replySource.text}</p>
      <label>{t("zaloPersonalRuntime.replyText")} <textarea className={SETTINGS_INPUT} maxLength={selfSelected ? 1988 : 2000} value={reply} onChange={event => { setReply(event.target.value); setSendConfirmed(false); }} /></label>
      <label><input type="checkbox" checked={sendConfirmed} onChange={event => setSendConfirmed(event.target.checked)} /> {t("zaloPersonalRuntime.sendConfirm")}</label>
      <button type="button" className="ui-button justify-self-start" disabled={busy || serverHeld || !sendConfirmed || !reply.trim() || state !== "listening" || autoState === "unknown" || sendState === "unknown" || sendState === "held"}
        onClick={() => void sendReply()}>{t("zaloPersonalRuntime.send")}</button>
      {sendState && <p role="status">{t(`zaloPersonalRuntime.sendState.${sendState}`)}</p>}</div>}
  </section>;
}
