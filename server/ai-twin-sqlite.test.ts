import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { createTwinSqliteMemory, TwinMemoryDuplicateQuestion, TwinMemoryRevisionConflict, TwinMemorySensitiveContent } from "./ai-twin-sqlite.ts";
import { addHeldSecretScrubber } from "../shared/redact.ts";
import { containsTwinCredential } from "../shared/ai-twin-sensitive.ts";
import type { SqliteTwinLesson, TwinMemoryCursor } from "./ai-twin-sqlite.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function fixtureGuard() {
  const withdrawn = new Set<string>();
  const sources = new Set<string>();
  const cursors = new Map<string, TwinMemoryCursor>();
  return { assertWorkspace: () => {}, assertGeneration: () => {}, reserveGeneration: () => {}, assertReservation: () => {}, reservation: () => undefined, advanceGeneration: (_old: string | undefined, _next: string, changes: readonly { twinId: string; lessons?: readonly string[]; source?: string }[]) => {
    for (const change of changes) { if (change.source) sources.add(`${change.twinId}:${change.source}`); if (change.lessons) for (const lesson of change.lessons) withdrawn.add(`${change.twinId}:${lesson}`); else if (!change.source) withdrawn.add(change.twinId); }
  }, allows: (twin: string, lesson?: string) => !withdrawn.has(twin) && (!lesson || !withdrawn.has(`${twin}:${lesson}`)),
    allowsSource: (twin: string, source: string) => !withdrawn.has(twin) && !sources.has(`${twin}:${source}`),
    sealCursor: (cursor: TwinMemoryCursor) => { const token = randomUUID(); cursors.set(token, cursor); return token; },
    openCursor: (token: string) => { const cursor = cursors.get(token); if (!cursor) throw new Error("Invalid Twin cursor"); return cursor; } };
}
function open() {
  const dir = mkdtempSync(join(tmpdir(), "twin-sqlite-test-"));
  dirs.push(dir);
  return { db: new DatabaseSync(join(dir, "memory.db")), path: join(dir, "memory.db") };
}
function lesson(question: string, answer = "Every Friday."): SqliteTwinLesson {
  return { id: randomUUID(), question, answer, source: "owner", origin: "manual", updatedAt: 1 };
}
function profile(workspace: string, id: string, revision: number, extra: Record<string, unknown> = {}) {
  return { schemaVersion: 3 as const, owner: "desktop-owner" as const, workspace, creationEpoch: "initial" as const, twin: { id, revision, name: "Twin", style: "", paused: false, creationId: "00000000-0000-4000-8000-000000000003", createdAt: 1, updatedAt: 1, ...extra } };
}

it("finds older Arabic lesson keys without rewriting owner data", () => {
  const {db}=open(), memory=createTwinSqliteMemory(db,fixtureGuard()), twinId=randomUUID();
  const saved=lesson("ما السعر؟", "19 USD");
  memory.initialize("workspace",twinId,1,profile("workspace",twinId,1),[saved]);
  db.exec("PRAGMA user_version=1");
  db.prepare("UPDATE twin_memory_keys SET key=? WHERE lesson_id=?").run(saved.question,saved.id);
  expect(memory.hostMatches("workspace",twinId,1,"ما السعر").map(x=>x.answer)).toEqual(["19 USD"]);
  expect(memory.hostMatches("workspace",twinId,1,"ما السعر؟").map(x=>x.answer)).toEqual(["19 USD"]);
  db.close();
});

it("looks up legacy Arabic question and alias suffixes without rewriting v1 keys", () => {
  const { db, path } = open(), guard = fixtureGuard(), twinId = randomUUID();
  const saved = { ...lesson("ما السعر؟؟", "19 USD"), aliases: ["ما التكلفة ؟!؟؟"] };
  createTwinSqliteMemory(db, guard).initialize("workspace", twinId, 1, profile("workspace", twinId, 1), [saved]);
  db.exec("PRAGMA user_version=1; DELETE FROM twin_memory_keys");
  for (const key of [saved.question, ...saved.aliases]) db.prepare("INSERT INTO twin_memory_keys VALUES(?,?)").run(key, saved.id);
  const payload = db.prepare("SELECT payload FROM twin_memory_lessons").get();
  db.close();
  const reopened = new DatabaseSync(path), memory = createTwinSqliteMemory(reopened, guard);
  expect(() => memory.exact("other", twinId, saved.question)).toThrow(TwinMemoryRevisionConflict);
  expect(() => memory.save("workspace", twinId, 1, lesson("ما التكلفة"))).toThrow(TwinMemoryDuplicateQuestion);
  expect(reopened.prepare("PRAGMA user_version").get()?.user_version).toBe(1);
  expect(reopened.prepare("SELECT key FROM twin_memory_keys").all().map(row => row.key)).toEqual(expect.arrayContaining([saved.question, ...saved.aliases]));
  for (const question of [saved.question, ...saved.aliases, "ما السعر", "ما التكلفة"]) {
    expect(memory.exact("workspace", twinId, question)?.id).toBe(saved.id);
    expect(memory.hostMatches("workspace", twinId, 1, question)).toEqual([saved]);
  }
  expect(reopened.prepare("SELECT payload FROM twin_memory_lessons").get()).toEqual(payload);
  expect(reopened.prepare("PRAGMA user_version").get()?.user_version).toBe(1);
  expect(reopened.prepare("SELECT key FROM twin_memory_keys").all().map(row => row.key)).toEqual(expect.arrayContaining([saved.question, ...saved.aliases]));
  reopened.close();
  const next = new DatabaseSync(path), reader = createTwinSqliteMemory(next, guard);
  expect(reader.exact("workspace", twinId, "ما التكلفة")?.id).toBe(saved.id);
  expect(next.prepare("SELECT total_changes() AS n").get()?.n).toBe(0);
  next.close();
});

it("keeps v1 profiles and punctuation-separated questions unchanged during inspection", () => {
  const { db, path } = open(), twinId = randomUUID(), guard = fixtureGuard();
  const saved = lesson("ما السعر؟ ؟", "19 USD");
  const memory = createTwinSqliteMemory(db, guard);
  memory.initialize("workspace", twinId, 1, profile("workspace", twinId, 1), [saved]);
  expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(1);
  db.prepare("UPDATE twin_memory_keys SET key=? WHERE lesson_id=?").run(saved.question, saved.id);
  const before = readFileSync(path);
  expect(memory.profile("workspace")?.twinId).toBe(twinId);
  expect(memory.exact("workspace", twinId, "ما السعر")).toBeUndefined();
  expect(memory.exact("workspace", twinId, saved.question)?.id).toBe(saved.id);
  expect(memory.hostMatches("workspace", twinId, 1, "ما السعر")).toEqual([]);
  expect(readFileSync(path).equals(before)).toBe(true);
  expect(memory.save("workspace", twinId, 1, lesson("ما السعر", "29 USD"))).toBe(2);
  expect(memory.exact("workspace", twinId, "ما السعر")?.answer).toBe("29 USD");
  db.close();
});

it("counts a legacy question and its punctuation aliases once without matching longer phrases", () => {
  const { db } = open(), twinId = randomUUID(), memory = createTwinSqliteMemory(db, fixtureGuard());
  const saved = { ...lesson("ما السعر؟", "19 USD"), aliases: ["ما السعر？？؟", "ما السعر ؟!。؟"] };
  const other = lesson("ما السعر للطلاب؟", "9 USD");
  memory.initialize("workspace", twinId, 1, profile("workspace", twinId, 1), [saved, other]);
  db.exec("DELETE FROM twin_memory_keys");
  const put = db.prepare("INSERT INTO twin_memory_keys VALUES(?,?)");
  for (const key of [saved.question, ...saved.aliases]) put.run(key, saved.id);
  put.run(other.question, other.id);
  expect(memory.exact("workspace", twinId, "ما السعر")?.answer).toBe("19 USD");
  expect(memory.hostMatches("workspace", twinId, 1, "ما السعر")).toEqual([saved]);
  expect(memory.exact("workspace", twinId, "ما السعر للطلاب")?.answer).toBe("9 USD");
  expect(memory.exact("workspace", twinId, "ما السعر؟ ؟")).toBeUndefined();
  db.close();
});

