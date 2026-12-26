import { useEffect, useRef, useState } from "react";
import { Check, Globe, Link2, X } from "lucide-react";
import { friendAddress, friendDownloadUrl, friendInviteResult, inviteEdition, inviteLanguages, type FriendInviteResult } from "../../shared/friend-invite";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { openExternalLink } from "@/lib/app-links";
import { useCopyFeedback } from "@/lib/copy-text";
import { activeLocale, isolateLtr } from "@/lib/i18n";
import { serverFetch } from "@/lib/relay-server";
import { InviteSharing } from "./InviteSharing";
import { Layer } from "./Layer";

async function submit(sender: string | null, email: string, lang: string) {
  if (!sender) {
    const { strings } = inviteEdition(lang);
    const body = [strings.intro, strings.body, friendDownloadUrl(lang)].join("\r\n\r\n");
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
        <div className="flex h-32 items-center justify-center bg-linear-to-br from-accent/40 via-accent/20 to-raised">
          <img src="/startupbot-icon-192.png" alt="" width={80} height={80} />
          <button type="button" className="ui-icon-button absolute end-3 top-3" aria-label={t.close} onClick={close}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="flex flex-col gap-4 px-5 py-6 [overflow-wrap:anywhere] sm:px-8">
          <h2 id="invite-friend-title" className="text-[20px] font-semibold tracking-[-0.01em] text-balance">{t.title}</h2>
          {accepted ? <>
            <p role="status" className="text-[14px] text-ink-secondary">{t.accepted.replace("{email}", () => isolateLtr(address.trim()))}</p>
            <button ref={done} type="button" onClick={close} className="ui-button ui-button-primary ui-button-pill ui-button-lg min-w-20 self-center">{t.done}</button>
          </> : <form className="flex flex-col gap-3" noValidate onSubmit={e => { e.preventDefault(); void send(); }}>
            <p lang={letter.tag} dir={letter.dir} className="text-[14px] leading-5 text-pretty text-ink-secondary">{letter.strings.body}</p>
            <div className="flex items-center gap-1">
              <input ref={input} type="email" dir="ltr" autoComplete="off" autoCapitalize="none" spellCheck={false}
                aria-label={t.email} placeholder={t.email} aria-describedby={sender || error || result === "draft" ? "invite-friend-note" : undefined}
                aria-invalid={Boolean(invalid || self)} value={address} readOnly={busy} onBlur={() => setTouched(true)}
                onChange={e => { setAddress(e.target.value); setTouched(false); setResult(null); }}
                className="min-h-11 min-w-0 flex-1 rounded-lg border border-hairline bg-inset px-3 text-[16px] placeholder:text-ink-tertiary focus:border-focus" />
              <label className="relative flex size-11 shrink-0 items-center justify-center rounded-full text-ink-secondary hover:bg-raised focus-within:ring-2 focus-within:ring-focus">
                <Globe size={20} aria-hidden="true" />
                <select name="recipientLanguage" aria-label={t.language} title={letter.native}
                  disabled={busy} value={letter.id} className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                  onChange={e => { setLanguage(e.target.value); if (result === "draft") setResult(null); }}>
                  {inviteLanguages.map(({ id, native, tag, dir }) => <option key={id} value={id} lang={tag} dir={dir}>{native}</option>)}
                </select>
              </label>
            </div>
            {(sender || error || result === "draft") && <div id="invite-friend-note" className="text-[13px] leading-5 text-ink-secondary">
              {sender && <p>{t.disclosure.replace("{email}", () => isolateLtr(sender))}</p>}
              <p role="status" className={error ? "text-danger" : undefined}>{error ?? (result === "draft" ? t.finish : null)}</p>
            </div>}
            <div className="flex flex-wrap items-center justify-center gap-2">
              <CopyLink key={letter.id} lang={letter.id} />
              <button type="submit" disabled={!email || !!self || !!result} className="ui-button ui-button-primary ui-button-pill ui-button-lg min-w-20 max-w-full whitespace-normal">
                {busy ? t.sending : sender ? t.send : t.draft}
              </button>
            </div>
            <InviteSharing key={letter.id} lang={letter.id} />
          </form>}
        </div>
      </div>
    </div>
  </Layer>;
}

function CopyLink({ lang }: { lang: string }) {
  const { state, copy } = useCopyFeedback(friendDownloadUrl(lang));
  const t = inviteEdition(activeLocale()).strings;
  return <button type="button" onClick={copy} className="ui-button ui-button-ghost ui-button-pill max-w-full whitespace-normal">
    {state === "copied" ? <Check size={16} aria-hidden="true" /> : <Link2 size={16} aria-hidden="true" />}
    <span aria-live="polite">{state === "copied" ? t.copied : state === "failed" ? t.copyFailed : t.copy}</span>
  </button>;
}
