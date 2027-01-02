import { inviteEdition } from "../../shared/friend-invite";
import { useRef, useState } from "react";
import { activeLocale, t } from "@/lib/i18n";
import { fetchApprovedBrowserSession, serverFetch } from "@/lib/relay-server";
import { readSessionState } from "@/lib/session";
import { billingReturn } from "@/lib/web-billing";
import { checkHuman } from "@/lib/account-human-check";
import { AccountLoginForm, type AccountLogin } from "./AccountLoginForm";

export type WebAccount = { id: string; email?: string; environmentId?: string; webConnected?: boolean };
type Approval = {
  attempt: string; email: string; code: string; method: "password" | "confirm";
  controller: AbortController; expectedId?: string; polling?: boolean; approved?: boolean; receipt?: { sessionId?: string };
};

export function BrowserEmail({ onSignedIn, confirmSignIn }: { onSignedIn(account: WebAccount): void; confirmSignIn?(): boolean }) {
  const [referral, setReferral] = useState("");
  const labels: Record<string, string | undefined> = inviteEdition(activeLocale()).strings;
  const invitation = labels.refLabel && labels.refNotice
    ? { label: labels.refLabel, notice: labels.refNotice, value: referral, change: setReferral }
    : undefined;
  const current = useRef<Approval | null>(null);
  const verified = useRef<WebAccount | null>(null);
  const widget = useRef<HTMLDivElement>(null);
  const direct: AccountLogin = async input => {
    const { action, attempt } = input;
    if (action === "cancel") {
      if (current.current?.attempt === attempt) {
        current.current.controller.abort();
        current.current = null;
      }
      return "cancelled";
    }
    const resend = action === "email" && current.current?.attempt === attempt &&
      !!current.current.code && current.current.email === input.email?.trim().toLowerCase();
    if (action !== "confirm" && !resend) {
      current.current?.controller.abort();
      current.current = { attempt, email: input.email!.trim().toLowerCase(), code: "",
        method: action === "password" ? "password" : "confirm", controller: new AbortController() };
    }
    const flow = current.current;
    if (!flow || flow.attempt !== attempt) return "deviceExpired";
    const { signal } = flow.controller;
    const post = async (path: string, data: object) => {
      const response = await serverFetch("/api/web/" + path, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data),
        redirect: "error", cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
      });
      if (!signal.aborted && response.status === 409 && response.headers.get("x-startupbot-workspace-changed") === "1") {
        location.replace(billingReturn(new URL(location.href)) ?? location.href);
      }
      return response;
    };
    if (action !== "confirm" && !resend) {
      const response = await post("start", { email: flow.email, ...(action === "email" && invitation?.value ? {ref: invitation.value} : {}) });
      if (response.status === 429) return "signInLimited";
      if (response.status !== 200 || response.redirected) return "verification";
      const { code, sessionId } = await response.json() ?? {};
      if (typeof code !== "string" || !/^[A-F0-9]{10}$/.test(code)) return "verification";
      if (sessionId !== undefined && (typeof sessionId !== "string" || !sessionId)) return "verification";
      flow.code = code;
      flow.expectedId = sessionId;
      if (action === "password") return "password";
    }
    const { code, email } = flow;
    if (!flow.polling) {
      if (action === "confirm" && !input.factor && confirmSignIn?.() === false) return "cancelled";
      const method = action === "email" ? "send-code" : flow.method;
      const proof = method === "confirm" ? undefined : await checkHuman(widget.current!, signal, t("native.accountChat.sign"));
      signal.throwIfAborted();
      const result = await post("approve", { code, method, proof, value: input.value, factor: input.factor,
        language: document.documentElement.lang.startsWith("vi") ? "vi" : "en" }).catch(() => null);
      if (method === "send-code" && result?.status === 503) return "verification";
      if (result?.status === 410) return "deviceExpired";
      if (result?.status === 429) return "signInLimited";
      if (result?.status === 401 || result?.status === 400)
        return method === "password" && !input.factor ? "credentials" : "code";
      if (result && result.status !== 200 && result.status < 500) return "verification";
      const data = result?.status === 200 ? await result.json().catch(() => null) : null;
      if (method === "send-code") return data?.sent === true ? "email" : "uncertain";
      if (data?.factor === true) return "factor";
      if (data && data.approved !== true) return "verification";
      flow.approved = data?.approved === true;
      flow.polling = true;
    }
    if (!flow.receipt) {
      const poll = () => post("poll", { code }).catch(() => null);
      let response = await poll();
      if (response?.status === 202 && !flow.approved) {
        await new Promise(resolve => setTimeout(resolve, 600));
        signal.throwIfAborted();
        response = await poll();
      }
      if (response && [400, 401, 410].includes(response.status)) return "deviceExpired";
      if (response?.status === 202 && !flow.approved) {
        flow.polling = false;
        return "reenter";
      }
      if (!response || response.status !== 200 || response.redirected) return "pending";
      // Set-Cookie may have succeeded even when reading the response body fails.
      // Only the session bound at start can recover without a readable receipt.
      const result = await response.json().catch(() => undefined);
      if (result === undefined && flow.expectedId) {
        flow.receipt = { sessionId: flow.expectedId };
      } else {
        if (result?.ok !== true || (flow.expectedId && result.sessionId !== flow.expectedId) ||
            (result.sessionId !== undefined && (typeof result.sessionId !== "string" || !result.sessionId)))
          return "deviceExpired";
        flow.receipt = { sessionId: result.sessionId };
      }
    }
    signal.throwIfAborted();
    const session = await readSessionState(fetchApprovedBrowserSession, true);
    if (session.kind === "unreachable") return "pending";
    const expected = flow.receipt.sessionId;
    if (session.kind !== "session" || session.personalBotControls ||
        (expected && session.id !== expected) ||
        ((!expected || session.email?.trim()) && session.email?.trim().toLowerCase() !== email)) return "deviceExpired";
    if (current.current !== flow) return "cancelled";
    verified.current = { id: session.id, webConnected: session.webConnected, environmentId: session.environmentId, email: session.email?.trim() || undefined };
    return "ok";
  };
  return <div className="web-email-signin" data-account-entry="">
    <AccountLoginForm direct={direct} inline
      invitation={invitation}
      complete={() => { if (verified.current) onSignedIn(verified.current); }} />
    <div ref={widget} />
  </div>;
}
