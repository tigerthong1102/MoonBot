import { useEffect, useId, useRef, useState } from "react";
import { t } from "@/lib/i18n";
import { serverFetch } from "@/lib/relay-server";
import { FIELD } from "./cloud-buy/parts";

const issuer = "https://startupbot-accounts.startupbot-pilot-038904.workers.dev";

export function BrowserEmailSignIn({ onSignedIn }: { onSignedIn(): Promise<void> }) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => { active.current?.abort(); }, []);

  async function signIn(email: string) {
    if (active.current) return;
    setError("");
    const popup = window.open(issuer + "/account#web", "_blank");
    if (!popup) { setError(t("settings.account.connectionFailed")); return; }
    const flow = new AbortController();
    active.current = flow;
    setBusy(true);
    let port: MessagePort | undefined;
    let completing = false;
    const closed = setInterval(() => {
      if (!completing && popup.closed) flow.abort();
    }, 700);
    const timeout = setTimeout(() => flow.abort(), 600000);
    const post = (path: string, data: object) => serverFetch(path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data),
      signal: flow.signal, redirect: "error", cache: "no-store",
    });
    const failed = t("settings.account.connectionFailed");
    try {
      // Only the account document opened by this submit may supply the reply channel.
      const ready = new Promise<MessagePort>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(failed)), 30000);
        const received = (event: MessageEvent) => {
          if (event.origin !== issuer || event.source !== popup ||
              event.data !== "startupbot.web.ready" || event.ports.length !== 1) return;
          window.removeEventListener("message", received);
          clearTimeout(timer);
          resolve(event.ports[0]!);
        };
        window.addEventListener("message", received, { signal: flow.signal });
        flow.signal.addEventListener("abort", () => { clearTimeout(timer); reject(new Error(failed)); }, { once:true });
      });
      port = await ready;
      const start = await post("/api/web/start", { email });
      if (!start.ok) throw new Error(start.status === 429 ? t("personalInbox.rateLimit") : failed);
      const { code } = await start.json();
      if (typeof code !== "string" || !/^[0-9A-F]{10}$/.test(code) || flow.signal.aborted) throw new Error(failed);
      const result = await new Promise<string>((resolve, reject) => {
        flow.signal.addEventListener("abort", () => reject(new Error(failed)), { once:true });
        port!.onmessage = event => resolve(event.data);
        port!.postMessage({ code, email });
      });
      if (result === "cancel") return;
      if (result !== "approved" || flow.signal.aborted) throw new Error(failed);
      completing = true;
      const finish = await post("/api/web/poll", { code });
      if (finish.status !== 200) throw new Error(failed);
      port.postMessage("done");
      await onSignedIn();
    } catch (reason) {
      port?.postMessage("cancel");
      setError(reason instanceof Error && reason.message === t("personalInbox.rateLimit") ? reason.message : failed);
    } finally {
      clearInterval(closed);
      clearTimeout(timeout);
      port?.close();
      flow.abort();
      active.current = null;
      setBusy(false);
    }
  }

  return <form className="web-email-signin" onSubmit={event => {
    event.preventDefault();
    void signIn(String(new FormData(event.currentTarget).get("email") ?? "").trim().toLowerCase());
  }}>
    <label className="col-span-full text-sm font-medium" htmlFor={id}>{t("onboarding.meet.emailSignup")}</label>
    <input id={id} name="email" type="email" dir="ltr" required autoComplete="email" maxLength={254} readOnly={busy}
      placeholder={t("personalInbox.yourEmail")} className={FIELD + " web-credential"} />
    <button type="submit" disabled={busy} data-primary="" className="ui-button ui-button-primary ui-button-lg">
      {t("native.accountChat.deviceLogin")}
    </button>
    {error && <p role="alert" className="col-span-full text-sm text-danger">{error}</p>}
  </form>;
}
