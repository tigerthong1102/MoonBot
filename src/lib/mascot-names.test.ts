// Modified for StartupBot.
import { afterEach, describe, expect, it, vi } from "vitest";

import { ANIMAL_SPECIES, BOT_BODY_IDS, isAnimalBody } from "../../shared/bot-body";
import words from "../../shared/animal-library/words.json" with { type: "json" };
import * as i18n from "./i18n";
import { en, locales } from "@/locales";
import { MAUS_COLOR_NAMES, PICKABLE_STATES } from "./mascot";
import { bodyName, colorName, expressionName, silhouetteName } from "./mascot-names";

afterEach(() => {
  i18n.setLocale("en");
});

describe("mascot names", () => {
  const keys = [
    ...BOT_BODY_IDS.filter((id) => !isAnimalBody(id)).map((id) => `mascot.body.${id}`),
    ...MAUS_COLOR_NAMES.map((color) => `mascot.color.${color}`),
    ...PICKABLE_STATES.map((state) => `mascot.expression.${state}`),
  ];

  it("has an English and a Brazilian Portuguese name for every classic body, colour and face", () => {
    for (const key of keys) {
      expect(Object.hasOwn(en, key), key).toBe(true);
      expect(Object.hasOwn(locales["pt-br"]!, key), key).toBe(true);
    }
  });

  it("reads the localized picker name for every animal variant in every gallery language", () => {
    const locale = vi.spyOn(i18n, "activeLocale");
    try {
      for (const [language, names] of Object.entries(words.names)) {
        locale.mockReturnValue(language);
        const expected = ANIMAL_SPECIES.flatMap((key) => {
          const name = names[key];
          return [name, name + " · 2", name + " · 3"];
        });
        expect(BOT_BODY_IDS.filter(isAnimalBody).map(bodyName), language).toEqual(expected);
      }
    } finally {
      locale.mockRestore();
    }
  });

  it("reads the names in the app language", () => {
    expect([bodyName("pumpkin"), colorName("red"), expressionName("happy"), silhouetteName("Ghost")]).toEqual(["Pumpkin", "red", "happy", "Ghost"]);
    expect(bodyName("animal-mouse")).toBe(words.names.en.mouse);
    i18n.setLocale("pt-br");
    expect(bodyName("animal-mouse")).toBe(words.names["pt-br"].mouse);
    expect([bodyName("pumpkin"), colorName("red"), expressionName("happy"), silhouetteName("Ghost")]).toEqual(["Abóbora", "vermelha", "feliz", "Fantasma"]);
  });

  it("falls back to the id or name it was given when the catalog has none", () => {
    expect(expressionName("unknown-face")).toBe("unknown-face");
    expect(silhouetteName("Not a body")).toBe("Not a body");
  });
});
