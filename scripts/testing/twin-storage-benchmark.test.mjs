import { expect, it } from "vitest";
import { runStorageBenchmark } from "../../evals/unified-memory/storage-benchmark.mjs";

it("uses isolated synthetic data and keeps exact and FTS results within their owner", () => {
  const result = runStorageBenchmark([8]);
  expect(result.provenance).toBe("SYNTHETIC_LOCAL_SQLITE_LAB");
  expect(result.results[0]).toMatchObject({ size: 8, samples: 8, exactCorrect: 8, isolation: true, noResurrection: true });
  if (result.results[0].ftsAvailable) expect(result.results[0].ftsRetained).toBe(8);
  expect(() => runStorageBenchmark([10_001])).toThrow("invalid size");
});
