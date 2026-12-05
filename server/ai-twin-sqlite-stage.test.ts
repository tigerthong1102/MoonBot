import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { createTwinSqliteMemory, type SqliteTwinLesson } from "./ai-twin-sqlite.ts";
import { stageTwinSqliteMigration } from "./ai-twin-sqlite-stage.ts";
import { aliasFingerprint } from "./ai-twin-alias-fingerprint.ts";
import { bindTwinProfileGuard, createTwinProfileTombstones } from "./ai-twin-profile-tombstones.ts";
const guard = { assertWorkspace: () => {}, assertGeneration: () => {}, reserveGeneration: () => {}, assertReservation: () => {}, reservation: () => undefined, advanceGeneration: () => {}, allows: () => true, allowsSource: () => true,
  sealCursor: () => "unused", openCursor: () => { throw new Error("unused"); } };

it("does not advance the live generation while staging", () => {
  const dir = mkdtempSync(join(tmpdir(), "twin-stage-generation-"));
  const ledgerDb = new DatabaseSync(":memory:");
  try {
    const ledger = createTwinProfileTombstones(ledgerDb, { expectedStoreId: randomUUID(), initialize: true, current: () => true });
    const current = randomUUID();
    const memoryId = randomUUID();
    const changeset = Buffer.from("fixture"), digest = createHash("sha256").update(JSON.stringify(["fixture", memoryId, null, current, []])).update(changeset).digest("hex");
    ledger.reserveVersion("fixture", undefined, current, memoryId, digest, [], changeset);
    ledger.advanceVersion("fixture", undefined, current, [], memoryId, digest);
    const lesson: SqliteTwinLesson = { id: randomUUID(), question: "When?", answer: "Friday.", source: "owner", origin: "manual", updatedAt: 1 };
    const twin = { id: randomUUID(), revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1, lessons: [lesson] };
    const state = { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin };
    const raw = JSON.stringify(state);
    writeFileSync(join(dir, "profile.json"), raw, { mode: 0o600 });
    const { lessons: _lessons, ...metadata } = twin;
    stageTwinSqliteMigration(dir, { workspace: "fixture", twinId: twin.id, revision: 1, profile: { ...state, twin: metadata }, lessons: [lesson],
      guard: bindTwinProfileGuard(ledger, "fixture"), expectedLegacyDigest: createHash("sha256").update(raw).digest("hex") });
    expect(ledger.version("fixture")).toBe(current);
  } finally { ledgerDb.close(); rmSync(dir, { recursive: true, force: true }); }
});

