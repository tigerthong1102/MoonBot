import { createHash } from "node:crypto";
import type { TwinReceiptFingerprint } from "../desktop-twin-provenance.ts";
import { MAX_TWIN_EVIDENCE_ROWS, twinLearningView, type TwinLearningRow } from "../ai-twin-learning.ts";
import { twinLessonKey } from "../ai-twin-lessons.ts";
import type { ReviewedTwinSource } from "../ai-twin-lesson-sources.ts";

const questionHash = (key: string) => createHash("sha256").update(key).digest("hex");
export function summarizeTwinConflicts(thread: string, rows: TwinLearningRow[]) {
  const keys = new Map(rows.map(row => [thread + ":" + row.message, new Set<string>()]));
  const reviewed = { keys, conflicts: new Set<string>(), answers: new Map<string, string | null>(), safeQuestions: new Set<string>(), supplementalCount: 0 };
  const view = twinLearningView([], [], rows, undefined, reviewed);
  const questions = new Map<string, string[]>();
  for (const [id, values] of keys) if (values.size) questions.set(id.slice(thread.length + 1), [...values].map(questionHash));
  const answers = new Map([...reviewed.answers].map(([key, value]) => [questionHash(key), value]));
  return { questions, answers, safeQuestions: new Set([...reviewed.safeQuestions].map(questionHash)), incomplete: Boolean(view.incompleteSources?.length), supplementalCount: reviewed.supplementalCount };
}
type Facts = ReturnType<typeof summarizeTwinConflicts>;
export function savedTwinConflicts(entries: ReadonlyMap<string, Facts>, saved: readonly ReviewedTwinSource[]) {
  const answers = new Map<string, string | null>();
  const safeQuestions = new Set<string>();
  let count = 0;
  for (const facts of entries.values()) {
    count += facts.supplementalCount;
    if (facts.incomplete || count > MAX_TWIN_EVIDENCE_ROWS) return;
    for (const key of facts.safeQuestions) safeQuestions.add(key);
    for (const [key, answer] of facts.answers) {
      answers.set(key, answers.has(key) && answers.get(key) !== answer ? null : answer);
    }
  }
  for (const [key, answer] of answers) if (answer === null && !safeQuestions.has(key)) return;
  return new Set(saved.filter(source => {
    const keys = [...(entries.get(source.thread)?.questions.get(source.message) ?? []), ...(source.questions ?? []).map(question => questionHash(twinLessonKey(question)))];
    return keys.some(key => answers.get(key) === null);
  }).map(source => source.digest));
}
type Entry = { stamp: string; facts: Facts; anchor: TwinReceiptFingerprint | { deniedAtChange: number }; expires: number; size: number };
export function createSavedConflictFacts() {
  const entries = new Map<string, Entry>();
  return {
    clear() { entries.clear(); }, forget(thread: string) { entries.delete(thread); },
    get(thread: string, stamp: string) {
      const entry = entries.get(thread);
      if (!entry || entry.stamp !== stamp || entry.expires <= Date.now()) return;
      return entry;
    },
    put(thread: string, stamp: string, facts: Facts, anchor: Entry["anchor"]) {
      const now = Date.now();
      const size = Math.max(facts.answers.size, [...facts.questions.values()].reduce((sum, keys) => sum + keys.length, 0));
      let retained = 0;
      for (const [id, entry] of entries) {
        if (id === thread || entry.expires <= now) entries.delete(id);
        else retained += entry.size;
      }
      if (entries.size >= 32 || retained + size > 24_576) return false;
      entries.set(thread, { stamp, facts, anchor, size, expires: now + 60_000 });
      return true;
    },
  };
}
