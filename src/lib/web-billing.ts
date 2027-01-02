import { useEffect, useState } from "react";
import { planNames } from "../components/paid-models";
import { relayLink, serverFetch } from "./relay-server";
import { readSessionState, type SessionState } from "./session";

export const webApp = "https://app.startupbot.ai";
export const billingPage = webApp + "/billing";

export function billingReturn(url: URL) {
  const choices = url.searchParams.getAll("billing");
  if (url.pathname !== "/sign-in" || url.hash || choices.length !== 1) return;
  const section = choices[0];
  const isView = section === "invoices" || section === "credits";
  if (!isView && !Object.hasOwn(planNames, section)) return;
  const target = new URL("/billing", url.origin);
  target.searchParams.set("lang", url.searchParams.get("lang") === "vi" ? "vi" : "en");
  target.searchParams.set(isView ? "view" : "plan", section);
  const entries = url.searchParams.getAll("entry");
  if (entries.includes("service")) {
    if (entries.length !== 1 || section !== "invoices" || url.origin !== webApp) return;
    target.searchParams.set("entry", "service");
  } else if (entries[0] === "web") target.searchParams.set("entry", "web");
  return target.href;
}

let active: { origin: string; session: string; tab: Window } | undefined;
function catalogOpen(tab: Window, origin: string) {
  if (origin !== webApp) return true;
  try {
    const current = new URL(tab.location.href);
    return current.origin === webApp && current.pathname === "/billing" && current.searchParams.get("entry") === "web" &&
      !current.searchParams.has("view") && !current.searchParams.has("plan");
  } catch { return false; }
}

export function openBillingTab(url: URL, session: string) {
  const lang = url.searchParams.get("lang") === "vi" ? "vi" : "en";
  if (active && !active.tab.closed && active.origin === url.origin && active.session === session && catalogOpen(active.tab, url.origin)) {
    active.tab.focus();
    active.tab.postMessage({ type: "startupbot-billing-section", section: url.hash, lang }, url.origin);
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

export async function activeWebPlan(id: string, signal: AbortSignal) {
  if (!id || signal.aborted || relayLink()) return;
  const response = await serverFetch("/api/account-usage", {
    headers: { "x-startupbot-session": id },
    signal, credentials: "same-origin", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
  });
  if (!response.ok || signal.aborted || !response.headers.get("content-type")?.startsWith("application/json")) return;
  const result = await response.json();
  const plan = result?.commercial;
  if (signal.aborted || relayLink() || result?.sessionId !== id || typeof result.account !== "string" ||
      !result.account || plan?.active !== true ||
      !Number.isSafeInteger(plan.end) || plan.end <= Date.now() || typeof plan.name !== "string" ||
      !plan.name.trim() || plan.name.length > 100) return;
  const current = await readSessionState((path, init) => serverFetch(path, { ...init, signal }), true);
  if (!signal.aborted && !relayLink() && current.kind === "session" && current.id === id && current.expiresAt > Date.now() &&
      current.scopes.includes("admin") && !current.team && !current.cloudGuest && plan.end > Date.now())
    return { name: plan.name as string, end: Math.min(plan.end, current.expiresAt) };
}

export function useWebPlan(hosted: boolean, session: SessionState | null) {
  const owner = hosted && session?.kind === "session" && !session.team && !session.cloudGuest &&
    session.scopes.includes("admin") ? session : undefined;
  const id = owner?.id, sessionEnd = owner?.expiresAt ?? 0;
  const [shown, setShown] = useState<{ id: string; name: string; end: number }>();
  useEffect(() => {
    if (!id || !(sessionEnd > Date.now())) return;
    let pending: AbortController | undefined;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let poll: ReturnType<typeof setTimeout> | undefined;
    let changed = false, switched = false;
    const available = () => !switched && !document.hidden && document.hasFocus() && navigator.onLine !== false &&
      sessionEnd > Date.now() && !relayLink();
    function discard() {
      pending?.abort();
      pending = undefined;
      changed = false;
      clearTimeout(timeout);
      clearTimeout(poll);
      clearTimeout(expiry);
      setShown(undefined);
    }
    function refresh() {
      if (!id || !available()) return discard();
      if (pending) return;
      clearTimeout(poll);
      const request = pending = new AbortController();
      const finish = (plan?: { name: string; end: number }) => {
        if (pending !== request) return;
        pending = undefined;
        clearTimeout(timeout);
        if (!available()) return discard();
        if (changed) {
          changed = false;
          return refresh();
        }
        poll = setTimeout(refresh, 60000);
        clearTimeout(expiry);
        const end = Math.min(plan?.end ?? 0, sessionEnd);
        if (!plan || end <= Date.now()) return setShown(undefined);
        setShown(previous => previous?.id === id && previous.end === end && previous.name === plan.name
          ? previous : { id, name: plan.name, end });
        expiry = setTimeout(() => {
          setShown(undefined);
          refresh();
        }, Math.min(end - Date.now(), 2147483647));
      };
      timeout = setTimeout(() => { request.abort(); finish(); }, 10000);
      void activeWebPlan(id, request.signal).then(finish, () => finish());
    }
    function storage(event: StorageEvent) {
      if (event.key === null || event.key === "startupbot.web.session") {
        switched = event.newValue !== id;
        discard();
      } else if (event.key !== "sb.plan.refresh.v1") return;
      if (pending) changed = true;
      else refresh();
    }
    const visibility = () => document.hidden ? discard() : refresh();
    window.addEventListener("storage", storage);
    window.addEventListener("online", refresh);
    window.addEventListener("offline", discard);
    window.addEventListener("focus", refresh);
    window.addEventListener("pagehide", discard);
    window.addEventListener("blur", discard);
    window.addEventListener("pageshow", refresh);
    document.addEventListener("visibilitychange", visibility);
    refresh();
    return () => {
      window.removeEventListener("storage", storage);
      window.removeEventListener("online", refresh);
      window.removeEventListener("offline", discard);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pagehide", discard);
      window.removeEventListener("blur", discard);
      window.removeEventListener("pageshow", refresh);
      document.removeEventListener("visibilitychange", visibility);
      discard();
    };
  }, [id, sessionEnd]);
  return shown && shown.id === id && shown.end > Date.now() && sessionEnd > Date.now() && !relayLink() ? shown.name : undefined;
}
