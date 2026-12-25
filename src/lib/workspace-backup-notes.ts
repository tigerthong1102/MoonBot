import { TEAM_APP_EVENT_OMISSION } from "../../shared/workspace-backup";
import { backupExclusions, backupWarnings, countedWarnings } from "../../shared/workspace-backup-notes";
import { intlLocale, isolateLtr, t } from "./i18n";

const omissions = new Map((Object.keys(backupExclusions) as Array<keyof typeof backupExclusions>)
  .map(key => [backupExclusions[key], `backup.omit.${key}` as const]));
const warnings = new Map((Object.keys(backupWarnings) as Array<keyof typeof backupWarnings>)
  .map(key => [backupWarnings[key], `backup.note.${key}` as const]));
const counted = Object.keys(countedWarnings) as Array<keyof typeof countedWarnings>;

export function backupExclusionText(note: string): string {
  const key = omissions.get(note);
  return key ? t(key) : note;
}

// Unknown archive text must never be interpreted as a locale key.
export function backupWarningText(note: string): string {
  if (note === TEAM_APP_EVENT_OMISSION) return t("backup.appEventsOmitted");
  const key = warnings.get(note);
  if (key) return t(key);
  const digits = /^[1-9]\d{0,15}(?= )/.exec(note)?.[0];
  if (!digits || !Number.isSafeInteger(Number(digits))) return note;
  const body = note.slice(digits.length);
  for (const type of counted) {
    const fragment = countedWarnings[type];
    if (!body.startsWith(fragment)) continue;
    const count = Number(digits).toLocaleString(intlLocale());
    if (type === "links" || type === "profiles" || type === "moved") {
      if (!body.endsWith(".") || body.length <= fragment.length + 1) return note;
      return t(`backup.note.${type}`, { count, paths: isolateLtr(body.slice(fragment.length, -1)) });
    }
    if (body === fragment) return t(`backup.note.${type}`, { count });
  }
  return note;
}
