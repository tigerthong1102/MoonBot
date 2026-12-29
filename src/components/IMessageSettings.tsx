import { useEffect, useId, useRef, useState } from "react";
import { MessageCircle } from "lucide-react";
import { activeLocale, t } from "@/lib/i18n";
import { api, ApiError } from "@/state/api";
import type { Bot } from "@/state/store";
import { IMESSAGE_LENGTH, IMESSAGE_MINUTES, IMESSAGE_TURNS, TEXTING_TERMS, responseTimes, type IMessageChat, type IMessageLine,
  type IMessagePreview, type IMessageReview, type IMessageState } from "../../shared/imessage";
import { MessagesAccess } from "./MessagesAccess";
import { IMessageLinkForm, IMessageTermsConsent } from "./IMessageLinkForm";
import { SETTINGS_INPUT, SettingsField, SettingsFoldRow, SettingsMark } from "./SettingsPrimitives";

type Props = { bot: Pick<Bot, "id" | "threadId" | "name"> };
const when = (time: number) => new Date(time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const title = (chat: IMessageChat) => chat.name || chat.members.join(", ");

export function IMessageSettings({ bot }: Props) {
  const path = "/api/bots/" + encodeURIComponent(bot.id) + "/imessage?thread=" + encodeURIComponent(bot.threadId);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<IMessageState>({});
  const [review, setReview] = useState<IMessageReview>();
  const [selected, setSelected] = useState<IMessageChat>();
  const [history, setHistory] = useState<IMessageLine[]>([]);
  const [filter, setFilter] = useState("");
  const [query, setQuery] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [draft, setDraft] = useState("");
  const [preview, setPreview] = useState<IMessagePreview>();
  const [groupConsent, setGroupConsent] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [failed, setFailed] = useState(false);
  const [denied, setDenied] = useState(false);
  const request = useRef<AbortController | null>(null);
  const id = useId();
  const session = state.session;
  const canReply = selected?.members.some(m => state.links?.some(link => link.address === m.toLowerCase()));
  const stats = responseTimes(history);
  const matches = (value: string, search: string) => value.toLowerCase().includes(search.toLowerCase().trim());

  function denyAccess() {
    request.current?.abort();
    clear();
    setFilter(""); setReview(undefined); setState({}); setTermsAccepted(false); setDenied(true);
  }
  useEffect(() => {
    let refreshing = false;
    const controller = new AbortController();
    const refresh = async () => {
      if (request.current || refreshing) return;
      refreshing = true;
      try {
        const result = await api<IMessageState>(path, { signal: controller.signal, background: true });
        if (!controller.signal.aborted && !request.current) { setState(result); setFailed(false); setDenied(false); }
      } catch (error) {
        if (controller.signal.aborted) return;
        setFailed(true);
        if (error instanceof ApiError && error.status === 403) return denyAccess();
      } finally { refreshing = false; }
    };
    void refresh();
    const timer = session || open ? setInterval(() => void refresh(), 5000) : undefined;
    return () => { controller.abort(); clearInterval(timer); };
  }, [path, open, Boolean(session)]);
  useEffect(() => () => request.current?.abort(), []);

  function clear() {
    setFrom(""); setTo("");
    setSelected(undefined);
    setHistory([]);
    setPreview(undefined);
    setGroupConsent(false);
    setDraft("");
    setQuery("");
    setNotice("");
  }
  function acceptTerms(value: boolean) {
    setTermsAccepted(value);
    if (!value) { clear(); setReview(undefined); }
  }
  async function perform(action: "first" | "review" | "history" | "preview" | "send" | "start" | "stop", chat = selected) {
    if (request.current || (action !== "stop" && !termsAccepted)) return;
    const abort = new AbortController();
    request.current = abort;
    setBusy(true);
    setFailed(false);
    setNotice("");
    const key = chat?.key;
    const data = action === "first" ? { consent: true, accept: TEXTING_TERMS, from, to, text: draft } :
      action === "review" ? { accept: TEXTING_TERMS } : action === "start" ? { key, consent: true, token: review?.offer?.token,
      ...(chat?.group && groupConsent ? { groupConsent: true } : {}) } :
      action === "send" ? { key, consent: true, accept: TEXTING_TERMS, token: preview?.token, text: preview?.text } :
      action === "preview" ? { key, text: draft } : action === "history" ? { key } : {};
    if (action === "send" || action === "start") setPreview(undefined);
    try {
      const result = await api<IMessageState & IMessageReview & IMessagePreview & { lines: IMessageLine[]; result?: string }>(
        path, { method: "POST", signal: abort.signal, timeoutMs: 125_000,
          headers: { "content-type": "application/json", "accept-language": activeLocale() === "vi" ? "vi" : "en" },
          body: JSON.stringify({ action, ...data }) });
      if (abort.signal.aborted) return;
      if (action === "review") {
        clear();
        setReview(result);
      } else if (action === "history") {
        clear();
        setSelected(chat);
        setHistory(result.lines);
      } else if (action === "preview") setPreview(result);
      else if (action === "send" || action === "first") {
        if (action === "first") { clear(); setReview(undefined); }
        if (result.result === "submitted") setDraft("");
        setNotice(t(result.result === "submitted" ? "imessage.submitted" : "imessage.cancelled"));
      } else {
        setState(result);
        clear();
        setReview(undefined);
        if (result.result === "cancelled") setNotice(t("imessage.cancelled"));
      }
    } catch (error) {
      if (abort.signal.aborted) return;
      const code = error instanceof ApiError ? error.body?.error : undefined;
      const uncertain = code === "uncertain" || ((action === "first" || action === "send") && !code);
      if (error instanceof ApiError && error.status === 403) return denyAccess();
      if (action === "first") { clear(); setReview(undefined); }
      setNotice(t(code === "existing" ? "imessage.existing" : code === "automation" ? "imessage.automation" : code === "messages_access" ? "imessage.access" :
        uncertain ? "imessage.uncertain" : "imessage.error"));
      if (uncertain) setDraft("");
      setPreview(undefined);
    } finally {
      request.current = null;
      setBusy(false);
    }
  }
  const chats = review?.chats.filter(c => matches([c.name, ...c.members].join(" "), filter));
  const lines = history.filter(line => matches(line.text, query));
  return <SettingsFoldRow id="imessage" panelId={id} title={t("imessage.title")}
    leading={<SettingsMark><MessageCircle size={18} /></SettingsMark>}
    subtitle={session ? t("imessage.running", { time: when(session.until), count: session.remaining }) : t("imessage.subtitle")}
    open={open} onToggle={() => {
      if (busy) return;
      clear(); setReview(undefined); setFilter(""); setTermsAccepted(false); setOpen(!open);
    }}>
    {open && denied && <p role="status" className="px-4 pb-4 text-[13px]">{t("imessage.ownerOnly")}</p>}
    {open && !denied && <section className="flex flex-col gap-3 px-4 pb-4 pt-3 text-[13px] leading-[18px] text-ink">
      <p className="text-ink-secondary">{t("imessage.setup")}</p>
      {!session && !selected && <MessagesAccess path={path} busy={busy} onDenied={denyAccess} />}
      {!session && !selected && !busy && <IMessageLinkForm path={path} links={state.links ?? []}
        accepted={termsAccepted} onAccept={acceptTerms} onDenied={denyAccess}
        onUpdate={result => { setState(result); clear(); setReview(undefined); }} />}
      {session && <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 break-words"><bdi dir="ltr">{session.members.join(", ")}</bdi> · {session.provider} · {session.model}</p>
        <button type="button" className="ui-button" disabled={busy} onClick={() => void perform("stop")}>{t("imessage.stop")}</button>
      </div>}
      {session?.lastSubmitted && <p role="status">{t("imessage.lastSubmitted")}</p>}
      {state.stopped && <p role="status">{t(`imessage.${state.stopped}`)}</p>}
      {(notice || failed) && <p role="status">{notice || t("imessage.error")}</p>}
      {busy && <p role="status">{t("settings.customThemes.loading")}</p>}
      {!selected && <>
        {session && <IMessageTermsConsent accepted={termsAccepted} onAccept={acceptTerms} disabled={busy} />}
        <button type="button" className="ui-button self-start" disabled={busy || !termsAccepted} onClick={() => void perform("review")}>
          {t(review ? "organization.refresh" : "imessage.review")}</button>
        {!session && termsAccepted && <details>
          <summary className="cursor-pointer">{t("personalInbox.newConversation")}</summary>
          <fieldset className="mt-2 flex flex-col gap-2" disabled={busy}>
            <p>{t("imessage.prepare")}</p>
            <SettingsField label={t("activity.from")}>
              <input type="tel" dir="ltr" autoComplete="off" className={SETTINGS_INPUT} value={from} onChange={e => setFrom(e.target.value)} />
            </SettingsField>
            <SettingsField label={t("activity.to")}>
              <input type="tel" dir="ltr" autoComplete="off" className={SETTINGS_INPUT} value={to} onChange={e => setTo(e.target.value)} />
            </SettingsField>
            <SettingsField label={t("imessage.draft")}>
              <textarea className={SETTINGS_INPUT + " h-auto py-2"} rows={3} maxLength={IMESSAGE_LENGTH} value={draft}
                autoComplete="off" spellCheck={false} onChange={e => setDraft(e.target.value)} />
            </SettingsField>
            <button type="button" className="ui-button self-start" disabled={!draft.trim() || from === to ||
              ![from, to].every(value => /^\+[1-9]\d{7,14}$/.test(value))}
              onClick={() => void perform("first")}>{t("imessage.confirm")}</button>
          </fieldset>
        </details>}
        {review && <SettingsField label={t("imessage.find")}>
          <input className={SETTINGS_INPUT} type="search" spellCheck={false} autoComplete="off" value={filter} onChange={e => setFilter(e.target.value)} />
        </SettingsField>}
        {chats?.length === 0 && <p role="status">{t("imessage.empty")}</p>}
        <div className="max-h-64 overflow-y-auto">
          {chats?.map(chat => <button key={chat.key} type="button" disabled={busy} onClick={() => void perform("history", chat)}
            className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 py-2 text-start hover:bg-menu-hover">
            <span className="min-w-0 flex-1 truncate"><bdi>{title(chat)}</bdi></span>
            {chat.unread && <span>{t("task.unread")}</span>}
            <span className="text-ink-secondary">{new Date(chat.at).toLocaleDateString()}</span>
          </button>)}
        </div>
      </>}
      {selected && <>
        <button type="button" disabled={busy} className="ui-button self-start" onClick={clear}>{t("rail.back")}</button>
        <p className="break-words font-medium"><bdi>{title(selected)}</bdi></p>
        {selected.name && <p dir="ltr" className="break-words">{selected.members.join(", ")}</p>}
        {!session && (!canReply ? <p>{t("imessage.linkFirst")}</p> : review?.offer ? <>
          <p>{t(selected.group ? "imessage.group" : "imessage.direct")}</p>
          <p className="text-ink-secondary">{t("imessage.consent", { bot: bot.name, model: review.offer.provider + " / " + review.offer.model,
            count: IMESSAGE_TURNS, minutes: IMESSAGE_MINUTES })}</p>
          {selected.group && <label className="flex items-start gap-2">
            <input type="checkbox" checked={groupConsent} disabled={busy} onChange={e => setGroupConsent(e.target.checked)} />
            <span>{t("imessage.groupAgreement", { model: review.offer.provider + " / " + review.offer.model })}</span>
          </label>}
          <button type="button" className="ui-button self-start" disabled={busy || Boolean(preview) || Boolean(draft) || (selected.group && !groupConsent)}
            onClick={() => void perform("start")}>{t("imessage.start")}</button>
        </> : <p>{t("imessage.model")}</p>)}
        <SettingsField label={t("imessage.history")}>
          <input className={SETTINGS_INPUT} type="search" spellCheck={false} autoComplete="off" value={query} onChange={e => setQuery(e.target.value)} />
        </SettingsField>
        {stats.minutes !== null && <p className="text-ink-secondary">{t("imessage.stats", { count: stats.count, minutes: stats.minutes })}</p>}
        {lines.length === 0 && <p>{t("imessage.empty")}</p>}
        <ol className="flex max-h-64 flex-col gap-2 overflow-y-auto">
          {lines.map((line, index) => <li key={index}>
            <span className="text-ink-secondary"><bdi>{line.from ?? t("chat.you")}</bdi> · {when(line.at)}</span>
            <p dir="auto" className="whitespace-pre-wrap break-words">{line.text}</p>
          </li>)}
        </ol>
        {!session && (preview ? <>
          <p dir="ltr" className="break-words font-medium">{preview.chat.members.join(", ")}</p>
          <p dir="auto" className="whitespace-pre-wrap break-words">{preview.text}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} className="ui-button" onClick={() => setPreview(undefined)}>{t("common.cancel")}</button>
            <button type="button" disabled={busy} className="ui-button" onClick={() => void perform("send")}>{t("imessage.confirm")}</button>
          </div>
        </> : <>
          <SettingsField label={t("imessage.draft")}>
            <textarea className={SETTINGS_INPUT + " h-auto py-2"} rows={3} maxLength={IMESSAGE_LENGTH} value={draft}
              disabled={busy} spellCheck={false} autoComplete="off" onChange={e => setDraft(e.target.value)} />
          </SettingsField>
          <button type="button" className="ui-button self-start" disabled={busy || !draft.trim()} onClick={() => void perform("preview")}>
            {t("imessage.preview")}</button>
        </>)}
      </>}
    </section>}
  </SettingsFoldRow>;
}
