import { expect, it } from "vitest";
import { formatResetDuration, getResetCountdownNextTickDelay, nextPlanTickDelay } from "./plan-reset-duration";

it("schedules just past a floored hour or minute and chooses the first label that changes", () => {
  const now = 1_800_000_000_000;
  const day = 86_400_000;
  expect(getResetCountdownNextTickDelay(now, [NaN, Infinity, now - 1, now])).toBeNull();
  expect(nextPlanTickDelay(now, [now + day + 120_000])).toBe(120_001);
  expect(nextPlanTickDelay(now, [now + day + 120_000, now + 61_000])).toBe(1_001);
  expect(nextPlanTickDelay(now, [now + day, now + 4_100])).toBe(1);
  expect(formatResetDuration(day)).toBe("1d");
  expect(formatResetDuration(day - 1)).toBe("23h 59m");
});

it("ticks at ceil-second boundaries in the last minute and never skips expiry", () => {
  for (const [remaining, delay] of [[60_000, 1], [59_999, 999], [2_000, 1_000], [999, 999], [1, 1], [0, null]]) {
    expect(nextPlanTickDelay(0, [remaining!])).toBe(delay);
  }
  expect(nextPlanTickDelay(0, [12_999, 94_001, 20_010])).toBe(10);
});
