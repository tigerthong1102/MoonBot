import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Check, Inbox, Plus, X } from "lucide-react";
import { activeLocale, t } from "@/lib/i18n";
import { api, ApiError } from "@/state/api";
import { TEXTING_TERMS } from "../../shared/imessage";
import { smsNumber, type SmsState } from "../../shared/sms";
import { IMessageTermsConsent } from "./IMessageLinkForm";
import { CommandLine, SettingsFoldRow, SettingsMark } from "./SettingsPrimitives";
import { defaultTextingPhoneDraft, TextingPhoneField, textingPhoneNumber } from "./TextingPhoneField";

type Action = { action: "sms-check" | "sms-close" } |
  { action: "sms-open"; destination: string; senders: string[]; accept: typeof TEXTING_TERMS; consent: true };

function SmsAccess({ path, busy }: { path: string; busy: boolean }) {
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
    } catch (error) { if (!controller.signal.aborted) setResult(error instanceof ApiError && error.status === 403 ? "denied" : "unavailable"); }
    finally { if (request.current === controller) request.current = null; }
  }
  return <div className="flex flex-wrap items-center gap-2">
    <button type="button" className="ui-button" disabled={busy || result === "checking"} onClick={() => void inspect()}>
      {t("sms.checkAccess")}</button>
    {result && <span role="status" className="text-ink-secondary">
      {t(result === "denied" ? "imessage.ownerOnly" : result === "ready" ? "sms.accessReady" : result === "unsupported" ? "sms.unsupported" :
        result === "checking" ? "settings.customThemes.loading" : "sms.access")}</span>}
  </div>;
}

function SmsSetup({ path, busy, open }: { path: string; busy: boolean; open(action: Action): void }) {
  const [destination, setDestination] = useState(defaultTextingPhoneDraft), [sender, setSender] = useState(defaultTextingPhoneDraft);
  const [numbers, setNumbers] = useState<string[]>([]);
  const [accepted, setAccepted] = useState(false), [permission, setPermission] = useState(false);
  const senderInput = useRef<HTMLInputElement>(null);
  const receiving = textingPhoneNumber(destination, smsNumber), candidate = textingPhoneNumber(sender, smsNumber);
  const senderError = sender.value.trim() && (!candidate ? "sms.invalid" : candidate === receiving ? "sms.same" :
    numbers.includes(candidate) ? "sms.duplicate" : numbers.length >= 12 ? "sms.limit" : undefined);
  const senders = candidate && !senderError ? [...numbers, candidate] : numbers;
  const conflicts = receiving && numbers.includes(receiving);
  const allowed = !busy && permission && accepted && receiving && !conflicts && !senderError && senders.length > 0;
  function changed() { setAccepted(false); setPermission(false); }
  function add() {
    if (busy || !candidate || senderError) return;
    setNumbers([...numbers, candidate]); setSender({ ...sender, value: "" }); changed();
    senderInput.current?.focus();
  }
  return <form className="flex flex-col gap-3" onSubmit={e => {
    e.preventDefault();
    if (allowed && receiving) open({ action: "sms-open", destination: receiving, senders, accept: TEXTING_TERMS, consent: true });
  }}>
    <p className="text-ink-secondary">{t("sms.setup")}</p>
    <SmsAccess path={path} busy={busy} />
    <TextingPhoneField label={t("sms.destination")} countryLabel={t("sms.destinationCountry")} draft={destination} disabled={busy}
      onChange={next => { setDestination(next); changed(); }} />
    {destination.value.trim() && !receiving && <p role="status" className="text-danger">{t("sms.invalid")}</p>}
    <TextingPhoneField label={t("sms.sender")} countryLabel={t("sms.senderCountry")} draft={sender} disabled={busy}
      inputRef={senderInput} onEnter={add} onChange={next => { setSender(next); changed(); }} />
    <p className="text-ink-secondary">{t("sms.numberHelp")}</p>
    {numbers.length > 0 && <ul aria-label={t("sms.senders")} className="flex flex-wrap gap-2">
      {numbers.map(number => <li key={number} className="inline-flex items-center gap-1 rounded-full bg-inset ps-3 pe-1">
        <bdi dir="ltr" className="tabular-nums">{number}</bdi>
        <button type="button" className="ui-icon-button" aria-label={t("sms.remove", { number })} disabled={busy}
          onClick={() => { setNumbers(numbers.filter(n => n !== number)); changed(); senderInput.current?.focus(); }}><X size={13} /></button>
      </li>)}
    </ul>}
    {(conflicts || senderError) && <p role="status" className="text-danger">{t(conflicts ? "sms.same" : senderError || "sms.invalid")}</p>}
    <button type="button" className="ui-button self-start" disabled={busy || !candidate || Boolean(senderError)} onClick={add}>
      <Plus aria-hidden="true" size={14} />{t("sms.add")}</button>
    <p className="text-ink-secondary">{t("sms.privacy")}</p>
    <label className="flex items-start gap-2"><input type="checkbox" checked={permission} disabled={busy}
      onChange={e => setPermission(e.target.checked)} />{t("sms.permission")}</label>
    <IMessageTermsConsent accepted={accepted} onAccept={setAccepted} disabled={busy} />
    <button type="submit" className="ui-button ui-button-primary self-start" disabled={!allowed}>{t("sms.open")}</button>
  </form>;
}