it("keeps both legacy Arabic lessons when canonical keys collide", () => {
  const { db } = open(), twinId = randomUUID(), guard = fixtureGuard();
  const lessons = [lesson("ما السعر؟؟", "19 USD"), lesson("ما السعر", "29 USD")];
  createTwinSqliteMemory(db, guard).initialize("workspace", twinId, 1, profile("workspace", twinId, 1), lessons);
  db.exec("PRAGMA user_version=1");
  db.prepare("UPDATE twin_memory_keys SET key=? WHERE lesson_id=?").run(lessons[0]!.question, lessons[0]!.id);
  const memory = createTwinSqliteMemory(db, guard);
  expect(() => memory.exact("workspace", twinId, "ما السعر؟؟")).toThrow("Twin knowledge is ambiguous");
  expect(memory.hostMatches("workspace", twinId, 1, "ما السعر")).toHaveLength(2);
  memory.forget("workspace", twinId, 1, lessons[0]!.id);
  expect(memory.exact("workspace", twinId, "ما السعر؟؟")?.answer).toBe("29 USD");
  db.close();
});

it("does not open an unrelated or newer database as Twin memory", () => {
  const unrelated = open().db;
  unrelated.exec("CREATE TABLE other_data (value TEXT); INSERT INTO other_data VALUES ('keep')");
  expect(() => createTwinSqliteMemory(unrelated, fixtureGuard())).toThrow("Invalid Twin memory database");
  expect(unrelated.prepare("SELECT value FROM other_data").get()?.value).toBe("keep");
  unrelated.close();
  const newer = open().db;
  newer.exec("PRAGMA application_id=1398030932; PRAGMA user_version=3");
  expect(() => createTwinSqliteMemory(newer, fixtureGuard())).toThrow("Unsupported Twin memory version");
  newer.close();
});

it("enables durable writes and deletion for an existing connection", () => {
  const { db } = open();
  db.exec("PRAGMA synchronous=OFF; PRAGMA secure_delete=OFF; PRAGMA foreign_keys=OFF");
  const memory = createTwinSqliteMemory(db, fixtureGuard());
  expect(db.prepare("PRAGMA synchronous").get()?.synchronous).toBe(2);
  expect(db.prepare("PRAGMA secure_delete").get()?.secure_delete).toBe(1);
  expect(db.prepare("PRAGMA foreign_keys").get()?.foreign_keys).toBe(1);
  db.exec("PRAGMA synchronous=OFF");
  expect(() => memory.profile("workspace")).toThrow("Twin memory schema changed");
  db.close();
});

it("does not report a quiet recovery state when a reservation appears during the check", () => {
  const { db } = open(), guard = fixtureGuard();
  let checks = 0;
  const memory = createTwinSqliteMemory(db, { ...guard, reservation: () => ++checks === 1 ? undefined : {
    previous: undefined, next: randomUUID(), memoryId: randomUUID(), digest: "a".repeat(64), withdrawals: [], changeset: new Uint8Array([1]),
  } });
  expect(() => memory.recover("workspace", () => true)).toThrow("Twin mutation requires recovery");
  db.close();
});

it("does not return a lesson page if owner access is revoked while it is prepared", () => {
  const { db } = open(), memory = createTwinSqliteMemory(db, fixtureGuard()), twinId = randomUUID();
  memory.initialize("workspace", twinId, 1, profile("workspace", twinId, 1), [lesson("When is delivery?")]);
  let checks = 0;
  expect(() => memory.page("workspace", twinId, 10, () => ++checks === 1)).toThrow("Owner access required");
  db.close();
});

it("requires owner authorization for automatic learning and rotates consent on re-enable", () => {
  const { db } = open(), memory = createTwinSqliteMemory(db, fixtureGuard()), twinId = randomUUID();
  expect(() => memory.initialize("workspace", twinId, 1, profile("workspace", twinId, 1), [], { enabled: true })).toThrow("Learning scope not authorized");
  memory.initialize("workspace", twinId, 1, profile("workspace", twinId, 1), []);
  expect(() => memory.setLearningScope("workspace", twinId, 1, true, () => false)).toThrow("Learning scope not authorized");
  const enabled = memory.setLearningScope("workspace", twinId, 1, true, () => true);
  expect(enabled.revision).toBe(2);
  expect(enabled.epoch).toBeTruthy();
  expect(memory.setLearningScope("workspace", twinId, 2, true, () => false)).toEqual(enabled);
  expect(memory.setLearningScope("workspace", twinId, 2, false, () => false)).toEqual({ revision: 3, enabled: false });
  const again = memory.setLearningScope("workspace", twinId, 3, true, () => true);
  expect(again.epoch).not.toBe(enabled.epoch);
  expect(memory.learningScope("workspace", twinId)).toEqual({ enabled: true, epoch: again.epoch });
  db.close();
});

it("does not authorize learning if the source is revoked during verification", () => {
  const { db } = open(), base = fixtureGuard(), twinId = randomUUID();
  let allowed = true;
  const memory = createTwinSqliteMemory(db, { ...base, allowsSource: (id, source) => allowed && base.allowsSource(id, source) });
  memory.initialize("workspace", twinId, 1, profile("workspace", twinId, 1, { controls: { sourceIds: ["source-a"], phone: false, delegations: [] } }), []);
  expect(memory.mayLearnFrom("workspace", twinId, "source-a", () => { allowed = false; return true; })).toBe(false);
  db.close();
});

it("requires current owner and consent to enable phone access and rolls back a revoked grant", () => {
  const { db } = open(), memory = createTwinSqliteMemory(db, fixtureGuard()), twinId = randomUUID();
  memory.initialize("workspace", twinId, 1, profile("workspace", twinId, 1), []);
  expect(() => memory.setPhone("workspace", twinId, 1, true, () => false, () => true)).toThrow("Owner access required");
  expect(() => memory.setPhone("workspace", twinId, 1, true, () => true, () => false)).toThrow("Phone access not authorized");
  let checks = 0;
  expect(() => memory.setPhone("workspace", twinId, 1, true, () => true, () => ++checks === 1)).toThrow("Phone access not authorized");
  expect(memory.profile("workspace")?.revision).toBe(1);
  expect(memory.profile("workspace")?.profile.twin?.controls?.phone).not.toBe(true);
  expect(memory.setPhone("workspace", twinId, 1, true, () => true, () => true)).toEqual({ revision: 2, phoneConfigured: true });
  expect(memory.profile("workspace")?.profile.twin?.controls?.phone).toBe(true);
  expect(memory.setPhone("workspace", twinId, 2, true, () => true, () => false)).toEqual({ revision: 2, phoneConfigured: true });
  expect(memory.setPhone("workspace", twinId, 2, false, () => true, () => false)).toEqual({ revision: 3, phoneConfigured: false });
  expect(memory.profile("workspace")?.profile.twin?.controls?.phone).toBe(false);
  db.close();
});

it("requires a current room grant for manual lessons and removes it when a lesson changes", () => {
  const { db } = open(), memory = createTwinSqliteMemory(db, fixtureGuard()), twinId = randomUUID();
  const manual = lesson("When is delivery?"), conversation = { ...lesson("What is the return window?"), origin: { thread: "thread", message: "message", digest: "a".repeat(64) } } satisfies SqliteTwinLesson;
  memory.initialize("workspace", twinId, 1, profile("workspace", twinId, 1), [manual, conversation]);
  expect(() => memory.setDelegation("workspace", twinId, 1, "room-a", conversation.id, true, () => true, () => true)).toThrow("Lesson not authorized for room access");
  expect(() => memory.setDelegation("workspace", twinId, 1, "room-a", manual.id, true, () => false, () => true)).toThrow("Owner access required");
  let checks = 0;
  expect(() => memory.setDelegation("workspace", twinId, 1, "room-a", manual.id, true, () => true, grant => /^[a-f0-9]{64}$/u.test(grant.digest) && ++checks === 1)).toThrow("Room access not authorized");
  expect(memory.profile("workspace")?.revision).toBe(1);
  expect(memory.setDelegation("workspace", twinId, 1, "room-a", manual.id, true, () => true, () => true)).toEqual({ revision: 2, roomConfigured: true });
  expect(memory.profile("workspace")?.profile.twin?.controls?.delegations).toEqual([{ room: "room-a", lesson: manual.id }]);
  expect(memory.save("workspace", twinId, 2, { ...manual, answer: "Monday." })).toBe(3);
  expect(memory.profile("workspace")?.profile.twin?.controls?.delegations).toEqual([]);
  db.close();
});

