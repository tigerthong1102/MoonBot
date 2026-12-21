// Modified for StartupBot.
const NAMES = [
  "Jack", "Sophie", "Luke", "Grace", "Tom", "Ruby", "Noah", "Ella",
  "Ben", "Rose", "Eric", "Alice", "Liam", "Kate", "Finn", "Lucy",
  "Paul", "Maya", "Alex", "Anna", "James", "Julia", "David", "Ava",
  "Ian", "Sara", "Sean", "Bella", "John", "Jane", "Eli", "Clara",
  "Theo", "Laura", "Jake", "Jade", "Andy", "Nora", "Mike", "Isabel",
  "Ryan", "Helen", "Carl", "Marie", "Luis", "Molly", "Matt", "Jenny",
  "Mark", "Eva", "Adam", "Mary", "Nick", "Rita", "Tim", "Lisa",
  "Kevin", "Gina", "Felix", "Kelly", "Henry", "Emily", "Julian", "Diana",
];

export function pickBotName(taken: Iterable<string>): string {
  const used = new Set([...taken].map((n) => n.trim().toLowerCase()));
  const free = NAMES.filter((n) => !used.has(n.toLowerCase()));
  if (free.length > 0) return free[Math.floor(Math.random() * free.length)];
  const base = NAMES[Math.floor(Math.random() * NAMES.length)];
  for (let i = 2; ; i++) {
    if (!used.has(`${base.toLowerCase()} ${i}`)) return `${base} ${i}`;
  }
}

const PICKED = new Set(NAMES.map((name) => name.toLowerCase()));

/** A name pickBotName could have given ("Jack", "Jack 2"): New bot sends one from /api/bot-defaults' suggestedName. */
export function isPickedBotName(name: string): boolean {
  return PICKED.has(name.trim().toLowerCase().replace(/ \d+$/, ""));
}
