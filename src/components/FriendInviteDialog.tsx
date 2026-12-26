import { useEffect, useRef, useState } from "react";
import { Check, Globe, Link2, Mail, X } from "lucide-react";
import { friendAddress, friendDownloadUrl, friendLink, friendInviteResult, inviteEdition, inviteLanguages, type FriendInviteResult } from "../../shared/friend-invite";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { openExternalLink } from "@/lib/app-links";
import { useCopyFeedback } from "@/lib/copy-text";
import { activeLocale, isolateLtr, t as translate } from "@/lib/i18n";
import { serverFetch } from "@/lib/relay-server";
import { InviteSharing } from "./InviteSharing";
import { Layer } from "./Layer";

async function submit(sender: string | null, email: string, lang: string) {
  if (!sender) {
    const { strings } = inviteEdition(lang);
    const body = [strings.intro, strings.body, "https://app.startupbot.ai/", friendDownloadUrl(lang)].join("\r\n\r\n");
    const subject = encodeURIComponent(strings.draftSubject);
    await openExternalLink(`mailto:${encodeURIComponent(email).replace("%40", "@")}?subject=${subject}&body=${encodeURIComponent(body)}`);
    return "draft" as const;
  }
  if (import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1") {
    const response = await serverFetch("/api/web/friend-invites", {
      method: "POST", headers: { "content-type": "application/json" },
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
  const done = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const [touched, setTouched] = useState(false);
  const [address, setAddress] = useState("");
  const [result, setResult] = useState<FriendInviteResult | "draft" | "sending" | null>(null);
  const ui = inviteEdition(activeLocale());
  const [language, setLanguage] = useState<string | null>(null);
  const t = ui.strings;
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

  useModalDialog(dialog, close);
  useEffect(() => { (accepted ? done : input).current?.focus(); }, [accepted]);
  async function send() {
    if (pending.current || !email || self || result) return;
    pending.current = true;
    setResult("sending");
    try {
      setResult(await submit(sender, email, letter.id));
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
              onChange={e => { setLanguage(e.target.value); if (result === "draft") setResult(null); }}>
              {inviteLanguages.map(({ id, native, tag, dir }) => <option key={id} value={id} lang={tag} dir={dir}>{native}</option>)}
            </select>
          </label>}
          <img src="/startupbot-icon-192.png" alt="" width={80} height={80} />
          <button type="button" className="ui-icon-button absolute right-2 top-2 size-11 rounded-full bg-raised/65 text-ink hover:bg-raised" aria-label={t.close} onClick={close}>
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <div className="flex flex-col gap-4 px-5 py-6 [overflow-wrap:anywhere] sm:px-8">
          <h2 id="invite-friend-title" className="text-[20px] font-semibold tracking-[-0.01em] text-balance">{t.title}</h2>
          {accepted ? <>
            <p role="status" className="text-[14px] text-ink-secondary">{t.accepted.replace("{email}", () => isolateLtr(address.trim()))}</p>
            <button ref={done} type="button" onClick={close} className="ui-button ui-button-primary ui-button-pill ui-button-lg min-w-20 self-center">{t.done}</button>
          </> : <form className="flex flex-col gap-3" noValidate onSubmit={e => { e.preventDefault(); void send(); }}>
            <div dir={ui.dir} className="flex items-center gap-2">
              <input ref={input} type="email" dir="ltr" autoComplete="off" autoCapitalize="none" spellCheck={false}
                aria-label={t.email} placeholder={t.email} aria-describedby={sender || error || result === "draft" ? "invite-friend-note" : undefined}
                aria-invalid={Boolean(invalid || self)} value={address} readOnly={busy} onBlur={() => setTouched(true)}
                onChange={e => { setAddress(e.target.value); setTouched(false); setResult(null); }}
                className="min-h-11 min-w-0 flex-1 rounded-lg border border-hairline bg-inset px-3 text-[16px] placeholder:text-ink-tertiary focus:border-focus" />
              <button type="submit" disabled={!email || !!self || !!result} title={sender ? undefined : t.draft}
                className="ui-button ui-button-primary ui-button-pill min-h-11 min-w-11 max-w-[42%] shrink-0 whitespace-normal sm:px-5">
                {busy ? t.sending : sender ? t.send : <>
                  <Mail size={18} aria-hidden="true" className="sm:hidden" />
                  <span className="sr-only sm:not-sr-only">{t.draft}</span>
                </>}
              </button>
            </div>
            {(sender || error || result === "draft") && <div id="invite-friend-note" className="text-[13px] leading-5 text-ink-secondary">
              {sender && <p>{t.disclosure.replace("{email}", () => isolateLtr(sender))}</p>}
              <p role="status" className={error ? "text-danger" : undefined}>{error ?? (result === "draft" ? t.finish : null)}</p>
            </div>}
            <Sharing key={sender} sender={sender} lang={letter.id} />
          </form>}
        </div>
      </div>
    </div>
  </Layer>;
}

async function loadCode(sender: string) {
  if (import.meta.env.VITE_STARTUPBOT_BROWSER_APP !== "1")
    return window.ogb?.personalAccount?.friendCode?.(sender);
  const response = await serverFetch("/api/web/friend-invites", {
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) return null;
  const profile = await response.json();
  return profile.sender === sender ? profile.code : null;
}

function Sharing({ lang, sender }: { lang: string; sender: string | null }) {
  const supported = import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1" || !!window.ogb?.personalAccount?.friendCode;
  const [attempt, retry] = useState(0);
  const [code, setCode] = useState<string | null | undefined>(sender ? undefined : null);
  useEffect(() => {
    if (!sender) return;
    let disposed = false;
    void loadCode(sender).catch(() => null).then(value => {
      if (!disposed) setCode(typeof value === "string" ? value : null);
    });
    return () => { disposed = true; };
  }, [sender, attempt]);
  if (code === undefined) return null;
  if (sender && (!supported || !code || !/^[a-f0-9]{24}$/.test(code))) return <>
    <p role="status" className="text-[13px] text-ink-secondary">{inviteEdition(activeLocale()).strings.lookupFailed}</p>
    <button type="button" className="ui-button ui-button-ghost ui-button-pill self-center"
      onClick={() => { setCode(undefined); retry(n => n + 1); }}>{translate("settings.profile.retry")}</button>
  </>;
  const link = friendLink(lang, code);
  return <>
    <CopyLink key={"copy-" + link} link={link} />
    <InviteSharing key={"share-" + link} lang={lang} link={link} />
  </>;
}

function CopyLink({ link }: { link: string }) {
  const { state, copy } = useCopyFeedback(link);
  const t = inviteEdition(activeLocale()).strings;
  return <button type="button" onClick={copy} className="ui-button ui-button-ghost ui-button-pill max-w-full self-center whitespace-normal">
    {state === "copied" ? <Check size={16} aria-hidden="true" /> : <Link2 size={16} aria-hidden="true" />}
    <span aria-live="polite">{state === "copied" ? t.copied : state === "failed" ? t.copyFailed : t.copy}</span>
  </button>;
}
