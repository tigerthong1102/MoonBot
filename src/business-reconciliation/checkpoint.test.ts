import { expect, it, vi } from "vitest";
import { compare, table, type Source } from "./compare";
import { checkpointChanges, reviewCheckpoint, saveChanges } from "./review-store";
import { openReview } from "./review";

const records = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../lib/browser-records", () => ({
  browserRecord: async (_mode: string, work: (store: unknown) => { result: unknown; onsuccess?(): void }) => {
    const request = work({
      get: (key: string) => ({ result: records.get(key) }),
      put: (value: unknown, key: string) => records.set(key, structuredClone(value)),
    });
    request.onsuccess?.();
    return request.result;
  },
}));
const source = (values: string[]): Source => ({
  data: table([["company", "period", "document", "amount"], ...values.map(amount => ["A", "2026", "0001", amount])]),
  mapping: { company: 0, period: 1, document: 2, amount: 3 },
  separator: ".",
});

it("recovers recorded decisions only on the same inputs, including when changed detail sums to the original amount", async () => {
  const left = source(["1", "9"]), right = source(["10"]);
  const scope = { company: "A", period: "2026" };
  const report = compare(left, right, scope);
  expect(compare(source(["5", "5"]), right, scope)).toEqual(report);
  const checkpoint = await reviewCheckpoint(left, right, "file-a", "file-b");
  const change = { document: "0001", assignee: "Sam", status: "approved" as const, at: "2026-12-01T00:00:00Z" };
  await saveChanges("owner", report, [change], checkpoint);
  await saveChanges("owner", report, [change], checkpoint);
  expect(await checkpointChanges("owner", report, checkpoint)).toEqual([change]);
  for (const altered of [
    await reviewCheckpoint(left, right, "file-c", "file-b"),
    await reviewCheckpoint(left, right, "file-b", "file-a"),
    await reviewCheckpoint(left, { ...right, separator: "," }, "file-a", "file-b"),
    await reviewCheckpoint({ ...left, mapping: { ...left.mapping, company: 1, period: 0 } }, right, "file-a", "file-b"),
  ]) expect(await checkpointChanges("owner", report, altered)).toEqual([]);
  expect(await checkpointChanges("other", report, checkpoint)).toEqual([]);
  for (const changed of [{ company: "B" }, { period: "2027" }]) {
    expect(await checkpointChanges("owner", { ...report, ...changed }, checkpoint)).toEqual([]);
  }
  const imported = openReview(JSON.stringify({ version: 1, report, checkpoint, changes: [{ ...change, assignee: "Imported" }] }));
  expect(imported).not.toHaveProperty("checkpoint");
  await saveChanges("owner", imported.report, imported.changes);
  expect(await checkpointChanges("owner", report, checkpoint)).toEqual([change]);
});