it("requires current source proof and a valid scope epoch before automatic scanning", () => {
  const { db } = open(), memory = createTwinSqliteMemory(db, fixtureGuard()), twinId = randomUUID();
  const controls = { sourceIds: ["selected"], phone: false, delegations: [] };
  memory.initialize("workspace", twinId, 1, profile("workspace", twinId, 1, { controls }), [], { enabled: true, verify: () => true });
  expect(memory.mayLearnFrom("workspace", twinId, "selected", (_source, scope) => scope.selected)).toBe(true);
  expect(memory.mayLearnFrom("workspace", twinId, "automatic", () => true)).toBe(false);
  const enabled = memory.setLearningScope("workspace", twinId, 1, true, () => true);
  expect(memory.mayLearnFrom("workspace", twinId, "automatic", (_source, scope) => scope.automaticEpoch === enabled.epoch)).toBe(true);
  expect(memory.mayLearnFrom("workspace", twinId, "automatic", () => false)).toBe(false);
  expect(memory.forgetSource("workspace", twinId, 2, "automatic", () => true)).toEqual({ revision: 3, removed: 0 });
  expect(memory.mayLearnFrom("workspace", twinId, "automatic", () => true)).toBe(false);
  memory.updateProfile("workspace", twinId, 3, profile("workspace", twinId, 3, { controls, paused: true }));
  expect(memory.mayLearnFrom("workspace", twinId, "selected", () => true)).toBe(false);
  expect(() => memory.exact("workspace", twinId, "Any question?")).toThrow("Twin paused");
  db.close();
});

it("does not let an ordinary profile edit grant external access or learning sources", () => {
  const { db } = open(), memory = createTwinSqliteMemory(db, fixtureGuard()), twinId = randomUUID(), saved = lesson("When is delivery?");
  const controls = { sourceIds: [], phone: false, delegations: [] };
  memory.initialize("workspace", twinId, 1, profile("workspace", twinId, 1, { controls }), [saved]);
  const widened = { ...controls, sourceIds: ["source-a"], delegations: [{ room: "external-room", lesson: saved.id }] };
  expect(() => memory.updateProfile("workspace", twinId, 1, profile("workspace", twinId, 1, { controls: widened }))).toThrow("Twin permissions require separate authorization");
  expect(memory.profile("workspace")?.profile.twin?.controls).toEqual(controls);
  db.close();
});

it("rejects changed schema instead of repairing a missing index or accepting triggers", () => {
  const { db, path } = open();
  const memory = createTwinSqliteMemory(db, fixtureGuard());
  const id = randomUUID();
  memory.initialize("workspace", id, 1, profile("workspace", id, 1), []);
  db.exec("CREATE TEMP TABLE twin_memory_profile (singleton INTEGER)");
  expect(() => memory.profile("workspace")).toThrow("Twin memory schema changed");
  db.exec("DROP TABLE temp.twin_memory_profile");
  expect(() => createTwinSqliteMemory(db, fixtureGuard())).not.toThrow();
  const protectedMemory = createTwinSqliteMemory(db, fixtureGuard());
  db.exec("CREATE TRIGGER sqliteXrogue AFTER INSERT ON twin_memory_lessons BEGIN DELETE FROM twin_memory_lessons; END");
  expect(() => protectedMemory.profile("workspace")).toThrow("Twin memory schema changed");
  db.close();
  const reopened = new DatabaseSync(path);
  expect(() => createTwinSqliteMemory(reopened, fixtureGuard())).toThrow("Invalid Twin memory schema");
  reopened.exec("DROP TRIGGER sqliteXrogue; DROP INDEX twin_memory_order");
  expect(() => createTwinSqliteMemory(reopened, fixtureGuard())).toThrow("Invalid Twin memory schema");
  expect(reopened.prepare("SELECT name FROM sqlite_master WHERE name='twin_memory_order'").get()).toBeUndefined();
  reopened.close();
});

it("screens owner text without treating technical identifiers and numbers as payment data", () => {
  const { db } = open();
  const memory = createTwinSqliteMemory(db, fixtureGuard());
  const id = "00000000-0000-4000-8000-000000000002";
  const metadata = profile("workspace", id, 1, { createdAt: 4111111111111111 });
  expect(containsTwinCredential(JSON.stringify(metadata))).toBe(true);
  memory.initialize("workspace", id, 1, metadata, []);
  expect(memory.profile("workspace")?.twinId).toBe(id);
  db.close();
});

it("migrates approved aliases atomically and isolates workspace ownership", () => {
  const { db } = open();
  const memory = createTwinSqliteMemory(db, fixtureGuard());
  const first = { ...lesson("When does delivery arrive?"), aliases: ["When will delivery arrive?"] };
  memory.initialize("workspace-a", "00000000-0000-4000-8000-000000000001", 7, profile("workspace-a", "00000000-0000-4000-8000-000000000001", 7, { name: "Owner" }), [first]);
  expect(memory.exact("workspace-a", "00000000-0000-4000-8000-000000000001", "When will delivery arrive?")?.id).toBe(first.id);
  expect(memory.profile("workspace-a")?.revision).toBe(7);
  expect(() => memory.profile("workspace-b")).toThrow(TwinMemoryRevisionConflict);
  expect(() => memory.exact("workspace-b", "00000000-0000-4000-8000-000000000001", first.question)).toThrow(TwinMemoryRevisionConflict);
  expect(() => memory.initialize("workspace-a", "00000000-0000-4000-8000-000000000001", 7, profile("workspace-a", "00000000-0000-4000-8000-000000000001", 7), [])).toThrow();
  expect(memory.exact("workspace-a", "00000000-0000-4000-8000-000000000001", first.question)?.answer).toBe(first.answer);
  db.close();
});

it("rolls back duplicate aliases and stale writers without losing data", () => {
  const { db, path } = open();
  const first = lesson("When does delivery arrive?");
  const memory = createTwinSqliteMemory(db, fixtureGuard());
  memory.initialize("workspace", "00000000-0000-4000-8000-000000000002", 1, profile("workspace", "00000000-0000-4000-8000-000000000002", 1), [first]);
  const secondDb = new DatabaseSync(path);
  const concurrent = createTwinSqliteMemory(secondDb, fixtureGuard());
  const second = lesson("When is pickup?");
  expect(memory.save("workspace", "00000000-0000-4000-8000-000000000002", 1, second)).toBe(2);
  expect(memory.profile("workspace")?.profile.twin?.revision).toBe(2);
  const badProfile = { ...profile("workspace", "00000000-0000-4000-8000-000000000002", 2), creationEpoch: randomUUID() };
  expect(() => memory.updateProfile("workspace", "00000000-0000-4000-8000-000000000002", 2, badProfile)).toThrow(TwinMemoryRevisionConflict);
  expect(() => concurrent.save("workspace", "00000000-0000-4000-8000-000000000002", 1, lesson("When is billing?"))).toThrow(TwinMemoryRevisionConflict);
  expect(() => concurrent.save("workspace", "00000000-0000-4000-8000-000000000002", 2, { ...lesson("When does delivery arrive?"), answer: "Monday." })).toThrow(TwinMemoryDuplicateQuestion);
  expect(memory.profile("workspace")?.revision).toBe(2);
  expect(memory.exact("workspace", "00000000-0000-4000-8000-000000000002", first.question)?.answer).toBe(first.answer);
  expect(memory.forget("workspace", "00000000-0000-4000-8000-000000000002", 2, first.id)).toBe(3);
  expect(memory.exact("workspace", "00000000-0000-4000-8000-000000000002", first.question)).toBeUndefined();
  db.close(); secondDb.close();
});

