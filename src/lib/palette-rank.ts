export function rankByName<T extends { name: string }>(items: readonly T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...items];
  const prefix: T[] = [];
  const substring: T[] = [];
  for (const item of items) {
    const name = item.name.toLowerCase();
    if (name.startsWith(q)) prefix.push(item);
    else if (name.includes(q)) substring.push(item);
  }
  return [...prefix, ...substring];
}

const foldName = (name: string) => name.trim().replace(/^@/, "").toLowerCase().normalize("NFD")
  .replace(/(\p{Script=Latin})\p{M}+/gu, "$1").replaceAll("đ","d").normalize();

export function identityMatches<T extends { name: string }>(items: readonly T[], query: string): T[] {
  if (!query.trimStart().startsWith("@")) return [];
  const term = foldName(query);
  if (!term) return [...items];
  return items.map(item => {
    const name = foldName(item.name);
    const score = name === term ? 0 : name.startsWith(term) ? 1 : name.includes(" " + term) ? 2 : name.includes(term) ? 3 : 4;
    return { item, score };
  }).filter(row => row.score < 4).sort((a,b)=>a.score-b.score).map(row=>row.item);
}
