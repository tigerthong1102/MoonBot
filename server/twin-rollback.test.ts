import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished, vi } from "vitest";
import { AI_TWIN_PRIVATE_DIR, createAiTwinStore } from "./ai-twin.ts";
import { addHeldSecretScrubber } from "../shared/redact.ts";
import { loadEnvironmentId } from "./environment.ts";
import { exportTwinRollback } from "./twin-rollback.ts";

const failure = vi.hoisted(() => ({ active: false }));
vi.mock("./atomic.ts", async load => {
  const actual = await load<typeof import("./atomic.ts")>();
  return { ...actual, writeFileAtomic: (...args: Parameters<typeof actual.writeFileAtomic>) => {
    actual.writeFileAtomic(...args);
    if (failure.active) throw new Error("fixture interruption");
  } };
});

it("exports previous-version data and reattaches aliases only to unchanged lessons", () => {
  const dir = mkdtempSync(join(tmpdir(), "twin-rollback-test-"));
  onTestFinished(() => { failure.active = false; rmSync(dir, { recursive: true, force: true }); });
  const source = join(dir, "source"), output = join(dir, "exports");
  mkdirSync(source, { mode: 0o700 });
  mkdirSync(output, { mode: 0o700 });
  const store = createAiTwinStore(source, "fixture");
  let { view } = store.create({ creationId: randomUUID(), creationEpoch: "initial", createConsent: true, name: "Fixture" });
  for (const question of ["Price", "Delivery", "Return"]) {
    view = store.saveLesson({ id: view.twin!.id, revision: view.twin!.revision, saveAsLesson: true, question,
      answer: "Original", aliases: ["What about " + question + "?"] });
  }
  const profile = join(AI_TWIN_PRIVATE_DIR, "profile.json");
  const original = readFileSync(join(source, profile), "utf8");
  expect(() => exportTwinRollback(source, source)).toThrow("outside the source workspaces");
  failure.active = true;
  expect(() => exportTwinRollback(source, output)).toThrow("fixture interruption");
  expect(readdirSync(output)).toEqual([]);
  expect(readFileSync(join(source, profile), "utf8")).toBe(original);
  failure.active = false;
  const old = exportTwinRollback(source, output);
  expect(readFileSync(join(old.root, profile), "utf8")).not.toContain("aliases");
  const previous = createAiTwinStore(old.root, "fixture");
  const [price, delivery, returns] = previous.get().lessons!;
  view = previous.saveLesson({ id: view.twin!.id, revision: view.twin!.revision, lessonId: delivery!.id, saveAsLesson: true, question: delivery!.question, answer: "Updated" });
  view = previous.forgetLesson({ id: view.twin!.id, revision: view.twin!.revision, lessonId: returns!.id });
  const upgraded = exportTwinRollback(old.root, output, source);
  expect(upgraded).toMatchObject({ restored: 1, withheld: 2 });
  const result = createAiTwinStore(upgraded.root, "fixture").get();
  expect(result.twin).toEqual(view.twin);
  expect(result.lessons).toEqual([expect.objectContaining({ id: price!.id, aliases: ["What about Price?"] }), expect.objectContaining({ id: delivery!.id, answer: "Updated" })]);
  expect(result.lessons![1]?.aliases).toBeUndefined();
  expect(readFileSync(join(source, profile), "utf8")).toBe(original);
});

it("restores a current SQLite backup and rejects stale backups after withdrawal", async () => {
  const { twinSqliteBackup, recoverTwinWorkspace } = await import("./twin-sqlite-backup.ts");
  const data = mkdtempSync(join(tmpdir(), "twin-backup-data-")), output = mkdtempSync(join(tmpdir(), "twin-backup-out-"));
  onTestFinished(() => { rmSync(data, { recursive: true, force: true }); rmSync(output, { recursive: true, force: true }); });
  const workspace = loadEnvironmentId(data);
  const store = createAiTwinStore(data, workspace);
  let { view } = store.create({ creationId: randomUUID(), creationEpoch: "initial", name: "Workshop", createConsent: true });
  for (let i = 0; i <= 80; i++) {
    view = store.saveLesson({ id: view.twin!.id, revision: view.twin!.revision, question: "When is workshop " + i + " open?", answer: "On Tuesday.", saveAsLesson: true });
  }
  const removeScrubber = addHeldSecretScrubber(text => text.replaceAll("Workshop", "[held]").replaceAll("On Tuesday.", "[held]"));
  try {
    expect(store.get().lessons).toEqual([]);
    expect(store.get().unavailableLessonIds).toHaveLength(81);
    expect(store.lookupLesson({ id: view.twin!.id, revision: view.twin!.revision, question: view.lessons![0]!.question })).toBeNull();
    const paused = store.pause({ id: view.twin!.id, revision: view.twin!.revision });
    expect(paused.twin?.paused).toBe(true);
    view = await store.update({ id: paused.twin!.id, revision: paused.twin!.revision, name: "Operations", style: "", paused: false }, async () => true);
  } finally { removeScrubber(); }
  view = store.get();
  const file = join(data, "ai-twin", "sqlite-v4", "memory.sqlite");
  const legacy = new DatabaseSync(file);
  try { legacy.exec("PRAGMA user_version=1"); } finally { legacy.close(); }
  const original = readFileSync(file);
  const snapshot = twinSqliteBackup("backup", data, output);
  expect(readFileSync(file).equals(original)).toBe(true);
  expect(readFileSync(join(snapshot, "memory.sqlite")).equals(original)).toBe(true);
  const recovery = mkdtempSync(join(tmpdir(), "twin-cold-recovery-"));
  onTestFinished(() => rmSync(recovery, { recursive: true, force: true }));
  const authority = join(data, "ai-twin", "sqlite-v4", "authority");
  recoverTwinWorkspace(recovery, snapshot, authority);
  const restored = createAiTwinStore(recovery, loadEnvironmentId(recovery));
  expect(restored.get().lessons).toHaveLength(81);
  const releaseScrubber = addHeldSecretScrubber(text => text.replaceAll("Workshop", "[held]").replaceAll("On Tuesday.", "[held]"));
  try {
    const removed = restored.forgetLesson({ id: view.twin!.id, revision: view.twin!.revision, lessonId: view.lessons![0]!.id });
    expect(removed.unavailableLessonIds).toHaveLength(80);
    expect(restored.delete({ id: removed.twin!.id, revision: removed.twin!.revision }).twin).toBeNull();
  } finally { releaseScrubber(); }
  rmSync(file);
  expect(twinSqliteBackup("restore", data, snapshot)).toBe(file);
  expect(store.get().lessons).toHaveLength(81);
  expect(() => exportTwinRollback(data, output)).toThrow("80 lessons");
  expect(readFileSync(file).equals(original)).toBe(true);
  view = store.forgetLesson({ id: view.twin!.id, revision: view.twin!.revision, lessonId: view.lessons![80]!.id });
  expect(() => twinSqliteBackup("restore", data, snapshot)).toThrow();
  rmSync(join(recovery, "ai-twin"), { recursive: true });
  expect(() => recoverTwinWorkspace(recovery, snapshot, authority)).toThrow();
  const beforeExport = readFileSync(file);
  const previous = exportTwinRollback(data, output);
  expect(readFileSync(file).equals(beforeExport)).toBe(true);
  expect(createAiTwinStore(previous.root, workspace).get().lessons).toHaveLength(80);
  expect(store.get().lessons).toHaveLength(80);
});