it("preserves conflicting legacy lessons while refusing an ambiguous lookup", () => {
  const { db } = open();
  const memory = createTwinSqliteMemory(db, fixtureGuard());
  const a = lesson("When does delivery arrive?", "Friday.");
  const b = lesson("When does delivery arrive?", "Monday.");
  memory.initialize("workspace", "00000000-0000-4000-8000-000000000002", 1, profile("workspace", "00000000-0000-4000-8000-000000000002", 1), [a, b]);
  expect(memory.page("workspace", "00000000-0000-4000-8000-000000000002", 10, () => true).items).toHaveLength(2);
  expect(() => memory.exact("workspace", "00000000-0000-4000-8000-000000000002", a.question)).toThrow("Twin knowledge is ambiguous");
  memory.forget("workspace", "00000000-0000-4000-8000-000000000002", 1, b.id);
  expect(memory.exact("workspace", "00000000-0000-4000-8000-000000000002", a.question)?.answer).toBe("Friday.");
  db.close();
});

it("leaves no profile or lessons after a failed legacy import", () => {
  const { db } = open();
  const memory = createTwinSqliteMemory(db, fixtureGuard());
  const good = lesson("When does delivery arrive?");
  const invalid = { ...lesson("When is pickup?"), source: "imported" } as unknown as SqliteTwinLesson;
  expect(() => memory.initialize("workspace", "00000000-0000-4000-8000-000000000002", 1, profile("workspace", "00000000-0000-4000-8000-000000000002", 1), [good, invalid])).toThrow();
  expect(memory.profile("workspace")).toBeUndefined();
  expect(db.prepare("SELECT count(*) AS n FROM twin_memory_lessons").get()?.n).toBe(0);
  memory.initialize("workspace", "00000000-0000-4000-8000-000000000002", 1, profile("workspace", "00000000-0000-4000-8000-000000000002", 1), [good]);
  expect(memory.exact("workspace", "00000000-0000-4000-8000-000000000002", good.question)?.id).toBe(good.id);
  db.close();
});

it("refuses recognized credentials without committing the profile or partial migration", () => {
  const { db } = open();
  const memory = createTwinSqliteMemory(db, fixtureGuard());
  const safe = lesson("When is delivery?");
  const sensitive = lesson("What is the one-time code?", "OTP: 123456");
  expect(() => memory.initialize("workspace", "00000000-0000-4000-8000-000000000002", 1, profile("workspace", "00000000-0000-4000-8000-000000000002", 1), [safe, sensitive])).toThrow(TwinMemorySensitiveContent);
  expect(memory.profile("workspace")).toBeUndefined();
  expect(db.prepare("SELECT count(*) AS n FROM twin_memory_lessons").get()?.n).toBe(0);
  memory.initialize("workspace", "00000000-0000-4000-8000-000000000002", 1, profile("workspace", "00000000-0000-4000-8000-000000000002", 1), [safe]);
  expect(() => memory.save("workspace", "00000000-0000-4000-8000-000000000002", 1, sensitive)).toThrow(TwinMemorySensitiveContent);
  expect(() => memory.updateProfile("workspace", "00000000-0000-4000-8000-000000000002", 1, profile("workspace", "00000000-0000-4000-8000-000000000002", 1, { style: "OTP: 123456" }))).toThrow(TwinMemorySensitiveContent);
  expect(memory.profile("workspace")?.revision).toBe(1);
  db.close();
});

it("retains source identifiers for cleanup when a stored answer becomes sensitive", () => {
  const { db } = open(), memory = createTwinSqliteMemory(db, fixtureGuard()), id = randomUUID();
  const origin = { thread: "source-a", message: "message-a", digest: "a".repeat(64) };
  const sourced = { ...lesson("When is the inspection?", "Friday afternoon."), origin };
  memory.initialize("workspace", id, 1, profile("workspace", id, 1), [sourced]);
  const remove = addHeldSecretScrubber(text => text.replaceAll(sourced.answer, "[held]"));
  try {
    expect(memory.hostSources("workspace")).toEqual([origin]);
    expect(memory.hostMatches("workspace", id, 1, sourced.question)).toEqual([]);
  } finally { remove(); db.close(); }
});

it("refuses recognized secrets found in stored content on reads", () => {
  const { db } = open();
  const memory = createTwinSqliteMemory(db, fixtureGuard());
  const id = "00000000-0000-4000-8000-000000000002";
  const safe = lesson("When is delivery?");
  memory.initialize("workspace", id, 1, profile("workspace", id, 1), [safe]);
  db.prepare("UPDATE twin_memory_lessons SET payload=? WHERE id=?").run(JSON.stringify({ ...safe, answer: "OTP: 123456" }), safe.id);
  expect(() => memory.exact("workspace", id, safe.question)).toThrow(TwinMemorySensitiveContent);
  expect(() => memory.page("workspace", id, 10, () => true)).toThrow(TwinMemorySensitiveContent);
  db.prepare("UPDATE twin_memory_profile SET profile=?").run(JSON.stringify(profile("workspace", id, 1, { style: "OTP: 123456" })));
  expect(() => memory.profile("workspace")).toThrow(TwinMemorySensitiveContent);
  db.close();
});

it("does not return a lesson through a corrupted question or source index", () => {
  const { db } = open();
  const memory = createTwinSqliteMemory(db, fixtureGuard()), id = randomUUID();
  const safe = lesson("When is delivery?");
  memory.initialize("workspace", id, 1, profile("workspace", id, 1), [safe]);
  db.prepare("INSERT INTO twin_memory_keys(key,lesson_id) VALUES(?,?)").run("another question", safe.id);
  expect(() => memory.exact("workspace", id, "another question")).toThrow("Invalid Twin lesson index");
  db.prepare("UPDATE twin_memory_lessons SET source_thread=? WHERE id=?").run("unproven-source", safe.id);
  expect(() => memory.exact("workspace", id, safe.question)).toThrow("Invalid Twin lesson index");
  expect(() => memory.page("workspace", id, 10, () => true)).toThrow("Invalid Twin lesson index");
  db.close();
});

it("withdraws every indexed alias of a source in one revision", () => {
  const { db } = open();
  const memory = createTwinSqliteMemory(db, fixtureGuard());
  const source = { ...lesson("When does delivery arrive?"), aliases: ["When will delivery arrive?"],
    origin: { thread: "source-a", message: "message-a", digest: "a".repeat(64) } } satisfies SqliteTwinLesson;
  const manual = lesson("When is pickup?");
  const controls = { sourceIds: ["source-a"], phone: false, delegations: [{ room: "room-a", lesson: source.id }, { room: "room-a", lesson: manual.id }] };
  memory.initialize("workspace", "00000000-0000-4000-8000-000000000002", 1, profile("workspace", "00000000-0000-4000-8000-000000000002", 1, { controls }), [source, manual]);
  expect(memory.forgetSource("workspace", "00000000-0000-4000-8000-000000000002", 1, "source-a", () => true)).toEqual({ revision: 2, removed: 1 });
  expect(memory.exact("workspace", "00000000-0000-4000-8000-000000000002", source.question)).toBeUndefined();
  expect(memory.exact("workspace", "00000000-0000-4000-8000-000000000002", source.aliases[0])).toBeUndefined();
  expect(memory.exact("workspace", "00000000-0000-4000-8000-000000000002", manual.question)?.id).toBe(manual.id);
  expect(memory.profile("workspace")?.profile.twin?.controls).toEqual({ ...controls, sourceIds: [], delegations: [{ room: "room-a", lesson: manual.id }] });
  expect(memory.forgetSource("workspace", "00000000-0000-4000-8000-000000000002", 2, "source-a", () => true)).toEqual({ revision: 2, removed: 0 });
  expect(memory.profile("workspace")?.revision).toBe(2);
  expect(memory.purgeWithdrawn("workspace")).toBe(1);
  expect(db.prepare("SELECT count(*) AS n FROM twin_memory_tokens WHERE lesson_id=?").get(source.id)?.n).toBe(0);
  db.close();
});

