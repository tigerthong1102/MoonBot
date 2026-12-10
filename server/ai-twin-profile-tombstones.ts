import { configureTwinBusyTimeout } from "./ai-twin-sqlite-timeout.ts";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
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
function sourceKey(workspace: string, twinId: string, source: string) {
  return createHash("sha256").update(JSON.stringify(["source", workspaceName.parse(workspace), uuid.parse(twinId), z.string().min(1).max(1_024).parse(source)])).digest("hex");
}
function profileKey(workspace: string) {
  return createHash("sha256").update(JSON.stringify(["profile-version", workspaceName.parse(workspace)])).digest("hex");
}

export function bindTwinProfileGuard(ledger: ReturnType<typeof createTwinProfileTombstones>, workspace: string): TwinMemoryGuard {
  workspaceName.parse(workspace);
  const cursorKey = ledger.cursorKey(workspace);
  const cursorBase = { twinId: z.uuid(), generation: z.uuid(), updatedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), id: z.uuid(), expiresAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) };
  const cursorShape = z.discriminatedUnion("purpose", [z.strictObject({ ...cursorBase, purpose: z.literal("page"), sourceWitness: z.string().regex(/^[a-f0-9]{64}$/).optional() }), z.strictObject({ ...cursorBase, purpose: z.literal("candidate"), questionDigest: z.string().regex(/^[a-f0-9]{64}$/), audienceDigest: z.string().regex(/^[a-f0-9]{64}$/), sourceWitness: z.string().regex(/^[a-f0-9]{64}$/).optional() })]);
  const aad = Buffer.from(workspace, "utf8");
  return {
    assertWorkspace: requested => { if (requested !== workspace) throw new Error("Twin deletion ledger workspace mismatch"); },
    assertGeneration: (generation, memoryId, digest) => { const state = ledger.state(workspace); if (state.reserved || state.version !== generation || state.memoryId !== memoryId || (digest !== undefined && state.digest !== digest)) throw new Error("Twin profile generation mismatch"); },
    reserveGeneration: (expected, next, memoryId, digest, withdrawals, changeset) => ledger.reserveVersion(workspace, expected, next, memoryId, digest, withdrawals, changeset),
    assertReservation: (expected, next, memoryId, digest) => ledger.assertReservation(workspace, expected, next, memoryId, digest),
    reservation: () => ledger.reservation(workspace),
    sealCursor: cursor => {
      ledger.state(workspace);
      const value = cursorShape.parse(cursor), nonce = randomBytes(12), cipher = createCipheriv("aes-256-gcm", cursorKey, nonce);
      cipher.setAAD(aad);
      const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
      return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString("base64url");
    },
    openCursor: token => {
      ledger.state(workspace);
      let cursor: ReturnType<TwinMemoryGuard["openCursor"]>;
      try {
        if (token.length > 1_024 || !/^[A-Za-z0-9_-]+$/u.test(token)) throw new Error("invalid");
        const bytes = Buffer.from(token, "base64url");
        if (bytes.length < 29 || bytes.toString("base64url") !== token) throw new Error("invalid");
        const decipher = createDecipheriv("aes-256-gcm", cursorKey, bytes.subarray(0, 12));
        decipher.setAAD(aad); decipher.setAuthTag(bytes.subarray(12, 28));
        cursor = cursorShape.parse(JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8")));
      } catch { throw new Error("Invalid Twin cursor"); }
      ledger.state(workspace);
      return cursor;
    },
    advanceGeneration: (expected, next, withdrawals, memoryId, digest) => ledger.advanceVersion(workspace, expected, next, withdrawals, memoryId, digest),
    visibleLessons: (twinId, lessons) => {
      const blocked = ledger.blockedLessonKeys();
      if (blocked.has(tombstoneKey("twin", workspace, twinId))) return [];
      return lessons.filter(lesson => !blocked.has(tombstoneKey("lesson", workspace, twinId, lesson.id)) &&
        (typeof lesson.origin !== "object" || !blocked.has(sourceKey(workspace, twinId, lesson.origin.thread))));
    },
    allows: (twinId, lessonId) => !ledger.blocked(workspace, twinId, lessonId),
    allowsSource: (twinId, source) => !ledger.blockedSource(workspace, twinId, source),
  };
}

