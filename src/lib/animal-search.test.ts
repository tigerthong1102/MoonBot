import { expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { ANIMAL_BODY_IDS, ANIMAL_PNG_IDS, animalArt, ANIMAL_SPECIES, animalLooks, animalSpecies, isAnimalBody, FEATURED_ANIMALS } from "../../shared/bot-body";
import dictionary from "../../shared/animal-library/words.json" with { type: "json" };
import registry from "../../shared/localization/registry.json" with { type: "json" };
import { animalLabel, searchAnimals, animalLanguage } from "./animal-search";

it("offers three independently illustrated poses of each featured animal, including both cat and rabbit", () => {
  expect(FEATURED_ANIMALS).toHaveLength(13);
  for (const species of FEATURED_ANIMALS) expect(animalLooks(species)).toHaveLength(3);
  for (const species of FEATURED_ANIMALS) {
    expect(searchAnimals(animalLabel(animalLooks(species)[0]!, "vi"))).toEqual(animalLooks(species));
    expect(searchAnimals(species)).toEqual(animalLooks(species));
  }
  expect(searchAnimals("  RAN ")).toEqual(animalLooks("snake"));
  expect(searchAnimals("rồng")).toEqual(animalLooks("dragon"));
  expect(searchAnimals("猫")).toEqual(animalLooks("cat"));
  expect(searchAnimals("兔子")).toEqual(animalLooks("rabbit"));
  expect(searchAnimals("龍")).toEqual(animalLooks("dragon"));
  expect(searchAnimals("tho")).toEqual(animalLooks("rabbit"));
  expect(searchAnimals("lon")).toEqual(animalLooks("pig"));
  expect(searchAnimals("dinosaur")).toEqual(animalLooks("dinosaur"));
  expect(searchAnimals("khung long")).toEqual(animalLooks("dinosaur"));
  expect(searchAnimals("snake")).toEqual(animalLooks("snake"));
  expect(searchAnimals("zzz")).toEqual([]);
  expect(searchAnimals("")).toHaveLength(300);
  expect(animalSpecies("animal-pig-3")).toBe("pig");
  expect(isAnimalBody("animal-../pig")).toBe(false);
  expect(isAnimalBody("animal-horse-4")).toBe(false);
});

it("ships exactly the same 100 species, localized labels and PNGs to web and mobile", () => {
  const path = new URL("../../public/animals/", import.meta.url);
  const { animals } = JSON.parse(readFileSync(new URL("catalog.json", path), "utf8"));
  expect(ANIMAL_SPECIES).toHaveLength(100);
  expect(animals).toHaveLength(132);
  expect(animals.map((row: {id: string}) => row.id)).toEqual(ANIMAL_PNG_IDS);
  expect(readdirSync(path).sort()).toEqual(["catalog.json", "UNICODE-LICENSE.txt", ...ANIMAL_PNG_IDS.map(id => id + ".png")].sort());
  for (const { id, key, vi, en, zh, tw } of animals) {
    expect(animalSpecies(id)).toBe(key);
    expect(animalLabel(id, "vi")).toContain(vi);
    expect(animalLabel(id, "en")).toContain(en);
    expect(animalLabel(id, "zh")).toContain(zh);
    expect(animalLabel(id, "zh-tw")).toContain(tw);
    const png = readFileSync(new URL(id + ".png", path));
    expect(png.readUInt32BE(16)).toBe(240);
    expect(png.readUInt32BE(20)).toBe(240);
  }
});

it("finds every species in all registered languages, even before the full app pack ships", () => {
  expect(Object.keys(dictionary.names).sort()).toEqual(registry.map(row => row.id).sort());
  expect(ANIMAL_BODY_IDS).toHaveLength(300);
  for (const { id, tag, aliases } of registry) {
    for (const alias of [id, tag, ...aliases]) expect(animalLanguage(alias)).toBe(id);
    const language = id as keyof typeof dictionary.names;
    expect(Object.values(dictionary.ui[language]).filter(Boolean)).toHaveLength(6);
    for (const [key, aliases] of Object.entries(dictionary.aliases[language])) {
      for (const alias of aliases as string[]) {
        expect(searchAnimals(alias, id), id + " / " + alias).toEqual(animalLooks(key as keyof typeof dictionary.names.en));
      }
    }
    for (const key of ANIMAL_SPECIES) {
      const name = dictionary.names[language][key];
      expect(name.trim()).not.toBe("");
      expect(searchAnimals(name, id), id + " / " + name).toEqual(animalLooks(key));
      expect(searchAnimals(" " + name.normalize("NFD") + " ", tag)).toEqual(animalLooks(key));
      expect(animalLabel(animalLooks(key)[0], id)).toBe(name);
    }
  }
  expect(searchAnimals("TỴ", "vi")).toEqual(animalLooks("snake"));
  expect(searchAnimals("Tý", "vi")).toEqual(animalLooks("mouse"));
  expect(searchAnimals("YILAN", "tr")).toEqual(animalLooks("snake"));
  expect(searchAnimals("Schlange", "de")).toEqual(animalLooks("snake"));
  expect(searchAnimals("うま", "ja")).toEqual(animalLooks("horse"));
  expect(searchAnimals("حصان", "ar")).toEqual(animalLooks("horse"));
  for (const key of ANIMAL_SPECIES) {
    const variants = animalLooks(key).map(id => animalArt(id));
    expect(new Set(variants.map(v => v.src + v.hue)).size).toBe(3);
  }
});
