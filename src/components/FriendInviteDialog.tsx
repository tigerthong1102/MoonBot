import { useEffect, useId, useRef, useState } from "react";
import { Check, Globe, X } from "lucide-react";
import { friendAddress, friendLink, friendInviteResult, inviteEdition, inviteLanguages, type FriendInviteResult } from "../../shared/friend-invite";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { activeLocale, isolateLtr, t as translate } from "@/lib/i18n";
import { serverFetch } from "@/lib/relay-server";
import { InviteSharing } from "./InviteSharing";
import { Layer } from "./Layer";

async function submit(sender: string | null, email: string, lang: string, locale: string) {
  if (!sender) return "signedOut" as const;
  if (import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1") {
    const response = await serverFetch("/api/web/friend-invites", {
      method: "POST", headers: { "content-type": "application/json", "x-startupbot-invite-locale": locale },
      body: JSON.stringify({ sender, email, lang }), cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000),
    });
    if (response.status === 202 && (await response.json())?.accepted !== true) return "unavailable" as const;
    return friendInviteResult(response.status);
  }
  return friendInviteResult(await window.ogb?.personalAccount?.inviteFriend?.(sender, email, lang) ?? 503);
}

export function FriendInviteDialog({ sender, close }: { sender: string | null; close: () => void }) {
  const dialog = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const emailId = useId();
  const done = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const [touched, setTouched] = useState(false);
  const [address, setAddress] = useState("");
  const [result, setResult] = useState<FriendInviteResult | "sending" | null>(null);
  const ui = inviteEdition(activeLocale());
  const [language, setLanguage] = useState<string | null>(null);
  const t = ui.strings;
  const [heading, setHeading] = useState<{ locale: string; title: string } | null>(null);
  const email = friendAddress(address);
  const letter = language ? inviteEdition(language) : ui;
  const self = email && email === sender;
  const busy = result === "sending";
  const accepted = result === "accepted";
  const invalid = result === "invalid" || (touched && address.trim() && !email);
  const error = self ? t.self : invalid ? t.invalid
    : result === "limited" ? t.limit
    : result === "signedOut" ? t.signedOut
    : result === "unavailable" ? t.failed : null;

  useModalDialog(dialog, close, { cycleTab: true });
  useEffect(() => { (accepted ? done : input).current?.focus(); }, [accepted]);
  async function send() {
    if (pending.current || !email || self || result) return;
    input.current?.focus();
    pending.current = true;
    setResult("sending");
    try {
      setResult(await submit(sender, email, letter.id, ui.id));
    } catch {
      setResult("unavailable");
    } finally {
      pending.current = false;
    }
  }

  return <Layer modal>
    <div className="ui-scrim fixed inset-0 z-[60] flex items-center justify-center p-4"
      onMouseDown={e => { if (e.target === e.currentTarget) close(); }}>
      <div ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="invite-friend-title"
        className="ui-modal relative max-h-full w-full max-w-[460px] overflow-y-auto text-center text-ink outline-none">
        <header className="relative flex h-32 items-center justify-center bg-linear-to-br from-accent/40 via-accent/20 to-raised">
          {!accepted && <label className="absolute left-2 top-2 flex size-11 items-center justify-center rounded-full bg-raised/65 text-ink hover:bg-raised focus-within:ring-2 focus-within:ring-focus">
            <Globe size={20} aria-hidden="true" />
            <select name="recipientLanguage" aria-label={t.language} title={letter.native}
              disabled={busy} value={letter.id} className="absolute inset-0 h-full w-full cursor-pointer opacity-0 [color-scheme:var(--code-color-scheme)] [&_option]:bg-menu [&_option]:text-ink"
              onChange={e => { setLanguage(e.target.value); }}>
              {inviteLanguages.map(({ id, native, tag, dir }) => <option key={id} value={id} lang={tag} dir={dir}>{native}</option>)}
            </select>
          </label>}
          <img src="/startupbot-icon-192.png" alt="" width={80} height={80} />
          <button type="button" className="ui-icon-button absolute right-2 top-2 size-11 rounded-full bg-raised/65 text-ink hover:bg-raised" title={t.close} aria-label={t.close} onClick={close}>
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <div lang={ui.tag} className="flex flex-col gap-4 px-5 py-6 [&:lang(ur)]:leading-[2] [overflow-wrap:anywhere] sm:px-8">
          <h2 id="invite-friend-title" className="text-[20px] font-semibold tracking-[-0.01em] text-balance">{heading?.locale === ui.id ? heading.title : t.title}</h2>
          {!sender ? <p role="status">{t.signedOut}</p> : accepted ? <>
            <p role="status" className="text-[14px] text-ink-secondary">{t.accepted.replace("{email}", () => isolateLtr(address.trim()))}</p>
            <button ref={done} type="button" onClick={close} title={t.done} className="ui-icon-button size-12 self-center rounded-full bg-ink text-card">
              <Check size={20} aria-hidden="true" /><span className="sr-only">{t.done}</span>
            </button>
          </> : <form className="@container flex flex-col gap-3" noValidate onSubmit={e => { e.preventDefault(); void send(); }}>
            <label htmlFor={emailId} dir={ui.dir} className="text-start text-[14px] font-medium text-ink">{t.email}</label>
            <div dir={ui.dir} className="flex flex-wrap items-center justify-center gap-2 @max-[17rem]:flex-col @max-[17rem]:flex-nowrap @max-[17rem]:items-stretch">
              <input id={emailId} ref={input} type="email" dir="ltr" autoComplete="off" autoCapitalize="none" spellCheck={false}
                aria-describedby={error ? "invite-friend-note" : undefined}
                aria-invalid={Boolean(invalid || self)} value={address} readOnly={busy} onBlur={() => setTouched(true)}
                onChange={e => { setAddress(e.target.value); setTouched(false); setResult(null); }}
                className="min-h-11 min-w-[min(100%,11rem)] flex-1 rounded-lg border border-ink-secondary bg-raised px-3 text-[16px] focus:border-focus" />
              <button type="submit" disabled={!email || !!self || !!result}
                className="ui-button ui-button-primary ui-button-pill min-h-11 min-w-11 max-w-full shrink-0 whitespace-normal leading-[1.5] [&:lang(ur)]:leading-[2] [&:lang(ur)]:px-5 sm:px-5">
                {busy ? t.sending : t.send}
              </button>
            </div>
            {(error) && <p id="invite-friend-note" role="status"
              className="text-[13px] leading-[1.5] text-danger [&:lang(ur)]:leading-[2]">
              {error}
            </p>}
            <Sharing key={sender} sender={sender} locale={ui.id} setHeading={setHeading} focusEmail={() => input.current?.focus()} />
          </form>}
        </div>
      </div>
    </div>
  </Layer>;
}

