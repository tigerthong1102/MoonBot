// Modified for StartupBot.
import { describe, expect, it } from "vitest";

import { ANIMAL_SPECIES, starterAnimals, animalSpecies } from "../shared/bot-body.ts";
import { freshLook, STARTER_COLORS } from "./bot-look.ts";

describe("a new bot's first look", () => {
  it.each(["vi", "en-US", "ja", "zh", "zh-Hans", "zh-Hant", "zh-TW", "zh_CN"])("offers each localized starter to the first bot in %s", language => {
    expect(STARTER_COLORS).not.toContain("silver");
    expect(STARTER_COLORS).not.toContain("chrome");
    const first = new Set(Array.from({ length: 12 }, (_, i) =>
      animalSpecies(freshLook([], () => (i + 0.5) / 12, language).mascotBody)));
    expect(first).toEqual(new Set(["horse", "pig", "dragon", "goat", "mouse", "buffalo", "tiger", language.startsWith("zh") ? "rabbit" : "cat", "snake", "monkey", "rooster", "dog"]));
  });

  it.each(["vi", "zh-TW", "en"])("randomizes poses and offers every starter before other animals in %s", language => {
    const bots: ReturnType<typeof freshLook>[] = [];
    for (let i = 0; i < 100; i++) bots.push(freshLook(bots, () => ((i * 31 + 5) % 101) / 101, language));
    expect(new Set(bots.slice(0, 12).map(bot => animalSpecies(bot.mascotBody)))).toEqual(new Set(starterAnimals(language)));
    expect(new Set(bots.map(bot => animalSpecies(bot.mascotBody)))).toEqual(new Set(ANIMAL_SPECIES));
    const freed = bots.splice(2, 1)[0]!;
    expect(animalSpecies(freshLook(bots, Math.random, language).mascotBody)).toBe(animalSpecies(freed.mascotBody));
    const variants = [0, 0.4, 0.99].map(pose => { const rolls = [0, 0, pose]; return freshLook([], () => rolls.shift()!).mascotBody; });
    expect(variants).toEqual(["animal-mouse", "animal-mouse-2", "animal-mouse-3"]);
  });

  it("picks its colour at random, preferring one no bot here wears yet", () => {
    expect(freshLook([], () => 0).color).not.toBe(freshLook([], () => 0.999).color);
    const worn = [{ color: "red" as const }, { color: "blue" as const }];
    for (const roll of [0, 0.3, 0.6, 0.999]) expect(["red", "blue"]).not.toContain(freshLook(worn, () => roll).color);
  });
});
