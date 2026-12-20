// Modified for StartupBot.
import type { BotRecord } from "./store.ts";
import type { MascotMaterial } from "../shared/bot-avatar.ts";
import { animalLooks, animalSpecies, ANIMAL_SPECIES, starterAnimals, type Animal, type AnimalBodyId } from "../shared/bot-body.ts";
import { MAUS_COLOR_NAMES, type MausColor } from "../shared/wire.ts";

export const STARTER_COLORS: readonly MausColor[] = MAUS_COLOR_NAMES.filter((color) => color !== "silver" && color !== "chrome");
const ROTATION: readonly MausColor[] = ["green", "blue", "red", "orange", "purple", "cyan", "pink", "yellow", "teal", "coral"];

/** The colour of the bot made `index`-th when nothing else picks one. */
export const rotationColor = (index: number): MausColor => ROTATION[index % ROTATION.length]!;

/** A new team member starts their own collection, including their private helper. */
export function personalLook(bots: readonly BotRecord[], owner?: string, language?: string) {
  const person = owner?.toLowerCase();
  return freshLook(person ? bots.filter(bot =>
    (bot.defaultBot?.person ?? bot.createdBy)?.toLowerCase() === person) : bots, Math.random, language);
}

/** Pick once, immediately before insertion. Never derive an existing bot's identity from its list position. */
export function freshLook(
  bots: ReadonlyArray<{ color: MausColor; mascotBody?: string | null }>,
  random: () => number = Math.random,
  language?: string,
): { color: MausColor; mascotBody: AnimalBodyId } {
  const unworn = STARTER_COLORS.filter((color) => !bots.some((bot) => bot.color === color));
  const pool = unworn.length ? unworn : STARTER_COLORS;
  const pick = <T>(items: readonly T[]): T => items[Math.min(items.length - 1, Math.floor(random() * items.length))]!;
  const used = new Set(bots.map(bot => animalSpecies(bot.mascotBody)));
  const starters = starterAnimals(language);
  const first = starters.filter(id => !used.has(id));
  const available: readonly Animal[] = first.length ? first : ANIMAL_SPECIES.filter(id => !used.has(id));
  const species = pick(available.length ? available : starters);
  return { color: pick(pool), mascotBody: pick(animalLooks(species)) };
}

/** The finish a new bot wears when neither its template nor its request names one. */
export const NEW_BOT_FINISH: MascotMaterial = "matte";
