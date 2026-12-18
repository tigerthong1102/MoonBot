import { ANIMAL_BODY_IDS, animalSpecies, type AnimalBodyId } from "../../shared/bot-body";
import { activeLocale } from "./i18n";
import { animalNames } from "./animal-labels";

const normalize = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").trim();
const tokens = ANIMAL_BODY_IDS.map(id => {
  const species = animalSpecies(id)!;
  const words = normalize([...animalNames[species], species].join(" "));
  return { id, words, names: [...animalNames[species].slice(0, 4), species].map(normalize) };
});
export function animalLabel(id: AnimalBodyId, locale = activeLocale()) {
  const species = animalSpecies(id);
  if (!species) return "";
  const name = animalNames[species][locale.startsWith("vi") ? 0 : /^zh-(?:tw|hant|hk)/i.test(locale) ? 3 : locale.startsWith("zh") ? 2 : 1];
  const pose = id.match(/-(\d)$/)?.[1];
  return pose ? name + " · " + pose : name;
}
export function searchAnimals(query: string) {
  const words = normalize(query);
  if (!words) return ANIMAL_BODY_IDS;
  const names = tokens.filter(t => t.names.includes(words));
  if (names.length) return names.map(t => t.id);
  const exact = tokens.filter(t => (" " + t.words + " ").includes(" " + words + " "));
  const hits = exact.length ? exact : tokens.filter(t => t.words.includes(words));
  return hits.map(t => t.id);
}
