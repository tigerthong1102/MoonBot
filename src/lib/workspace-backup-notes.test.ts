import { afterEach, expect, it } from "vitest";
import { TEAM_APP_EVENT_OMISSION } from "../../shared/workspace-backup";
import { backupExclusions, backupWarnings, countedWarnings } from "../../shared/workspace-backup-notes";
import { en, loadLocalePack, localeChoices, type LocaleKey } from "@/locales";
import { intlLocale, loadLocale, setLocale, t } from "./i18n";
import { backupExclusionText, backupWarningText } from "./workspace-backup-notes";

afterEach(() => { setLocale("en"); });

it("localizes each known omission and warning without changing archived text", async () => {
  expect(await loadLocale("vi")).toBe("vi");
  for (const name of Object.keys(backupExclusions) as Array<keyof typeof backupExclusions>) {
    expect(backupExclusionText(backupExclusions[name])).toBe(t(`backup.omit.${name}`));
  }
  for (const name of Object.keys(backupWarnings) as Array<keyof typeof backupWarnings>) {
    expect(backupWarningText(backupWarnings[name])).toBe(t(`backup.note.${name}`));
  }
  expect(backupWarningText(TEAM_APP_EVENT_OMISSION)).toBe(t("backup.appEventsOmitted"));
  for (const name of Object.keys(countedWarnings) as Array<keyof typeof countedWarnings>) {
    const path = ["profiles", "links", "moved"].includes(name) ? "test/{app}/a$&.txt" : "";
    const wire = "1234" + countedWarnings[name] + (path ? path + "." : "");
    expect(backupWarningText(wire)).toBe(t(`backup.note.${name}`, { count: (1234).toLocaleString(intlLocale()), paths: path }));
  }
});

it("keeps path examples isolated and substitutes each value only once", async () => {
  expect(await loadLocale("fa")).toBe("fa");
  const paths = "Folder/{count}/$1, Test/صندوق";
  const text = backupWarningText("1" + countedWarnings.links + paths + ".");
  expect(text).toContain("\u2066" + paths + "\u2069");
  expect(text).toContain((1).toLocaleString(intlLocale()));
});

it("keeps other versions’ text even when it resembles a known warning or key", () => {
  for (const line of ["backup.note.private", "toString", backupWarnings.restore + " More detail.",
    "1" + countedWarnings.skills + " More.", "1" + countedWarnings.moved + ".", "1" + countedWarnings.links + "incomplete",
    "001" + countedWarnings.copied, "9007199254740992" + countedWarnings.workLinks]) {
    expect(backupWarningText(line)).toBe(line);
    expect(backupExclusionText(line)).toBe(line);
  }
});

it.each(localeChoices)("ships the complete backup flow and exact action tokens in $code", async ({ code }) => {
  const pack = await loadLocalePack(code);
  const keys = (Object.keys(en) as LocaleKey[]).filter(key => key.startsWith("backup."));
  expect(keys.filter(key => !pack?.[key]?.trim())).toEqual([]);
  expect(pack?.["backup.confirmReplace"]).toMatch(/(?<![A-Za-z0-9_])REPLACE(?![A-Za-z0-9_])/u);
  expect(pack?.["backup.importHint"]).toContain(".ombbackup");
  expect(pack?.["backup.omit.credentials"]).toContain("MCP");
  expect(pack?.["backup.omit.external"]).toContain("CLI");
  for (const key of ["backup.omit.dependencies", "backup.note.dependencies"] as const) {
    expect(pack?.[key]).toContain("node_modules");
    expect(pack?.[key]).toContain("Python");
  }
});
