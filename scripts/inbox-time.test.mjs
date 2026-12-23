import { afterEach, expect, it, vi } from "vitest";
import { deviceCalendar, formatDay, roomTime } from "../cloudflare/control-plane/inbox/public/inbox-tools.js";

afterEach(() => vi.useRealTimers());

it("moves yesterday's conversation out of the clock column at local midnight", () => {
  vi.useFakeTimers();
  const sent = new Date(2026, 11, 31, 23, 59);
  vi.setSystemTime(sent);
  const before = deviceCalendar();
  const t = key => key;
  expect(formatDay(sent, "en", t)).toBe("chat.day.today");
  expect(roomTime(sent, "en")).toBe(new Intl.DateTimeFormat("en", { hour: "2-digit", minute: "2-digit" }).format(sent));
  vi.setSystemTime(new Date(2027, 0, 1, 0, 0));
  expect(deviceCalendar()).not.toBe(before);
  expect(formatDay(sent, "en", t)).toBe("chat.day.yesterday");
  expect(roomTime(sent, "en")).toBe(new Intl.DateTimeFormat("en", { month: "short", day: "numeric" }).format(sent));
});

it("uses the same device time zone regardless of the interface language", () => {
  vi.useFakeTimers();
  const instant = new Date(2026, 6, 3, 18, 3);
  vi.setSystemTime(instant);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  for (const language of ["en", "ja", "ar", "de"]) {
    const local = new Intl.DateTimeFormat(language, { timeZone, hour: "2-digit", minute: "2-digit" });
    expect(roomTime(instant, language)).toBe(local.format(instant));
  }
});