it("stages a verified profile without changing its live legacy file or revocation ledger", () => {
  const dir = mkdtempSync(join(tmpdir(), "twin-stage-"));
  try {
    const lesson: SqliteTwinLesson = { id: randomUUID(), question: "When is delivery?", answer: "Friday.", source: "owner", origin: "manual", updatedAt: 1 };
    const twin = { id: randomUUID(), revision: 3, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1, lessons: [lesson] };
    const state = { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin };
    const raw = JSON.stringify(state);
    writeFileSync(join(dir, "profile.json"), raw, { mode: 0o600 });
    writeFileSync(join(dir, "revocations.id"), "fixture-ledger", { mode: 0o600 });
    const { lessons: _lessons, ...metadata } = twin;
    const input = { workspace: "fixture", twinId: twin.id, revision: 3, profile: { ...state, twin: metadata }, lessons: [lesson], guard,
      expectedLegacyDigest: createHash("sha256").update(raw).digest("hex") };
    const staged = stageTwinSqliteMigration(dir, input);
    expect(readFileSync(join(dir, "profile.json"), "utf8")).toBe(raw);
    expect(readFileSync(join(dir, "revocations.id"), "utf8")).toBe("fixture-ledger");
    const db = new DatabaseSync(staged.path);
    const memory = createTwinSqliteMemory(db, guard);
    expect(memory.exact("fixture", twin.id, lesson.question)?.answer).toBe("Friday.");
    db.close();
    expect(() => stageTwinSqliteMigration(dir, { ...input, lessons: [{ ...lesson, answer: "Monday." }] })).toThrow("Twin lesson changed");
    expect(() => stageTwinSqliteMigration(dir, { ...input, expectedLegacyDigest: "0".repeat(64) })).toThrow("Twin profile changed");
    expect(() => stageTwinSqliteMigration(dir, { ...input, guard: { ...guard, allows: (_twin, row) => row !== lesson.id } })).toThrow("Twin access withdrawn");
    expect(readdirSync(dir).filter(name => name.endsWith(".pending"))).toHaveLength(1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("preserves only an automatic learning receipt bound to the exact legacy profile", () => {
  const dir = mkdtempSync(join(tmpdir(), "twin-stage-scope-"));
  try {
    const twin = { id: randomUUID(), revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1, lessons: [] };
    const state = { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin };
    const raw = JSON.stringify(state), file = join(dir, "profile.json"), scopeFile = join(dir, "personal-scope.json"), epoch = randomUUID();
    writeFileSync(file, raw, { mode: 0o600 });
    const stat = lstatSync(file, { bigint: true });
    const fingerprint = createHash("sha256").update(`${stat.dev}:${stat.ino}:${stat.birthtimeNs}:`).update(raw).digest("hex");
    const { lessons: _lessons, ...metadata } = twin;
    const input = { workspace: "fixture", twinId: twin.id, revision: 1, profile: { ...state, twin: metadata }, lessons: [], guard, expectedLegacyDigest: createHash("sha256").update(raw).digest("hex") };
    writeFileSync(scopeFile, JSON.stringify({ profiles: [fingerprint], epochs: { [fingerprint]: epoch } }), { mode: 0o600 });
    let db = new DatabaseSync(stageTwinSqliteMigration(dir, input).path);
    expect(createTwinSqliteMemory(db, guard).learningScope("fixture", twin.id)).toEqual({ enabled: true, epoch });
    db.close();
    writeFileSync(scopeFile, JSON.stringify({ profiles: [fingerprint] }), { mode: 0o600 });
    db = new DatabaseSync(stageTwinSqliteMigration(dir, input).path);
    expect(createTwinSqliteMemory(db, guard).learningScope("fixture", twin.id)).toEqual({ enabled: true });
    db.close();
    writeFileSync(scopeFile, JSON.stringify({ profiles: [fingerprint], epochs: { [fingerprint]: epoch } }), { mode: 0o600 });
    expect(() => stageTwinSqliteMigration(dir, { ...input, guard: { ...guard, allows: () => { writeFileSync(scopeFile, "{}", { mode: 0o600 }); return true; } } })).toThrow("Twin learning scope changed");
    writeFileSync(scopeFile, JSON.stringify({ profiles: ["a".repeat(64)], epochs: {} }), { mode: 0o600 });
    db = new DatabaseSync(stageTwinSqliteMigration(dir, input).path);
    expect(createTwinSqliteMemory(db, guard).learningScope("fixture", twin.id)).toEqual({ enabled: false });
    db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("rejects alias injection, duplicate legacy IDs and unproven origin during staging", () => {
  const dir = mkdtempSync(join(tmpdir(), "twin-stage-authority-"));
  try {
    const id = randomUUID(), twinId = randomUUID();
    const lesson: SqliteTwinLesson = { id, question: "When does delivery arrive?", answer: "Friday.", source: "owner", updatedAt: 1 };
    const twin = { id: twinId, revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1, lessons: [lesson] };
    const state = { schemaVersion: 2, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin };
    const { lessons: _lessons, ...metadata } = twin;
    const file = join(dir, "profile.json");
    let raw = JSON.stringify(state);
    writeFileSync(file, raw, { mode: 0o600 });
    const input = () => ({ workspace: "fixture", twinId, revision: 1, profile: { ...state, twin: metadata }, lessons: [lesson], guard,
      expectedLegacyDigest: createHash("sha256").update(raw).digest("hex") });
    const expanded = { ...lesson, aliases: ["When will delivery arrive?"] };
    expect(() => stageTwinSqliteMigration(dir, { ...input(), lessons: [expanded] })).toThrow("Twin lesson changed");
    const aliases = { schemaVersion: 1, workspace: "fixture", twinId, revision: 1,
      entries: [{ lessonId: id, fingerprint: aliasFingerprint(lesson), aliases: expanded.aliases }] };
    writeFileSync(join(dir, "aliases.json"), JSON.stringify(aliases), { mode: 0o600 });
    expect(stageTwinSqliteMigration(dir, { ...input(), lessons: [expanded] }).memoryId).toBeTruthy();
    rmSync(join(dir, "aliases.json"));
    state.owner = "another-owner";
    raw = JSON.stringify(state);
    writeFileSync(file, raw, { mode: 0o600 });
    expect(() => stageTwinSqliteMigration(dir, input())).toThrow();
    state.owner = "desktop-owner";
    const invalidConsent = JSON.parse(JSON.stringify(state)) as typeof state;
    (invalidConsent.twin.lessons[0] as unknown as { allowProvider: unknown }).allowProvider = "false";
    raw = JSON.stringify(invalidConsent);
    writeFileSync(file, raw, { mode: 0o600 });
    expect(() => stageTwinSqliteMigration(dir, input())).toThrow();
    state.schemaVersion = 99;
    raw = JSON.stringify(state);
    writeFileSync(file, raw, { mode: 0o600 });
    expect(() => stageTwinSqliteMigration(dir, input())).toThrow();
    state.schemaVersion = 1;
    raw = JSON.stringify(state);
    writeFileSync(file, raw, { mode: 0o600 });
    expect(() => stageTwinSqliteMigration(dir, { ...input(), lessons: [{ ...lesson, origin: "manual" }] })).toThrow("Twin lesson changed");
    twin.lessons = [lesson, lesson];
    raw = JSON.stringify(state);
    writeFileSync(file, raw, { mode: 0o600 });
    const extra = { ...lesson, id: randomUUID() };
    expect(() => stageTwinSqliteMigration(dir, { ...input(), lessons: [lesson, extra] })).toThrow();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
