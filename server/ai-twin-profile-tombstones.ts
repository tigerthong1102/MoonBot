import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { TwinMemoryGuard } from "./ai-twin-sqlite.ts";

const APPLICATION_ID = 0x53544252;
const uuid = z.uuid();
const workspaceName = z.string().min(1).max(1_024);

function tombstoneKey(kind: "twin" | "lesson", workspace: string, twinId: string, lessonId = "") {
  const lesson = kind === "lesson" ? uuid.parse(lessonId) : "";
  return createHash("sha256").update(JSON.stringify([kind, workspaceName.parse(workspace), uuid.parse(twinId), lesson])).digest("hex");
}

export function bindTwinProfileGuard(ledger: ReturnType<typeof createTwinProfileTombstones>, workspace: string): TwinMemoryGuard {
  workspaceName.parse(workspace);
  return {
    assertWorkspace: requested => { if (requested !== workspace) throw new Error("Twin deletion ledger workspace mismatch"); },
    assertGeneration: generation => { if (ledger.version(workspace) !== generation) throw new Error("Twin profile generation mismatch"); },
    advanceGeneration: (expected, next, withdrawals) => ledger.advanceVersion(workspace, expected, next, withdrawals),
    allows: (twinId, lessonId) => !ledger.blocked(workspace, twinId, lessonId),
  };
}

export function createTwinProfileTombstones(db: DatabaseSync, options: { expectedStoreId: string; initialize?: boolean; current: () => boolean }) {
  const assertCurrent = () => { if (!options.current()) throw new Error("Twin deletion ledger unavailable"); };
  assertCurrent();
  const expectedStoreId = uuid.parse(options.expectedStoreId);
  const id = db.prepare("PRAGMA application_id").get()?.application_id;
  const version = db.prepare("PRAGMA user_version").get()?.user_version;
  const occupied = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' LIMIT 1").get());
  const fresh = id === 0 && version === 0 && !occupied;
  if ((!fresh && (id !== APPLICATION_ID || version !== 2)) || (fresh && !options.initialize)) throw new Error("Twin deletion ledger unavailable");
  db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; PRAGMA trusted_schema=OFF");
  if (fresh) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`
      PRAGMA application_id=${APPLICATION_ID}; PRAGMA user_version=2;
      CREATE TABLE twin_deletion_store (singleton INTEGER PRIMARY KEY CHECK(singleton=1), store_id TEXT NOT NULL);
      CREATE TABLE twin_deletion_entries (key TEXT PRIMARY KEY, deleted_at INTEGER NOT NULL);
      CREATE TABLE twin_profile_versions (key TEXT PRIMARY KEY, version TEXT NOT NULL);`);
      db.prepare("INSERT INTO twin_deletion_store(singleton,store_id) VALUES(1,?)").run(expectedStoreId);
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  const store = db.prepare("SELECT store_id FROM twin_deletion_store WHERE singleton=1").get()?.store_id;
  if (typeof store !== "string" || !uuid.safeParse(store).success || expectedStoreId !== store ||
      db.prepare("PRAGMA quick_check(1)").get()?.quick_check !== "ok") throw new Error("Twin deletion ledger unavailable");
  assertCurrent();

  function record(keys: readonly string[]) {
    assertCurrent();
    db.exec("BEGIN IMMEDIATE");
    try {
      const insert = db.prepare("INSERT OR IGNORE INTO twin_deletion_entries(key,deleted_at) VALUES(?,?)");
      const now = Date.now();
      for (const key of keys) insert.run(key, now);
      assertCurrent();
      db.exec("COMMIT");
      assertCurrent();
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }
  return {
    storeId: store,
    version(workspace: string) {
      assertCurrent();
      const key = createHash("sha256").update(JSON.stringify(["profile-version", workspaceName.parse(workspace)])).digest("hex");
      const value = db.prepare("SELECT version FROM twin_profile_versions WHERE key=?").get(key)?.version;
      assertCurrent();
      if (value === undefined) return undefined;
      return uuid.parse(value);
    },
    advanceVersion(workspace: string, expected: string | undefined, next: string, withdrawals: readonly { twinId: string; lessons?: readonly string[] }[] = []) {
      assertCurrent();
      if (expected !== undefined) uuid.parse(expected);
      uuid.parse(next);
      if (next === expected) throw new Error("Invalid Twin profile version");
      const key = createHash("sha256").update(JSON.stringify(["profile-version", workspaceName.parse(workspace)])).digest("hex");
      const keys = withdrawals.flatMap(({ twinId, lessons }) => {
        if (lessons === undefined) return [tombstoneKey("twin", workspace, twinId)];
        if (!lessons.length || lessons.length > 10_000 || new Set(lessons).size !== lessons.length) throw new Error("Invalid Twin deletion");
        return lessons.map(lesson => tombstoneKey("lesson", workspace, twinId, lesson));
      });
      db.exec("BEGIN IMMEDIATE");
      try {
        const value = db.prepare("SELECT version FROM twin_profile_versions WHERE key=?").get(key)?.version;
        if (value !== expected) throw new Error("Twin profile version changed");
        if (expected === undefined) db.prepare("INSERT INTO twin_profile_versions(key,version) VALUES(?,?)").run(key, next);
        else db.prepare("UPDATE twin_profile_versions SET version=? WHERE key=?").run(next, key);
        const insert = db.prepare("INSERT OR IGNORE INTO twin_deletion_entries(key,deleted_at) VALUES(?,?)");
        for (const deletion of keys) insert.run(deletion, Date.now());
        assertCurrent();
        db.exec("COMMIT");
        assertCurrent();
      } catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
    },
    forgetLessons(workspace: string, twinId: string, lessonIds: readonly string[]) {
      if (!lessonIds.length || lessonIds.length > 10_000 || new Set(lessonIds).size !== lessonIds.length) throw new Error("Invalid Twin deletion");
      record(lessonIds.map(lesson => tombstoneKey("lesson", workspace, twinId, lesson)));
    },
    deleteTwin(workspace: string, twinId: string) { record([tombstoneKey("twin", workspace, twinId)]); },
    blocked(workspace: string, twinId: string, lessonId?: string) {
      assertCurrent();
      const contains = db.prepare("SELECT 1 FROM twin_deletion_entries WHERE key=?");
      const found = Boolean(contains.get(tombstoneKey("twin", workspace, twinId)) ||
        (lessonId !== undefined && contains.get(tombstoneKey("lesson", workspace, twinId, lessonId))));
      assertCurrent();
      return found;
    },
  };
}
