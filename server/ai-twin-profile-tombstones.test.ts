import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { bindTwinProfileGuard, createTwinProfileTombstones } from "./ai-twin-profile-tombstones.ts";
import { createTwinSqliteMemory } from "./ai-twin-sqlite.ts";
const fixtureMemoryId = "00000000-0000-4000-8000-000000000000", fixtureDigest = "a".repeat(64);
function advance(ledger: ReturnType<typeof createTwinProfileTombstones>, workspace: string, previous: string | undefined, next: string,
  withdrawals: readonly { twinId: string; lessons?: readonly string[] }[], memoryId: string, _digest: string) {
  const changeset = Buffer.from("fixture"), digest = createHash("sha256").update(JSON.stringify([workspace, memoryId, previous ?? null, next, withdrawals])).update(changeset).digest("hex");
  ledger.reserveVersion(workspace, previous, next, memoryId, digest, withdrawals, changeset);
  ledger.advanceVersion(workspace, previous, next, withdrawals, memoryId, digest);
}

it("keeps lesson and Twin deletions blocked when an older memory database is restored", () => {
  const dir = mkdtempSync(join(tmpdir(), "twin-delete-ledger-"));
  const ledgerId = randomUUID(), twinId = randomUUID(), lessonId = randomUUID();
  try {
    const memoryPath = join(dir, "memory.db"), snapshot = join(dir, "older.db"), ledgerPath = join(dir, "deletions.db");
    let ledgerDb = new DatabaseSync(ledgerPath);
    let ledger = createTwinProfileTombstones(ledgerDb, { expectedStoreId: ledgerId, initialize: true, current: () => true });
    let db = new DatabaseSync(memoryPath);
    let memory = createTwinSqliteMemory(db, bindTwinProfileGuard(ledger, "fixture"));
    const twin = { id: twinId, revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1,
      controls: { sourceIds: [], phone: false, delegations: [{ room: "room-a", lesson: lessonId }] } };
    const lesson = { id: lessonId, question: "When is delivery?", answer: "Friday.", source: "owner" as const, origin: "manual" as const, updatedAt: 1 };
    memory.initialize("fixture", twinId, 1, { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin }, [lesson]);
    const memoryId = ledger.memoryId("fixture")!;
    db.prepare("UPDATE twin_memory_profile SET memory_id=?").run(randomUUID());
    expect(() => memory.profile("fixture")).toThrow("Twin profile generation mismatch");
    db.prepare("UPDATE twin_memory_profile SET memory_id=?").run(memoryId);
    const wrongGuard = createTwinSqliteMemory(db, bindTwinProfileGuard(ledger, "other-workspace"));
    expect(() => wrongGuard.profile("fixture")).toThrow("Twin deletion ledger workspace mismatch");
    expect(() => wrongGuard.exact("fixture", twinId, lesson.question)).toThrow("Twin deletion ledger workspace mismatch");
    db.close();
    copyFileSync(memoryPath, snapshot);
    db = new DatabaseSync(memoryPath); memory = createTwinSqliteMemory(db, bindTwinProfileGuard(ledger, "fixture"));
    memory.forget("fixture", twinId, 1, lessonId);
    db.close(); ledgerDb.close();
    copyFileSync(snapshot, memoryPath);
    ledgerDb = new DatabaseSync(ledgerPath); ledger = createTwinProfileTombstones(ledgerDb, { expectedStoreId: ledgerId, current: () => true });
    db = new DatabaseSync(memoryPath); memory = createTwinSqliteMemory(db, bindTwinProfileGuard(ledger, "fixture"));
    expect(db.prepare("SELECT count(*) AS n FROM twin_memory_lessons").get()?.n).toBe(1);
    expect(() => memory.exact("fixture", twinId, lesson.question)).toThrow("Twin profile generation mismatch");
    expect(() => memory.page("fixture", twinId, 10, () => true)).toThrow("Twin profile generation mismatch");
    expect(() => memory.profile("fixture")).toThrow("Twin profile generation mismatch");
    expect(ledger.blocked("fixture", twinId, lessonId)).toBe(true);
    expect(ledger.blocked("fixture", twinId, randomUUID())).toBe(false);
    advance(ledger, "fixture", ledger.version("fixture"), randomUUID(), [{ twinId }], ledger.memoryId("fixture")!, fixtureDigest);
    expect(ledger.blocked("fixture", twinId, randomUUID())).toBe(true);
    expect(ledger.blocked("fixture", randomUUID(), lessonId)).toBe(false);
    db.close(); ledgerDb.close();
    expect(readFileSync(ledgerPath).includes(Buffer.from(lessonId))).toBe(false);
    expect(readFileSync(ledgerPath).includes(Buffer.from("Friday."))).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("fails closed when a required ledger is missing or belongs to another store", () => {
  const db = new DatabaseSync(":memory:");
  const id = randomUUID();
  expect(() => createTwinProfileTombstones(db, { expectedStoreId: id, current: () => true })).toThrow("Twin deletion ledger unavailable");
  const ledger = createTwinProfileTombstones(db, { expectedStoreId: id, initialize: true, current: () => true });
  const twin = randomUUID(), lesson = randomUUID();
  expect(() => advance(ledger, "fixture", undefined, randomUUID(), [{ twinId: twin, lessons: [lesson, "invalid"] }], fixtureMemoryId, fixtureDigest)).toThrow();
  expect(ledger.blocked("fixture", twin, lesson)).toBe(false);
  expect(() => createTwinProfileTombstones(db, { expectedStoreId: randomUUID(), current: () => true })).toThrow("Twin deletion ledger unavailable");
  db.close();
});

it("distinguishes an unavailable deletion ledger from an invalid page cursor", () => {
  const db = new DatabaseSync(":memory:");
  let current = true;
  const ledger = createTwinProfileTombstones(db, { expectedStoreId: randomUUID(), initialize: true, current: () => current });
  const guard = bindTwinProfileGuard(ledger, "fixture");
  const cursor = guard.sealCursor({ purpose: "page", twinId: randomUUID(), generation: randomUUID(), updatedAt: 1, id: randomUUID(), expiresAt: Date.now() + 1000 });
  expect(() => guard.openCursor("tampered")).toThrow("Invalid Twin cursor");
  current = false;
  expect(() => guard.openCursor(cursor)).toThrow("Twin deletion ledger unavailable");
  db.close();
});

it("records profile generations independently and rejects stale or duplicate advances", () => {
  const db = new DatabaseSync(":memory:");
  const ledger = createTwinProfileTombstones(db, { expectedStoreId: randomUUID(), initialize: true, current: () => true });
  const first = randomUUID(), second = randomUUID();
  expect(ledger.version("fixture")).toBeUndefined();
  advance(ledger, "fixture", undefined, first, [], fixtureMemoryId, fixtureDigest);
  expect(ledger.version("fixture")).toBe(first);
  expect(ledger.version("other")).toBeUndefined();
  expect(() => advance(ledger, "fixture", undefined, second, [], fixtureMemoryId, fixtureDigest)).toThrow("Twin profile version changed");
  advance(ledger, "fixture", first, second, [], fixtureMemoryId, fixtureDigest);
  expect(() => advance(ledger, "fixture", first, randomUUID(), [], fixtureMemoryId, fixtureDigest)).toThrow("Twin profile version changed");
  const twin = randomUUID(), lesson = randomUUID();
  expect(() => advance(ledger, "fixture", first, randomUUID(), [{ twinId: twin, lessons: [lesson] }], fixtureMemoryId, fixtureDigest)).toThrow("Twin profile version changed");
  expect(ledger.blocked("fixture", twin, lesson)).toBe(false);
  expect(() => advance(ledger, "fixture", first, randomUUID(), [{ twinId: twin }], fixtureMemoryId, fixtureDigest)).toThrow("Twin profile version changed");
  expect(ledger.blocked("fixture", twin)).toBe(false);
  expect(ledger.version("fixture")).toBe(second);
  db.close();
});

it("rejects a ledger with an injected trigger or modified schema", () => {
  const db = new DatabaseSync(":memory:"), id = randomUUID();
  const ledger = createTwinProfileTombstones(db, { expectedStoreId: id, initialize: true, current: () => true });
  db.exec("CREATE TRIGGER rogue AFTER INSERT ON twin_deletion_entries BEGIN DELETE FROM twin_deletion_entries; END");
  expect(() => ledger.version("fixture")).toThrow("Twin deletion ledger unavailable");
  expect(() => createTwinProfileTombstones(db, { expectedStoreId: id, current: () => true })).toThrow("Twin deletion ledger unavailable");
  db.exec("DROP TRIGGER rogue; DROP TABLE twin_deletion_entries");
  expect(() => createTwinProfileTombstones(db, { expectedStoreId: id, current: () => true })).toThrow("Twin deletion ledger unavailable");
  db.close();
});

it("keeps pagination cursors opaque and bound to the workspace and Twin", () => {
  const ledgerDb = new DatabaseSync(":memory:"), memoryDb = new DatabaseSync(":memory:");
  const ledger = createTwinProfileTombstones(ledgerDb, { expectedStoreId: randomUUID(), initialize: true, current: () => true });
  const guard = bindTwinProfileGuard(ledger, "fixture"), memory = createTwinSqliteMemory(memoryDb, guard), twinId = randomUUID();
  const twin = { id: twinId, revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1 };
  const origin = { thread: "private-source", message: "m", digest: "a".repeat(64) };
  const rows = [1, 2].map(n => ({ id: randomUUID(), question: `Delivery ${n}?`, answer: "Friday.", source: "owner" as const, origin, updatedAt: n }));
  memory.initialize("fixture", twinId, 1, { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin }, rows);
  expect(() => memory.page("fixture", twinId, 1, () => false)).toThrow("Owner access required");
  const snapshot = () => "a".repeat(64);
  const first = memory.page("fixture", twinId, 1, () => true, undefined, undefined, snapshot);
  expect(first.items).toEqual([]);
  expect(first.next).toBeTruthy();
  expect(first.next).not.toContain(rows[1]!.id);
  expect(memory.page("fixture", twinId, 1, () => true, first.next, () => "verified", snapshot).items[0]?.id).toBe(rows[0]!.id);
  expect(() => memory.page("fixture", twinId, 1, () => true, first.next, () => "verified", () => "b".repeat(64))).toThrow("Twin changed during pagination");
  const altered = (first.next![0] === "A" ? "B" : "A") + first.next!.slice(1);
  expect(() => memory.page("fixture", twinId, 1, () => true, altered)).toThrow("Invalid Twin cursor");
  expect(() => bindTwinProfileGuard(ledger, "another-workspace").openCursor(first.next!)).toThrow("Invalid Twin cursor");
  const otherDb = new DatabaseSync(":memory:");
  const otherLedger = createTwinProfileTombstones(otherDb, { expectedStoreId: randomUUID(), initialize: true, current: () => true });
  expect(() => bindTwinProfileGuard(otherLedger, "fixture").openCursor(first.next!)).toThrow("Invalid Twin cursor");
  const cursor = guard.openCursor(first.next!);
  expect(() => memory.page("fixture", twinId, 1, () => true, guard.sealCursor({ ...cursor, twinId: randomUUID() }))).toThrow("Twin changed during pagination");
  expect(() => memory.page("fixture", twinId, 1, () => true, guard.sealCursor({ ...cursor, expiresAt: 0 }))).toThrow("Twin changed during pagination");
  otherDb.close();
  ledgerDb.close(); memoryDb.close();
});

it("rejects an old snapshot after an answer is corrected and its grant is removed", () => {
  const dir = mkdtempSync(join(tmpdir(), "twin-revision-ledger-"));
  const ledgerDb = new DatabaseSync(join(dir, "ledger.db"));
  const ledger = createTwinProfileTombstones(ledgerDb, { expectedStoreId: randomUUID(), initialize: true, current: () => true });
  const path = join(dir, "memory.db"), snapshot = join(dir, "old.db");
  const twinId = randomUUID(), lessonId = randomUUID();
  const twin = { id: twinId, revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1,
    controls: { sourceIds: [], phone: false, delegations: [{ room: "room-a", lesson: lessonId }] } };
  const lesson = { id: lessonId, question: "When is delivery?", answer: "Friday.", source: "owner" as const, origin: "manual" as const, updatedAt: 1 };
  try {
    let db = new DatabaseSync(path);
    let memory = createTwinSqliteMemory(db, bindTwinProfileGuard(ledger, "fixture"));
    memory.initialize("fixture", twinId, 1, { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin }, [lesson]);
    db.close();
    copyFileSync(path, snapshot);
    db = new DatabaseSync(path); memory = createTwinSqliteMemory(db, bindTwinProfileGuard(ledger, "fixture"));
    memory.save("fixture", twinId, 1, { ...lesson, answer: "Monday.", updatedAt: 2 });
    expect(memory.exact("fixture", twinId, lesson.question)?.answer).toBe("Monday.");
    expect(memory.profile("fixture")?.profile.twin?.controls?.delegations).toEqual([]);
    db.close();
    copyFileSync(snapshot, path);
    db = new DatabaseSync(path); memory = createTwinSqliteMemory(db, bindTwinProfileGuard(ledger, "fixture"));
    expect(() => memory.exact("fixture", twinId, lesson.question)).toThrow("Twin profile generation mismatch");
    expect(() => memory.profile("fixture")).toThrow("Twin profile generation mismatch");
    db.close();
  } finally { ledgerDb.close(); rmSync(dir, { recursive: true, force: true }); }
});

it("fails closed if the process fails after recording a revision but before the memory commit", () => {
  const ledgerDb = new DatabaseSync(":memory:"), memoryDb = new DatabaseSync(":memory:");
  const ledger = createTwinProfileTombstones(ledgerDb, { expectedStoreId: randomUUID(), initialize: true, current: () => true });
  const guard = bindTwinProfileGuard(ledger, "fixture");
  let injectFailure = false;
  const memory = createTwinSqliteMemory(memoryDb, { ...guard, advanceGeneration: (expected, next, withdrawals, memoryId, digest) => {
    guard.advanceGeneration(expected, next, withdrawals, memoryId, digest);
    if (injectFailure) throw new Error("simulated process failure");
  } });
  const twinId = randomUUID(), lessonId = randomUUID();
  const twin = { id: twinId, revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1 };
  const lesson = { id: lessonId, question: "When is delivery?", answer: "Friday.", source: "owner" as const, origin: "manual" as const, updatedAt: 1 };
  memory.initialize("fixture", twinId, 1, { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin }, [lesson]);
  injectFailure = true;
  expect(() => memory.save("fixture", twinId, 1, { ...lesson, answer: "Monday." })).toThrow("simulated process failure");
  expect(() => memory.exact("fixture", twinId, lesson.question)).toThrow("Twin mutation requires recovery");
  expect(() => memory.profile("fixture")).toThrow("Twin mutation requires recovery");
  expect(memoryDb.prepare("SELECT COUNT(*) AS n FROM twin_memory_lessons").get()?.n).toBe(1);
  expect(() => memory.recover("fixture", () => false)).toThrow("Twin recovery requires authorization");
  injectFailure = false;
  expect(memory.recover("fixture", () => true)).toBe(true);
  expect(memory.exact("fixture", twinId, lesson.question)?.answer).toBe("Monday.");
  expect(memory.recover("fixture", () => true)).toBe(false);
  ledgerDb.close(); memoryDb.close();
});

it("does not return an answer if another writer changes the ledger during lookup", () => {
  const ledgerDb = new DatabaseSync(":memory:"), memoryDb = new DatabaseSync(":memory:");
  const ledger = createTwinProfileTombstones(ledgerDb, { expectedStoreId: randomUUID(), initialize: true, current: () => true });
  const guard = bindTwinProfileGuard(ledger, "fixture");
  let interrupt = false;
  const memory = createTwinSqliteMemory(memoryDb, { ...guard, allows: (twin, lesson) => {
    const allowed = guard.allows(twin, lesson);
    if (interrupt && lesson) {
      interrupt = false;
      advance(ledger, "fixture", ledger.version("fixture"), randomUUID(), [{ twinId: twin, lessons: [lesson] }], ledger.memoryId("fixture")!, fixtureDigest);
    }
    return allowed;
  } });
  const twinId = randomUUID(), lessonId = randomUUID();
  const twin = { id: twinId, revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1 };
  const lesson = { id: lessonId, question: "When is delivery?", answer: "Friday.", source: "owner" as const, origin: "manual" as const, updatedAt: 1 };
  memory.initialize("fixture", twinId, 1, { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin }, [lesson]);
  interrupt = true;
  expect(() => memory.exact("fixture", twinId, lesson.question)).toThrow("Twin profile generation mismatch");
  expect(ledger.blocked("fixture", twinId, lessonId)).toBe(true);
  ledgerDb.close(); memoryDb.close();
});

it("recovers an initial Twin from the durable reservation after an interrupted commit", () => {
  const ledgerDb = new DatabaseSync(":memory:"), memoryDb = new DatabaseSync(":memory:");
  const ledger = createTwinProfileTombstones(ledgerDb, { expectedStoreId: randomUUID(), initialize: true, current: () => true });
  const guard = bindTwinProfileGuard(ledger, "fixture");
  let inject = true;
  const memory = createTwinSqliteMemory(memoryDb, { ...guard, reserveGeneration: (old, next, memoryId, digest, withdrawals, changeset) => {
    guard.reserveGeneration(old, next, memoryId, digest, withdrawals, changeset);
    if (inject) throw new Error("simulated interruption");
  } });
  const twinId = randomUUID();
  const twin = { id: twinId, revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1 };
  const state = { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin };
  expect(() => memory.initialize("fixture", twinId, 1, state, [])).toThrow("simulated interruption");
  expect(() => memory.profile("fixture")).toThrow("Twin profile generation mismatch");
  expect(() => memory.recover("fixture", () => false)).toThrow("Twin recovery requires authorization");
  inject = false;
  expect(memory.recover("fixture", () => true)).toBe(true);
  expect(memory.profile("fixture")?.twinId).toBe(twinId);
  ledgerDb.close(); memoryDb.close();
});

it.each(["forget", "edit"])("replays a reserved %s against original v1 Arabic keys before any read", operation => {
  const ledgerDb = new DatabaseSync(":memory:"), db = new DatabaseSync(":memory:");
  try {
    const ledger = createTwinProfileTombstones(ledgerDb, { expectedStoreId: randomUUID(), initialize: true, current: () => true });
    const guard = bindTwinProfileGuard(ledger, "fixture");
    const twin = { id: randomUUID(), revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1 };
    const lesson = { id: randomUUID(), question: "ما السعر؟", answer: "19 USD", source: "owner" as const, origin: "manual" as const, updatedAt: 1 };
    createTwinSqliteMemory(db, guard).initialize("fixture", twin.id, 1, { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin }, [lesson]);
    db.exec("PRAGMA user_version=1");
    db.prepare("UPDATE twin_memory_keys SET key=? WHERE lesson_id=?").run(lesson.question, lesson.id);
    const interrupted = createTwinSqliteMemory(db, { ...guard, reserveGeneration: (...args) => {
      guard.reserveGeneration(...args);
      throw new Error("simulated interruption");
    } });
    expect(() => operation === "forget" ? interrupted.forget("fixture", twin.id, 1, lesson.id)
      : interrupted.save("fixture", twin.id, 1, { ...lesson, answer: "29 USD" })).toThrow("simulated interruption");
    expect(db.prepare("SELECT key FROM twin_memory_keys").get()?.key).toBe(lesson.question);
    const restored = createTwinSqliteMemory(db, guard);
    expect(restored.recover("fixture", () => true)).toBe(true);
    expect(restored.recover("fixture", () => true)).toBe(false);
    for (const query of [lesson.question, "ما السعر"]) {
      expect(restored.exact("fixture", twin.id, query)?.answer).toBe(operation === "forget" ? undefined : "29 USD");
    }
    expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(1);
  } finally { db.close(); ledgerDb.close(); }
});

it("finishes a reserved deletion after an older database snapshot is restored", () => {
  const dir = mkdtempSync(join(tmpdir(), "twin-reserved-delete-"));
  const path = join(dir, "memory.db"), snapshot = join(dir, "old.db"), ledgerDb = new DatabaseSync(join(dir, "ledger.db"));
  const ledger = createTwinProfileTombstones(ledgerDb, { expectedStoreId: randomUUID(), initialize: true, current: () => true });
  const guard = bindTwinProfileGuard(ledger, "fixture");
  try {
    let db = new DatabaseSync(path);
    let memory = createTwinSqliteMemory(db, { ...guard, reserveGeneration: (old, next, memoryId, digest, withdrawals, changeset) => {
      guard.reserveGeneration(old, next, memoryId, digest, withdrawals, changeset);
      if (withdrawals.length) throw new Error("simulated interruption");
    } });
    const twinId = randomUUID(), lessonId = randomUUID();
    const twin = { id: twinId, revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1 };
    const lesson = { id: lessonId, question: "When is delivery?", answer: "Friday.", source: "owner" as const, origin: "manual" as const, updatedAt: 1 };
    memory.initialize("fixture", twinId, 1, { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin }, [lesson]);
    db.close(); copyFileSync(path, snapshot);
    db = new DatabaseSync(path); memory = createTwinSqliteMemory(db, { ...guard, reserveGeneration: (old, next, memoryId, digest, withdrawals, changeset) => {
      guard.reserveGeneration(old, next, memoryId, digest, withdrawals, changeset);
      throw new Error("simulated interruption");
    } });
    expect(() => memory.forget("fixture", twinId, 1, lessonId)).toThrow("simulated interruption");
    db.close(); copyFileSync(snapshot, path);
    db = new DatabaseSync(path); memory = createTwinSqliteMemory(db, guard);
    expect(() => memory.exact("fixture", twinId, lesson.question)).toThrow("Twin profile generation mismatch");
    expect(memory.recover("fixture", () => true)).toBe(true);
    expect(memory.exact("fixture", twinId, lesson.question)).toBeUndefined();
    expect(ledger.blocked("fixture", twinId, lessonId)).toBe(true);
    db.close();
  } finally { ledgerDb.close(); rmSync(dir, { recursive: true, force: true }); }
});

it.each(["before-ledger", "after-ledger"])("rejects an altered pending mutation even when its local checksum is recomputed (%s)", point => {
  const ledgerDb = new DatabaseSync(":memory:"), memoryDb = new DatabaseSync(":memory:");
  const ledger = createTwinProfileTombstones(ledgerDb, { expectedStoreId: randomUUID(), initialize: true, current: () => true });
  const guard = bindTwinProfileGuard(ledger, "fixture");
  let inject = false;
  const memory = createTwinSqliteMemory(memoryDb, { ...guard, advanceGeneration: (old, next, withdrawals, memoryId, digest) => {
    if (inject && point === "before-ledger") throw new Error("simulated interruption");
    guard.advanceGeneration(old, next, withdrawals, memoryId, digest);
    if (inject) throw new Error("simulated interruption");
  } });
  const twinId = randomUUID(), lessonId = randomUUID();
  const twin = { id: twinId, revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1 };
  const lesson = { id: lessonId, question: "When is delivery?", answer: "Friday.", source: "owner" as const, origin: "manual" as const, updatedAt: 1 };
  memory.initialize("fixture", twinId, 1, { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin }, [lesson]);
  inject = true;
  expect(() => memory.save("fixture", twinId, 1, { ...lesson, answer: "Monday." })).toThrow("simulated interruption");
  const row = memoryDb.prepare("SELECT workspace,memory_id,previous,next,changeset FROM twin_memory_intent").get()!;
  const withdrawals = [{ twinId, lessons: [lessonId] }];
  const digest = createHash("sha256").update(JSON.stringify([row.workspace, row.memory_id, row.previous, row.next, withdrawals])).update(row.changeset as Uint8Array).digest("hex");
  memoryDb.prepare("UPDATE twin_memory_intent SET withdrawals=?,digest=?").run(JSON.stringify(withdrawals), digest);
  expect(() => memory.recover("fixture", () => true)).toThrow("Twin profile reservation changed");
  expect(() => memory.profile("fixture")).toThrow("Twin mutation requires recovery");
  ledgerDb.close(); memoryDb.close();
});

it("keeps the memory unchanged if its deletion ledger becomes unavailable", () => {
  const ledgerDb = new DatabaseSync(":memory:"), memoryDb = new DatabaseSync(":memory:");
  let current = true;
  const ledger = createTwinProfileTombstones(ledgerDb, { expectedStoreId: randomUUID(), initialize: true, current: () => current });
  const memory = createTwinSqliteMemory(memoryDb, bindTwinProfileGuard(ledger, "fixture"));
  const twinId = randomUUID(), lessonId = randomUUID();
  const twin = { id: twinId, revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1 };
  const lesson = { id: lessonId, question: "When is delivery?", answer: "Friday.", source: "owner" as const, origin: "manual" as const, updatedAt: 1 };
  memory.initialize("fixture", twinId, 1, { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin }, [lesson]);
  current = false;
  expect(() => memory.forget("fixture", twinId, 1, lessonId)).toThrow("Twin deletion ledger unavailable");
  expect(() => memory.exact("fixture", twinId, lesson.question)).toThrow("Twin deletion ledger unavailable");
  current = true;
  expect(memory.profile("fixture")?.revision).toBe(1);
  expect(memory.exact("fixture", twinId, lesson.question)?.answer).toBe("Friday.");
  ledgerDb.close(); memoryDb.close();
});
