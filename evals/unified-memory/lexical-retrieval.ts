import { twinLessonKey } from "../../server/ai-twin-lessons.ts";

type Candidate = { id: string; question: string; allowProvider: boolean };

function words(text: string): Set<string> {
  return new Set(text.normalize("NFC").toLocaleLowerCase("und").match(/[\p{L}\p{N}]+/gu) ?? []);
}

export function lexicalCandidates(query: string, candidates: readonly Candidate[], limit: number): string[] {
  if (!Number.isInteger(limit) || limit < 1) throw new Error("invalid candidate limit");
  const keys = candidates.map(candidate => twinLessonKey(candidate.question));
  if (new Set(keys).size !== keys.length) return [];
  const queryWords = words(query);
  if (!queryWords.size) return [];
  const allowed = candidates.filter(candidate => candidate.allowProvider).map(candidate => ({ candidate, terms: words(candidate.question) }));
  const frequency = new Map<string, number>();
  for (const entry of allowed) for (const term of entry.terms) frequency.set(term, (frequency.get(term) ?? 0) + 1);
  return allowed.map(({ candidate, terms }, index) => ({ id: candidate.id, index,
    score: [...queryWords].reduce((sum, term) => sum + (terms.has(term) ? Math.log(1 + (allowed.length + 1) / (1 + frequency.get(term)!)) : 0), 0),
  })).filter(entry => entry.score > 0).sort((a, b) => b.score - a.score || a.index - b.index).slice(0, limit).map(entry => entry.id);
}
