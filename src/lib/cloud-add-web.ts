// Modified for StartupBot.
import { track } from "@/lib/analytics";
import { openExternalLink, safeHttpUrl, withSource } from "@/lib/app-links";
import type { CloudSource } from "@/lib/cloud-plan";
import { upstreamServiceHost } from "../../shared/service-hosts.mjs";

export type CloudAddRequest = { source: CloudSource; signIn?: true };

/** The desktop's own MausBot Cloud sign-in, which Add a Cloud runs on: none in a browser or on a desktop showing another computer. */
export function cloudAccountBridge() {
  return window.ogb?.remoteClient?.active ? undefined : window.ogb?.cloudAccount;
}

/** A hosted team can open its configured admin page. Public checkout is unavailable. */
export function cloudWebHop(request: CloudAddRequest, place: { cloudHome: boolean; teamCloudPage?: string }): string | null {
  const target = place.cloudHome && safeHttpUrl(place.teamCloudPage);
  if (!target) return null;
  const page = new URL(target);
  if (page.protocol !== "https:" || page.username || page.password || upstreamServiceHost(page.hostname)) return null;
  return withSource(page.href, request.source);
}

export function openCloudOnWeb(request: CloudAddRequest, place: { cloudHome: boolean; teamCloudPage?: string }): void {
  const hop = cloudWebHop(request, place);
  if (!hop) return;
  void openExternalLink(hop).catch(() => {});
  track("cloud_checkout_opened", { source: request.source, via: "cloud_page" });
}
