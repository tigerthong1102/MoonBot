// Cron month numbers are Gregorian, even when the device uses a different default calendar.
export function cronMonth(locale: string, index: number, context: "picker" | "date"): string {
  const options = { calendar: "gregory", timeZone: "UTC" };
  const at = Date.UTC(2024, index, 1);
  // The literal month marker belongs to the placeholder in these templates.
  if (/^(zh|ja)(-|$)/i.test(locale)) return new Intl.DateTimeFormat(locale, { ...options, month: "short" }).format(at);
  if (context === "date") {
    const date = new Intl.DateTimeFormat(locale, { ...options, day: "numeric", month: "long" });
    const month = date.formatToParts(at).find(part => part.type === "month");
    if (month) return month.value;
  }
  return new Intl.DateTimeFormat(locale, { ...options, month: "long" }).format(at);
}

export function cronWeekday(locale: string, day: number): string {
  const name = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(Date.UTC(2023, 0, 1 + day));
  return /^vi(-|$)/i.test(locale) ? name.replace(/^Thứ /, "thứ ") : name;
}