it("requires live source proof when saving or reading a conversation lesson", () => {
  const { db } = open(), memory = createTwinSqliteMemory(db, fixtureGuard()), twinId = randomUUID();
  memory.initialize("workspace", twinId, 1, profile("workspace", twinId, 1), []);
  const sourced = { ...lesson("When is delivery?"), origin: { thread: "source-a", message: "m", digest: "a".repeat(64) } } satisfies SqliteTwinLesson;
  expect(() => memory.save("workspace", twinId, 1, sourced)).toThrow("Source ownership not verified");
  expect(() => memory.save("workspace", twinId, 1, sourced, () => "revoked")).toThrow("Source ownership not verified");
  expect(memory.save("workspace", twinId, 1, sourced, (origin, context) => origin.digest === sourced.origin.digest && !context.selected && context.purpose === "store" ? "verified" : "revoked")).toBe(2);
  expect(() => memory.exact("workspace", twinId, sourced.question)).toThrow("Twin source verification pending");
  expect(() => memory.exact("workspace", twinId, sourced.question, () => "pending")).toThrow("Twin source verification pending");
  expect(memory.exact("workspace", twinId, sourced.question, () => "revoked")).toBeUndefined();
  expect(memory.exact("workspace", twinId, sourced.question, (_origin, context) => context.purpose === "retrieve" && !context.paused ? "verified" : "revoked")?.id).toBe(sourced.id);
  expect(memory.page("workspace", twinId, 10, () => true)).toMatchObject({ items: [], verificationPending: true });
  const verify = (_origin: typeof sourced.origin, context: { purpose: string }) => context.purpose === "view" ? "verified" as const : "revoked" as const;
  expect(memory.page("workspace", twinId, 10, () => true, undefined, verify)).toMatchObject({ items: [], verificationPending: true });
  expect(memory.page("workspace", twinId, 10, () => true, undefined, verify, () => "a".repeat(64)).items[0]?.id).toBe(sourced.id);
  let witnessReads = 0;
  expect(() => memory.page("workspace", twinId, 10, () => true, undefined, verify, () => (++witnessReads === 1 ? "a" : "b").repeat(64))).toThrow("Twin source verification pending");
  expect(() => memory.save("workspace", twinId, 2, { ...sourced, origin: "manual" })).toThrow("Lesson source changed");
  db.close();
});

it("keeps source identity intact when a verifier mutates its argument", () => {
  const { db } = open(), memory = createTwinSqliteMemory(db, fixtureGuard()), twinId = randomUUID();
  memory.initialize("workspace", twinId, 1, profile("workspace", twinId, 1), []);
  const sourced = { ...lesson("When is delivery?"), origin: { thread: "source-a", message: "m", digest: "a".repeat(64) } } satisfies SqliteTwinLesson;
  const mutate = (origin: { thread: string }) => { origin.thread = "other-source"; return "verified" as const; };
  expect(memory.save("workspace", twinId, 1, sourced, mutate)).toBe(2);
  expect(memory.exact("workspace", twinId, sourced.question, mutate)?.origin).toEqual(sourced.origin);
  expect(memory.page("workspace", twinId, 10, () => true, undefined, mutate, () => "a".repeat(64)).items[0]?.origin).toEqual(sourced.origin);
  expect(memory.forgetSource("workspace", twinId, 2, "source-a", () => true).removed).toBe(1);
  db.close();
});

it("does not return a sourced lesson when its source is revoked during verification", () => {
  const { db } = open(), base = fixtureGuard(), twinId = randomUUID();
  let allowed = true;
  const memory = createTwinSqliteMemory(db, { ...base, allowsSource: (id, source) => allowed && base.allowsSource(id, source) });
  const sourced = { ...lesson("When is delivery?"), origin: { thread: "source-a", message: "m", digest: "a".repeat(64) } } satisfies SqliteTwinLesson;
  memory.initialize("workspace", twinId, 1, profile("workspace", twinId, 1), [sourced]);
  const revoke = () => { allowed = false; return "verified" as const; };
  expect(memory.exact("workspace", twinId, sourced.question, revoke)).toBeUndefined();
  allowed = true;
  expect(memory.page("workspace", twinId, 10, () => true, undefined, revoke, () => "a".repeat(64)).items).toEqual([]);
  db.close();
});

it("does not save a sourced lesson when its source is revoked during verification", () => {
  const { db } = open(), base = fixtureGuard(), twinId = randomUUID();
  let allowed = true;
  const memory = createTwinSqliteMemory(db, { ...base, allowsSource: (id, source) => allowed && base.allowsSource(id, source) });
  memory.initialize("workspace", twinId, 1, profile("workspace", twinId, 1), []);
  const sourced = { ...lesson("When is delivery?"), origin: { thread: "source-a", message: "m", digest: "a".repeat(64) } } satisfies SqliteTwinLesson;
  expect(() => memory.save("workspace", twinId, 1, sourced, () => { allowed = false; return "verified"; })).toThrow("Source access withdrawn");
  expect(memory.profile("workspace")?.revision).toBe(1);
  db.close();
});

it("withholds external candidates when a source is revoked during authorization", () => {
  const { db } = open(), base = fixtureGuard(), twinId = randomUUID();
  let allowed = true;
  const memory = createTwinSqliteMemory(db, { ...base, allowsSource: (id, source) => allowed && base.allowsSource(id, source) });
  const sourced = { ...lesson("Chính sách giao hàng trong 3 ngày?"), allowProvider: true as const, origin: { thread: "source-a", message: "m", digest: "a".repeat(64) } } satisfies SqliteTwinLesson;
  memory.initialize("workspace", twinId, 1, profile("workspace", twinId, 1), [sourced]);
  const proof = () => ({ status: "verified" as const, witness: "b".repeat(64) });
  const revoke = () => { allowed = false; return true; };
  const audience = () => ({ binding: "a".repeat(64), allowedLessonIds: [sourced.id] });
  const question = "chinh sach giao hang 3 ngay?";
  expect(() => memory.providerConversationLesson("workspace", twinId, 1, sourced.id, () => true, revoke, proof)).toThrow("Twin candidate unavailable");
  allowed = true;
  expect(() => memory.candidatesForProvider("workspace", twinId, question, "recipient", "recipient-a", audience, revoke, proof)).toThrow("Twin candidate unavailable");
  allowed = true;
  const ready = memory.candidatesForProvider("workspace", twinId, question, "recipient", "recipient-a", audience, () => true, proof);
  expect(ready.status).toBe("ready");
  expect(() => memory.resolveCandidateForProvider("workspace", twinId, question, "recipient", "recipient-a", ready.candidates[0]!.handle, audience, revoke, proof)).toThrow("Twin candidate unavailable");
  db.close();
});

