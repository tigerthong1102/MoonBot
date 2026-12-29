import { useEffect, useRef, useState } from "react";
import labels from "../../shared/friend-invites/referral-login.json";
import factors from "../../shared/friend-invites/referral-factor.json";
import dashboard from "../../shared/friend-invites/referral-dashboard.json";
import { FIELD } from "./cloud-buy/parts";

const input = FIELD + " web-credential min-h-12 min-w-0 text-base";
const action = "ui-button ui-button-primary ui-button-lg min-h-12 whitespace-normal";
type Method = "email" | "password";
type Challenge = { id: string; email: string; factor: boolean; until: number };

export function ReferralCredentials({ lang, route, destination }: { lang: string; route: string; destination: string }) {
  const locale = lang as keyof typeof labels;
  const [password, address, send, signIn, retry, expired] = labels[locale];
  const [, verify, , limited, emailCode, authenticator] = factors[locale];
  const [method, setMethod] = useState<Method>("password");
  const [email, setEmail] = useState("");
  const [challenge, setChallenge] = useState<Challenge>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const active = useRef<AbortController | null>(null);
  const factor = !!challenge?.factor;
  const byEmail = method === "email";
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    if (!challenge) return;
    const id = setTimeout(() => {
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
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/referrals", {
        method: "POST", credentials: "same-origin", redirect: "error", cache: "no-store",
        headers: { "Content-Type": "application/json", "X-StartupBot-Web": "1", "X-StartupBot-Connect": "sign-in" },
        body: JSON.stringify({ action: step, email: normalized, ...proof }),
        signal: controller.signal,
      });
      // Another tab signed in. Recheck the session on the current entry URL
      // so an overview link keeps its intent without replaying this form.
      if (res.status === 409) { location.reload(); return; }
      if (!res.ok) { setError(res.status === 429 ? limited : retry); return; }
      const result = await res.json();
      if (result.ok === true) {
        location.replace(result.staff ? destination : route);
        return;
      }
      if (!result.challengeId) throw Error();
      setChallenge({ id: result.challengeId, email: normalized, factor: result.factor === true, until: started + 120000 });
    } catch {
      if (!controller.signal.aborted) setError(retry);
    } finally {
      active.current = null;
      setBusy(false);
    }
  }

  return <form ref={form} className="grid min-w-0 gap-4" onSubmit={e => { e.preventDefault(); void submit(); }}>
    {!factor && <div className="grid grid-cols-2 gap-1 rounded-2xl bg-ink/[.05] p-1">
      {(["password", "email"] as const).map(option =>
        <button type="button" key={option} disabled={busy} aria-pressed={method === option}
          onClick={() => { if (method !== option) choose(option); }}
          className="min-h-11 rounded-xl px-2 text-sm font-medium text-ink-secondary aria-pressed:bg-surface aria-pressed:text-accent-text aria-pressed:shadow-sm">
          {option === "password" ? password : emailCode}
        </button>)}
    </div>}
    <label className="grid min-w-0 gap-2 text-sm font-medium">{address}
      <input className={input} name="email" dir="ltr" type="email" autoComplete="username" maxLength={254}
        value={email} onChange={e => setEmail(e.target.value)} readOnly={busy || !!challenge} required />
    </label>
    {factor ? <label key="factor" className="grid min-w-0 gap-2 text-sm font-medium">{authenticator}
      <input name="code" dir="ltr" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} className={input}
        autoComplete="one-time-code" required readOnly={busy} />
    </label> : !byEmail ? <label key="password" className="grid min-w-0 gap-2 text-sm font-medium">{password}
      <input type="password" name="password" autoComplete="current-password" maxLength={128} required readOnly={busy} className={input} />
    </label> : challenge && <label key="otp" className="grid min-w-0 gap-2 text-sm font-medium">{emailCode}
      <input name="otp" dir="ltr" inputMode="numeric" pattern="[0-9]{8}" maxLength={8} required readOnly={busy}
        autoComplete="one-time-code" className={input} />
    </label>}
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    <button type="submit" className={action} data-primary="" disabled={busy}>{challenge ? verify : byEmail ? send : signIn}</button>
    {challenge && <button className="min-h-11 text-sm text-accent-text" type="button" disabled={busy}
      onClick={() => choose(method)}>{dashboard[locale].back}</button>}
  </form>;
}
