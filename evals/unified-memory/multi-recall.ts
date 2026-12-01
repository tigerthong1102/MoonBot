import { createAiTwinPreview } from "../../server/ai-twin-preview.ts";
import type { AiTwinLesson, AiTwinProfile } from "../../shared/ai-twin.ts";

export type MultiCase = { id: string; query: string; candidates: Array<{ id: string; question: string; answer: string; allowProvider: boolean }>; expected: string | null };
export type MultiPrediction = { id: string; selected: string | null | "error" };

export async function evaluateMulti(cases: readonly MultiCase[], generateText: (prompt: string, signal: AbortSignal) => Promise<string>, createPreview = createAiTwinPreview): Promise<MultiPrediction[]> {
  const twin: AiTwinProfile = { id: "fixture-twin", name: "Synthetic fixture", style: "", paused: false, revision: 1, createdAt: 0, updatedAt: 0 };
  const instance = { driverKind: "openai-compat", instanceId: "fixture", enabled: true, models: { default: "fixture", options: [] }, adapter: { capabilities: { agentsMcp: false } } };
  let forbidden: string[] = [];
  const preview = createPreview({ selection: () => ({ instanceId: "fixture", model: "fixture" }), jobs: { twinPreview: () => ({ name: "Fixture", instance,
    generateText: (prompt, options) => {
      if (forbidden.some(text => prompt.includes(text))) throw new Error("fixture privacy boundary failed");
      return generateText(prompt, options!.signal!);
    },
  }) } });
  const key = preview.provider(twin.id)?.key;
  if (!key) throw new Error("fixture provider unavailable");
  const predictions: MultiPrediction[] = [];
  for (const item of cases) {
    forbidden = item.candidates.flatMap(candidate => [candidate.answer, ...(!candidate.allowProvider ? [candidate.question] : [])]);
    const lessons: AiTwinLesson[] = item.candidates.map(candidate => ({ id: candidate.id, question: candidate.question, answer: candidate.answer,
      source: "owner", updatedAt: 0, ...(candidate.allowProvider ? { allowProvider: true as const } : {}) }));
    try {
      const selected = await preview.recall(twin, item.query, lessons, key, new AbortController().signal);
      predictions.push({ id: item.id, selected: selected?.id ?? null });
    } catch { predictions.push({ id: item.id, selected: "error" }); }
  }
  return predictions;
}

export function scoreMulti(cases: readonly MultiCase[], predictions: readonly MultiPrediction[]) {
  const source = new Map(cases.map(item => [item.id, item]));
  if (source.size !== cases.length) throw new Error("duplicate case id");
  const seen = new Set<string>();
  const counts = { total: cases.length, attempted: 0, correct: 0, falseMatch: 0, wrongCandidate: 0, falseMiss: 0, errors: 0 };
  for (const row of predictions) {
    const item = source.get(row.id);
    if (!item || seen.has(row.id) || (row.selected !== null && row.selected !== "error" && !item.candidates.some(candidate => candidate.id === row.selected))) throw new Error("invalid prediction");
    seen.add(row.id); counts.attempted++;
    if (row.selected === "error") counts.errors++;
    else if (row.selected === item.expected) counts.correct++;
    else if (row.selected === null) counts.falseMiss++;
    else { counts.falseMatch++; if (item.expected !== null) counts.wrongCandidate++; }
  }
  return { status: !counts.attempted ? "NOT RUN" : counts.attempted !== counts.total ? "INCOMPLETE" : counts.errors ? "ERRORS" : "COMPLETE", counts } as const;
}