it("requires current source, provider and recipient grants for an external conversation lesson", () => {
  const { db } = open(), memory = createTwinSqliteMemory(db, fixtureGuard()), twinId = randomUUID();
  const source = { ...lesson("When is delivery?"), allowProvider: true as const,
    origin: { thread: "source-a", message: "m", digest: "a".repeat(64) } } satisfies SqliteTwinLesson;
  memory.initialize("workspace", twinId, 1, profile("workspace", twinId, 1), [source]);
  const allow = () => true, proof = () => ({ status: "verified" as const, witness: "a".repeat(64) });
  expect(() => memory.providerConversationLesson("workspace", twinId, 1, source.id, () => false, allow, proof)).toThrow("Recipient access not authorized");
  expect(memory.providerConversationLesson("workspace", twinId, 1, source.id, allow, () => false, proof)).toBeUndefined();
  expect(memory.providerConversationLesson("workspace", twinId, 1, source.id, allow, allow, () => ({ status: "revoked" }))).toBeUndefined();
  expect(() => memory.providerConversationLesson("workspace", twinId, 1, source.id, allow, allow, () => ({ status: "pending" }))).toThrow("Twin source verification pending");
  expect(memory.providerConversationLesson("workspace", twinId, 1, source.id, allow, allow, (_origin, context) => context.purpose === "external" && context.twinId === twinId && context.lessonId === source.id && context.revision === 1 && context.question === source.question && context.answer === source.answer ? proof() : { status: "revoked" })?.lesson.answer).toBe(source.answer);
  expect(() => memory.providerConversationLesson("workspace", twinId, 2, source.id, allow, allow, proof)).toThrow(TwinMemoryRevisionConflict);
  memory.forgetSource("workspace", twinId, 1, "source-a", () => true);
  expect(memory.providerConversationLesson("workspace", twinId, 2, source.id, allow, allow, proof)).toBeUndefined();
  db.close();
});

it("requires fresh provider consent when lesson content changes", () => {
  const { db } = open(), memory = createTwinSqliteMemory(db, fixtureGuard()), twinId = randomUUID(), saved = lesson("When is delivery?");
  memory.initialize("workspace", twinId, 1, profile("workspace", twinId, 1), []);
  const shared = { ...saved, allowProvider: true as const };
  expect(() => memory.save("workspace", twinId, 1, shared)).toThrow("Provider access not authorized");
  let checks = 0;
  expect(() => memory.save("workspace", twinId, 1, shared, undefined, () => ++checks === 1)).toThrow("Provider access not authorized");
  expect(memory.profile("workspace")?.revision).toBe(1);
  expect(memory.save("workspace", twinId, 1, shared, undefined, () => true)).toBe(2);
  expect(memory.exact("workspace", twinId, shared.question)!.updatedAt).toBeGreaterThan(shared.updatedAt);
  expect(() => memory.save("workspace", twinId, 2, { ...shared, answer: "Monday." })).toThrow("Provider access not authorized");
  expect(memory.exact("workspace", twinId, shared.question)?.answer).toBe(shared.answer);
  expect(memory.save("workspace", twinId, 2, { ...shared, answer: "Monday." }, undefined, () => true)).toBe(3);
  db.close();
});

it("uses bounded candidate retrieval and requires semantic verification and per-lesson consent", () => {
  const { db } = open(), memory = createTwinSqliteMemory(db, fixtureGuard()), twinId = randomUUID();
  const three = { ...lesson("Chính sách giao hàng trong 3 ngày?", "Trong ba ngày."), allowProvider: true as const };
  const five = { ...lesson("Chính sách giao hàng trong 5 ngày?", "Trong năm ngày."), allowProvider: true as const };
  const warranty = { ...lesson("Chính sách bảo hành trong 3 ngày?", "Bảo hành ba ngày."), allowProvider: true as const };
  memory.initialize("workspace", twinId, 1, profile("workspace", twinId, 1), [three, five, warranty]);
  const question = "chinh sach giao hang 3 ngay?", allow = () => true, owner = () => ({ binding: "a".repeat(64) }), recipient = () => ({ binding: "b".repeat(64), allowedLessonIds: [three.id] }), proof = () => ({ status: "verified" as const, witness: "c".repeat(64) });
  expect(() => memory.candidatesForProvider("workspace", twinId, question, "recipient", "recipient-a", () => undefined, allow, proof)).toThrow("Audience access not authorized");
  expect(() => memory.candidatesForProvider("workspace", twinId, question, "owner", "owner-a", () => Promise.resolve({}) as unknown as { binding: string }, allow, proof)).toThrow("Audience access not authorized");
  const result = memory.candidatesForProvider("workspace", twinId, question, "owner", "owner-a", owner, allow, proof);
  expect(result.status).toBe("ready");
  expect(result).toMatchObject({ requiresSemanticVerification: true });
  expect(result.candidates.map(item => item.question)).toEqual([three.question]);
  expect(result.candidates[0]).not.toHaveProperty("origin");
  expect(result.candidates[0]).not.toHaveProperty("aliases");
  const handle = result.candidates[0]!.handle;
  expect(memory.resolveCandidateForProvider("workspace", twinId, question, "owner", "owner-a", handle, owner, allow, proof).answer).toBe(three.answer);
  expect(() => memory.resolveCandidateForProvider("workspace", twinId, question, "owner", "owner-b", handle, owner, allow, proof)).toThrow("Twin candidate unavailable");
  expect(() => memory.resolveCandidateForProvider("workspace", twinId, "different question", "owner", "owner-a", handle, owner, allow, proof)).toThrow("Twin candidate unavailable");
  expect(memory.candidatesForProvider("workspace", twinId, question, "owner", "owner-a", owner, () => false, proof).status).toBe("permission_required");
  expect(memory.candidatesForProvider("workspace", twinId, question, "recipient", "recipient-a", recipient, () => false, proof).status).toBe("unavailable");
  const shared = memory.candidatesForProvider("workspace", twinId, question, "recipient", "recipient-a", recipient, allow, proof);
  expect(shared.candidates.map(item => item.question)).toEqual([three.question]);
  expect(() => memory.resolveCandidateForProvider("workspace", twinId, question, "recipient", "recipient-b", shared.candidates[0]!.handle, recipient, allow, proof)).toThrow("Twin candidate unavailable");
  expect(() => memory.resolveCandidateForProvider("workspace", twinId, question, "recipient", "recipient-a", shared.candidates[0]!.handle, () => ({ binding: "b".repeat(64), allowedLessonIds: [] }), allow, proof)).toThrow("Twin candidate unavailable");
  expect(() => memory.resolveCandidateForProvider("workspace", twinId, question, "recipient", "recipient-a", shared.candidates[0]!.handle, () => ({ binding: "d".repeat(64), allowedLessonIds: [three.id] }), allow, proof)).toThrow("Twin candidate unavailable");
  memory.forget("workspace", twinId, 1, three.id);
  expect(db.prepare("SELECT count(*) AS n FROM twin_memory_tokens WHERE lesson_id=?").get(three.id)?.n).toBe(0);
  expect(() => memory.resolveCandidateForProvider("workspace", twinId, question, "owner", "owner-a", handle, owner, allow, proof)).toThrow("Twin candidate unavailable");
  expect(memory.candidatesForProvider("workspace", twinId, question, "owner", "owner-a", owner, allow, proof).candidates).toEqual([]);
  db.close();
});

it("blocks candidate use while conversation source verification is pending", () => {
  const { db } = open(), memory = createTwinSqliteMemory(db, fixtureGuard()), twinId = randomUUID();
  const sourced = { ...lesson("Chính sách giao hàng trong 3 ngày?"), allowProvider: true as const,
    origin: { thread: "source-a", message: "m", digest: "a".repeat(64) } } satisfies SqliteTwinLesson;
  memory.initialize("workspace", twinId, 1, profile("workspace", twinId, 1), [sourced]);
  const allow = () => true;
  const result = memory.candidatesForProvider("workspace", twinId, "chinh sach giao hang 3 ngay?", "owner", "owner-a", () => ({ binding: "a".repeat(64) }), allow, () => ({ status: "pending" }));
  expect(result).toEqual({ status: "verification_pending", candidates: [] });
  const owner = () => ({ binding: "a".repeat(64) }), verified = () => ({ status: "verified" as const, witness: "b".repeat(64) });
  const ready = memory.candidatesForProvider("workspace", twinId, "chinh sach giao hang 3 ngay?", "owner", "owner-a", owner, allow, verified);
  expect(ready.status).toBe("ready");
  expect(JSON.stringify(ready)).not.toContain("source-a");
  expect(() => memory.resolveCandidateForProvider("workspace", twinId, "chinh sach giao hang 3 ngay?", "owner", "owner-a", ready.candidates[0]!.handle, owner, allow, () => ({ status: "verified", witness: "c".repeat(64) }))).toThrow("Twin candidate unavailable");
  db.close();
});

