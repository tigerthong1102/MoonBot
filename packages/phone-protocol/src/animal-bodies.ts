/** StartupBot original full-body animal artwork. IDs are persisted, positions are not. */
export const FEATURED_ANIMALS = ["mouse", "buffalo", "tiger", "cat", "dragon", "snake", "horse", "goat", "monkey", "rooster", "dog", "pig", "rabbit"] as const;
export const MORE_ANIMALS = [
  "dinosaur", "panda", "elephant", "lion", "fox", "bear", "dolphin", "giraffe", "penguin", "koala",
  "duck", "deer", "zebra", "rhino", "hippo", "kangaroo", "camel", "leopard", "wolf", "squirrel",
  "raccoon", "hedgehog", "otter", "alpaca", "sheep", "cow", "donkey", "whale", "shark", "octopus",
  "turtle", "seal", "walrus", "orca", "ray", "seahorse", "clownfish", "puffer", "goldfish", "crab",
  "lobster", "jellyfish", "starfish", "owl", "parrot", "eagle", "peacock", "flamingo", "swan", "toucan",
  "pigeon", "ostrich", "hummingbird", "sparrow", "pelican", "puffin", "kingfisher", "woodpecker", "chick", "frog",
  "chameleon", "crocodile", "axolotl", "bee", "butterfly", "ladybug", "dragonfly", "snail", "ant", "grasshopper",
  "caterpillar", "bat", "spider", "beetle", "firefly", "capybara", "sloth", "redpanda", "hamster", "polar",
  "beaver", "meerkat", "skunk", "gorilla", "armadillo", "platypus", "unicorn",
] as const;
export const ANIMAL_SPECIES = [...FEATURED_ANIMALS, ...MORE_ANIMALS] as const;
export type Animal = (typeof ANIMAL_SPECIES)[number];
const extras = new Set<Animal>(["dinosaur", "panda", "fox"]);
const bonus = new Set<Animal>(["elephant", "dolphin", "lion"]);
const featured = new Set<Animal>(FEATURED_ANIMALS);

/** Only the active UI language changes the starter selection. Both animals stay in the gallery. */
export function starterAnimals(language?: string) {
  const excluded = /^zh(?:[-_]|$)/i.test(language?.trim() ?? "") ? "cat" : "rabbit";
  return FEATURED_ANIMALS.filter(id => id !== excluded);
}

export function animalLooks(species: Animal) {
  const id = `animal-${species}` as const;
  return [
    id,
    ...(featured.has(species) || extras.has(species) ? [`${id}-2` as const] : []),
    ...(featured.has(species) || bonus.has(species) ? [`${id}-3` as const] : []),
  ];
}
export const ANIMAL_BODY_IDS = ANIMAL_SPECIES.flatMap(animalLooks);
export type AnimalBodyId = (typeof ANIMAL_BODY_IDS)[number];
const index = new Map<string, Animal>(ANIMAL_SPECIES.flatMap(species =>
  animalLooks(species).map(id => [id, species] as const)));
export const animalSpecies = (id: unknown): Animal | undefined => typeof id === "string" ? index.get(id) : undefined;
export const isAnimalBody = (id: unknown): id is AnimalBodyId => animalSpecies(id) !== undefined;
