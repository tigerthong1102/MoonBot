import { formatTime } from "@/lib/clock-time";
import { activeLocale, intlLocale, t } from "@/lib/i18n";

/** "Works once, until 11:14": a code's end as a clock time, never a countdown. */
export function codeUntil(expiresAt: number): string {
  return t("pairing.worksOnceUntil", { time: formatTime(expiresAt) });
}

export function lastSeen(lastSeenAt: number, now = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - lastSeenAt) / 60_000));
  if (minutes < 1) return t("remote.serverPairing.justNow");
  const hours = Math.round(minutes / 60);
  const days = Math.round(minutes / 1440);
  if (activeLocale() === "en") {
    if (minutes < 60) return t("remote.serverPairing.minutesAgo", { minutes });
    if (hours < 24) return t("remote.serverPairing.hoursAgo", { hours });
    return t("remote.serverPairing.daysAgo", { days });
  }
  const relative = new Intl.RelativeTimeFormat(intlLocale(), { style: "short", numeric: "always" });
  if (minutes < 60) return relative.format(-minutes, "minute");
  return hours < 24 ? relative.format(-hours, "hour") : relative.format(-days, "day");
}