it("does not combine unrelated words from different approved questions into a match", () => {
  const { db } = open(), memory = createTwinSqliteMemory(db, fixtureGuard()), twinId = randomUUID();
  const saved = { ...lesson("Phí giao hàng nội thành?"), aliases: ["Cước vận chuyển khu vực trung tâm?"], allowProvider: true as const };
  memory.initialize("workspace", twinId, 1, profile("workspace", twinId, 1), [saved]);
  const result = memory.candidatesForProvider("workspace", twinId, "phi van?", "owner", "owner-a", () => ({ binding: "a".repeat(64) }), () => true, () => ({ status: "verified", witness: "b".repeat(64) }));
  expect(result).toEqual({ status: "no_match", candidates: [] });
  db.close();
});

it("does not let private lessons outside a recipient grant influence candidate search", () => {
  const { db } = open(), memory = createTwinSqliteMemory(db, fixtureGuard()), twinId = randomUUID();
  const shared = { ...lesson("Chính sách giao hàng trong 3 ngày?"), allowProvider: true as const };
  const privateRows = Array.from({ length: 600 }, (_, n) => lesson(`Chính sách giao hàng trong 3 ngày cho khu vực ${String.fromCharCode(65 + Math.floor(n / 26))}${String.fromCharCode(65 + n % 26)}?`));
  memory.initialize("workspace", twinId, 1, profile("workspace", twinId, 1), [shared, ...privateRows]);
  const owner = () => ({ binding: "a".repeat(64) }), recipient = () => ({ binding: "b".repeat(64), allowedLessonIds: [shared.id] });
  const question = "chinh sach giao hang 3 ngay?", proof = () => ({ status: "verified" as const, witness: "c".repeat(64) });
  expect(memory.candidatesForProvider("workspace", twinId, question, "owner", "owner-a", owner, () => true, proof).status).toBe("needs_refinement");
  const result = memory.candidatesForProvider("workspace", twinId, question, "recipient", "recipient-a", recipient, () => true, proof);
  expect(result.status).toBe("ready");
  expect(result.candidates.map(item => item.question)).toEqual([shared.question]);
  db.close();
});

it("revokes an empty source and excludes pending lessons before lookup and pagination", () => {
  const { db } = open(), guard = fixtureGuard(), id = randomUUID();
  const memory = createTwinSqliteMemory(db, guard);
  const revoked = { ...lesson("When is delivery?", "Monday."), origin: { thread: "source-a", message: "m", digest: "a".repeat(64) } } satisfies SqliteTwinLesson;
  const manual = lesson("When is delivery?", "Friday.");
  const controls = { sourceIds: ["source-a", "empty-source"], phone: false, delegations: [] };
  memory.initialize("workspace", id, 1, profile("workspace", id, 1, { controls }), [revoked, manual]);
  expect(() => memory.exact("workspace", id, revoked.question)).toThrow("Twin knowledge is ambiguous");
  expect(memory.forgetSource("workspace", id, 1, "source-a", () => true)).toEqual({ revision: 2, removed: 1 });
  expect(memory.exact("workspace", id, revoked.question)?.id).toBe(manual.id);
  expect(memory.page("workspace", id, 1, () => true).items.map(item => item.id)).toEqual([manual.id]);
  expect(memory.forgetSource("workspace", id, 2, "empty-source", () => true)).toEqual({ revision: 3, removed: 0 });
  expect(memory.profile("workspace")?.profile.twin?.controls?.sourceIds).toEqual([]);
  expect(() => memory.save("workspace", id, 3, { ...revoked, id: randomUUID(), question: "New question from old source?" })).toThrow("Source access withdrawn");
  expect(() => memory.save("workspace", id, 3, { ...revoked, id: randomUUID(), question: "Question from empty source?", origin: { ...revoked.origin, thread: "empty-source" } })).toThrow("Source access withdrawn");
  expect(() => memory.forgetSource("workspace", id, 3, "unowned", () => false)).toThrow("Source ownership not verified");
  expect(memory.forgetSource("workspace", id, 3, "auto-discovered", () => true)).toEqual({ revision: 4, removed: 0 });
  expect(() => memory.save("workspace", id, 4, { ...revoked, id: randomUUID(), question: "Question from automatic source?", origin: { ...revoked.origin, thread: "auto-discovered" } })).toThrow("Source access withdrawn");
  db.close();
});

it("does not purge an active Twin lesson using another Twin's tombstone", () => {
  const { db } = open(), guard = fixtureGuard(), id = randomUUID(), other = randomUUID();
  const memory = createTwinSqliteMemory(db, guard), saved = lesson("When is delivery?");
  memory.initialize("workspace", id, 1, profile("workspace", id, 1), [saved]);
  guard.advanceGeneration(undefined, randomUUID(), [{ twinId: other }]);
  db.prepare("INSERT INTO twin_memory_pending_deletions(lesson_id,twin_id) VALUES(?,?)").run(saved.id, other);
  expect(() => memory.purgeWithdrawn("workspace")).toThrow("Twin cleanup not authorized");
  expect(db.prepare("SELECT count(*) AS n FROM twin_memory_lessons").get()?.n).toBe(1);
  db.close();
});

it.each([1_000, 5_000, 10_000])("paginates and retrieves %i indexed lessons after a database restart", count => {
  const { db, path } = open();
  const memory = createTwinSqliteMemory(db, fixtureGuard());
  const rows = Array.from({ length: count }, (_, n) => ({ ...lesson(n % 2 ? `When is inspection for workshop order ${n}?` : `Đơn hàng ${n} được kiểm tra ngày nào?`), answer: n % 2 ? `Inspect order ${n} on June ${1 + n % 28} before dispatch.` : `Kiểm tra đơn ${n} ngày ${1 + n % 28} tháng 6 trước khi giao.`, updatedAt: n }));
  memory.initialize("workspace", "00000000-0000-4000-8000-000000000002", 1, profile("workspace", "00000000-0000-4000-8000-000000000002", 1, { name: "Twin" }), rows);
  db.close();
  const reopened = new DatabaseSync(path);
  const restored = createTwinSqliteMemory(reopened, fixtureGuard());
  const firstPage = restored.page("workspace", "00000000-0000-4000-8000-000000000002", 100, () => true);
  const first = firstPage.items;
  const second = restored.page("workspace", "00000000-0000-4000-8000-000000000002", 100, () => true, firstPage.next).items;
  expect(first).toHaveLength(100);
  expect(second).toHaveLength(100);
  expect(new Set([...first, ...second].map(row => row.id)).size).toBe(200);
  expect(restored.exact("workspace", "00000000-0000-4000-8000-000000000002", rows[543]!.question)?.id).toBe(rows[543]!.id);
  if (count === 10_000) {
    expect(() => restored.save("workspace", "00000000-0000-4000-8000-000000000002", 1, lesson("New policy?"))).toThrow("Twin memory full");
    restored.forget("workspace", "00000000-0000-4000-8000-000000000002", 1, rows.at(-1)!.id);
  } else restored.save("workspace", "00000000-0000-4000-8000-000000000002", 1, lesson("New policy?"));
  expect(() => restored.page("workspace", "00000000-0000-4000-8000-000000000002", 100, () => true, firstPage.next)).toThrow("Twin changed during pagination");
  reopened.close();
});

