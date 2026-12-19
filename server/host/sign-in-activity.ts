// Modified for StartupBot.
export function activityAfterSignInBlock(blocked: boolean): "waiting-on-you" | "idle" {
  return blocked ? "waiting-on-you" : "idle";
}
