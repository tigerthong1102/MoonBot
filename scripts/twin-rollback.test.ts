import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { AI_TWIN_PRIVATE_DIR, createAiTwinStore } from "../server/ai-twin.ts";
import { exportTwinRollback } from "./twin-rollback.ts";

const failure = vi.hoisted(() => ({ active: false }));
vi.mock("../server/atomic.ts", async load => {
  const actual = await load<typeof import("../server/atomic.ts")>();
  return { ...actual, writeFileAtomic: (...args: Parameters<typeof actual.writeFileAtomic>) => {
    actual.writeFileAtomic(...args);
    if (failure.active) throw new Error("fixture interruption");
  } };
});

it("exports previous-version data and reattaches aliases only to unchanged lessons", () => {
  const dir = mkdtempSync(join(tmpdir(), "twin-rollback-test-"));
  onTestFinished(() => { failure.active = false; rmSync(dir, { recursive: true, force: true }); });
  const store = createAiTwinStore(dir, "fixture");
  let { view } = store.create({ creationId: randomUUID(), creationEpoch: "initial", createConsent: true, name: "Fixture" });
  for (const question of ["Price", "Delivery", "Return"]) {
    view = store.saveLesson({ id: view.twin!.id, revision: view.twin!.revision, saveAsLesson: true, question,
      answer: "Original", aliases: ["What about " + question + "?"] });
  }
  const profile = join(AI_TWIN_PRIVATE_DIR, "profile.json");
  const original = readFileSync(join(dir, profile), "utf8");
  failure.active = true;
  expect(() => exportTwinRollback(dir, dir)).toThrow("fixture interruption");
  expect(readdirSync(dir)).toEqual([AI_TWIN_PRIVATE_DIR]);
  expect(readFileSync(join(dir, profile), "utf8")).toBe(original);
  failure.active = false;
  const old = exportTwinRollback(dir, dir);
  expect(readFileSync(join(old.root, profile), "utf8")).not.toContain("aliases");
  const previous = createAiTwinStore(old.root, "fixture");
  const [price, delivery, returns] = previous.get().lessons!;
  view = previous.saveLesson({ id: view.twin!.id, revision: view.twin!.revision, lessonId: delivery!.id, saveAsLesson: true, question: delivery!.question, answer: "Updated" });
  view = previous.forgetLesson({ id: view.twin!.id, revision: view.twin!.revision, lessonId: returns!.id });
  const upgraded = exportTwinRollback(old.root, dir, dir);
  expect(upgraded).toMatchObject({ restored: 1, withheld: 2 });
  const result = createAiTwinStore(upgraded.root, "fixture").get();
  expect(result.twin).toEqual(view.twin);
  expect(result.lessons).toEqual([expect.objectContaining({ id: price!.id, aliases: ["What about Price?"] }), expect.objectContaining({ id: delivery!.id, answer: "Updated" })]);
  expect(result.lessons![1]?.aliases).toBeUndefined();
  expect(readFileSync(join(dir, profile), "utf8")).toBe(original);
});
