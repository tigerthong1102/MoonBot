/** Resolve a browser or native locale against the registered app packs. */
export function catalogLanguage(tag, packs) {
  const parts = String(tag || "").slice(0, 128).trim().toLowerCase().replaceAll("_", "-").split("-");
  for (let count = parts.length; count > 1; count--) {
    const candidate = parts.slice(0, count).join("-");
    if (Object.hasOwn(packs, candidate)) return candidate;
  }
  const [language, script] = parts;
  if (language === "zh" && ["hant", "hk", "tw", "mo"].includes(script) && Object.hasOwn(packs, "zh-tw")) return "zh-tw";
  if (Object.hasOwn(packs, language)) return language;
  if (language === "pt" && Object.hasOwn(packs, "pt-br")) return "pt-br";
  return "en";
}

export function catalogTranslator(pack, english) {
  return function t(key, values = {}) {
    const template = Object.hasOwn(pack, key) ? pack[key] : Object.hasOwn(english, key) ? english[key] : undefined;
    return template?.replace(/\{(\w+)\}/g, (placeholder, name) => values[name] ?? placeholder);
  };
}
