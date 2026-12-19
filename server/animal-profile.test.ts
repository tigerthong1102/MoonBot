import { afterEach, expect, it } from "vitest";
import { animalSpecies, starterAnimals } from "../shared/bot-body.ts";
import { BASE, api, drainSharedServer, uploadAvatar, useIndexServer } from "./testing/index-fixture.ts";

useIndexServer();
afterEach(drainSharedServer);

async function createWithLanguage(language: string, name: string) {
  const response = await fetch(BASE + "/api/bots", {
    method: "POST", headers: { "Content-Type": "application/json", "Accept-Language": language },
    body: JSON.stringify({ name, useDefaults: false }),
  });
  expect(response.ok).toBe(true);
  const { bot } = await response.json() as { bot: { id: string; mascotBody: string } };
  expect(bot?.id).toBeTruthy();
  return bot;
}

it("stores all localized starters in random order, then another species, and keeps uploaded pictures", async () => {
  const created: { id: string; mascotBody: string }[] = [];
  try {
    const prior = (await api("GET", "/api/bots?messages=0")).body.bots as {mascotBody?: string}[];
    const existing = prior.map(bot => animalSpecies(bot.mascotBody)).filter(Boolean);
    expect(existing.length).toBeLessThanOrEqual(1);
    const language = existing.includes("rabbit") ? "zh" : "vi";
    for (let i = existing.length; i < 13; ++i) {
      created.push(await createWithLanguage(language, "Animal " + i));
    }
    const species = [...existing, ...created.map(bot => animalSpecies(bot.mascotBody))];
    expect(new Set(species.slice(0, 12))).toEqual(new Set(starterAnimals(language)));
    expect(species[12]).toBeTruthy();
    expect(starterAnimals(language)).not.toContain(species[12]);
    const reread = (await api("GET", "/api/bots?messages=0")).body.bots;
    for (const { id, mascotBody } of created) {
      expect(reread.find((b: { id: string }) => b.id === id)?.mascotBody).toEqual(mascotBody);
    }

    const path = `/api/bots/${created[0]!.id}/profile`;
    const avatarUrl = await uploadAvatar();
    expect((await api("PATCH", path, { avatarUrl, avatarCrop: "circle" })).status).toBe(200);
    const animal = await api("PATCH", path, { mascotBody: "animal-rabbit-3", avatarCrop: "mascot" });
    expect(animal.body.bot).toMatchObject({ avatarUrl, avatarCrop: "mascot", mascotBody: "animal-rabbit-3" });
    const photo = await api("PATCH", path, { avatarCrop: "rounded" });
    expect(photo.body.bot).toMatchObject({ avatarUrl, avatarCrop: "rounded", mascotBody: "animal-rabbit-3" });
  } finally {
    for (const { id } of created) await api("DELETE", `/api/bots/${id}`);
  }
}, 60_000);

it("uses the requesting app language ahead of the server locale", async () => {
  const ids: string[] = [];
  try {
    const prior = (await api("GET", "/api/bots?messages=0")).body.bots as { mascotBody?: string }[];
    const hasRabbit = prior.some(bot => animalSpecies(bot.mascotBody) === "rabbit");
    for (const species of starterAnimals("vi").filter(key => key !== "cat")) {
      const result = await api("POST", "/api/bots", {
        name: species, useDefaults: false, settings: { mascotBody: "animal-" + species },
      });
      ids.push(result.body.bot.id);
    }
    const bot = await createWithLanguage(hasRabbit ? "en-US" : "zh-Hant-TW, en;q=0.7", "Luna");
    ids.push(bot.id);
    expect(animalSpecies(bot.mascotBody)).toBe(hasRabbit ? "cat" : "rabbit");
  } finally {
    for (const id of ids) await api("DELETE", `/api/bots/${id}`);
  }
}, 60_000);