const time = (at: number) => new Date(at).toLocaleTimeString(activeLocale(), { hour: "2-digit", minute: "2-digit" });

function SmsSession({ state, now }: { state: SmsState; now: number }) {
  const joined = state.peers.filter(p => !p.phrase);
  const pending = state.peers.filter(p => p.phrase && now < state.joinUntil);
  const messages = state.messages.slice(-50).reverse();
  return <>
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h4 className="font-medium">{t(joined.length ? "sms.inbox" : "sms.waiting")}</h4>
      <span className="text-ink-secondary">{t("sms.until", { time: time(state.until) })}</span>
    </div>
    <p className="text-ink-secondary">{t("sms.receiving")} <bdi dir="ltr" className="select-text font-medium text-ink">{state.destination}</bdi></p>
    {pending.length > 0 && <>
      <p>{t("sms.join", { time: time(state.joinUntil) })}</p>
      <ul aria-label={t("sms.pending")} className="flex flex-col divide-y divide-hairline">
        {pending.map(p => <li key={p.number} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-1.5">
          <bdi dir="ltr">{p.number}</bdi>
          <CommandLine command={p.phrase!} copyLabel={t("sms.copy", { number: p.number })} />
        </li>)}
      </ul>
    </>}
    {joined.length > 0 && <ul aria-label={t("sms.joined")} className="flex flex-wrap gap-2">
      {joined.map(p => <li key={p.number} className="inline-flex items-center gap-1 rounded-full bg-inset px-2.5 py-1">
        <Check size={13} aria-hidden="true" /><bdi dir="ltr" className="tabular-nums">{p.number}</bdi></li>)}
    </ul>}
    <p className="text-ink-secondary">{t("sms.afterJoin")}</p>
    {messages.length > 0 ? <ol aria-label={t("sms.messages")} className="max-h-64 overflow-y-auto divide-y divide-hairline">
      {messages.map((m, index) => <li key={m.at + "/" + m.from + "/" + index} className="py-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <bdi dir="ltr" className="font-medium tabular-nums">{m.from}</bdi>
          <time dateTime={new Date(m.at).toISOString()} className="text-xs text-ink-secondary">{time(m.at)}</time>
        </div>
        <p dir="auto" className="mt-1 select-text whitespace-pre-wrap break-words">{m.text}</p>
      </li>)}
    </ol> : <p role="status" className="text-ink-secondary">{t(joined.length ? "sms.empty" : pending.length ? "sms.noJoin" : "sms.expired")}</p>}
  </>;
}

