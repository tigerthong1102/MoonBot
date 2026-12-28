// Modified for StartupBot.
import type { BotRecord } from "./store.ts";
import { botOwner } from "../shared/bot-owner.ts";
import type { MascotMaterial } from "../shared/bot-avatar.ts";
import { animalLooks, animalSpecies, isAnimalBody, ANIMAL_SPECIES, starterAnimals, type Animal, type AnimalBodyId } from "../shared/bot-body.ts";
import { MAUS_COLOR_NAMES, type MausColor } from "../shared/wire.ts";

export const STARTER_COLORS: readonly MausColor[] = MAUS_COLOR_NAMES.filter((color) => color !== "silver" && color !== "chrome");
const ROTATION: readonly MausColor[] = ["green", "blue", "red", "orange", "purple", "cyan", "pink", "yellow", "teal", "coral"];

/** The colour of the bot made `index`-th when nothing else picks one. */
export const rotationColor = (index: number): MausColor => ROTATION[index % ROTATION.length]!;

/** A new team member starts their own collection, including their private helper. */
export function personalLook(bots: readonly Pick<BotRecord, "defaultBot" | "reportsTo" | "createdBy" | "color" | "mascotBody">[],
                             owner?: string | null, language?: string, reserved?: unknown) {
  const person = owner?.trim().toLowerCase();
  return freshLook(person ? bots.filter(bot => botOwner(bot) === person) : bots, Math.random, language, reserved);
}

/** Pick once, immediately before insertion. Never derive an existing bot's identity from its list position. */
export function freshLook(
  bots: ReadonlyArray<{ color: MausColor; mascotBody?: string | null }>,
  random: () => number = Math.random,
  language?: string,
  reserved?: unknown,
): { color: MausColor; mascotBody: AnimalBodyId } {
  const unworn = STARTER_COLORS.filter((color) => !bots.some((bot) => bot.color === color));
  const pool = unworn.length ? unworn : STARTER_COLORS;
  const pick = <T>(items: readonly T[]): T => items[Math.min(items.length - 1, Math.floor(random() * items.length))]!;
  const counts = new Map<Animal, number>();
  const worn = new Map<string, number>();
  for (const { mascotBody } of bots) {
    const key = animalSpecies(mascotBody);
    if (!key || !mascotBody) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    worn.set(mascotBody, (worn.get(mascotBody) ?? 0) + 1);
  }
  if (isAnimalBody(reserved)) {
    const visible = animalSpecies(reserved);
    if (visible && !counts.has(visible)) {
      counts.set(visible, 1);
      worn.set(reserved, 1);
    }
  }
  const minimum = Math.min(...ANIMAL_SPECIES.map(id => counts.get(id) ?? 0));
  const starters = starterAnimals(language);
  const first = minimum === 0 ? starters.filter(id => !counts.has(id)) : [];
  const available: readonly Animal[] = first.length ? first : ANIMAL_SPECIES.filter(id => (counts.get(id) ?? 0) === minimum);
  const looks = animalLooks(pick(available));
  const least = Math.min(...looks.map(id => worn.get(id) ?? 0));
  return { color: pick(pool), mascotBody: pick(looks.filter(id => (worn.get(id) ?? 0) === least)) };
}

/** The finish a new bot wears when neither its template nor its request names one. */
export const NEW_BOT_FINISH: MascotMaterial = "matte";

export function creationMascot(
  bots: readonly BotRecord[], profile: Partial<Pick<BotRecord, "mascotBody" | "mascotBodyColor" | "mascotFaceColor" | "createdBy" | "reportsTo">>,
  existingId: string | undefined, language: string | (() => string),
) {
  if (profile.mascotBody) return { mascotBody: profile.mascotBody };
  if (existingId || profile.mascotBodyColor || profile.mascotFaceColor) return {};
  const tag = typeof language === "string" ? language : language();
  return { mascotBody: personalLook(bots, botOwner(profile), tag).mascotBody };
}
