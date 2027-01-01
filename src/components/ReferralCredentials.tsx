import { serverFetch } from "@/lib/relay-server";
import { useEffect, useRef, useState } from "react";
import labels from "../../shared/friend-invites/referral-login.json";
import factors from "../../shared/friend-invites/referral-factor.json";
import entry from "../../shared/friend-invites/referral-entry.json";
import dashboard from "../../shared/friend-invites/referral-dashboard.json";
import { locales } from "@/locales";
import { decimalDigits } from "@/lib/decimal-digits";
import { twMerge } from "tailwind-merge";
import { FIELD } from "./cloud-buy/parts";

const input = twMerge(FIELD, "web-credential min-h-12 min-w-0 border-ink-secondary text-base");
const action = "ui-button ui-button-primary ui-button-lg min-h-12 whitespace-normal";
type Method = "email" | "password";
type Challenge = { id: string; email: string; factor: boolean; until: number };

export function ReferralCredentials({ lang, route, destination, accountChanged }: {
  lang: string; route: string; destination: string; accountChanged: boolean;
}) {
  const locale = lang as keyof typeof labels;
  const [password, address, send, signIn, retry, expired] = labels[locale];
  const [, verify, , limited, emailCode, authenticator] = factors[locale];
  const pack = locales[lang];
  const network = pack?.["native.accountChat.unavailable"] ?? dashboard[locale].unavailable;
  const unavailable = pack?.["native.accountChat.verification"] ?? network;
  const [method, setMethod] = useState<Method>("password");
  const [email, setEmail] = useState("");
  const [challenge, setChallenge] = useState<Challenge>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(accountChanged ? entry[locale][3] : "");
  const form = useRef<HTMLFormElement>(null);
  const active = useRef<AbortController | null>(null);
  const factor = !!challenge?.factor;
  const byEmail = method === "email";
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (!challenge) return;
    const id = setTimeout(() => {
      active.current?.abort();
      active.current = null;
      setBusy(false);
      setChallenge(undefined);
      setError(expired);
    }, Math.max(0, challenge.until - Date.now()));
    form.current?.querySelector<HTMLInputElement>(factor ? "[name=code]" : "[name=otp]")?.focus();
    return () => clearTimeout(id);
  }, [challenge, factor, expired]);

  function choose(next: Method) {
    if (active.current) return;
    setMethod(next);
    setChallenge(undefined);
    setError("");
  }

  async function submit() {
    if (!form.current || active.current) return;
    const normalized = email.trim().toLowerCase();
    const fields = new FormData(form.current);
    const step = factor ? "factor" : !byEmail ? "password" : challenge ? "email" : "send";
    if (challenge && (challenge.email !== normalized || challenge.until <= Date.now())) {
      setChallenge(undefined);
      setError(expired);
      return;
    }
    const proof = step === "password" ? { password: fields.get("password") }
      : step === "send" ? { lang }
      : step === "email" ? { otp: fields.get("otp"), challengeId: challenge?.id }
      : { code: fields.get("code"), challengeId: challenge?.id };
    const started = Date.now();
    const controller = new AbortController();
    active.current = controller;
    const timeout = setTimeout(() => {
      if (active.current !== controller) return;
      controller.abort();
      active.current = null;
      setBusy(false);
      setError(network);
    }, 20000);
    controller.signal.addEventListener("abort", () => clearTimeout(timeout), { once: true });
    setBusy(true);
    setError("");
    try {
      const res = await serverFetch("/referrals", {
        method: "POST", credentials: "same-origin", redirect: "error", cache: "no-store",
        headers: { "Content-Type": "application/json", "X-StartupBot-Web": "1", "X-StartupBot-Connect": "sign-in" },
        body: JSON.stringify({ action: step, email: normalized, ...proof }),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (res.status === 409) {
        setChallenge(undefined);
        setError(entry[locale][3]);
        return;
      }
      if (!res.ok) {
        setError(res.status === 429 ? limited : res.status === 401 ? retry : unavailable);
        return;
      }
      const result = await res.json();
      if (controller.signal.aborted) return;
      if (result.ok === true) {
        location.replace(result.staff ? destination : route);
        return;
      }
      if (typeof result.challengeId !== "string" || result.challengeId.length !== 40) {
        setError(unavailable);
        return;
      }
      setChallenge({ id: result.challengeId, email: normalized, factor: result.factor === true, until: started + 120000 });
    } catch {
      if (!controller.signal.aborted) setError(network);
    } finally {
      clearTimeout(timeout);
      if (active.current === controller && !controller.signal.aborted) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  return <form ref={form} className="grid min-w-0 gap-4 [overflow-wrap:anywhere]" onSubmit={e => { e.preventDefault(); void submit(); }}>
    {!factor && <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,7.5rem),1fr))] gap-1 rounded-2xl bg-ink/[.05] p-1">
      {(["password", "email"] as const).map(option =>
        <button type="button" key={option} disabled={busy} aria-pressed={method === option}
          onClick={() => { if (method !== option) choose(option); }}
          className="min-h-11 min-w-0 rounded-xl px-2 text-sm font-medium text-ink-secondary aria-pressed:bg-card aria-pressed:ring-1 aria-pressed:ring-hairline aria-pressed:text-accent-text aria-pressed:shadow-sm">
          {option === "password" ? password : emailCode}
        </button>)}
    </div>}
    <label className="grid min-w-0 gap-2 text-sm font-medium">{address}
      <input className={input} name="email" dir="ltr" type="email" autoComplete="username" maxLength={254}
        value={email} onChange={e => setEmail(e.target.value)} readOnly={busy || !!challenge} required />
    </label>
    {factor ? <label key="factor" className="grid min-w-0 gap-2 text-sm font-medium">{authenticator}
      <input name="code" dir="ltr" inputMode="numeric" pattern="[0-9]{6}" onInput={event => { event.currentTarget.value = decimalDigits(event.currentTarget.value, 6); }} className={input}
        autoComplete="one-time-code" required readOnly={busy} />
    </label> : !byEmail ? <label key="password" className="grid min-w-0 gap-2 text-sm font-medium">{password}
      <input type="password" name="password" autoComplete="current-password" maxLength={128} required readOnly={busy} className={input} />
    </label> : challenge && <label key="otp" className="grid min-w-0 gap-2 text-sm font-medium">{emailCode}
      <input name="otp" dir="ltr" inputMode="numeric" pattern="[0-9]{8}" onInput={event => { event.currentTarget.value = decimalDigits(event.currentTarget.value, 8); }} required readOnly={busy}
        autoComplete="one-time-code" className={input} />
    </label>}
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    <button type="submit" className={action} data-primary="" disabled={busy}>{challenge ? verify : byEmail ? send : signIn}</button>
    {challenge && <button className="min-h-11 text-sm text-accent-text" type="button" disabled={busy}
      onClick={() => choose(method)}>{dashboard[locale].back}</button>}
  </form>;
}
