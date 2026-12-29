// Adapted from stablyai/orca@d0ea8932dcc60124d16507afa9c7b3b31a541d27, src/shared/agent-usage/rate-limits/rate-limit-reset-format.ts.
// Copyright (c) 2026 Lovecast Inc., MIT. See public/licenses/orca.txt.
export function formatResetDuration(
  ms: number,
  formatUnit: (value: number, unit: 'minute' | 'hour' | 'day') => string = (value, unit) =>
    `${value}${unit === 'minute' ? 'm' : unit === 'hour' ? 'h' : 'd'}`
): string {
  if (ms <= 0) {
    return 'now'
  }
  const totalMins = Math.floor(ms / 60_000)
  if (totalMins < 60) {
    return formatUnit(totalMins, 'minute')
  }
  const hours = Math.floor(totalMins / 60)
  const mins = totalMins % 60
  if (hours >= 24) {
    const days = Math.floor(hours / 24)
    const remHours = hours % 24
    return remHours > 0
      ? `${formatUnit(days, 'day')} ${formatUnit(remHours, 'hour')}`
      : formatUnit(days, 'day')
  }
  return mins > 0
    ? `${formatUnit(hours, 'hour')} ${formatUnit(mins, 'minute')}`
    : formatUnit(hours, 'hour')
}

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

/** Schedule just past the next floored minute/hour label boundary, not every second; choose the earliest delay across future resets. */
export function getResetCountdownNextTickDelay(
  now: number,
  resetTimes: readonly number[]
): number | null {
  let nextDelay: number | null = null
  for (const resetAt of resetTimes) {
    if (!Number.isFinite(resetAt) || resetAt <= now) {
      continue
    }
    const remainingMs = resetAt - now
    const tickUnitMs = remainingMs >= DAY_MS ? HOUR_MS : MINUTE_MS
    // Why: +1ms so the timeout fires just past the boundary the label flips on.
    const delayMs = (remainingMs % tickUnitMs) + 1
    nextDelay = nextDelay === null ? delayMs : Math.min(nextDelay, delayMs)
  }
  return nextDelay
}

/** StartupBot rounds seconds up during the last minute and refreshes at expiry. */
export function nextPlanTickDelay(now: number, resetTimes: readonly number[]): number | null {
  let next = getResetCountdownNextTickDelay(now, resetTimes);
  for (const at of resetTimes) {
    const remaining = at - now;
    if (remaining > 0 && remaining < MINUTE_MS) {
      const delay = remaining % 1_000 || 1_000;
      next = Math.min(next ?? delay, delay);
    }
  }
  return next;
}
