import type { ConfigStatus } from "@/state/config-status";
import { openExternalLink } from "./app-links";
import { pageIsThisComputer } from "./companion-bridge";
import { activeLocale, t } from "./i18n";

export function planBrowser(
  config: Pick<ConfigStatus, "cloudHome" | "team"> | null | undefined,
  owner: boolean,
  onFailure: (message: string) => void,
) {
  if (!owner || !config || config.team || config.cloudHome || typeof window === "undefined") return;
  if (window.ogb && !pageIsThisComputer()) return;

  // Only the build can select the portal. Never send a session, account or workspace identifier.
  const origin = import.meta.env.VITE_STARTUPBOT_AI_BILLING_ORIGIN;
  if (typeof origin !== "string" || import.meta.env.VITE_STARTUPBOT_AI_PILOT === "sandbox") return;
  if (!/^https:\/\/(?!xn--)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.startupbot\.ai$/.test(origin)) return;

  const lang = activeLocale() === "vi" ? "vi" : "en";
  const url = new URL(`${origin}/?lang=${lang}#plans`);
  const billingUrl = new URL("#billing", url);
  const open = (target: URL) => {
    void openExternalLink(target.href).catch(() => onFailure(t("notice.openFailed")));
  };
  return { url, open: () => open(url), billingUrl, openBilling: () => open(billingUrl) };
}
