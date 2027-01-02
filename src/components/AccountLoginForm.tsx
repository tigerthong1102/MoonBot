import { useId, useEffect, useRef, useState } from "react";
import { decimalDigits } from "@/lib/decimal-digits";
import terms from "@/lib/account-terms.json";
import { t } from "@/lib/i18n";
import { randomUuid } from "@/lib/random-uuid";
import { useActiveLocale } from "@/lib/use-active-locale";
import { localePacks, type LocaleKey } from "@/locales";
import { FIELD, LINK, PRIMARY_WIDE } from "./cloud-buy/parts";

type Account = NonNullable<NonNullable<Window["ogb"]>["personalAccount"]>;
export type AccountLogin = NonNullable<Account["direct"]>;
type Stage = "address" | "email" | "factor" | "pending";

export function AccountLoginForm({ direct, complete, inline = false, invitation }: {
  direct: AccountLogin; complete(): void; inline?: boolean;
  invitation?: { label: string; notice: string; value: string; change(value: string): void };
}) {
  const noticeId = useId();
  const codeEdited = useRef(false);
  const [stage, setStage] = useState<Stage>("address");
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<LocaleKey | null>(null);
  const [cooldown, setCooldown] = useState(false);
  const current = useRef<string | null>(null);
  const running = useRef(false);
  const credential = useRef("");
  const field = useRef<HTMLInputElement>(null);
  const emailField = useRef<HTMLInputElement>(null);
  const invitationField = useRef<HTMLInputElement>(null);
  const invitationOwner = useRef("");
  const email = address.trim();
  const language = localePacks[useActiveLocale()] ?? "en";
  const [edition, disclosure] = terms[language as keyof typeof terms] ?? terms.en;
  const verification = useRef<"email" | "password">("email");
  const cancel = useRef(direct);
  cancel.current = direct;
  function reset() {
    const attempt = current.current;
    current.current = null;
    credential.current = "";
    if (attempt) void cancel.current({ action: "cancel", attempt }).catch(() => {});
  }
  useEffect(() => () => reset(), []);
  useEffect(() => {
    if (!cooldown) return;
    const id = setTimeout(() => setCooldown(false), 60_000);
    return () => clearTimeout(id);
  }, [cooldown]);
  async function submit(method?: "password" | "email") {
    if (running.current) return;
    setError(null);
    const passwordLogin = stage === "address" && method === "password";
    const firstSend = stage === "address" && method === "email";
    const text = method === "email" ? "" : field.current?.value ?? "";
    if (stage === "address") {
      if (!emailField.current?.reportValidity() || !email || (firstSend && invitationField.current && !invitationField.current.reportValidity())) return;
      if (passwordLogin && (!field.current?.reportValidity() || !text)) return;
      if (firstSend && cooldown) return;
      if (invitation?.value) invitationOwner.current = email;
      setAddress(email);
    }
    if (method && stage !== "email") {
      verification.current = method;
      reset();
      current.current = randomUuid();
    }
    const attempt = current.current;
    if (!attempt) return;
    let previousCode = method === "email" && stage === "email" ? field.current?.value : undefined;
    codeEdited.current = false;
    if (previousCode && field.current) field.current.value = "";
    running.current = true;
    setBusy(true);
    setSending(method === "email");
    if (firstSend) setStage("email");
    try {
      const factor = stage === "factor" ? text.trim() : undefined;
      if (passwordLogin) {
        const prepared = await direct({ action: "password", attempt, email });
        if (current.current !== attempt) return;
        if (prepared !== "password") {
          reset();
          setError(prepared === "signInLimited" ? "native.accountChat.signInLimited" :
            prepared === "deviceExpired" || prepared === "cancelled" ? "native.accountChat.deviceExpired" :
            prepared === "invalid" ? "native.accountChat.invalid" : "native.accountChat.verification");
          return;
        }
      }
      if ((stage === "email" && !method) || passwordLogin) credential.current = text;
      const result = await direct(method === "email" ? { action: method, attempt, email } : {
        action: "confirm", attempt, value: credential.current,
        factor: factor && /^\p{Decimal_Number}{6}$/u.test(factor) ? decimalDigits(factor, 6) : factor,
      });
      if (current.current !== attempt) return;
      if (result !== "factor" && stage !== "factor") credential.current = "";
      switch (result) {
        case "ok":
          credential.current = "";
          current.current = null;
          complete();
          break;
        case "factor": setStage(result); break;
        case "password": reset(); setStage("address"); setError("native.accountChat.credentials"); break;
        case "reenter":
          credential.current = "";
          if (field.current) field.current.value = "";
          setStage(verification.current === "password" ? "address" : "email");
          setError("settings.account.connectionFailed");
          break;
        case "uncertain": case "email":
          if (result === "email") previousCode = undefined;
          setCooldown(true);
          setStage("email");
          if (result === "uncertain") setError("native.accountChat.deliveryUnconfirmed");
          break;
        case "pending":
          credential.current = "";
          setStage("pending");
          setError("settings.account.connectionFailed");
          break;
        case "cancelled": case "deviceExpired":
          reset();
          invitation?.change("");
          setStage("address");
          setError("native.accountChat.deviceExpired");
          break;
        default:
          if (firstSend) { reset(); setStage("address"); }
          if (method !== "email" && field.current && (result === "code" || result === "credentials")) field.current.value = "";
          setError(`native.accountChat.${result}`);
      }
    } catch {
      if (current.current === attempt) {
        if (firstSend) { reset(); setStage("address"); }
        if (stage !== "factor") credential.current = "";
        setError("settings.account.connectionFailed");
      }
    } finally {
      if (previousCode && !codeEdited.current && current.current === attempt && field.current && !field.current.value) {
        field.current.value = previousCode;
      }
      running.current = false;
      setSending(false);
      setBusy(false);
    }
  }

  const code = stage === "email", password = stage === "address";
  return <form className="grid w-full min-w-0 gap-3 text-sm [&_input:not(:focus-visible)]:border-ink-secondary" onSubmit={event => {
    event.preventDefault();
    void submit(password ? "password" : undefined);
  }}>
    {stage === "address" ? <label className="grid gap-2">
      {t("native.accountChat.emailLabel")}
      <input ref={emailField} className={FIELD} readOnly={busy} autoFocus={!inline} type="email" name="email" dir="ltr" maxLength={254}
        autoComplete="username" required value={address} onBlur={event => {
          if (invitation?.value && event.currentTarget.validity.valid) invitationOwner.current = email;
        }} onChange={event => {
          const next = event.target.value.trim();
          if (invitationOwner.current && next !== invitationOwner.current) {
            invitationOwner.current = "";
            invitation?.change("");
          }
          if (email && next !== email && field.current) field.current.value = "";
          setAddress(event.target.value);
          setError(null);
        }} />
    </label> : <div className="flex flex-wrap items-center justify-between gap-2">
      <bdi className="min-w-0 [overflow-wrap:anywhere]">{email}</bdi>
      <button type="button" disabled={busy} className={LINK} onClick={() => {
        reset(); invitation?.change(""); setError(null); setStage("address");
      }}>{t("native.accountChat.change")}</button>
    </div>}
    {password && <button type="button" className="ui-button" data-email-code="" disabled={busy || cooldown || !email}
      onClick={() => void submit("email")}>{t(cooldown ? "personalInbox.resendWait" : "mobileChat.code")}</button>}
    {(code || password || stage === "factor") && <label key={stage} className="grid min-w-0 gap-2">
      {code ? t("native.accountChat.codeLabel")
        : t(password ? "native.accountChat.passwordLabel" : "native.accountChat.factorLabel")}
      <input ref={field} className={FIELD} required autoFocus={!password} dir="ltr" readOnly={busy && !sending}
        name={code ? "otp" : password ? "password" : "factor"} type={code ? "text" : "password"} autoComplete={password ? "current-password" : "one-time-code"}
        inputMode={code ? "numeric" : undefined} pattern={code ? "[0-9]{8}" : undefined}
        maxLength={code ? undefined : 128} onInput={event => {
          if (code) {
            codeEdited.current = true;
            event.currentTarget.value = decimalDigits(event.currentTarget.value, 8);
          }
          setError(null);
        }} />
    </label>}
    {code && <p className="text-[13px] leading-5 text-ink-secondary">{t("personalInbox.codeHelp")}</p>}
    <button type="submit" formNoValidate={password} data-primary="" className={PRIMARY_WIDE} disabled={busy || (stage === "address" && !email)}>
      {sending ? <span role="status">{t("personalInbox.sending")}</span> : t(stage === "pending" ? "common.tryAgain" : "native.accountChat.sign")}
    </button>
    {code && <button type="button" className={LINK} disabled={busy || cooldown} onClick={() => void submit("email")}>
      {t(cooldown ? "personalInbox.resendWait" : "cloudBuy.signIn.resend")}
    </button>}
    {invitation && stage === "address" && <label className="grid min-w-0 gap-2">
      {invitation.label}
      <input ref={invitationField} readOnly={busy} className={FIELD} name="invitation" dir="ltr" autoComplete="off" spellCheck={false}
        aria-describedby={invitation.value ? noticeId : undefined}
        pattern="[A-Za-z][A-Za-z0-9]{8}[0-9]|[a-fA-F0-9]{24}" value={invitation.value}
        onChange={event => {
          const code = event.target.value.trim();
          invitationOwner.current = code && emailField.current?.validity.valid ? email : "";
          invitation.change(code);
        }} />
    </label>}
    {invitation?.value && password && <p id={noticeId} className="text-[13px] leading-5 text-ink-secondary">{invitation.notice}</p>}
    {password &&
      <a className={LINK} href={`https://startupbot.ai/${edition}/terms/`} target="_blank" rel="noopener noreferrer">{disclosure}</a>}
    {busy && !sending && <p role="status">{t("native.accountChat.waiting")}</p>}
    {error && <p role="alert" className="text-danger">{t(error)}</p>}
  </form>;
}
