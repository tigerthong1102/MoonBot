import { useEffect, useState } from "react";
import { t } from "@/lib/i18n";
import { usageTone } from "@/lib/limit-resets";
import type { Model } from "./BrowserChatMeter";
import { meterNumber, meterUnit } from "./meter-copy";
import { quotaText } from "./QuotaControl";

export const remainingPercent = ({ left, cap }: { left: number; cap: number }) => 100 * left / cap;

const units = ["tokens", "input-tokens", "output-tokens", "requests"] as const;

export function apiWindow(model: Model | undefined, now: number) {
  if (!model || !Number.isSafeInteger(model.at) || model.at <= 0 ||
      model.at > now + 60_000 || model.at + 360_000 <= now || !Array.isArray(model.limits)) return;
  const limits = model.limits.filter(x => x && units.includes(x.unit) && Number.isSafeInteger(x.cap) && x.cap > 0 &&
    Number.isSafeInteger(x.left) && x.left >= 0 && x.left <= x.cap &&
    (x.until === null || (Number.isSafeInteger(x.until) && x.until > now && x.until <= 8.64e15)));
  // An exhausted request window blocks the next call even when tokens remain.
  const stopped = limits.find(x => x.unit === "requests" && x.left === 0);
  const tokens = limits.filter(x => x.unit !== "requests");
  const deciding = stopped ?? (tokens.length ? tokens : limits).reduce<typeof limits[number] | undefined>(
    (best, item) => !best || item.left / item.cap < best.left / best.cap ? item : best, undefined);
  if (!deciding) return;
  const percent = remainingPercent(deciding);
  return { left: percent, tone: usageTone({usedPercent: 100 - percent, blocked: false}), unit: deciding.unit, reset: deciding.until,
    expires: Math.min(model.at + 360_000, ...limits.map(x => x.until ?? Infinity)), limits };
}

export function useApiWindow(current?: Model) {
  const [, tick] = useState(0);
  const reading = apiWindow(current, Date.now());
  const expires = reading?.expires;
  useEffect(() => {
    if (expires === undefined) return;
    const timer = setTimeout(() => tick(n => n + 1), Math.max(0, expires - Date.now()));
    return () => clearTimeout(timer);
  }, [expires]);
  return reading;
}

export function apiWindowLabel(reading: NonNullable<ReturnType<typeof apiWindow>>) {
  const remaining = quotaText(reading.left).replace(/\d+/, digits => meterNumber(Number(digits)));
  return meterUnit(reading.unit) + " · " + t("planUsage.left", { remaining });
}
