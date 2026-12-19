import { afterAll, expect, it } from "vitest";
import { loadLocale } from "./i18n";
import { cronPresetText } from "./cron-text";
import { intervalLabel } from "./schedule-label";
import { routineCronText } from "../../server/routine-cron-text";
import "../../server/server-line-packs";

afterAll(async () => { await loadLocale("en"); });

it.each([
  ["uk", "25 грудня"], ["ru", "25 декабря"], ["pl", "25 grudnia"],
  ["fa", "25 دسامبر"], ["vi", "25 tháng 12"], ["ja", "12月"],
  ["zh-Hans", "12月"], ["zh-Hant", "12月"],
])("names December within a Gregorian date on a %s schedule", async (language, expected) => {
  await loadLocale(language);
  const schedule = { type: "cron" as const, expression: "0 9 25 12 *", timeZone: "UTC" };
  expect(cronPresetText(schedule)).toContain(expected);
  expect(routineCronText(schedule, language)).toContain(expected);
});

it.each([
  ["vi", "thứ Hai"], ["th", "วันจันทร์"], ["ja", "月曜日"], ["fr", "lundi"],
  ["zh-Hant", "星期一"], ["zh-Hans", "星期一"], ["es", "lunes"], ["ko", "월요일"],
])("uses %s for the weekday on the server and in the app", async (language, expected) => {
  await loadLocale(language);
  for (const expression of ["0 9 * * 1", "0 9 * * 1#2", "0 9 * * 1#L"]) {
    const schedule = { type: "cron" as const, expression, timeZone: "UTC" };
    for (const text of [cronPresetText(schedule), routineCronText(schedule, language)]) {
      expect(text).toContain(expected);
      expect(text).not.toMatch(/วันวัน|Monday/);
    }
  }
});

it("places hours before their unit in Vietnamese interval labels", async () => {
  await loadLocale("vi");
  expect(intervalLabel(120)).toBe("Mỗi 2 giờ");
  expect(intervalLabel(90)).toContain("1 giờ 30 phút");
});
