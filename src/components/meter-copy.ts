import { activeLocale, intlLocale, t } from "@/lib/i18n";
import { locales, type LocaleKey } from "@/locales";
import type { Model } from "./BrowserChatMeter";

const has = (key: LocaleKey) => Object.hasOwn(locales[activeLocale()] ?? {}, key);

export const meterNumber = (value: number) => value.toLocaleString(intlLocale());
export const meterAmount = (value: number, currency = "USD") => new Intl.NumberFormat(intlLocale(), {
  style: "currency", currency, currencyDisplay: "code", maximumFractionDigits: Math.abs(value) < 1 ? 8 : 6,
}).format(value);
export const meterTime = (at: number) => new Date(at).toLocaleString(intlLocale(), {
  day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit",
}).replace(/ (AM|PM)$/u, "\u00a0$1");

export function meterUnit(unit: Model["limits"][number]["unit"]) {
  switch (unit) {
    case "tokens": return has("usage.colTokens") ? t("usage.colTokens") : t("native.accountChat.reportTokens");
    case "input-tokens": return has("kenGoal.input") ? t("kenGoal.input") : t("model.rate.input");
    case "output-tokens": return has("kenGoal.output") ? t("kenGoal.output") : t("model.rate.output");
    case "requests": return t("kenGoal.calls");
  }
}

// The shorter chat label is translated in more packs than the usage-cap label.
// Keep a lower bound beside the count even when the unit precedes the number.
export function meterTokens(value: number, partial: boolean, compact = false) {
  const count = (partial ? "≥ " : "") + meterNumber(value);
  if (!compact && has("usage.caps.tokens")) return t("usage.caps.tokens", { count });
  if (has("chat.usage.tokens")) return t("chat.usage.tokens", { tokens: count });
  return meterUnit("tokens") + " · " + count;
}
