import { cronMonth, cronWeekday } from "../shared/cron-calendar.ts";
import { shippedLanguages } from "../shared/localization/languages.ts";
import { cronPreset, type CronPreset } from "../shared/cron-label.ts";
import { plainTimeZone } from "../shared/plain-time-zone.ts";
import type { RoutineCronSchedule } from "../shared/routine-schedule.ts";
import { byLanguage } from "./language.ts";
import { hasLocalizedServerLine, serverLine, type ServerLineKey } from "./server-lines.ts";

type Nth = Extract<CronPreset, { kind: "monthlyNth" }>["nth"];
const NTH: Record<Nth, ServerLineKey> = {
  1: "server.routines.cron.nth.first", 2: "server.routines.cron.nth.second", 3: "server.routines.cron.nth.third",
  4: "server.routines.cron.nth.fourth", 5: "server.routines.cron.nth.fifth", last: "server.routines.cron.nth.last",
};
const NTH_WEEKEND: Record<Nth, ServerLineKey> = {
  1: "server.routines.cron.nthWeekend.first", 2: "server.routines.cron.nthWeekend.second", 3: "server.routines.cron.nthWeekend.third",
  4: "server.routines.cron.nthWeekend.fourth", 5: "server.routines.cron.nthWeekend.fifth", last: "server.routines.cron.nthWeekend.last",
};

const locales = { ...Object.fromEntries(shippedLanguages.map(row => [row.id, row.tag])), en: "en-US" };

function presetKey(preset: CronPreset): ServerLineKey {
  switch (preset.kind) {
    case "everyDay": return "server.routines.cron.everyDay";
    case "monthlyLastDay": return "server.routines.cron.monthlyLastDay";
    case "monthlyDay": return "server.routines.cron.monthlyDay";
    case "yearly": return "server.routines.cron.yearly";
    case "weekdays": return "server.routines.cron.weekdays";
    case "weekly": return preset.weekday === 0 || preset.weekday === 6 ? "server.routines.cron.weeklySaturdaySunday" : "server.routines.cron.weekly";
    case "monthlyNth": return (preset.weekday === 0 || preset.weekday === 6 ? NTH_WEEKEND : NTH)[preset.nth];
  }
}

export function routineCronText(schedule: RoutineCronSchedule, language?: string): string {
  const preset = cronPreset(schedule.expression);
  const key = preset ? presetKey(preset) : "server.routines.cron.raw";
  const locale = hasLocalizedServerLine(language, key) ? byLanguage(locales, language) : "en-US";
  const params: Record<string, string | number> = {};
  if (!preset) {
    params.expression = schedule.expression;
  } else {
    params.time = locale === "en-US" ? preset.time.replace(/^0(?=\d:)/, "") : preset.time;
    if ("weekday" in preset) params.weekday = cronWeekday(locale, preset.weekday);
    if ("day" in preset) params.day = preset.day;
    if ("month" in preset) params.month = cronMonth(locale, preset.month, "date");
  }
  return `${serverLine(language, key, params)} ${plainTimeZone(schedule.timeZone, locale)}`;
}

export function formatInstant(at: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(at));
  } catch {
    return new Date(at).toISOString();
  }
}

