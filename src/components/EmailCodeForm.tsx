import { useId, useEffect, useRef, useState } from "react";
import { t, isolateLtr } from "@/lib/i18n";
import { decimalDigits } from "@/lib/decimal-digits";
import type { LocaleKey } from "@/locales";
import { FIELD, LINK, PRIMARY_WIDE } from "./cloud-buy/parts";

type Result = "ok" | "invalid" | "limited" | "unavailable";
import { AccountLoginForm, type AccountLogin } from "./AccountLoginForm";

type EmailProps = {
  direct?: AccountLogin;
  browser?: NonNullable<NonNullable<Window["ogb"]>["personalAccount"]>["browser"];
  inlineSignup?: boolean;
  browserOnly?: boolean;
  sendCode(email: string): Promise<Result>;
  verifyCode(email: string, code: string): Promise<Result>;
  complete(): void;
};

export function EmailCodeForm(props: EmailProps) {
  return props.direct
    ? <AccountLoginForm direct={props.direct} inline={props.inlineSignup} complete={props.complete} />
    : <LegacyEmailForm {...props} />;
}

function LegacyEmailForm({ sendCode, verifyCode, complete, inlineSignup = false, browser, browserOnly = false }: EmailProps) {
  const emailId = useId();
  const codeHelpId = useId();
  const codeEdited = useRef(false);
  const codeField = useRef<HTMLInputElement>(null);
  const mounted = useRef(false);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [deviceCode, setDeviceCode] = useState<string>();
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [sending, setSending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [resendAt, setResendAt] = useState(0);
  const [error, setError] = useState<LocaleKey | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { if (sent) codeField.current?.focus(); }, [sent]);
  useEffect(() => {
    if (!resendAt) return;
    const timer = setTimeout(() => setResendAt(0), Math.max(0, resendAt - Date.now()));
    return () => clearTimeout(timer);
  }, [resendAt]);
  async function device(action: "start" | "open" | "poll") {
    if (!browser || busy) return;
    setBusy(true);
    setError(null);
    setPending(false);
    try {
      if (action === "open") return await browser.open(deviceCode);
      const result = await browser.device(email.trim(), deviceCode);
      if (!mounted.current) return;
      if (typeof result === "object") setDeviceCode(result.code);
      else if (result === "pending") setPending(true);
      else if (result === "ok") complete();
      else {
        if (result === "invalid") {
          setDeviceCode(undefined);
          setError(action === "start" ? "cloudBuy.signIn.invalidEmail" : "native.accountChat.deviceExpired");
        } else {
          setError(result === "limited" ? "personalInbox.rateLimit" : "settings.account.connectionFailed");
        }
      }
    } catch {
      if (mounted.current) setError("settings.account.connectionFailed");
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  async function submit(verify: boolean) {
    if (busy) return;
    setBusy(true);
    setError(null);
    const firstSend = !verify && !sent;
    let previousCode = !verify && sent ? code : "";
    codeEdited.current = false;
    if (previousCode) setCode("");
    if (firstSend) setSent(true);
    setSending(!verify);
    try {
      const result = verify ? await verifyCode(email.trim(), code) : await sendCode(email.trim());
      if (!mounted.current) return;
      if (result === "ok") {
        if (verify) complete();
        else {
          previousCode = "";
          setResendAt(Date.now() + 60_000);
        }
      } else {
        if (firstSend) { setSent(false); setCode(""); }
        setError(result === "limited" ? "personalInbox.rateLimit" : result === "unavailable" ? "settings.account.connectionFailed" : verify ? "personalInbox.invalidCode" : "cloudBuy.signIn.invalidEmail");
      }
    } catch {
      if (mounted.current) {
        if (firstSend) { setSent(false); setCode(""); }
        setError("settings.account.connectionFailed");
      }
    } finally {
      if (mounted.current) {
        if (previousCode && !codeEdited.current) setCode(previousCode);
        setSending(false);
        setBusy(false);
      }
    }
  }
  if (deviceCode) return <div className="grid gap-3 text-sm">
    <p>{t("native.accountChat.deviceMatch")}</p>
    <strong dir="ltr" className="font-mono">{deviceCode}</strong>
    <button type="button" className="ui-button" disabled={busy} onClick={() => void device("open")}>{t("native.accountChat.browserOpen")}</button>
    <button type="button" className={PRIMARY_WIDE} disabled={busy} onClick={() => void device("poll")}>{t("personalInbox.signIn")}</button>
    {pending && <p role="status">{t("native.accountChat.devicePending")}</p>}
    {error && <p role="alert" className="text-danger">{t(error)}</p>}
    <button type="button" className={LINK} disabled={busy} onClick={() => { setDeviceCode(undefined); setError(null); }}>{t("cloudBuy.signIn.change")}</button>
  </div>;
  const inline = inlineSignup && !sent;
  return <form className={inline && browserOnly ? "web-email-signin" : inline ? "grid w-full min-[480px]:grid-cols-[minmax(0,1fr)_auto] items-end gap-2" : "flex w-full flex-col gap-4"} onSubmit={event => { event.preventDefault(); if (browser && !sent) void device("start"); else void submit(sent); }}>
    {sent ? <>
      <label className="grid min-w-0 gap-2 text-sm [overflow-wrap:anywhere]">{t("native.accountChat.codeLabel")} · {isolateLtr(email)}
        <input className={FIELD} ref={codeField} aria-describedby={codeHelpId} autoComplete="one-time-code" inputMode="numeric" dir="ltr" name="otp" pattern="[0-9]{8}" required value={code} onChange={event => { codeEdited.current = true; setCode(decimalDigits(event.target.value, 8)); setError(null); }} />
      </label>
      <p id={codeHelpId} className="text-[13px] leading-5 text-ink-secondary">{t("personalInbox.codeHelp")}</p>
    </> : <>
      <label htmlFor={emailId} className={inline ? "col-span-full text-sm font-medium" : "text-sm -mb-2"}>
        {t(inline ? "onboarding.meet.emailSignup" : "personalInbox.yourEmail")}
      </label>
      <input id={emailId} className={browserOnly ? FIELD + " web-credential" : FIELD} autoFocus={!inline} placeholder={inline ? t("personalInbox.yourEmail") : undefined}
        type="email" name="email" dir="ltr" maxLength={254} autoComplete="email" required readOnly={busy}
        value={email} onChange={event => { setEmail(event.target.value); setError(null); }} />
    </>}
    <button type="submit" disabled={busy || (sent && code.length !== 8)} data-primary={inlineSignup ? "" : undefined} className={inline ? "ui-button ui-button-primary ui-button-lg" : PRIMARY_WIDE}>{sending ? <span role="status">{t("personalInbox.sending")}</span> : t(sent ? "personalInbox.signIn" : browser ? "native.accountChat.deviceLogin" : inline ? "onboarding.meet.sendCode" : "personalInbox.sendCode")}</button>
    {browser && !browserOnly && !sent && <button type="button" className={LINK + " col-span-full justify-self-start"} disabled={busy}
      onClick={event => { if (event.currentTarget.form?.reportValidity()) void submit(false); }}>{t("native.accountChat.legacyCode")}</button>}
    {error && <p role="alert" className="col-span-full text-sm text-danger">{t(error)}</p>}
    {sent && <div className="flex flex-wrap items-center justify-between gap-3">
      <button type="button" className={LINK} disabled={busy} onClick={() => { setSent(false); setError(null); setCode(""); }}>{t("cloudBuy.signIn.change")}</button>
      <button type="button" className={LINK} disabled={busy || !!resendAt} onClick={() => void submit(false)}>{t(resendAt ? "personalInbox.resendWait" : "cloudBuy.signIn.resend")}</button>
    </div>}
  </form>;
}
