// Modified for StartupBot.
import type { ApprovalMode } from "../shared/approval-mode.ts";
import type { PlaceSource } from "../shared/place-view.ts";
import type { ProviderAdapter } from "./contracts.ts";
const HOSTS_WITH_LOCAL_CONTROL = new Set<NodeJS.Platform>(["darwin", "win32", "linux"]);
const HOSTS_WITH_AUTO_LOCAL = new Set<NodeJS.Platform>(["darwin", "win32"]);

export function newBotWorksOn(input: { desktopApp: boolean; platform: NodeJS.Platform; providerSupportsLocal: boolean }): "local" | undefined {
  return input.desktopApp && shouldMountLocalComputer({ requested: undefined, hostPlatform: input.platform, providerSupportsLocal: input.providerSupportsLocal })
    ? "local" : undefined;
}

/** Whether this engine may control this computer for a turn at `approvalMode` (see `localComputerMcp` in contracts.ts). */
export function localComputerAllowed(capability: ProviderAdapter["capabilities"]["localComputerMcp"], approvalMode: ApprovalMode): boolean {
  return capability === true || (capability === "full-access" && approvalMode === "full");
}

/** Sticky Works-on This computer on a Full-access-only engine below Full: skip the mount; do not fail the turn. */
export function stickyLocalBlockedByApproval(
  capability: ProviderAdapter["capabilities"]["localComputerMcp"],
  approvalMode: ApprovalMode,
  placeSource: PlaceSource | undefined = "works-on",
): boolean {
  return placeSource === "works-on" && capability === "full-access" && approvalMode !== "full";
}

export function shouldMountLocalComputer({
  requested,
  hostPlatform = process.platform,
  providerSupportsLocal,
}: {
  requested: "cloud" | "local" | "off" | undefined;
  hostPlatform?: NodeJS.Platform;
  providerSupportsLocal: boolean;
}): boolean {
  if (!providerSupportsLocal) return false;
  if (requested === "local") return HOSTS_WITH_LOCAL_CONTROL.has(hostPlatform);
  return requested === undefined && HOSTS_WITH_AUTO_LOCAL.has(hostPlatform);
}