export function createTwinProfileTombstones(db: DatabaseSync, options: { expectedStoreId: string; initialize?: boolean; current: () => boolean }) {
  configureTwinBusyTimeout(db);
  let schemaVersion: unknown, tempSchemaVersion: unknown, journalMode: unknown;
  const assertCurrent = () => { if (!options.current() || (schemaVersion !== undefined && (db.prepare("PRAGMA main.schema_version").get()?.schema_version !== schemaVersion || db.prepare("PRAGMA temp.schema_version").get()?.schema_version !== tempSchemaVersion || db.prepare("PRAGMA journal_mode").get()?.journal_mode !== journalMode || db.prepare("PRAGMA synchronous").get()?.synchronous !== 2 || db.prepare("PRAGMA secure_delete").get()?.secure_delete !== 1 || db.prepare("PRAGMA trusted_schema").get()?.trusted_schema !== 0))) throw new Error("Twin deletion ledger unavailable"); };
  assertCurrent();
  const expectedStoreId = uuid.parse(options.expectedStoreId);
  const id = db.prepare("PRAGMA application_id").get()?.application_id;
  const version = db.prepare("PRAGMA user_version").get()?.user_version;
  const occupied = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE substr(name,1,7) <> 'sqlite_' LIMIT 1").get());
  const fresh = id === 0 && version === 0 && !occupied;
  if ((!fresh && (id !== APPLICATION_ID || version !== 7)) || (fresh && !options.initialize)) throw new Error("Twin deletion ledger unavailable");
  const schema = `CREATE TABLE twin_deletion_store (singleton INTEGER PRIMARY KEY CHECK(singleton=1), store_id TEXT NOT NULL, cursor_key BLOB NOT NULL);
      CREATE TABLE twin_deletion_entries (key TEXT PRIMARY KEY, deleted_at INTEGER NOT NULL);
      CREATE TABLE twin_profile_versions (key TEXT PRIMARY KEY, version TEXT NOT NULL, memory_id TEXT NOT NULL, digest TEXT NOT NULL);
      CREATE TABLE twin_profile_reservations (key TEXT PRIMARY KEY, previous TEXT, next TEXT NOT NULL, memory_id TEXT NOT NULL, digest TEXT NOT NULL, withdrawals TEXT NOT NULL, changeset BLOB NOT NULL);`;
  const schemaRows = (database: DatabaseSync) => JSON.stringify(database.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE substr(name,1,7) <> 'sqlite_' ORDER BY type,name").all());
  const reference = new DatabaseSync(":memory:");
  let expectedSchema: string;
  try { reference.exec(schema); expectedSchema = schemaRows(reference); } finally { reference.close(); }
  db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; PRAGMA trusted_schema=OFF");
  if (db.prepare("PRAGMA synchronous").get()?.synchronous !== 2 || db.prepare("PRAGMA secure_delete").get()?.secure_delete !== 1 || db.prepare("PRAGMA trusted_schema").get()?.trusted_schema !== 0) throw new Error("Twin deletion ledger unavailable");
  if (fresh) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`PRAGMA application_id=${APPLICATION_ID}; PRAGMA user_version=7;` + schema);
      db.prepare("INSERT INTO twin_deletion_store(singleton,store_id,cursor_key) VALUES(1,?,?)").run(expectedStoreId, randomBytes(32));
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  let store: string, cursorSecret: Uint8Array;
  db.exec("BEGIN IMMEDIATE");
  try {
    if (schemaRows(db) !== expectedSchema || db.prepare("SELECT 1 FROM sqlite_temp_master LIMIT 1").get()) throw new Error("Twin deletion ledger unavailable");
    schemaVersion = db.prepare("PRAGMA main.schema_version").get()?.schema_version;
    tempSchemaVersion = db.prepare("PRAGMA temp.schema_version").get()?.schema_version;
    journalMode = db.prepare("PRAGMA journal_mode").get()?.journal_mode;
    if (journalMode !== (db.location() === null ? "memory" : "delete")) throw new Error("Twin deletion ledger unavailable");
    const found = db.prepare("SELECT store_id,cursor_key FROM twin_deletion_store WHERE singleton=1").get();
    if (!found || typeof found.store_id !== "string" || !uuid.safeParse(found.store_id).success || expectedStoreId !== found.store_id || !(found.cursor_key instanceof Uint8Array) || found.cursor_key.byteLength !== 32 ||
        db.prepare("PRAGMA quick_check(1)").get()?.quick_check !== "ok") throw new Error("Twin deletion ledger unavailable");
    store = found.store_id; cursorSecret = Uint8Array.from(found.cursor_key);
    assertCurrent();
    db.exec("COMMIT");
  } catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }

  function assertReservation(workspace: string, expected: string | undefined, next: string, memoryId: string, digest: string) {
    assertCurrent();
    const row = db.prepare(`SELECT r.previous,r.next,r.memory_id,r.digest,v.version,v.memory_id AS version_memory FROM twin_profile_reservations r
      LEFT JOIN twin_profile_versions v ON v.key=r.key WHERE r.key=?`).get(profileKey(workspace));
    if (!row || row.previous !== (expected ?? null) || row.next !== next || row.memory_id !== memoryId || row.digest !== digest ||
        (expected === undefined ? row.version !== null : row.version !== expected || row.version_memory !== memoryId)) throw new Error("Twin profile reservation changed");
    assertCurrent();
  }

  return {
    storeId: store,
    cursorKey(workspace: string) { assertCurrent(); return createHash("sha256").update("startupbot-twin-cursor-v1\0").update(cursorSecret).update("\0").update(workspaceName.parse(workspace)).digest(); },
    state(workspace: string) {
      assertCurrent();
      const row = db.prepare(`SELECT v.version,v.memory_id,v.digest,r.key AS reserved FROM (SELECT ? AS key) k
        LEFT JOIN twin_profile_versions v ON v.key=k.key LEFT JOIN twin_profile_reservations r ON r.key=k.key`).get(profileKey(workspace));
      assertCurrent();
      if (!row) throw new Error("Twin deletion ledger unavailable");
      if (row.version === null && row.memory_id === null && row.digest === null) return { version: undefined, memoryId: undefined, digest: undefined, reserved: row.reserved !== null };
      return { version: uuid.parse(row.version), memoryId: uuid.parse(row.memory_id), digest: z.string().regex(/^[a-f0-9]{64}$/).parse(row.digest), reserved: row.reserved !== null };
    },
    reservation(workspace: string) {
      assertCurrent();
      const key = profileKey(workspace);
      const row = db.prepare(`SELECT previous,next,memory_id,digest,withdrawals,changeset FROM twin_profile_reservations WHERE key=?
        AND length(changeset) BETWEEN 1 AND 67108864 AND length(withdrawals)<=2000000`).get(key);
      assertCurrent();
      if (!row) { if (db.prepare("SELECT 1 FROM twin_profile_reservations WHERE key=?").get(key)) throw new Error("Invalid Twin mutation intent"); return undefined; }
      const parsed = z.object({ previous: z.uuid().nullable(), next: z.uuid(), memory_id: z.uuid(), digest: z.string().regex(/^[a-f0-9]{64}$/), withdrawals: z.string().max(2_000_000) }).parse(row);
      if (!(row.changeset instanceof Uint8Array)) throw new Error("Invalid Twin mutation intent");
      const withdrawals = z.array(z.object({ twinId: z.uuid(), lessons: z.array(z.uuid()).min(1).max(10_000).optional(), source: z.string().min(1).max(1_024).optional() })).max(10_000).parse(JSON.parse(parsed.withdrawals));
      return { previous: parsed.previous ?? undefined, next: parsed.next, memoryId: parsed.memory_id, digest: parsed.digest, withdrawals, changeset: row.changeset };
    },
    assertReservation,
    reserveVersion(workspace: string, expected: string | undefined, next: string, memoryId: string, digest: string, withdrawals: readonly { twinId: string; lessons?: readonly string[]; source?: string }[], changeset: Uint8Array) {
      assertCurrent();
      if (expected !== undefined) uuid.parse(expected);
      uuid.parse(next); uuid.parse(memoryId); z.string().regex(/^[a-f0-9]{64}$/).parse(digest);
      if (!(changeset instanceof Uint8Array) || changeset.byteLength < 1 || changeset.byteLength > 64 * 1024 * 1024) throw new Error("Invalid Twin mutation intent");
      const encoded = JSON.stringify(withdrawals);
      if (encoded.length > 2_000_000 || createHash("sha256").update(JSON.stringify([workspace, memoryId, expected ?? null, next, withdrawals])).update(changeset).digest("hex") !== digest) throw new Error("Invalid Twin mutation intent");
      if (expected === next) throw new Error("Invalid Twin profile version");
      const key = profileKey(workspace);
      db.exec("BEGIN IMMEDIATE");
      try {
        assertCurrent();
        const version = db.prepare("SELECT version,memory_id FROM twin_profile_versions WHERE key=?").get(key);
        if (version?.version !== expected || (version && version.memory_id !== memoryId)) throw new Error("Twin profile version changed");
        db.prepare("INSERT INTO twin_profile_reservations(key,previous,next,memory_id,digest,withdrawals,changeset) VALUES(?,?,?,?,?,?,?)").run(key, expected ?? null, next, memoryId, digest, encoded, changeset);
        assertCurrent(); db.exec("COMMIT"); assertCurrent();
      } catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
    },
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
    advanceVersion(workspace: string, expected: string | undefined, next: string, withdrawals: readonly { twinId: string; lessons?: readonly string[]; source?: string }[], memoryId: string, digest: string) {
      assertCurrent();
      if (expected !== undefined) uuid.parse(expected);
      uuid.parse(next);
      uuid.parse(memoryId);
      z.string().regex(/^[a-f0-9]{64}$/).parse(digest);
      if (next === expected) throw new Error("Invalid Twin profile version");
      const key = createHash("sha256").update(JSON.stringify(["profile-version", workspaceName.parse(workspace)])).digest("hex");
      const keys = withdrawals.flatMap(({ twinId, lessons, source }) => {
        if (lessons === undefined) return source === undefined ? [tombstoneKey("twin", workspace, twinId)] : [sourceKey(workspace, twinId, source)];
        if (!lessons.length || lessons.length > 10_000 || new Set(lessons).size !== lessons.length) throw new Error("Invalid Twin deletion");
        return [...lessons.map(lesson => tombstoneKey("lesson", workspace, twinId, lesson)), ...(source === undefined ? [] : [sourceKey(workspace, twinId, source)])];
      });
      db.exec("BEGIN IMMEDIATE");
      try {
        assertCurrent();
        assertReservation(workspace, expected, next, memoryId, digest);
        const row = db.prepare("SELECT version,memory_id FROM twin_profile_versions WHERE key=?").get(key);
        if (row?.version !== expected || (row && row.memory_id !== memoryId)) throw new Error("Twin profile version changed");
        if (expected === undefined) db.prepare("INSERT INTO twin_profile_versions(key,version,memory_id,digest) VALUES(?,?,?,?)").run(key, next, memoryId, digest);
        else db.prepare("UPDATE twin_profile_versions SET version=?,digest=? WHERE key=?").run(next, digest, key);
        const insert = db.prepare("INSERT OR IGNORE INTO twin_deletion_entries(key,deleted_at) VALUES(?,?)");
        for (const deletion of keys) insert.run(deletion, Date.now());
        db.prepare("DELETE FROM twin_profile_reservations WHERE key=?").run(key);
        assertCurrent();
        db.exec("COMMIT");
        assertCurrent();
      } catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
    },
    blockedLessonKeys() {
      assertCurrent();
      const keys = new Set(db.prepare("SELECT key FROM twin_deletion_entries").all().map(row => String(row.key)));
      assertCurrent();
      return keys;
    },
    blocked(workspace: string, twinId: string, lessonId?: string) {
      assertCurrent();
      const contains = db.prepare("SELECT 1 FROM twin_deletion_entries WHERE key=?");
      const found = Boolean(contains.get(tombstoneKey("twin", workspace, twinId)) ||
        (lessonId !== undefined && contains.get(tombstoneKey("lesson", workspace, twinId, lessonId))));
      assertCurrent();
      return found;
    },
    blockedSource(workspace: string, twinId: string, source: string) {
      assertCurrent();
      const contains = db.prepare("SELECT 1 FROM twin_deletion_entries WHERE key=?");
      const found = Boolean(contains.get(tombstoneKey("twin", workspace, twinId)) || contains.get(sourceKey(workspace, twinId, source)));
      assertCurrent();
      return found;
    },
  };
}
