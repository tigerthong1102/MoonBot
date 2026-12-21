// Modified for StartupBot.
import { DEFAULT_BOT_NAME, MEMBER_BOT_NAME } from "../../shared/default-bot";
import { READY_BOTS } from "./ready-bots";
import female from "../data/given-names/female.json";
import male from "../data/given-names/male.json";

export type GivenNameList = "female" | "male";
const normalize = (name: string) => name.trim().toLowerCase();
const reserved = new Set([
  DEFAULT_BOT_NAME, MEMBER_BOT_NAME, ...READY_BOTS.map(bot => bot.name),
  "Basil", "Cosmo", "Dev", "Hazel", "Moss", "Otto", "Quill", "Skye", "Sunny",
  "Fern", "Ivy", "Olive", "Pearl", "Poppy", "Taffy", "Ursa", "Vera", "Willow", "Wren",
].map(normalize));
const uniqueNames = (names: string[]) => [...new Map(names.filter(name => !reserved.has(normalize(name))).map(name => [normalize(name), name.trim()])).values()];
const pools = { female: uniqueNames(female), male: uniqueNames(male) };

export function randomBotName(list: GivenNameList, current: string, existingNames: string[]): string {
  const used = new Set(existingNames.map(normalize));
  used.add(normalize(current));
  let choices = pools[list].filter(name => !used.has(normalize(name)));
  if (!choices.length) choices = pools[list].filter(name => normalize(name) !== normalize(current));
  return choices[Math.floor(Math.random() * choices.length)];
}
