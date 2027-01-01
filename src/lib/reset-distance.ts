import { intlLocale } from "./i18n";
import { formatResetDuration } from "./plan-reset-duration";

export function formatResetDistance(resetsAt: string | null, now: number): string | null {
  if (!resetsAt) return null;
  const at = Date.parse(resetsAt);
  if (!Number.isFinite(at) || at <= now) return null;
  const remaining = at - now;
  if (remaining < 60_000) return new Intl.NumberFormat(intlLocale(), { style: "unit", unit: "second", unitDisplay: "short" }).format(Math.ceil(remaining / 1000));
  return formatResetDuration(remaining, (n, unit) =>
    new Intl.NumberFormat(intlLocale(), { style: "unit", unit, unitDisplay: "narrow" }).format(n));
}
