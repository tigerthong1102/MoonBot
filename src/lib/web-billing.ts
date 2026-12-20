import { useEffect, useState } from "react";
import { readSessionState, type SessionState } from "./session";

export const webApp = "https://app.startupbot.ai";

// Reuse the user's checkout, including a challenge on the provider's origin.
// Never replace or inspect a payment page that's already open.
let active: { origin: string; session: string; tab: Window } | undefined;
export function openBillingTab(url: URL, session: string) {
  if (active && !active.tab.closed && active.origin === url.origin && active.session === session) {
    active.tab.focus();
    active.tab.postMessage({ type: "startupbot-billing-section", section: url.hash }, url.origin);
    return;
  }
  const tab = window.open("about:blank", "_blank");
  if (!tab) throw new Error("Browser did not open a tab");
  try {
    // No destination content runs until the reverse link has been severed.
    tab.opener = null;
    if (tab.opener !== null) throw new Error("Unable to isolate the billing tab");
    const link = tab.document.createElement("a");
    link.href = url.href;
    link.rel = "noreferrer noopener";
    link.referrerPolicy = "no-referrer";
    link.target = "_self";
    tab.document.body.append(link);
    link.click();
    active = { origin: url.origin, session, tab };
  } catch (error) {
    tab.close();
    throw error;
  }
}

// The web gateway derives this reduced view from the verified account.
// This is presentation only. It cannot authorize a charge or a managed AI call.
export async function activeWebPlan(id: string, signal: AbortSignal) {
  if (!id || signal.aborted) return;
  const response = await fetch("/api/account-usage", {
    headers: { "x-startupbot-session": id },
    signal, credentials: "same-origin", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
  });
  if (!response.ok || signal.aborted || !response.headers.get("content-type")?.startsWith("application/json")) return;
  const result = await response.json();
  const plan = result?.commercial;
  if (signal.aborted || result?.sessionId !== id || typeof result.account !== "string" ||
      !result.account || plan?.active !== true ||
      !Number.isSafeInteger(plan.end) || plan.end <= Date.now() || typeof plan.name !== "string" ||
      !plan.name.trim() || plan.name.length > 100) return;
  const current = await readSessionState(undefined, true);
  if (!signal.aborted && current.kind === "session" && current.id === id && current.expiresAt > Date.now() &&
      current.scopes.includes("admin") && !current.team && !current.cloudGuest && plan.end > Date.now())
    return { name: plan.name as string, end: Math.min(plan.end, current.expiresAt) };
}

export function useWebPlan(hosted: boolean, session: SessionState | null) {
  const id = hosted && session?.kind === "session" && !session.team && !session.cloudGuest &&
    session.scopes.includes("admin") ? session.id : undefined;
  const [shown, setShown] = useState<{ id: string; name: string; end: number }>();
  useEffect(() => {
    if (!id) return;
    let pending: AbortController | undefined;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    function discard() {
      pending?.abort();
      pending = undefined;
      clearTimeout(expiry);
      setShown(undefined);
    }
    function refresh() {
      if (!id || document.hidden || pending) return;
      discard();
      const request = pending = new AbortController();
      const timeout = setTimeout(() => {
        request.abort();
        if (pending === request) pending = undefined;
      }, 10000);
      void activeWebPlan(id, request.signal).then(plan => {
        if (!plan || request.signal.aborted || plan.end <= Date.now()) return;
        setShown({ id, ...plan });
        expiry = setTimeout(refresh, Math.min(plan.end - Date.now(), 2147483647));
      }).catch(() => {}).finally(() => {
        clearTimeout(timeout);
        if (pending === request) pending = undefined;
      });
    }
    const visibility = () => document.hidden ? discard() : refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("pagehide", discard);
    window.addEventListener("blur", discard);
    window.addEventListener("pageshow", refresh);
    document.addEventListener("visibilitychange", visibility);
    refresh();
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pagehide", discard);
      window.removeEventListener("blur", discard);
      window.removeEventListener("pageshow", refresh);
      document.removeEventListener("visibilitychange", visibility);
      discard();
    };
  }, [id]);
  return shown && shown.id === id && shown.end > Date.now() ? shown.name : undefined;
}
