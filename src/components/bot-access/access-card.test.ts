import { describe, expect, it } from "vitest";
import { en, localePacks, loadLocalePack } from "@/locales";
import { loadLocale } from "@/lib/i18n";
import { shippedLanguages } from "../../../shared/localization/languages";
import { accessRequestWords, cardAnswerFor } from "./access-card";

describe("bot chat requests", () => {
  it.each(shippedLanguages)("keeps the wire answers distinct in $tag", async ({ id, tag }) => {
    const card = {
      accessRequest: { botId: "ledger", botName: "Ledger", email: "ada@example.invalid", name: "Ada" },
      options: ["Allow", "Not now"],
    };
    try {
      expect(localePacks[await loadLocale(tag)]).toBe(id);
      const shown = accessRequestWords(card)!;
      expect(shown.question).toContain("Ledger");
      expect(shown.question).toContain("Ada");
      expect(new Set(shown.options).size).toBe(2);
      expect(shown.options.map(label => cardAnswerFor(card, label))).toEqual(card.options);
    } finally {
      await loadLocale("en");
    }
  });
});

const sharingKeys = [
  ...Object.keys(en).filter(key => key.startsWith("botAccess.") || key.startsWith("lookedAfter.")),
  "share.host", "newBot.audience.department", "teamSettings.everyone", "sidebar.invitePeople",
];

it.each(shippedLanguages)("ships the sharing and ownership labels in $tag without fallback", async ({ id }) => {
  const pack = await loadLocalePack(id);
  expect(pack).toBeDefined();
  expect(sharingKeys.filter(key => !Object.hasOwn(pack!, key))).toEqual([]);
});
