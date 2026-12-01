import { expect, it, vi } from "vitest";
import corpus from "./accounting-multi.json" with { type: "json" };
import { evaluateMulti, scoreMulti, type MultiCase } from "./multi-recall.ts";

it("validates the synthetic candidate corpus and records no unapproved selections as valid", () => {
  const cases = corpus.cases as MultiCase[];
  expect(cases).toHaveLength(20);
  expect(new Set(cases.map(item => item.id)).size).toBe(cases.length);
  for (const item of cases) {
    expect(new Set(item.candidates.map(candidate => candidate.id)).size).toBe(item.candidates.length);
    if (item.expected) expect(item.candidates.some(candidate => candidate.id === item.expected && candidate.allowProvider)).toBe(true);
  }
  expect(scoreMulti(cases, []).status).toBe("NOT RUN");
  expect(scoreMulti(cases.slice(0, 1), [{ id: cases[0]!.id, selected: "error" }]).status).toBe("ERRORS");
});

it("filters unapproved questions and answers before the provider and scores wrong picks", async () => {
  const cases: MultiCase[] = [{ id: "one", query: "Where is the receipt?", candidates: [
    { id: "private", question: "PRIVATE_SENTINEL", answer: "PRIVATE_ANSWER", allowProvider: false },
    { id: "public", question: "Where is the receipt?", answer: "PUBLIC_ANSWER", allowProvider: true },
  ], expected: "public" }];
  const writer = vi.fn(async (prompt: string) => prompt.startsWith("Find a saved FAQ") ? "0" : "SAME");
  const predictions = await evaluateMulti(cases, writer);
  expect(predictions).toEqual([{ id: "one", selected: "public" }]);
  expect(writer.mock.calls.every(([prompt]) => !prompt.includes("PRIVATE_SENTINEL") && !prompt.includes("ANSWER"))).toBe(true);
  expect(scoreMulti(cases, [{ id: "one", selected: "private" }]).counts).toMatchObject({ falseMatch: 1, wrongCandidate: 1 });
});
