import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

import registry from "../../shared/localization/registry.json";

const messages = new URL("../../localization/messages/", import.meta.url);
const preview = registry.filter(row => !row.shipping).map(row => row.id).sort();
const skillLabels = [
  "personalInbox.markdownSkill",
  "personalInbox.noSaved",
  "personalInbox.retention",
  "personalInbox.saveSkill",
  "personalInbox.saved",
  "personalInbox.savedItem",
  "personalInbox.savedSkills",
  "personalInbox.shareAsSkill",
  "personalInbox.shareWork",
  "personalInbox.skill",
  "personalInbox.skillEncoding",
  "personalInbox.skillLength",
  "personalInbox.skillSuffix",
  "personalInbox.textSkill",
  "settings.section.skills",
  "skills.library.noMatches",
  "skills.library.title",
];

it("keeps Messages preview catalogs confined to the 50 unshipped languages", () => {
  const files = readdirSync(messages).filter(file => file.endsWith(".json")).sort();
  expect(preview).toHaveLength(50);
  expect(files).toEqual(preview.map(locale => locale + ".json").sort());
});

it.each(preview)("keeps the product name Skill in preview Messages labels (%s)", locale => {
  const pack = JSON.parse(readFileSync(new URL(locale + ".json", messages), "utf8")) as { desktop: Record<string, string> };
  for (const key of skillLabels) {
    expect(Object.hasOwn(pack.desktop, key), locale + " " + key).toBe(true);
    expect(pack.desktop[key], locale + " " + key).toContain("Skill");
  }
});