it("deletes the Twin and its indexed lessons atomically across restart", () => {
  const { db, path } = open();
  const memory = createTwinSqliteMemory(db, fixtureGuard());
  const id = "00000000-0000-4000-8000-000000000002";
  const saved = lesson("What is the fixture marker?", "DELETED-TWIN-FIXTURE-ANSWER");
  memory.initialize("workspace", id, 1, profile("workspace", id, 1), [saved]);
  const nextEpoch = memory.deleteTwin("workspace", id, 1);
  expect(nextEpoch).not.toBe("initial");
  expect(() => memory.exact("workspace", id, saved.question)).toThrow(TwinMemoryRevisionConflict);
  expect(() => memory.save("workspace", id, 1, saved)).toThrow(TwinMemoryRevisionConflict);
  expect(memory.purgeWithdrawn("workspace")).toBe(1);
  db.close();
  expect(readFileSync(path).includes(Buffer.from(saved.answer))).toBe(false);
  const reopened = new DatabaseSync(path);
  const restored = createTwinSqliteMemory(reopened, fixtureGuard());
  expect(restored.profile("workspace")?.profile).toMatchObject({ twin: null, creationEpoch: nextEpoch });
  expect(reopened.prepare("SELECT count(*) AS n FROM twin_memory_keys").get()?.n).toBe(0);
  const replacementId = "00000000-0000-4000-8000-000000000004";
  const replacement = { ...profile("workspace", replacementId, 1), creationEpoch: nextEpoch };
  expect(() => restored.createTwin("workspace", "initial", replacement)).toThrow(TwinMemoryRevisionConflict);
  expect(() => restored.createTwin("workspace", nextEpoch, { ...replacement, twin: { ...replacement.twin, id } })).toThrow(TwinMemoryRevisionConflict);
  expect(restored.createTwin("workspace", nextEpoch, replacement).created).toBe(true);
  expect(restored.createTwin("workspace", nextEpoch, { ...replacement, twin: { ...replacement.twin, id: id } }).created).toBe(false);
  expect(restored.exact("workspace", replacementId, saved.question)).toBeUndefined();
  reopened.close();
});

it("resumes bounded physical cleanup after Twin deletion", () => {
  const { db, path } = open(), guard = fixtureGuard(), id = randomUUID();
  const memory = createTwinSqliteMemory(db, guard);
  const rows = Array.from({ length: 120 }, (_, n) => lesson(`Delivery rule ${n}?`));
  memory.initialize("workspace", id, 1, profile("workspace", id, 1), rows);
  const epoch = memory.deleteTwin("workspace", id, 1);
  const replacementId = randomUUID(), replacement = { ...profile("workspace", replacementId, 1), creationEpoch: epoch };
  expect(() => memory.createTwin("workspace", epoch, replacement)).toThrow("Twin deletion cleanup pending");
  expect(() => memory.cleanupStatus("workspace", () => false)).toThrow("Owner access required");
  expect(memory.cleanupStatus("workspace", () => true)).toEqual({ remaining: 120 });
  expect(memory.purgeWithdrawn("workspace")).toBe(50);
  expect(memory.cleanupStatus("workspace", () => true)).toEqual({ remaining: 70 });
  db.close();
  const reopened = new DatabaseSync(path), restored = createTwinSqliteMemory(reopened, guard);
  expect(restored.purgeWithdrawn("workspace")).toBe(50);
  expect(restored.purgeWithdrawn("workspace")).toBe(20);
  expect(restored.purgeWithdrawn("workspace")).toBe(0);
  expect(restored.cleanupStatus("workspace", () => true)).toEqual({ remaining: 0 });
  expect(reopened.prepare("SELECT count(*) AS n FROM twin_memory_lessons").get()?.n).toBe(0);
  expect(restored.createTwin("workspace", epoch, replacement).created).toBe(true);
  reopened.close();
});

it("withholds provider candidates when audience permission is revoked during retrieval", () => {
  const { db } = open(), memory = createTwinSqliteMemory(db, fixtureGuard()), twinId = randomUUID();
  const saved = { ...lesson("Chính sách giao hàng trong 3 ngày?"), allowProvider: true as const };
  memory.initialize("workspace", twinId, 1, profile("workspace", twinId, 1), [saved]);
  const question = "chinh sach giao hang 3 ngay?", proof = () => ({ status: "verified" as const, witness: "b".repeat(64) });
  let allowed = true;
  const audience = () => allowed ? { binding: "a".repeat(64), allowedLessonIds: [saved.id] } : undefined;
  const revoke = () => { allowed = false; return true; };
  expect(() => memory.candidatesForProvider("workspace", twinId, question, "recipient", "recipient-a", audience, revoke, proof)).toThrow("Audience access not authorized");
  allowed = true;
  const ready = memory.candidatesForProvider("workspace", twinId, question, "recipient", "recipient-a", audience, () => true, proof);
  expect(ready.status).toBe("ready");
  expect(() => memory.resolveCandidateForProvider("workspace", twinId, question, "recipient", "recipient-a", ready.candidates[0]!.handle, audience, revoke, proof)).toThrow("Audience access not authorized");
  const mutable = { binding: "a".repeat(64), allowedLessonIds: [saved.id] };
  expect(() => memory.candidatesForProvider("workspace", twinId, question, "recipient", "recipient-a", () => mutable, () => { mutable.allowedLessonIds.length = 0; return true; }, proof)).toThrow("Audience access not authorized");
  mutable.allowedLessonIds.push(saved.id);
  expect(() => memory.candidatesForProvider("workspace", twinId, question, "recipient", "recipient-a", () => mutable, () => { delete mutable.allowedLessonIds[0]; return true; }, proof)).toThrow("Audience access not authorized");
  mutable.allowedLessonIds = [saved.id];
  expect(() => memory.resolveCandidateForProvider("workspace", twinId, question, "recipient", "recipient-a", ready.candidates[0]!.handle, () => mutable, () => { delete mutable.allowedLessonIds[0]; return true; }, proof)).toThrow("Audience access not authorized");
  mutable.allowedLessonIds = [saved.id];
  expect(() => memory.candidatesForProvider("workspace", twinId, question, "recipient", "recipient-a", () => mutable, () => { mutable.binding = "c".repeat(64); return true; }, proof)).toThrow("Audience access not authorized");
  db.close();
});

it("withholds a sourced provider lesson if audience access is revoked during recipient checks", () => {
  const { db } = open(), memory = createTwinSqliteMemory(db, fixtureGuard()), twinId = randomUUID();
  const saved = { ...lesson("Chính sách giao hàng trong 3 ngày?"), allowProvider: true as const,
    origin: { thread: "source-a", message: "m", digest: "a".repeat(64) } } satisfies SqliteTwinLesson;
  memory.initialize("workspace", twinId, 1, profile("workspace", twinId, 1), [saved]);
  let allowed = true;
  expect(() => memory.providerConversationLesson("workspace", twinId, 1, saved.id, () => allowed,
    () => { allowed = false; return true; }, () => ({ status: "verified", witness: "b".repeat(64) }))).toThrow("Recipient access not authorized");
  db.close();
});

it("does not let authorization callbacks change released lesson contents", () => {
  const { db } = open(), memory = createTwinSqliteMemory(db, fixtureGuard()), twinId = randomUUID();
  const saved = { ...lesson("Chính sách giao hàng trong 3 ngày?"), allowProvider: true as const,
    origin: { thread: "source-a", message: "m", digest: "a".repeat(64) } } satisfies SqliteTwinLesson;
  memory.initialize("workspace", twinId, 1, profile("workspace", twinId, 1), [saved]);
  const proof = (origin: { thread: string }) => { origin.thread = "changed"; return { status: "verified" as const, witness: "b".repeat(64) }; };
  const mutate = (entry: SqliteTwinLesson) => { entry.answer = "unapproved answer"; return true; };
  const direct = memory.providerConversationLesson("workspace", twinId, 1, saved.id, () => true, mutate, proof);
  expect(direct?.lesson).toMatchObject({ answer: saved.answer, origin: saved.origin });
  const audience = () => ({ binding: "a".repeat(64), allowedLessonIds: [saved.id] });
  const question = "chinh sach giao hang 3 ngay?";
  const candidates = memory.candidatesForProvider("workspace", twinId, question, "recipient", "recipient-a", audience, mutate, proof);
  expect(candidates.status).toBe("ready");
  expect(candidates.candidates[0]?.answer).toBe(saved.answer);
  const resolved = memory.resolveCandidateForProvider("workspace", twinId, question, "recipient", "recipient-a", candidates.candidates[0]!.handle, audience, mutate, proof);
  expect(resolved.answer).toBe(saved.answer);
  db.close();
});
