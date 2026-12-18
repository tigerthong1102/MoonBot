import { expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { ANIMAL_BODY_IDS, ANIMAL_SPECIES, animalLooks, animalSpecies, isAnimalBody, FEATURED_ANIMALS } from "../../shared/bot-body";
import { animalLabel, searchAnimals } from "./animal-search";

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
  expect(searchAnimals("")).toHaveLength(132);
  expect(animalSpecies("animal-pig-3")).toBe("pig");
  expect(isAnimalBody("animal-../pig")).toBe(false);
  expect(isAnimalBody("animal-horse-4")).toBe(false);
});

it("ships exactly the same 100 species, localized labels and PNGs to web and mobile", () => {
  const path = new URL("../../public/animals/", import.meta.url);
  const { animals } = JSON.parse(readFileSync(new URL("catalog.json", path), "utf8"));
  expect(ANIMAL_SPECIES).toHaveLength(100);
  expect(animals).toHaveLength(132);
  expect(animals.map((row: {id: string}) => row.id)).toEqual(ANIMAL_BODY_IDS);
  expect(readdirSync(path).sort()).toEqual(["catalog.json", ...ANIMAL_BODY_IDS.map(id => id + ".png")].sort());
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
