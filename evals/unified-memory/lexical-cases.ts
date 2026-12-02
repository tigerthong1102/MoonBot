import { twinLessonKey } from "../../server/ai-twin-lessons.ts";
import type { MultiCase } from "./multi-recall.ts";
import { lexicalCandidates } from "./lexical-retrieval.ts";

export function padCases(cases: readonly MultiCase[]): MultiCase[] {
  const privateKeys = new Set(cases.flatMap(item => item.candidates.filter(candidate => !candidate.allowProvider).map(candidate => twinLessonKey(candidate.question))));
  const pool = cases.flatMap(item => item.candidates.filter(candidate => candidate.allowProvider && !privateKeys.has(twinLessonKey(candidate.question))).map(candidate => candidate.question));
  return cases.map(item => {
    const candidates = [...item.candidates];
    const existing = new Set([twinLessonKey(item.query), ...candidates.map(candidate => twinLessonKey(candidate.question))]);
    for (const question of pool) {
      const key = twinLessonKey(question);
      if (existing.has(key)) continue;
      existing.add(key);
      candidates.push({ id: `distractor-${candidates.length}`, question, answer: "Synthetic distractor.", allowProvider: true });
      if (candidates.length >= 40) break;
    }
    return { ...item, candidates };
  });
}

export function shortlistCases(cases: readonly MultiCase[], limit: number): MultiCase[] {
  return cases.map(item => {
    const keys = item.candidates.map(candidate => twinLessonKey(candidate.question));
    if (new Set(keys).size !== keys.length) return item;
    const ids = new Set(lexicalCandidates(item.query, item.candidates, limit));
    return { ...item, candidates: item.candidates.filter(candidate => ids.has(candidate.id)) };
  });
}
