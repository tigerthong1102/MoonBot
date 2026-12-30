import type { ConfigStatus } from "@/state/config-status";
import { openExternalLink } from "./app-links";
import { pageIsThisComputer } from "./companion-bridge";
import { activeLocale, t } from "./i18n";
import { openBillingTab, webApp } from "./web-billing";

export const planBrowserOpened = "startupbot-plan-browser-opened";

export function planBrowser(
  config: Pick<ConfigStatus, "cloudHome" | "team"> | null | undefined,
  owner: boolean,
  onFailure: (message: string) => void,
  webSession?: string,
) {
  if (!owner || !config || config.team || config.cloudHome || typeof window === "undefined") return;
  if (window.ogb && !pageIsThisComputer()) return;

  // Only the build can select the portal. Never send a session, account or workspace identifier.
  const origin = import.meta.env.VITE_STARTUPBOT_AI_BILLING_ORIGIN;
  if (typeof origin !== "string" || import.meta.env.VITE_STARTUPBOT_AI_PILOT === "sandbox") return;
  if (!/^https:\/\/(?!xn--)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.startupbot\.ai$/.test(origin)) return;

  const lang = activeLocale() === "vi" ? "vi" : "en";
  const url = new URL(`${origin}/?lang=${lang}#plans`);
  const hosted = !window.ogb && window.location?.origin === webApp;
  if (hosted) {
    if (!webSession || url.origin === webApp) return;
    url.searchParams.set("entry", "web");
  }
  const billingUrl = new URL("#billing", url);
  const creditsUrl = new URL("#credits", url);
  const open = (target: URL) => {
    const fail = () => onFailure(t("notice.openFailed"));
    if (hosted && webSession) {
      try { openBillingTab(target, webSession); } catch { fail(); }
    } else void openExternalLink(target.href).then(() => {
      if (window.ogb?.paidPlanChat) window.dispatchEvent(new Event(planBrowserOpened));
    }).catch(fail);
  };
  return { hosted, url, open: () => open(url), billingUrl, openBilling: () => open(billingUrl),
    creditsUrl, openCredits: () => open(creditsUrl) };
}
