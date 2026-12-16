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
  if (language === "in" && Object.hasOwn(packs, "id")) return "id";
  if (language === "pt" && Object.hasOwn(packs, "pt-br")) return "pt-br";
  return "en";
}

export function catalogTranslator(pack, english) {
  return function t(key, values = {}) {
    const template = Object.hasOwn(pack, key) ? pack[key] : Object.hasOwn(english, key) ? english[key] : undefined;
    return template?.replace(/\{(\w+)\}/g, (placeholder, name) => values[name] ?? placeholder);
  };
}

export function catalogDirection(locale) {
  return /^(ar|fa|he|iw|ps|ur)(?:[-_]|$)/i.test(locale) ? "rtl" : "ltr";
}

export function localizeCodeField(input) {
  input.dir = "ltr";
  function normalize() {
    const value = input.value;
    const digits = value.replace(/\p{Decimal_Number}/gu, char => {
      if (char <= "9") return char;
      const point = char.codePointAt(0);
      let first = point;
      while (/\p{Decimal_Number}/u.test(String.fromCodePoint(first - 1))) first--;
      return String((point - first) % 10);
    });
    if (digits !== value) {
      const caret = value.slice(0, input.selectionStart).replace(/\p{Decimal_Number}/gu, "0").length;
      input.value = digits;
      input.setSelectionRange(caret, caret);
    }
  }
  input.addEventListener("input", event => { if (!event.isComposing) normalize(); });
  input.addEventListener("compositionend", normalize);
}
