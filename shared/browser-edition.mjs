import languages from "./localization/registry.json" with { type: "json" };

const aliases = new Map();
for (const { id, tag, aliases: tags } of languages) {
  for (const name of [id, tag, ...tags]) aliases.set(name.toLowerCase(), id);
}

// Keep region and script subtags only when they identify a shipped edition.
// For example zh-Hant-HK, tl-PH and pt-PT map to zh-tw, fil and pt-br.
export function edition(tag) {
  const parts = tag.split("@", 1)[0].toLowerCase().replaceAll("_", "-").split("-", 8);
  while (parts.length) {
    const id = aliases.get(parts.join("-"));
    if (id) return id;
    parts.pop();
  }
  return "en";
}
