import registry from "./registry.json" with { type: "json" };

export const shippedLanguages = registry.filter(row => row.shipping);
export const languageAliases: Readonly<Record<string, string>> = Object.fromEntries(
  shippedLanguages.flatMap(({ id, aliases }) => aliases.map(alias => [alias, id])),
);

export function languageCandidates(input: string | undefined): string[] {
  let tag = input?.trim().replaceAll("_", "-").toLowerCase() ?? "";
  if (!/^[a-z]{2,3}(?:-[a-z0-9]{1,8})*$/.test(tag)) return [];
  const parts = tag.split("-");
  const language = parts[0]!;
  const explicit = parts[1]?.length === 4 ? parts[1] : undefined;
  const targets = registry.filter(row => row.id === language || row.tag.split("-")[0] === language);
  if (explicit && targets.length && !targets.some(row => row.script.toLowerCase() === explicit)) return [];
  if (!explicit && /^(?:pa-pk|az-ir|uz-af|mn-cn|kk-cn)(?:-|$)/.test(tag)) return [];
  const result = [];
  while (tag) {
    result.push(tag);
    const separator = tag.lastIndexOf("-");
    if (separator === -1) break;
    tag = tag.slice(0, separator);
  }
  return result;
}

export function directionOf(tag: string): "rtl" | "ltr" {
  const base = tag.toLowerCase().split(/[-_]/)[0];
  return registry.some(row => (row.id === base || row.aliases.includes(base)) && row.dir === "rtl") ? "rtl" : "ltr";
}
