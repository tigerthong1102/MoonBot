import guides from "../../shared/discovery/prompts.json";
import excluded from "../../shared/discovery/exclude.json";

const words = (text: string) => " " + text.replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim() + " ";
const groups = guides.map((g) => ({
  id: g.id,
  terms: g.terms.map((term) => ({ term: words(term), wide: /[\p{Script=Han}\p{Script=Katakana}]/u.test(term) })),
}));
export function questionCode(message: string) {
  if (!message || message.length > 480 || /[\n\r`]|\d{6}/.test(message)) return;
  const clean = message.normalize("NFC").toLowerCase();
  if (excluded.some((word) => clean.includes(word))) return;
  const text = words(clean);
  let best = 0,
    found: string | undefined;
  for (const g of groups)
    for (const { term, wide } of g.terms) {
      if (term.length > best && text.includes(wide ? term.trim() : term)) {
        best = term.length;
        found = g.id;
      }
    }
  return found;
}
