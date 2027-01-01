// Modified for StartupBot.
import { ownRequest, type QuotaRequest } from "../quota-switch.ts";

export function pendingSetupTurn(request: QuotaRequest | undefined, turnId: string | undefined, internal: boolean): boolean {
  return Boolean(turnId && request?.turnId === turnId && ownRequest(request, turnId, internal));
}

export function activityAfterSignInBlock(blocked: boolean, setupFailed = false): "waiting-on-you" | "dead" | "idle" {
  return blocked ? "waiting-on-you" : setupFailed ? "dead" : "idle";
}
