import { AFTER_RESET_MS } from "../packages/phone-protocol/src/limit-reset.ts";
export * from "../packages/phone-protocol/src/limit-reset.ts";

/** Early local schedules saved window names with one buffered time. Keep that conservative
 * deadline for each known name until the provider reports the individual windows again.
 * Call only when reading persisted data, before the normal schedule validator. */
export function upgradeStoredResetWindows(value: unknown): unknown {
  if (!value || typeof value !== "object" || !("type" in value) || value.type !== "limit_reset" ||
      !("resetWindows" in value) || !Array.isArray(value.resetWindows) || !value.resetWindows.length ||
      value.resetWindows.length > 4 || !value.resetWindows.every(name =>
        name === "5-hour" || name === "weekly" || name === "monthly" || name === "other") || !("at" in value)) return value;
  if (value.at === null) {
    // An unknown time has no deadline to migrate. Keep the routine waiting for a real reading.
    const { resetWindows: _names, ...waiting } = value;
    return waiting;
  }
  if (typeof value.at !== "number" || !Number.isSafeInteger(value.at) || value.at <= AFTER_RESET_MS) return value;
  const resetsAt = value.at - AFTER_RESET_MS;
  return { ...value, resetWindows: value.resetWindows.map(window => ({ window, resetsAt })) };
}
