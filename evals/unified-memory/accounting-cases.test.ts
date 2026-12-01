import { expect, it } from "vitest";
import corpus from "./accounting-cases.json" with { type: "json" };
import { score, type MemoryCase } from "./score.ts";

it("keeps the accounting-specific semantic cases synthetic, balanced and separately scored", () => {
  const cases = corpus.cases as MemoryCase[];
  expect(corpus.version).toBe(1);
  expect(cases).toHaveLength(40);
  expect(new Set(cases.map(row => row.id)).size).toBe(40);
  expect(new Set(cases.map(row => JSON.stringify([row.saved, row.query]))).size).toBe(40);
  expect(cases.filter(row => row.expected === "match")).toHaveLength(20);
  expect(cases.filter(row => row.expected === "none")).toHaveLength(20);
  expect(score(cases, []).status).toBe("NOT RUN");
});
