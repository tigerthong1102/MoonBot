import { useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { copyText } from "@/lib/clipboard-write";
import { t } from "@/lib/i18n";
import { api } from "@/state/api";
import { ZaloApprovedReply } from "./ZaloApprovedReply";
import { ZaloOwnerRuntimeControls } from "./ZaloOwnerRuntimeControls";

const discoveryPath = "/api/zalo-official/owner-discovery";
const pairingPath = "/api/zalo-official/owner-pairing";
const request = { mode: "same-origin", cache: "no-store", redirect: "error" } as const;
type Paired = { accountId: string; grantId: string; senderId: string; conversationId: string };
const warningKey = "startupbot-zalo-poll-warning";
let memoryWarning = false;
function readWarning() { try { return window.localStorage.getItem(warningKey) === "1" || memoryWarning; } catch { return memoryWarning; } }
function saveWarning(value: boolean) { memoryWarning = value; try { if (value) window.localStorage.setItem(warningKey, "1"); else window.localStorage.removeItem(warningKey); } catch {} }
type State =
  | { kind: "idle" }
  | { kind: "accounts"; items: Paired[]; next?: string }
  | { kind: "qr"; id: string; url: string; expires: number }
  | { kind: "bot"; id: string; accountId: string; name?: string; expires: number; quick?: boolean }
  | { kind: "verified"; id: string; accountId: string; expires: number; inspected: boolean }
  | { kind: "challenge"; id: string; sessionId: string; accountId: string; code: string; expires: number }
  | { kind: "candidate"; id: string; sessionId: string; accountId: string; senderId: string; conversationId: string; expires: number }
  | ({ kind: "paired"; sessionId?: string; sessionExpires?: number; credentialStored?: boolean } & Paired);
const identifier = /^[A-Za-z0-9_.:-]{1,128}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

export function ZaloOwnerDiscovery({ autoQr = false, ownerRuntimePilot = false, approvedSendPilot = false }: { autoQr?: boolean; ownerRuntimePilot?: boolean; approvedSendPilot?: boolean }) {
  const tokenField = useRef<HTMLInputElement>(null);
  const [invalidToken, setInvalidToken] = useState(false);
  const [copied, setCopied] = useState(false);
  const [state, setState] = useState<State>({ kind: "idle" });
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const [unexpected, setUnexpected] = useState(false);
  const [qrPending, setQrPending] = useState(false);
  const [webhookManaged, setWebhookManaged] = useState(false);
  const [webhookUnknown, setWebhookUnknown] = useState(false);
  const [uncertain, setUncertain] = useState(readWarning);
  const [confirmRevoke, setConfirmRevoke] = useState<string>();
  const [pollReady, setPollReady] = useState(false);
  const [listKnown, setListKnown] = useState(false);
  const [consent, setConsent] = useState(false);
  const current = useRef<State>({ kind: "idle" });
  const active = useRef<AbortController | null>(null);
  const activeAction = useRef<string | undefined>(undefined);
  const generation = useRef(0);
  const mounted = useRef(true);
  const reconcileOnReturn = useRef(false);
  function markUncertain(value: boolean) { saveWarning(value); setUncertain(value); }
  function update(next: State) {
    const previous = current.current;
    if (next.kind !== "challenge") setCopied(false);
    if (next.kind === "paired" && next.credentialStored && next.sessionId) {
      void api(discoveryPath, { ...request, method: "POST", timeoutMs: 5000,
        body: JSON.stringify({ action: "cancel", id: next.sessionId }) }).catch(() => {});
      next = { ...next, sessionId: undefined, sessionExpires: undefined };
    }
    if (previous.kind === "paired" && previous.sessionId && (next.kind !== "paired" || next.sessionId !== previous.sessionId)) {
      void api(discoveryPath, { ...request, method: "POST", timeoutMs: 5000,
        body: JSON.stringify({ action: "cancel", id: previous.sessionId }) }).catch(() => {});
    }
    if (next.kind !== "paired" || current.current.kind !== "paired" || current.current.grantId !== next.grantId) setConfirmRevoke(undefined);
    current.current = next; setState(next);
  }
  function cancel() {
    const wasListening = current.current.kind === "challenge" && active.current !== null;
    const wasApproving = current.current.kind === "candidate" && active.current !== null;
    generation.current++; active.current?.abort(); active.current = null; activeAction.current = undefined;
    const old = current.current; update({ kind: "idle" }); setBusy(false); setConsent(false); setPollReady(false);
    if (wasListening) markUncertain(true);
    if (wasApproving) {
      reconcileOnReturn.current = true; setListKnown(false);
      if (mounted.current && document.visibilityState !== "hidden") queueMicrotask(() => {
        if (mounted.current && reconcileOnReturn.current) { reconcileOnReturn.current = false; void load(); }
      });
    }
    const sessionId = old.kind === "challenge" || old.kind === "candidate" ? old.sessionId :
      old.kind === "qr" || old.kind === "bot" || old.kind === "verified" ? old.id : old.kind === "paired" ? old.sessionId : undefined;
    if (old.kind === "challenge" || old.kind === "candidate") void api(pairingPath, { ...request, method: "POST", timeoutMs: 5000,
      body: JSON.stringify({ action: "cancel", id: old.id }) }).catch(() => {});
    if (sessionId) void api(discoveryPath, { ...request, method: "POST", timeoutMs: 5000,
      body: JSON.stringify({ action: "cancel", id: sessionId }) }).catch(() => {});
  }
  useEffect(() => {
    mounted.current = true;
    const mountedVersion = generation.current;
    void load().then(empty => {
      if (autoQr && empty && generation.current === mountedVersion && mounted.current && !readWarning() &&
          document.visibilityState !== "hidden" && current.current.kind === "idle") void begin();
    });
    const hide = () => {
      if (document.visibilityState === "hidden" && tokenField.current) tokenField.current.value = "";
      if (document.visibilityState === "hidden" && (!["paired", "accounts", "idle"].includes(current.current.kind) || ["owner-discovery:begin", "owner-discovery:connect"].includes(activeAction.current ?? ""))) cancel();
      else if (document.visibilityState !== "hidden" && reconcileOnReturn.current) { reconcileOnReturn.current = false; void load(); }
    };
    document.addEventListener("visibilitychange", hide);
    return () => { mounted.current = false; document.removeEventListener("visibilitychange", hide); cancel(); };
  }, []);
  useEffect(() => {
    if (state.kind !== "qr" || busy || failed) return;
    const timer = window.setInterval(() => { if (current.current === state && !active.current) void checkQr(state); }, 3000);
    return () => window.clearInterval(timer);
  }, [state, busy, failed]);
  useEffect(() => {
    if (!("expires" in state)) return;
    const timer = window.setTimeout(() => { cancel(); setFailed(true); }, Math.max(0, state.expires - Date.now()));
    return () => window.clearTimeout(timer);
  }, [state]);
  useEffect(() => {
    if (state.kind !== "paired" || !state.sessionExpires) return;
    const timer = window.setTimeout(() => {
      if (current.current === state) update({ kind: "paired", accountId: state.accountId, grantId: state.grantId, senderId: state.senderId, conversationId: state.conversationId });
    }, Math.max(0, state.sessionExpires - Date.now()));
    return () => window.clearTimeout(timer);
  }, [state]);
  useEffect(() => {
    if (state.kind !== "challenge" || !busy) { setPollReady(false); return; }
    const controller = new AbortController();
    let timer: number | undefined;
    const check = () => {
      void api<{ state: string; id?: string }>(pairingPath, { ...request, method: "POST", timeoutMs: 5000, signal: controller.signal,
        body: JSON.stringify({ action: "status", id: state.id }) }).then(result => {
        if (controller.signal.aborted) return;
        if (result.state === "listening" && result.id === state.id) setPollReady(true);
        else if (result.state === "preparing" && result.id === state.id) timer = window.setTimeout(check, 500);
      }).catch(() => { if (!controller.signal.aborted) timer = window.setTimeout(check, 500); });
    };
    check();
    return () => { controller.abort(); if (timer !== undefined) window.clearTimeout(timer); };
  }, [state, busy]);

  async function send(path: string, body: object, timeoutMs = 15_000, uncertainOnFailure = false): Promise<Record<string, unknown> | undefined> {
    if (active.current) return;
    const controller = new AbortController(), version = generation.current; active.current = controller;
    activeAction.current = `${path.endsWith("owner-discovery") ? "owner-discovery" : "owner-pairing"}:${"action" in body ? body.action : ""}`;
    setBusy(true); setFailed(false);
    try {
      const value = await api<Record<string, unknown>>(path, { ...request, method: "POST", timeoutMs, signal: controller.signal, body: JSON.stringify(body) });
      return !controller.signal.aborted && version === generation.current ? value : undefined;
    } catch {
      if (!controller.signal.aborted && version === generation.current) {
        if (uncertainOnFailure) { cancel(); markUncertain(true); } else setFailed(true);
      }
      return undefined;
    }
    finally { if (active.current === controller) { active.current = null; activeAction.current = undefined; setBusy(false); } }
  }
  async function load(cursor?: string) {
    setListKnown(false);
    const result = await send(pairingPath, { action: "list", ...(cursor ? { cursor } : {}) });
    if (!result) return;
    if (result.state !== "list" || !Array.isArray(result.items) || result.items.length > 50 ||
        (result.next !== undefined && (typeof result.next !== "string" || !identifier.test(result.next)))) { setFailed(true); return; }
    const items = result.items as unknown[];
    const valid = items.every(item => {
      if (!item || typeof item !== "object") return false;
      const entry = item as Partial<Paired>;
      return typeof entry.accountId === "string" && identifier.test(entry.accountId) && typeof entry.grantId === "string" && uuid.test(entry.grantId) &&
        typeof entry.senderId === "string" && identifier.test(entry.senderId) && typeof entry.conversationId === "string" && identifier.test(entry.conversationId);
    });
    if (!valid) { setFailed(true); return; }
    const accounts = items as Paired[];
    setListKnown(true);
    update(accounts.length === 1 && !result.next ? { kind: "paired", ...accounts[0] } : accounts.length ?
      { kind: "accounts", items: accounts, ...(typeof result.next === "string" ? { next: result.next } : {}) } : { kind: "idle" });
    return !accounts.length;
  }
  async function connect(pasted?: string) {
    const token = pasted ?? tokenField.current?.value.trim();
    if (tokenField.current) tokenField.current.value = "";
    if (!token || busy || uncertain || !listKnown || current.current.kind !== "idle") return;
    setInvalidToken(false); setWebhookManaged(false); setWebhookUnknown(false); setUnexpected(false); setConsent(false);
    const result = await send(discoveryPath, { action: "connect", token });
    if (!result || current.current.kind !== "idle") return;
    if (result.state === "webhook-unknown") return setWebhookUnknown(true);
    if (result.state === "webhook-managed") return setWebhookManaged(true);
    if (result.state === "invalid-token") return setInvalidToken(true);
    if (result.state !== "candidate" || typeof result.id !== "string" || !uuid.test(result.id) ||
        typeof result.accountId !== "string" || !identifier.test(result.accountId) ||
        typeof result.expires !== "number" || !Number.isSafeInteger(result.expires) ||
        result.expires <= Date.now() || result.expires > Date.now() + 300_000) return setFailed(true);
    update({ kind: "bot", id: result.id, accountId: result.accountId, quick: true,
      ...(typeof result.accountName === "string" ? { name: result.accountName } : {}), expires: result.expires });
  }
  async function begin() {
    setInvalidToken(false); setConsent(false);
    setQrPending(false); setWebhookManaged(false); setWebhookUnknown(false); setUnexpected(false);
    const result = await send(discoveryPath, { action: "begin" });
    if (!result) return;
    try {
      if (result.state !== "pending" || typeof result.id !== "string" || !uuid.test(result.id) || typeof result.loginUrl !== "string" ||
          typeof result.expires !== "number" || !Number.isSafeInteger(result.expires) || result.expires <= Date.now() || result.expires > Date.now() + 300_000) throw Error();
      const url = new URL(result.loginUrl);
      if (url.protocol !== "https:" || url.username || url.password || url.port || new TextEncoder().encode(result.loginUrl).length > 2000 ||
          !["zalo.me", "zaloapp.com", "zaloplatforms.com"].some(host => url.hostname === host || url.hostname.endsWith(`.${host}`))) throw Error();
      update({ kind: "qr", id: result.id, url: result.loginUrl, expires: result.expires });
    } catch {
      if (typeof result.id === "string" && uuid.test(result.id)) void api(discoveryPath, { ...request, method: "POST", timeoutMs: 5000,
        body: JSON.stringify({ action: "cancel", id: result.id }) }).catch(() => {});
      setFailed(true);
    }
  }
  async function checkQr(value: Extract<State, { kind: "qr" }>) {
    const result = await send(discoveryPath, { action: "check", id: value.id });
    if (!result || current.current !== value) return;
    if (result.state === "pending" || result.state === "busy") { setQrPending(true); return; }
    setQrPending(false);
    if (result.state !== "candidate" || result.id !== value.id || typeof result.accountId !== "string" || !identifier.test(result.accountId) || result.expires !== value.expires) { cancel(); setFailed(true); return; }
    update({ kind: "bot", id: value.id, quick: autoQr, accountId: result.accountId, ...(typeof result.accountName === "string" ? { name: result.accountName } : {}), expires: value.expires });
  }
  async function approveBot(value: Extract<State, { kind: "bot" }>) {
    const result = await send(discoveryPath, { action: "approve", id: value.id, accountId: value.accountId });
    if (!result || current.current !== value) return;
    if (result.state !== "verified" || result.id !== value.id || result.accountId !== value.accountId || result.expires !== value.expires) { cancel(); setFailed(true); return; }
    const verified: Extract<State, { kind: "verified" }> = { kind: "verified", id: value.id, accountId: value.accountId, expires: value.expires, inspected: false };
    update(verified);
    await inspect(verified, value.quick);
  }
  async function inspect(value: Extract<State, { kind: "verified" }>, quick = false) {
    const existing = await send(pairingPath, { action: "inspect", accountId: value.accountId, connectionId: value.id });
    if (!existing || current.current !== value) return;
    if (existing.state === "paired" && typeof existing.grantId === "string" && uuid.test(existing.grantId) &&
        typeof existing.senderId === "string" && identifier.test(existing.senderId) && typeof existing.conversationId === "string" && identifier.test(existing.conversationId)) {
      update({ kind: "paired", accountId: value.accountId, grantId: existing.grantId, senderId: existing.senderId, conversationId: existing.conversationId,
        sessionId: value.id, sessionExpires: value.expires, ...(typeof existing.credentialStored === "boolean" ? { credentialStored: existing.credentialStored } : {}) });
    } else if (existing.state === "unconfigured") {
      const ready = { ...value, inspected: true };
      update(ready);
      if (quick) await startPair(ready, true);
    } else if (existing.state === "webhook-managed") { cancel(); setWebhookManaged(true); }
    else { cancel(); setFailed(true); }
  }
  async function startPair(value: Extract<State, { kind: "verified" }>, quick = false) {
    if (!consent || !value.inspected) return;
    const result = await send(pairingPath, { action: "begin", connectionId: value.id, accountId: value.accountId, dedicatedBot: true, supervised: true });
    if (!result) { if (current.current === value) { cancel(); setFailed(true); } return; }
    if (current.current !== value) return;
    if (result.state === "webhook-unknown") { cancel(); setWebhookUnknown(true); return; }
    if (result.state !== "waiting" || typeof result.id !== "string" || !uuid.test(result.id) || typeof result.code !== "string" ||
        !/^STARTUPBOT-[A-Za-z0-9_-]{24}$/.test(result.code) || typeof result.expires !== "number" || !Number.isSafeInteger(result.expires) || result.expires <= Date.now() || result.expires > value.expires) { cancel(); setFailed(true); return; }
    const challenge = { kind: "challenge", id: result.id, sessionId: value.id, accountId: value.accountId, code: result.code, expires: result.expires } as const;
    update(challenge);
    if (quick) await listen(challenge);
  }
  async function listen(value: Extract<State, { kind: "challenge" }>) {
    setUnexpected(false);
    markUncertain(true);
    const result = await send(pairingPath, { action: "check", id: value.id }, 55_000, true);
    if (!result || current.current !== value) return;
    if (result.state === "waiting" || result.state === "busy") { markUncertain(false); return; }
    if (result.state === "receipt-unknown") { cancel(); markUncertain(true); return; }
    if (result.state === "unexpected") { cancel(); markUncertain(false); setUnexpected(true); return; }
    if (result.state !== "candidate" || result.id !== value.id || result.accountId !== value.accountId || result.expires !== value.expires ||
        typeof result.senderId !== "string" || !identifier.test(result.senderId) || typeof result.conversationId !== "string" || !identifier.test(result.conversationId)) { cancel(); markUncertain(true); return; }
    markUncertain(false);
    setConsent(false);
    update({ kind: "candidate", id: value.id, sessionId: value.sessionId, accountId: value.accountId, senderId: result.senderId, conversationId: result.conversationId, expires: value.expires });
  }
  async function approveChat(value: Extract<State, { kind: "candidate" }>) {
    if (!consent) return;
    let result = await send(pairingPath, { action: "approve", id: value.id, senderId: value.senderId, conversationId: value.conversationId, retentionDays: 7 });
    if (current.current !== value) return;
    if (!result || result.state !== "paired" || result.accountId !== value.accountId || typeof result.grantId !== "string" || !uuid.test(result.grantId)) {
      const existing = await send(pairingPath, { action: "inspect", accountId: value.accountId, connectionId: value.sessionId });
      if (current.current !== value) return;
      if (existing?.state === "paired" && existing.senderId === value.senderId && existing.conversationId === value.conversationId) result = { ...existing, accountId: value.accountId };
      else { cancel(); setListKnown(false); setFailed(true); return; }
    }
    if (result.state !== "paired" || result.accountId !== value.accountId || typeof result.grantId !== "string" || !uuid.test(result.grantId)) { setFailed(true); return; }
    setConsent(false); update({ kind: "paired", accountId: value.accountId, grantId: result.grantId, senderId: value.senderId, conversationId: value.conversationId,
      sessionId: value.sessionId, sessionExpires: value.expires, ...(typeof result.credentialStored === "boolean" ? { credentialStored: result.credentialStored } : {}) });
  }
  async function revoke(value: Extract<State, { kind: "paired" }>) {
    const result = await send(pairingPath, { action: "revoke", accountId: value.accountId, grantId: value.grantId });
    if (current.current !== value) return;
    if (!result || result.state !== "unconfigured") {
      setFailed(true); return;
    }
    setConfirmRevoke(undefined); update({ kind: "idle" }); await load();
  }

  return <section className="mt-3 grid gap-2 border-t border-hairline pt-3 text-sm" aria-busy={busy && state.kind !== "challenge"}>
    <h4 className="font-medium">{t("zaloDiscovery.title")}</h4>
    {state.kind !== "paired" && <p>{t("zaloDiscovery.boundary")}</p>}
    {failed && <p role="alert">{t("zaloDiscovery.failed")}</p>}
    {unexpected && <p role="alert">{t("zaloDiscovery.unexpected")}</p>}
    {webhookManaged && <p role="alert">{t("zaloDiscovery.webhookManaged")}</p>}
    {webhookUnknown && <p role="alert">{t("zaloDiscovery.webhookUnknown")}</p>}
    {uncertain && !busy && <><p role="alert">{t("zaloDiscovery.uncertain")}</p><button type="button" className="ui-button justify-self-start" onClick={() => markUncertain(false)}>{t("zaloDiscovery.checked")}</button></>}
    {state.kind === "idle" && <>
      <form autoComplete="off" className="grid min-w-0 gap-2" onSubmit={event => { event.preventDefault(); void connect(); }}>
        <p className="text-ink-secondary">{t("zaloQuick.guide")}</p>
        <label className="grid min-w-0 gap-1">Zalo Bot API · {t("zaloOfficial.token")}
          <input ref={tokenField} type="password" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={289} required placeholder="Bot Token"
            onPaste={event => {
              const token = event.clipboardData.getData("text/plain").trim();
              if (!token) return;
              event.preventDefault();
              event.currentTarget.value = "";
              if (!/^\d{1,32}:[A-Za-z0-9_-]{1,256}$/.test(token)) { setInvalidToken(true); return; }
              void connect(token);
            }}
            disabled={busy || uncertain || !listKnown} className="min-h-12 min-w-0 rounded-lg border border-hairline bg-card px-3 py-2 text-[16px] text-ink" />
        </label>
        {invalidToken && <p role="alert">{t("zaloOfficial.invalid")}</p>}
        <button type="submit" className="ui-button ui-button-primary min-h-12 w-full" disabled={busy || uncertain || !listKnown}>{t("zaloQuick.connect")}</button>
      </form>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="ui-button min-h-11" disabled={busy || uncertain || !listKnown} onClick={() => void begin()}>{t("zaloOwnerQr.begin")}</button>
        <button type="button" className="ui-button min-h-11" disabled={busy} onClick={() => void load()}>{t("zaloDiscovery.list")}</button>
      </div></>}
    {state.kind === "accounts" && <><p>{t("zaloDiscovery.chooseBot")}</p>{state.items.map(item => <button key={item.grantId} type="button" className="ui-button max-w-full break-all justify-self-start" disabled={busy} onClick={() => update({ kind: "paired", ...item })}>{item.accountId}</button>)}{state.next && <button type="button" className="ui-button justify-self-start" disabled={busy} onClick={() => void load(state.next)}>{t("zaloDiscovery.more")}</button>}<button type="button" className="ui-button justify-self-start" disabled={busy} onClick={() => void load()}>{t("zaloDiscovery.first")}</button><button type="button" className="ui-button justify-self-start" disabled={busy} onClick={() => update({ kind: "idle" })}>{t("zaloDiscovery.add")}</button></>}
    {state.kind === "qr" && <><div className="w-fit rounded-lg bg-white p-3" aria-label={t("zaloOwnerQr.code")}><QRCodeSVG value={state.url} size={180} /></div><p>{t("zaloOwnerQr.waiting")}</p>{qrPending && <p role="status">{t("zaloDiscovery.qrPending")}</p>}<button type="button" className="ui-button justify-self-start" disabled={busy} onClick={() => void checkQr(state)}>{t("zaloDiscovery.checkQr")}</button></>}
    {state.kind === "bot" && <><p className="break-all">{t("zaloDiscovery.bot", { bot: state.name ? `${state.name} (${state.accountId})` : state.accountId })}</p>
      {state.quick && <label className="flex items-start gap-2"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />{t("zaloQuick.consent")}</label>}
      <button type="button" className="ui-button justify-self-start" disabled={busy || (!!state.quick && !consent)} onClick={() => void approveBot(state)}>{t("zaloDiscovery.confirmBot")}</button></>}
    {state.kind === "verified" && <>{!state.inspected ? <button type="button" className="ui-button justify-self-start" disabled={busy} onClick={() => void inspect(state)}>{t("zaloDiscovery.inspect")}</button> : <><label className="flex items-start gap-2"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />{t("zaloDiscovery.dedicated")}</label><button type="button" className="ui-button justify-self-start" disabled={busy || !consent} onClick={() => void startPair(state)}>{t("zaloDiscovery.startPair")}</button></>}</>}
    {state.kind === "challenge" && <>
      {busy ? <p role="status">{t(pollReady ? "zaloDiscovery.listening" : "zaloDiscovery.preparing")}</p> :
        <><p>{t("zaloDiscovery.challenge")}</p><button type="button" className="ui-button justify-self-start" onClick={() => void listen(state)}>{t("zaloDiscovery.listen")}</button></>}
      {(!busy || pollReady) && <code className="select-all break-all">{state.code}</code>}
      {busy && pollReady && <button type="button" className="ui-button justify-self-start" onClick={() => {
        void copyText(state.code).then(result => { if (current.current === state) setCopied(result === "copied"); });
      }}>{t(copied ? "zaloQuick.copied" : "zaloQuick.copy")}</button>}
    </>}
    {state.kind === "candidate" && <><p className="min-w-0 break-all">{t("zaloDiscovery.candidate", { sender: state.senderId, chat: state.conversationId })}</p><p>{t("zaloDiscovery.retention")}</p><label className="flex items-start gap-2"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />{t("zaloDiscovery.ownerConfirm")}</label><button type="button" className="ui-button justify-self-start" disabled={busy || !consent} onClick={() => void approveChat(state)}>{t("zaloDiscovery.approve")}</button></>}
    {state.kind === "paired" && <><p role="status">{t("zaloRuntime.paired")}</p><p className="min-w-0 break-all">{t("zaloDiscovery.bot", { bot: state.accountId })}</p><p className="min-w-0 break-all">{t("zaloDiscovery.candidate", { sender: state.senderId, chat: state.conversationId })}</p>
      {state.credentialStored === false && <p role="alert">{t("zaloRuntime.credentialUnavailable")}</p>}
      {!confirmRevoke && <ZaloApprovedReply key={state.grantId} ownerChat={{ accountId: state.accountId, grantId: state.grantId,
        senderId: state.senderId, conversationId: state.conversationId, canSend: approvedSendPilot }}
        connectionId={state.credentialStored ? undefined : state.sessionId} />}
      {ownerRuntimePilot && <ZaloOwnerRuntimeControls key={state.grantId} accountId={state.accountId} grantId={state.grantId} connectionId={state.credentialStored ? undefined : state.sessionId} />}
      <button type="button" className="ui-button justify-self-start" disabled={busy} onClick={() => void load()}>{t("zaloDiscovery.list")}</button><button type="button" className="ui-button justify-self-start" disabled={busy} onClick={() => update({ kind: "idle" })}>{t("zaloDiscovery.add")}</button>
      {confirmRevoke !== state.grantId ? <button type="button" className="ui-button justify-self-start" onClick={() => setConfirmRevoke(state.grantId)}>{t("zaloDiscovery.revoke")}</button> :
        <><p>{t("zaloDiscovery.revokeNotice")}</p><button type="button" className="ui-button justify-self-start" disabled={busy} onClick={() => void revoke(state)}>{t("zaloDiscovery.confirmRevoke")}</button>
          <button autoFocus type="button" className="ui-button justify-self-start" disabled={busy} onClick={() => setConfirmRevoke(undefined)}>{t("zaloPair.cancel")}</button></>}</>}
    {state.kind !== "idle" && state.kind !== "paired" && state.kind !== "accounts" && <button type="button" className="ui-button justify-self-start" disabled={busy && state.kind === "candidate"} onClick={cancel}>{t("zaloOwnerQr.cancel")}</button>}
  </section>;
}