function SmsPanel({ path }: { path: string }) {
  const [state, setState] = useState<SmsState | null>();
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState("");
  const [now, setNow] = useState(Date.now);
  const read = useRef<AbortController | null>(null), write = useRef<AbortController | null>(null);
  const panel = useRef<HTMLElement>(null), focusPanel = useRef(false);
  const request = useCallback(async (action: Action, controller: AbortController) => {
    const result = await api<{ sms: SmsState | null }>(path, { method: "POST", signal: controller.signal,
      headers: { "content-type": "application/json" }, body: JSON.stringify(action), background: action.action === "sms-check" });
    if (controller.signal.aborted) return;
    if (result.sms === undefined) throw new Error("sms_missing");
    const at = Date.now();
    setNow(at); setState(result.sms && result.sms.until > at ? result.sms : null); setNotice("");
  }, [path]);
  function showError(error: unknown) {
    const denied = error instanceof ApiError && [401, 403, 404].includes(error.status);
    setState(previous => denied ? undefined : previous ? { ...previous, peers: [], messages: [] } : previous);
    setNotice(t(error instanceof ApiError && error.status === 403 ? "imessage.ownerOnly" :
      error instanceof ApiError && error.body?.error === "messages_access" ? "sms.access" : "sms.error"));
  }
  const refresh = useCallback(async () => {
    if (document.hidden || read.current || write.current) return;
    const controller = new AbortController(); read.current = controller;
    try { await request({ action: "sms-check" }, controller); }
    catch (error) { if (!controller.signal.aborted) showError(error); }
    finally { if (read.current === controller) read.current = null; }
  }, [request]);
  useEffect(() => {
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus); document.addEventListener("visibilitychange", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus); document.removeEventListener("visibilitychange", onFocus);
      read.current?.abort(); read.current = null; write.current?.abort(); write.current = null;
    };
  }, [refresh]);
  const active = Boolean(state);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void refresh(), 5000);
    return () => clearInterval(timer);
  }, [active, refresh]);
  const until = state?.until, joinUntil = state?.joinUntil;
  useEffect(() => {
    if (!until || !joinUntil) return;
    const next = joinUntil > now ? Math.min(joinUntil, until) : until;
    const timer = setTimeout(() => {
      const at = Date.now(); setNow(at);
      if (at >= until) setState(null);
      void refresh();
    }, Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [until, joinUntil, now, refresh]);
  useLayoutEffect(() => { if (focusPanel.current && !busy) { focusPanel.current = false; panel.current?.focus(); } }, [busy]);
  async function act(action: Action) {
    if (write.current) return;
    read.current?.abort(); read.current = null;
    const controller = new AbortController(); write.current = controller;
    setBusy(true); setNotice("");
    try { await request(action, controller); }
    catch (error) { if (!controller.signal.aborted) showError(error); }
    finally {
      if (write.current === controller) { write.current = null; focusPanel.current = true; setBusy(false); }
    }
  }
  return <section ref={panel} tabIndex={-1} aria-label={t("sms.title")} aria-busy={busy}
    className="flex flex-col gap-3 px-4 pb-4 text-[13px] leading-[18px] text-ink outline-none">
    {notice ? <p role="alert" className="text-danger">{notice}</p> : state === undefined ?
      <p role="status" className="text-ink-secondary">{t("settings.customThemes.loading")}</p> :
      state ? <SmsSession state={state} now={now} /> : <SmsSetup path={path} busy={busy} open={action => void act(action)} />}
    {(state || notice) && <div className="flex flex-wrap items-center gap-2">
      <button type="button" className="ui-button" disabled={busy} onClick={() => void refresh()}>{t("sms.refresh")}</button>
      {state && <button type="button" className="settings-quiet" data-danger="" disabled={busy}
        onClick={() => void act({ action: "sms-close" })}>{t("sms.close")}</button>}
    </div>}
  </section>;
}

export function SmsInboxSettings({ bot }: { bot: { id: string; threadId: string } }) {
  const [open, setOpen] = useState(false), id = useId();
  const path = "/api/bots/" + encodeURIComponent(bot.id) + "/imessage?thread=" + encodeURIComponent(bot.threadId);
  return <SettingsFoldRow id="sms-inbox" panelId={id} title={t("sms.title")} subtitle={t("sms.subtitle")}
    leading={<SettingsMark><Inbox aria-hidden="true" size={18} /></SettingsMark>} open={open} onToggle={() => setOpen(!open)}>
    {open && <SmsPanel key={path} path={path} />}
  </SettingsFoldRow>;
}
