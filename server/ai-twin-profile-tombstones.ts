import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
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
    assertGeneration: (generation, memoryId, digest) => { const witness = ledger.witness(workspace); if (witness?.version !== generation || witness?.memoryId !== memoryId || (digest !== undefined && witness?.digest !== digest)) throw new Error("Twin profile generation mismatch"); },
    advanceGeneration: (expected, next, withdrawals, memoryId, digest) => ledger.advanceVersion(workspace, expected, next, withdrawals, memoryId, digest),
    allows: (twinId, lessonId) => !ledger.blocked(workspace, twinId, lessonId),
  };
}

export function createTwinProfileTombstones(db: DatabaseSync, options: { expectedStoreId: string; initialize?: boolean; current: () => boolean }) {
  let schemaVersion: unknown, tempSchemaVersion: unknown;
  const assertCurrent = () => { if (!options.current() || (schemaVersion !== undefined && (db.prepare("PRAGMA main.schema_version").get()?.schema_version !== schemaVersion || db.prepare("PRAGMA temp.schema_version").get()?.schema_version !== tempSchemaVersion))) throw new Error("Twin deletion ledger unavailable"); };
  assertCurrent();
  const expectedStoreId = uuid.parse(options.expectedStoreId);
  const id = db.prepare("PRAGMA application_id").get()?.application_id;
  const version = db.prepare("PRAGMA user_version").get()?.user_version;
  const occupied = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE substr(name,1,7) <> 'sqlite_' LIMIT 1").get());
  const fresh = id === 0 && version === 0 && !occupied;
  if ((!fresh && (id !== APPLICATION_ID || version !== 4)) || (fresh && !options.initialize)) throw new Error("Twin deletion ledger unavailable");
  const schema = `CREATE TABLE twin_deletion_store (singleton INTEGER PRIMARY KEY CHECK(singleton=1), store_id TEXT NOT NULL);
      CREATE TABLE twin_deletion_entries (key TEXT PRIMARY KEY, deleted_at INTEGER NOT NULL);
      CREATE TABLE twin_profile_versions (key TEXT PRIMARY KEY, version TEXT NOT NULL, memory_id TEXT NOT NULL, digest TEXT NOT NULL);`;
  const schemaRows = (database: DatabaseSync) => JSON.stringify(database.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE substr(name,1,7) <> 'sqlite_' ORDER BY type,name").all());
  const reference = new DatabaseSync(":memory:");
  let expectedSchema: string;
  try { reference.exec(schema); expectedSchema = schemaRows(reference); } finally { reference.close(); }
  db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; PRAGMA trusted_schema=OFF");
  if (fresh) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`PRAGMA application_id=${APPLICATION_ID}; PRAGMA user_version=4;` + schema);
      db.prepare("INSERT INTO twin_deletion_store(singleton,store_id) VALUES(1,?)").run(expectedStoreId);
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  let store: string;
  db.exec("BEGIN IMMEDIATE");
  try {
    if (schemaRows(db) !== expectedSchema || db.prepare("SELECT 1 FROM sqlite_temp_master LIMIT 1").get()) throw new Error("Twin deletion ledger unavailable");
    schemaVersion = db.prepare("PRAGMA main.schema_version").get()?.schema_version;
    tempSchemaVersion = db.prepare("PRAGMA temp.schema_version").get()?.schema_version;
    const found = db.prepare("SELECT store_id FROM twin_deletion_store WHERE singleton=1").get()?.store_id;
    if (typeof found !== "string" || !uuid.safeParse(found).success || expectedStoreId !== found ||
        db.prepare("PRAGMA quick_check(1)").get()?.quick_check !== "ok") throw new Error("Twin deletion ledger unavailable");
    store = found;
    assertCurrent();
    db.exec("COMMIT");
  } catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }

  return {
    storeId: store,
    witness(workspace: string) {
      assertCurrent();
      const key = createHash("sha256").update(JSON.stringify(["profile-version", workspaceName.parse(workspace)])).digest("hex");
      const row = db.prepare("SELECT version,memory_id,digest FROM twin_profile_versions WHERE key=?").get(key);
      assertCurrent();
      if (!row) return undefined;
      return { version: uuid.parse(row.version), memoryId: uuid.parse(row.memory_id), digest: z.string().regex(/^[a-f0-9]{64}$/).parse(row.digest) };
    },
    version(workspace: string) {
      assertCurrent();
      const key = createHash("sha256").update(JSON.stringify(["profile-version", workspaceName.parse(workspace)])).digest("hex");
      const value = db.prepare("SELECT version FROM twin_profile_versions WHERE key=?").get(key)?.version;
      assertCurrent();
      if (value === undefined) return undefined;
      return uuid.parse(value);
    },
    memoryId(workspace: string) {
      assertCurrent();
      const key = createHash("sha256").update(JSON.stringify(["profile-version", workspaceName.parse(workspace)])).digest("hex");
      const value = db.prepare("SELECT memory_id FROM twin_profile_versions WHERE key=?").get(key)?.memory_id;
      assertCurrent();
      if (value === undefined) return undefined;
      return uuid.parse(value);
    },
    digest(workspace: string) {
      assertCurrent();
      const key = createHash("sha256").update(JSON.stringify(["profile-version", workspaceName.parse(workspace)])).digest("hex");
      const value = db.prepare("SELECT digest FROM twin_profile_versions WHERE key=?").get(key)?.digest;
      assertCurrent();
      if (value === undefined) return undefined;
      return z.string().regex(/^[a-f0-9]{64}$/).parse(value);
    },
    advanceVersion(workspace: string, expected: string | undefined, next: string, withdrawals: readonly { twinId: string; lessons?: readonly string[] }[] = [], memoryId = "00000000-0000-4000-8000-000000000000", digest = "0".repeat(64)) {
      assertCurrent();
      if (expected !== undefined) uuid.parse(expected);
      uuid.parse(next);
      uuid.parse(memoryId);
      z.string().regex(/^[a-f0-9]{64}$/).parse(digest);
      if (next === expected) throw new Error("Invalid Twin profile version");
      const key = createHash("sha256").update(JSON.stringify(["profile-version", workspaceName.parse(workspace)])).digest("hex");
      const keys = withdrawals.flatMap(({ twinId, lessons }) => {
        if (lessons === undefined) return [tombstoneKey("twin", workspace, twinId)];
        if (!lessons.length || lessons.length > 10_000 || new Set(lessons).size !== lessons.length) throw new Error("Invalid Twin deletion");
        return lessons.map(lesson => tombstoneKey("lesson", workspace, twinId, lesson));
      });
      db.exec("BEGIN IMMEDIATE");
      try {
        assertCurrent();
        const row = db.prepare("SELECT version,memory_id FROM twin_profile_versions WHERE key=?").get(key);
        if (row?.version !== expected || (row && row.memory_id !== memoryId)) throw new Error("Twin profile version changed");
        if (expected === undefined) db.prepare("INSERT INTO twin_profile_versions(key,version,memory_id,digest) VALUES(?,?,?,?)").run(key, next, memoryId, digest);
        else db.prepare("UPDATE twin_profile_versions SET version=?,digest=? WHERE key=?").run(next, digest, key);
        const insert = db.prepare("INSERT OR IGNORE INTO twin_deletion_entries(key,deleted_at) VALUES(?,?)");
        for (const deletion of keys) insert.run(deletion, Date.now());
        assertCurrent();
        db.exec("COMMIT");
        assertCurrent();
      } catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
    },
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
