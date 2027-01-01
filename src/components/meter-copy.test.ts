import { afterEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Summary, Windows } from "./BrowserChatMeter";
import { loadLocale, setLocale, t } from "@/lib/i18n";
import { loadLocalePack, type LocaleKey } from "@/locales";
import { shippedLanguages } from "../../shared/localization/languages";
import { apiWindowLabel } from "./api-window";
import { meterAmount, meterNumber, meterTime, meterTokens, meterUnit } from "./meter-copy";

vi.mock("@/state/store", () => ({ api: vi.fn() }));
afterEach(() => { setLocale("en"); });

it.each(shippedLanguages)(
  "keeps provider windows and token caps in the same language in $id",
  async ({ id }) => {
    const pack = await loadLocalePack(id);
    const keys: LocaleKey[] = [
      "usage.caps.dailyTokens", "usage.caps.monthlyTokens", "routines.repeat.monthly",
      "limits.meterName", "limits.meterFiveHour", "limits.meterWeekly",
      "limits.chatGptPlanUnavailable", "planUsage.fiveHour", "planUsage.weekly",
      "usage.web.responses", "usage.web.unpriced", "usage.web.lastReply",
    ];
    for (const key of keys) expect(pack?.[key], key).toBeTruthy();
  },
);

it.each([
  ["de", "API-Antworten", "Letzte Antwort"],
  ["ja", "API の応答数", "直近の返信"],
  ["fa", "پاسخ‌های API", "آخرین پاسخ"],
])("localizes the expanded API meter in %s", async (locale, responses, last) => {
  expect(await loadLocale(locale)).toBe(locale);
  const row = { calls: 2, measured: 2, input: 30, output: 10, cached: 4, reasoning: 5, searches: 1,
    priced: 1, nanos: 1000, at: Date.now(), model: "fixture", limits: [] };
  const html = renderToStaticMarkup(createElement(Summary, { row, id: "openai" }))
    + renderToStaticMarkup(createElement(Windows, { row }));
  expect(html).toContain(responses);
  expect(html).toContain(last);
  expect(html).not.toMatch(/API responses|Last reply|Responses without prices|Of which cached|Reasoning tokens|Web searches|Estimated cost/);
});

const label = (unit: Parameters<typeof meterUnit>[0], left: number) =>
  apiWindowLabel({ unit, left, reset: null, limits: [], expires: 1, tone: "fine" });

it("retains the lower bound, full key totals and compact model counts across language changes", async () => {
  setLocale("en");
  expect(meterTokens(1300, true)).toBe("≥ 1,300 tokens");
  expect(meterTokens(300, false, true)).toBe("300 tok");
  expect(label("tokens", 0.25)).toBe("Tokens · <1% left");
  expect(label("tokens", 99.75)).toBe("Tokens · >99% left");
  expect(await loadLocale("vi")).toBe("vi");
  expect(meterTokens(1300, true)).toBe("≥ 1.300 token");
  expect(label("tokens", 32)).toBe("Token · Còn lại 32%");
  expect(meterUnit("requests")).toBe("lượt gọi");
});

it("uses translated units and the app language for dates, currency, and counts", async () => {
  expect(await loadLocale("fr")).toBe("fr");
  expect(label("input-tokens", 32)).toBe("Jetons d'entrée · 32 % restants");
  expect(meterUnit("output-tokens")).toBe("Jetons de sortie");
  expect(meterUnit("requests")).toBe("appels");
  expect(meterTokens(12345, true)).toBe(t("chat.usage.tokens", { tokens: "≥ " + (12345).toLocaleString("fr") }));
  expect(meterAmount(0.12345678, "CNY")).toBe(new Intl.NumberFormat("fr", {
    style: "currency", currency: "CNY", currencyDisplay: "code", maximumFractionDigits: 8,
  }).format(0.12345678));
  const date = new Date(1800000000000);
  expect(meterTime(date.getTime())).toBe(date.toLocaleString("fr", {
    day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }));
});

it("uses the localized total and native digits in packs without a compact count template", async () => {
  expect(await loadLocale("fa")).toBe("fa");
  expect(meterNumber(12345)).toBe((12345).toLocaleString("fa"));
  expect(meterTokens(12345, true)).toBe(t("native.accountChat.reportTokens") + " · ≥ " + meterNumber(12345));
  expect(label("tokens", 32)).toContain(meterNumber(32));
});
