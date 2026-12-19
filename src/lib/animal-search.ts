import { ANIMAL_BODY_IDS, ANIMAL_SPECIES, animalLooks, animalSpecies, type Animal, type AnimalBodyId } from "../../shared/bot-body";
import registry from "../../shared/localization/registry.json" with { type: "json" };
import words from "../../shared/animal-library/words.json" with { type: "json" };
import { activeLocale } from "./i18n";

type Language = keyof typeof words.names;
const normalize = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFC")
  .replace(/đ/g, "d").replace(/ı/g, "i").replace(/[‘’]/g, "'").trim();
const codes = new Map(registry.flatMap(row =>
  [row.id, row.tag, ...row.aliases].map(tag => [tag.toLowerCase(), row.id as Language] as const)));
export function animalLanguage(locale: string): Language {
  let tag = locale.trim().toLowerCase().replaceAll("_", "-");
  while (tag) {
    const language = codes.get(tag);
    if (language) return language;
    tag = tag.slice(0, Math.max(0, tag.lastIndexOf("-")));
  }
  return "en";
}
export const animalCopy = (locale = activeLocale()) => words.ui[animalLanguage(locale)];
export function animalLabel(id: AnimalBodyId, locale = activeLocale()) {
  const species = animalSpecies(id);
  if (!species) return "";
  const name = words.names[animalLanguage(locale)][species];
  const pose = id.match(/-(\d)$/)?.[1];
  return pose ? name + " · " + pose : name;
}

// Keep phrases intact. A word inside an alias such as "sea horse" must not capture "horse".
type Index = Map<string, Set<Animal>>;
function add(index: Index, name: string, key: Animal) {
  const keys = index.get(name) ?? new Set<Animal>();
  index.set(name, keys.add(key));
}
const all: Index = new Map();
const languages = new Map<string, { literal: Index; folded: Index }>();
for (const [language, names] of Object.entries(words.names)) {
  const literal: Index = new Map();
  const folded: Index = new Map();
  const aliases: Partial<Record<Animal, string[]>> = words.aliases[language as Language];
  for (const key of ANIMAL_SPECIES) {
    for (const value of [names[key], ...aliases[key] ?? []]) {
      add(literal, value.toLowerCase().normalize("NFC"), key);
      add(folded, normalize(value), key);
      add(all, normalize(value), key);
    }
  }
  languages.set(language, { literal, folded });
}

function partial(index: Index, term: string) {
  const hits = new Set<Animal>();
  for (const [name, keys] of index) if (name.includes(term)) for (const key of keys) hits.add(key);
  return hits;
}

export function searchAnimals(query: string, locale = activeLocale()): readonly AnimalBodyId[] {
  const term = normalize(query);
  if (!term) return ANIMAL_BODY_IDS;
  const { literal, folded } = languages.get(animalLanguage(locale))!;
  let hits = literal.get(query.trim().toLowerCase().normalize("NFC")) ?? folded.get(term) ?? all.get(term) ?? partial(folded, term);
  if (!hits.size) hits = partial(all, term);
  return ANIMAL_SPECIES.filter(key => hits.has(key)).flatMap(animalLooks);
}