async function loadCode(sender: string, locale: string) {
  if (import.meta.env.VITE_STARTUPBOT_BROWSER_APP !== "1")
    return window.ogb?.personalAccount?.friendCode?.(sender, locale);
  const response = await serverFetch("/api/web/friend-invites", {
    headers: { "x-startupbot-invite-locale": locale },
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) return null;
  const profile = await response.json();
  return profile.sender === sender ? { code: profile.code, title: profile.title } : null;
}

function Sharing({ sender, locale, setHeading, focusEmail }: {
  sender: string | null;
  locale: string;
  setHeading: (value: { locale: string; title: string } | null) => void;
  focusEmail: () => void;
}) {
  const supported = import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1" || !!window.ogb?.personalAccount?.friendCode;
  const [attempt, retry] = useState(0);
  const [code, setCode] = useState<string | null | undefined>(sender ? undefined : null);
  useEffect(() => {
    if (!sender) return;
    let disposed = false;
    void loadCode(sender, locale).catch(() => null).then(value => {
      if (disposed) return;
      const code = typeof value === "string" ? value : value?.code;
      const title = typeof value === "object" ? value?.title : null;
      setCode(typeof code === "string" ? code : null);
      setHeading(typeof title === "string" && title.trim() && title.length <= 80 ? { locale, title } : null);
    });
    return () => { disposed = true; };
  }, [sender, locale, setHeading, attempt]);
  if (code === undefined) return null;
  if (sender && (!supported || !code || !/^(?:[A-Z][A-Z0-9]{8}[0-9]|[a-f0-9]{24})$/.test(code))) return <>
    <p role="status" className="text-[13px] text-ink-secondary">{inviteEdition(activeLocale()).strings.lookupFailed}</p>
    <button type="button" className="ui-button ui-button-ghost ui-button-pill min-h-11 self-center"
      onClick={() => { focusEmail(); setCode(undefined); retry(n => n + 1); }}>{translate("settings.profile.retry")}</button>
  </>;
  if (!code) return null;
  const link = friendLink(code);
  return <InviteSharing key={link} link={link} code={code} />;
}
