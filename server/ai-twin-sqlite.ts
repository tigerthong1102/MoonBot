import { configureTwinBusyTimeout } from "./ai-twin-sqlite-timeout.ts";
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { containsTwinCredential, sensitiveTwinLesson } from "../shared/ai-twin-sensitive.ts";
import { AI_TWIN_QUESTION_MAX } from "../shared/ai-twin.ts";
import { storedTwinLesson, twinLessonKey, twinLessonKeys } from "./ai-twin-lessons.ts";
import { storedTwin, twinDiskState } from "./ai-twin-schema.ts";
import { twinSearchCandidateCompatible, twinSearchSafetySignature, twinSearchTokens, twinSearchTopicToken } from "./ai-twin-search.ts";

export type SqliteTwinLesson = z.infer<typeof storedTwinLesson>;
export type TwinSourceVerifier = (origin: Exclude<SqliteTwinLesson["origin"], "manual" | undefined>, context: { paused: boolean; selected: boolean; revision: number; automaticEpoch?: string; purpose: "store" | "retrieve" | "view" | "external" }) => "verified" | "revoked" | "pending";
export type TwinExternalSourceVerifier = (origin: Exclude<SqliteTwinLesson["origin"], "manual" | undefined>, context: { paused: boolean; selected: boolean; revision: number; automaticEpoch?: string; purpose: "external"; twinId: string; lessonId: string; question: string; answer: string }) => { status: "verified"; witness: string } | { status: "revoked" | "pending" };
export const SQLITE_TWIN_LESSON_CAPACITY = 10_000;

export class TwinMemoryRevisionConflict extends Error {}
export class TwinMemoryDuplicateQuestion extends Error {}
export class TwinMemoryCapacityExceeded extends Error {}
export class TwinMemorySensitiveContent extends Error {}
export class TwinMemoryRevoked extends Error {}
export class TwinMemoryVerificationPending extends Error {}
export class TwinMemoryAmbiguous extends Error {}
export type TwinMemoryWithdrawal = { twinId: string; lessons?: readonly string[]; source?: string };
type TwinCursorBase = { twinId: string; generation: string; updatedAt: number; id: string; expiresAt: number };
export type TwinMemoryCursor = TwinCursorBase & ({ purpose: "page"; sourceWitness?: string } | { purpose: "candidate"; questionDigest: string; audienceDigest: string; sourceWitness?: string });
export interface TwinMemoryGuard {
  assertWorkspace(workspace: string): void;
  assertGeneration(generation: string | undefined, memoryId?: string, intentDigest?: string): void;
  reserveGeneration(expected: string | undefined, next: string, memoryId: string, intentDigest: string, withdrawals: readonly TwinMemoryWithdrawal[], changeset: Uint8Array): void;
  assertReservation(expected: string | undefined, next: string, memoryId: string, intentDigest: string): void;
  reservation(): { previous: string | undefined; next: string; memoryId: string; digest: string; withdrawals: TwinMemoryWithdrawal[]; changeset: Uint8Array } | undefined;
  sealCursor(cursor: TwinMemoryCursor): string;
  openCursor(token: string): TwinMemoryCursor;
  advanceGeneration(expected: string | undefined, next: string, withdrawals: readonly TwinMemoryWithdrawal[], memoryId: string, intentDigest: string): void;
  visibleLessons?(twinId: string, lessons: SqliteTwinLesson[]): SqliteTwinLesson[];
  allows(twinId: string, lessonId?: string): boolean;
  allowsSource(twinId: string, source: string): boolean;
}

export function createTwinSqliteMemory(db: DatabaseSync, guard: TwinMemoryGuard) {
  configureTwinBusyTimeout(db);
  const applicationId = 0x53544254;
  const identity = db.prepare("PRAGMA application_id").get()?.application_id;
  const version = db.prepare("PRAGMA user_version").get()?.user_version;
  if (identity !== applicationId && (identity !== 0 || version !== 0 || db.prepare("SELECT 1 FROM sqlite_master WHERE substr(name,1,7) <> 'sqlite_' LIMIT 1").get())) {
    throw new Error("Invalid Twin memory database");
  }
  if (identity === applicationId && version !== 1 && version !== 2) throw new Error("Unsupported Twin memory version");
  const schema = `
    CREATE TABLE IF NOT EXISTS twin_memory_profile (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      memory_id TEXT NOT NULL,
      workspace TEXT NOT NULL,
      generation TEXT NOT NULL,
      twin_id TEXT,
      revision INTEGER CHECK (revision > 0),
      profile TEXT NOT NULL,
      CHECK ((twin_id IS NULL) = (revision IS NULL))
    );
    CREATE TABLE IF NOT EXISTS twin_memory_lessons (
      id TEXT PRIMARY KEY,
      source_thread TEXT,
      updated_at INTEGER NOT NULL,
      payload TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS twin_memory_used_ids (id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS twin_memory_scope (singleton INTEGER PRIMARY KEY CHECK(singleton=1), all_personal INTEGER NOT NULL CHECK(all_personal IN (0,1)), epoch TEXT);
    CREATE TABLE IF NOT EXISTS twin_memory_pending_deletions (lesson_id TEXT PRIMARY KEY, twin_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS twin_memory_intent (
      singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
      workspace TEXT NOT NULL,
      memory_id TEXT NOT NULL,
      previous TEXT,
      next TEXT NOT NULL,
      withdrawals TEXT NOT NULL,
      changeset BLOB NOT NULL,
      digest TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS twin_memory_source ON twin_memory_lessons(source_thread);
    CREATE INDEX IF NOT EXISTS twin_memory_order ON twin_memory_lessons(updated_at DESC, id);
    CREATE TABLE IF NOT EXISTS twin_memory_keys (
      key TEXT NOT NULL,
      lesson_id TEXT NOT NULL REFERENCES twin_memory_lessons(id) ON DELETE CASCADE,
      PRIMARY KEY (key, lesson_id)
    );
    CREATE INDEX IF NOT EXISTS twin_memory_keys_lesson ON twin_memory_keys(lesson_id);
    CREATE TABLE IF NOT EXISTS twin_memory_tokens (
      token TEXT NOT NULL,
      lesson_id TEXT NOT NULL REFERENCES twin_memory_lessons(id) ON DELETE CASCADE,
      PRIMARY KEY (token, lesson_id)
    );
    CREATE INDEX IF NOT EXISTS twin_memory_tokens_lesson ON twin_memory_tokens(lesson_id);
    CREATE TABLE IF NOT EXISTS twin_memory_signatures (
      signature TEXT NOT NULL,
      lesson_id TEXT NOT NULL REFERENCES twin_memory_lessons(id) ON DELETE CASCADE,
      PRIMARY KEY (signature, lesson_id)
    );
    CREATE INDEX IF NOT EXISTS twin_memory_signatures_lesson ON twin_memory_signatures(lesson_id);`;
  const schemaRows = (database: DatabaseSync) => JSON.stringify(database.prepare("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE substr(name,1,7) <> 'sqlite_' ORDER BY type,name").all());
  const reference = new DatabaseSync(":memory:");
  let expectedSchema: string;
  try { reference.exec(schema); expectedSchema = schemaRows(reference); } finally { reference.close(); }
  let schemaVersion: unknown, tempSchemaVersion: unknown, journalMode: unknown;
  try {
    db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE");
    if (db.prepare("PRAGMA synchronous").get()?.synchronous !== 2 || db.prepare("PRAGMA foreign_keys").get()?.foreign_keys !== 1 || db.prepare("PRAGMA secure_delete").get()?.secure_delete !== 1) throw new Error("Twin memory durability unavailable");
    const lockedIdentity = db.prepare("PRAGMA application_id").get()?.application_id;
    const lockedVersion = db.prepare("PRAGMA user_version").get()?.user_version;
    if (lockedIdentity !== identity || lockedVersion !== version) throw new Error("Twin memory schema changed");
    if (identity === 0) {
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE substr(name,1,7) <> 'sqlite_' LIMIT 1").get()) throw new Error("Invalid Twin memory database");
      db.exec(`PRAGMA application_id=${applicationId}; PRAGMA user_version=2;` + schema);
    }
    if (schemaRows(db) !== expectedSchema || db.prepare("SELECT 1 FROM sqlite_temp_master LIMIT 1").get() || db.prepare("PRAGMA quick_check(1)").get()?.quick_check !== "ok") throw new Error("Invalid Twin memory schema");
    schemaVersion = db.prepare("PRAGMA main.schema_version").get()?.schema_version;
    tempSchemaVersion = db.prepare("PRAGMA temp.schema_version").get()?.schema_version;
    journalMode = db.prepare("PRAGMA journal_mode").get()?.journal_mode;
    if (journalMode !== (db.location() === null ? "memory" : "delete")) throw new Error("Twin memory durability unavailable");
    db.exec("COMMIT");
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch {}
    throw error;
  }
  function assertSchema() {
    if (db.prepare("PRAGMA main.schema_version").get()?.schema_version !== schemaVersion || db.prepare("PRAGMA temp.schema_version").get()?.schema_version !== tempSchemaVersion ||
        db.prepare("PRAGMA journal_mode").get()?.journal_mode !== journalMode || db.prepare("PRAGMA synchronous").get()?.synchronous !== 2 ||
        db.prepare("PRAGMA foreign_keys").get()?.foreign_keys !== 1 || db.prepare("PRAGMA secure_delete").get()?.secure_delete !== 1 ||
        db.prepare("PRAGMA trusted_schema").get()?.trusted_schema !== 0) throw new Error("Twin memory schema changed");
  }
  const withdrawalsSchema = z.array(z.object({ twinId: z.uuid(), lessons: z.array(z.uuid()).min(1).max(10_000).optional(), source: z.string().min(1).max(1_024).optional() })).max(10_000);
  type Intent = { workspace: string; memoryId: string; previous: string | undefined; next: string; withdrawals: TwinMemoryWithdrawal[]; changeset: Uint8Array; digest: string };
  function intentDigest(intent: Omit<Intent, "digest">) {
    return createHash("sha256").update(JSON.stringify([intent.workspace, intent.memoryId, intent.previous ?? null, intent.next, intent.withdrawals])).update(intent.changeset).digest("hex");
  }
  function pendingIntent(): Intent | undefined {
    const row = db.prepare(`SELECT workspace,memory_id,previous,next,withdrawals,changeset,digest FROM twin_memory_intent WHERE singleton=1
      AND length(changeset) BETWEEN 1 AND 67108864 AND length(withdrawals)<=2000000 AND length(workspace) BETWEEN 1 AND 1024
      AND length(memory_id)=36 AND (previous IS NULL OR length(previous)=36) AND length(next)=36 AND length(digest)=64`).get();
    if (!row) {
      if (db.prepare("SELECT 1 FROM twin_memory_intent WHERE singleton=1").get()) throw new Error("Invalid Twin mutation intent");
      return;
    }
    const fields = z.object({ workspace: z.string().min(1).max(1_024), memory_id: z.uuid(), previous: z.uuid().nullable(), next: z.uuid(), withdrawals: z.string().max(2_000_000), digest: z.string().regex(/^[a-f0-9]{64}$/) }).parse(row);
    if (!(row.changeset instanceof Uint8Array) || row.changeset.byteLength === 0 || row.changeset.byteLength > 64 * 1024 * 1024) throw new Error("Invalid Twin mutation intent");
    const intent = { workspace: fields.workspace, memoryId: fields.memory_id, previous: fields.previous ?? undefined, next: fields.next,
      withdrawals: withdrawalsSchema.parse(JSON.parse(fields.withdrawals)), changeset: row.changeset, digest: fields.digest };
    if (intentDigest(intent) !== intent.digest || intent.previous === intent.next) throw new Error("Invalid Twin mutation intent");
    return intent;
  }
  function assertNoIntent() { if (db.prepare("SELECT 1 FROM twin_memory_intent WHERE singleton=1").get()) throw new Error("Twin mutation requires recovery"); }
  function finishIntent(intent: Intent) {
    db.exec("BEGIN IMMEDIATE");
    try {
      assertSchema();
      const active = pendingIntent();
      if (!active || active.digest !== intent.digest) throw new Error("Twin mutation changed");
      guard.assertWorkspace(active.workspace);
      guard.assertGeneration(active.next, active.memoryId, active.digest);
      const row = db.prepare("SELECT generation,memory_id FROM twin_memory_profile WHERE singleton=1").get();
      if (active.previous === undefined ? Boolean(row) : !row || row.generation !== active.previous || row.memory_id !== active.memoryId) throw new Error("Twin mutation changed");
      if (!db.applyChangeset(active.changeset)) throw new Error("Twin mutation conflict");
      const updated = db.prepare("UPDATE twin_memory_profile SET generation=? WHERE singleton=1 AND workspace=? AND memory_id=?").run(active.next, active.workspace, active.memoryId);
      if (updated.changes !== 1) throw new Error("Twin mutation conflict");
      db.prepare("DELETE FROM twin_memory_intent WHERE singleton=1").run();
      guard.assertGeneration(active.next, active.memoryId, active.digest);
      db.exec("COMMIT");
    } catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
  }

  let withdrawals: TwinMemoryWithdrawal[] | undefined;
  function transaction<T>(fn: () => T, changed: (value: T) => boolean = () => true, beforeCommit?: () => void): T {
    db.exec("BEGIN IMMEDIATE");
    let session: ReturnType<DatabaseSync["createSession"]> | undefined;
    try {
      assertSchema();
      assertNoIntent();
      withdrawals = [];
      const previous = db.prepare("SELECT workspace,generation,memory_id FROM twin_memory_profile WHERE singleton=1").get();
      if (previous && (typeof previous.workspace !== "string" || typeof previous.generation !== "string" || !z.uuid().safeParse(previous.generation).success || typeof previous.memory_id !== "string" || !z.uuid().safeParse(previous.memory_id).success)) throw new Error("Invalid Twin memory profile");
      if (previous) guard.assertWorkspace(previous.workspace as string);
      const generation = previous?.generation as string | undefined;
      guard.assertGeneration(generation, previous?.memory_id as string | undefined);
      migrateLessonKeys();
      db.exec("SAVEPOINT twin_mutation_stage");
      session = db.createSession();
      const value = fn();
      const changeset = session.changeset();
      session.close(); session = undefined;
      if (!changed(value)) {
        if (changeset.byteLength || withdrawals.length) throw new Error("Unexpected Twin mutation");
        db.exec("ROLLBACK TO twin_mutation_stage; RELEASE twin_mutation_stage");
        beforeCommit?.();
        guard.assertGeneration(generation, previous?.memory_id as string | undefined);
        db.exec("COMMIT");
        return value;
      }
      const current = db.prepare("SELECT workspace,memory_id FROM twin_memory_profile WHERE singleton=1").get();
      if (!current || typeof current.workspace !== "string" || typeof current.memory_id !== "string" || !z.uuid().safeParse(current.memory_id).success || (previous && current.memory_id !== previous.memory_id)) throw new Error("Invalid Twin memory profile");
      guard.assertWorkspace(current.workspace);
      const next = randomUUID();
      if (!changeset.byteLength || changeset.byteLength > 64 * 1024 * 1024) throw new Error("Invalid Twin mutation intent");
      const staged = { workspace: current.workspace, memoryId: current.memory_id, previous: generation, next, withdrawals, changeset };
      const intent = { ...staged, digest: intentDigest(staged) };
      db.exec("ROLLBACK TO twin_mutation_stage; RELEASE twin_mutation_stage");
      beforeCommit?.();
      db.prepare("INSERT INTO twin_memory_intent(singleton,workspace,memory_id,previous,next,withdrawals,changeset,digest) VALUES(1,?,?,?,?,?,?,?)")
        .run(intent.workspace, intent.memoryId, intent.previous ?? null, intent.next, JSON.stringify(intent.withdrawals), intent.changeset, intent.digest);
      guard.reserveGeneration(generation, next, current.memory_id, intent.digest, intent.withdrawals, intent.changeset);
      db.exec("COMMIT");
      guard.advanceGeneration(generation, next, withdrawals, current.memory_id, intent.digest);
      finishIntent(intent);
      return value;
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch {}
      throw error;
    } finally { session?.close(); withdrawals = undefined; }
  }
  function withdraw(twinId: string, lessons?: readonly string[], source?: string) {
    if (!withdrawals) throw new Error("Twin deletion outside transaction");
    withdrawals.push({ twinId, lessons, source });
  }

  function assertGeneration(workspace: string) {
    guard.assertWorkspace(workspace);
    assertNoIntent();
    const row = db.prepare("SELECT workspace,generation,memory_id FROM twin_memory_profile WHERE singleton=1").get();
    if (!row || row.workspace !== workspace || typeof row.generation !== "string" || !z.uuid().safeParse(row.generation).success || typeof row.memory_id !== "string" || !z.uuid().safeParse(row.memory_id).success) throw new TwinMemoryRevisionConflict("Twin changed");
    guard.assertGeneration(row.generation, row.memory_id);
    return { generation: row.generation, memoryId: row.memory_id };
  }
  function readSnapshot<T>(workspace: string, fn: (generation: string) => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      assertSchema();
      const snapshot = assertGeneration(workspace);
      migrateLessonKeys();
      const result = fn(snapshot.generation);
      guard.assertGeneration(snapshot.generation, snapshot.memoryId);
      db.exec("COMMIT");
      return result;
    } catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
  }

  function validatedLesson(input: unknown) {
    const lesson = storedTwinLesson.parse(input);
    if (sensitiveTwinLesson(lesson)) throw new TwinMemorySensitiveContent("Remove sensitive content before saving");
    return lesson;
  }
  function parseStoredRow(row: Record<string, unknown>) {
    if (typeof row.payload !== "string") throw new Error("Invalid Twin lesson");
    const lesson = storedTwinLesson.parse(JSON.parse(row.payload));
    const source = typeof lesson.origin === "object" ? lesson.origin.thread : null;
    if (row.id !== lesson.id || row.updated_at !== lesson.updatedAt || row.source_thread !== source) throw new Error("Invalid Twin lesson index");
    return lesson;
  }
  function decodeLessonRow(row: Record<string, unknown>) {
    const lesson = parseStoredRow(row);
    if (sensitiveTwinLesson(lesson)) throw new TwinMemorySensitiveContent("Sensitive Twin lesson unavailable");
    return lesson;
  }
  function tokensForLesson(lesson: SqliteTwinLesson) {
    const tokens = new Set<string>();
    for (const question of [lesson.question, ...(lesson.aliases ?? [])]) {
      for (const token of twinSearchTokens(question)) { if (tokens.size < 64) tokens.add(token); }
    }
    return tokens;
  }
  function candidateMatches(question: string, lesson: SqliteTwinLesson) {
    const queryTokens = new Set(twinSearchTokens(question).slice(0, 16)), signature = twinSearchSafetySignature(question);
    return [lesson.question, ...(lesson.aliases ?? [])].some(candidate => {
      const shared = twinSearchTokens(candidate).filter(token => queryTokens.has(token));
      return shared.length >= 2 && shared.some(twinSearchTopicToken) && twinSearchSafetySignature(candidate) === signature && twinSearchCandidateCompatible(question, candidate);
    });
  }
  function migrateLessonKeys() {
    const current = db.prepare("PRAGMA user_version").get()?.user_version;
    if (current === 2) return;
    if (current !== 1) throw new Error("Unsupported Twin memory version");
    const remove = db.prepare("DELETE FROM twin_memory_keys WHERE lesson_id=?");
    const add = db.prepare("INSERT INTO twin_memory_keys(key,lesson_id) VALUES(?,?)");
    const load = db.prepare("SELECT id,source_thread,updated_at,payload FROM twin_memory_lessons WHERE id=?");
    const affected = db.prepare("SELECT DISTINCT lesson_id FROM twin_memory_keys WHERE substr(key,-1)='؟'").all();
    for (const { lesson_id: id } of affected) {
      const lesson = parseStoredRow(load.get(id) ?? {});
      remove.run(lesson.id);
      for (const key of twinLessonKeys(lesson)) add.run(key, lesson.id);
    }
    db.exec("PRAGMA user_version=2");
  }
  function insertLesson(input: SqliteTwinLesson, legacy = false) {
    const lesson = validatedLesson(input);
    const keys = twinLessonKeys(lesson);
    if (!legacy && (!keys.length || keys.some(key => !/[\p{L}\p{N}]/u.test(key)) || keys.length !== 1 + (lesson.aliases?.length ?? 0))) {
      throw new TwinMemoryDuplicateQuestion("Invalid or duplicate question");
    }
    const existing = db.prepare("SELECT 1 FROM twin_memory_keys k WHERE k.key=? AND k.lesson_id<>? AND NOT EXISTS (SELECT 1 FROM twin_memory_pending_deletions p WHERE p.lesson_id=k.lesson_id) LIMIT 1");
    if (!legacy && keys.some(key => existing.get(key, lesson.id))) {
      throw new TwinMemoryDuplicateQuestion("Question already belongs to a lesson");
    }
    const source = typeof lesson.origin === "object" ? lesson.origin.thread : null;
    db.prepare("INSERT INTO twin_memory_lessons(id,source_thread,updated_at,payload) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET source_thread=excluded.source_thread, updated_at=excluded.updated_at, payload=excluded.payload")
      .run(lesson.id, source, lesson.updatedAt, JSON.stringify(lesson));
    db.prepare("DELETE FROM twin_memory_keys WHERE lesson_id=?").run(lesson.id);
    const add = db.prepare("INSERT INTO twin_memory_keys(key,lesson_id) VALUES(?,?)");
    for (const key of keys) add.run(key, lesson.id);
    db.prepare("DELETE FROM twin_memory_tokens WHERE lesson_id=?").run(lesson.id);
    const tokens = tokensForLesson(lesson);
    const addToken = db.prepare("INSERT INTO twin_memory_tokens(token,lesson_id) VALUES(?,?)");
    for (const token of tokens) addToken.run(token, lesson.id);
    db.prepare("DELETE FROM twin_memory_signatures WHERE lesson_id=?").run(lesson.id);
    db.prepare("INSERT INTO twin_memory_signatures(signature,lesson_id) VALUES(?,?)").run(twinSearchSafetySignature(lesson.question), lesson.id);
  }

  function assertRevision(workspace: string, twinId: string, expected: number) {
    if (!Number.isSafeInteger(expected) || expected < 1 || expected >= Number.MAX_SAFE_INTEGER) throw new TwinMemoryRevisionConflict("Twin changed");
    const row = db.prepare("SELECT profile FROM twin_memory_profile WHERE singleton=1 AND workspace=? AND twin_id=? AND revision=?").get(workspace, twinId, expected);
    if (!row || typeof row.profile !== "string") throw new TwinMemoryRevisionConflict("Twin changed");
    const current = decodeProfile(JSON.parse(row.profile), workspace, twinId, expected);
    const next = { ...current, twin: { ...current.twin, revision: expected + 1, updatedAt: Math.max(Date.now(), current.twin.updatedAt) } };
    const result = db.prepare("UPDATE twin_memory_profile SET revision=?,profile=? WHERE singleton=1 AND workspace=? AND twin_id=? AND revision=?")
      .run(expected + 1, encodeProfile(next, workspace, twinId, expected + 1, current.twin), workspace, twinId, expected);
    if (result.changes !== 1) throw new TwinMemoryRevisionConflict("Twin changed");
  }
  function assertOwner(workspace: string, twinId: string) {
    assertGeneration(workspace);
    if (!db.prepare("SELECT 1 FROM twin_memory_profile WHERE singleton=1 AND workspace=? AND twin_id=?").get(workspace, twinId)) {
      throw new TwinMemoryRevisionConflict("Twin changed");
    }
    if (!guard.allows(twinId)) throw new TwinMemoryRevoked("Twin access withdrawn");
  }
  function lessonAllowed(twinId: string, lesson: SqliteTwinLesson) {
    return guard.allows(twinId, lesson.id) && (typeof lesson.origin !== "object" || guard.allowsSource(twinId, lesson.origin.thread));
  }
  const profileSchema = twinDiskState.extend({ twin: storedTwin.omit({ lessons: true }).nullable() });
  function decodeProfile(profile: unknown, workspace: string, twinId: string, revision: number) {
    const parsed = profileSchema.parse(profile);
    if (parsed.workspace !== workspace || !parsed.twin || parsed.twin.id !== twinId || parsed.twin.revision !== revision) throw new TwinMemoryRevisionConflict("Twin changed");
    return { ...parsed, twin: parsed.twin };
  }
  function encodeProfile(profile: unknown, workspace: string, twinId: string, revision: number, prior?: { name: string; style: string }): string {
    const parsed = decodeProfile(profile, workspace, twinId, revision);
    const content = JSON.stringify(profile);
    if (typeof content !== "string" || Buffer.byteLength(content) > 65_536) throw new Error("Invalid Twin profile");
    if ((parsed.twin.name !== prior?.name && containsTwinCredential(parsed.twin.name)) ||
        (parsed.twin.style !== prior?.style && containsTwinCredential(parsed.twin.style))) throw new TwinMemorySensitiveContent("Remove sensitive content before saving");
    return content;
  }
  function sourceContext(workspace: string, twinId: string, thread: string) {
    const row = db.prepare("SELECT profile,revision FROM twin_memory_profile WHERE singleton=1").get();
    const scope = db.prepare("SELECT all_personal,epoch FROM twin_memory_scope WHERE singleton=1").get();
    if (!row || typeof row.profile !== "string" || typeof row.revision !== "number" || !scope || (scope.all_personal !== 0 && scope.all_personal !== 1) ||
        (scope.epoch !== null && (typeof scope.epoch !== "string" || !z.uuid().safeParse(scope.epoch).success)) || (scope.all_personal === 0 && scope.epoch !== null)) throw new Error("Invalid Twin learning scope");
    const profile = decodeProfile(JSON.parse(row.profile), workspace, twinId, row.revision);
    return { paused: profile.twin.paused, selected: profile.twin.controls?.sourceIds.includes(thread) ?? false, revision: row.revision,
      ...(scope.all_personal === 1 && typeof scope.epoch === "string" ? { automaticEpoch: scope.epoch } : {}) };
  }
  function removeLessonGrants(workspace: string, twinId: string, revision: number, ids: ReadonlySet<string>, revokedSource?: string) {
    const row = db.prepare("SELECT profile FROM twin_memory_profile WHERE singleton=1 AND workspace=? AND twin_id=? AND revision=?").get(workspace, twinId, revision);
    if (!row || typeof row.profile !== "string") throw new TwinMemoryRevisionConflict("Twin changed");
    const profile = decodeProfile(JSON.parse(row.profile), workspace, twinId, revision);
    const controls = profile.twin.controls;
    if (controls === undefined) return;
    const parsed = z.object({ delegations: z.array(z.object({ lesson: z.string() }).passthrough()), sourceIds: z.array(z.string()).optional() }).passthrough().parse(controls);
    const next = { ...profile, twin: { ...profile.twin, controls: { ...parsed, delegations: parsed.delegations.filter(grant => !ids.has(grant.lesson)),
      ...(revokedSource !== undefined && parsed.sourceIds ? { sourceIds: parsed.sourceIds.filter(source => source !== revokedSource) } : {}) } } };
    db.prepare("UPDATE twin_memory_profile SET profile=? WHERE singleton=1").run(encodeProfile(next, workspace, twinId, revision));
  }

  return {
    // Raw owner storage for the host. Route-level source and audience checks run before disclosure.
    memoryId(workspace: string) {
      return readSnapshot(workspace, () => db.prepare("SELECT memory_id FROM twin_memory_profile WHERE workspace=?").get(workspace)?.memory_id);
    },
    hostState(workspace: string, includeLessons = true) {
      return readSnapshot(workspace, () => {
        const row = db.prepare("SELECT profile FROM twin_memory_profile WHERE workspace=?").get(workspace);
        if (typeof row?.profile !== "string") throw new TwinMemoryRevisionConflict("Twin changed");
        const state = profileSchema.parse(JSON.parse(row.profile));
        const twin = state.twin;
        if (!twin) return { ...state, twin: null, allPersonal: false, scopeEpoch: undefined };
        assertOwner(workspace, twin.id);
        const scope = sourceContext(workspace, twin.id, "");
        const enabled = db.prepare("SELECT all_personal FROM twin_memory_scope WHERE singleton=1").get()?.all_personal === 1;
        const stored = includeLessons ? db.prepare("SELECT id, source_thread, updated_at, payload FROM twin_memory_lessons l WHERE NOT EXISTS (SELECT 1 FROM twin_memory_pending_deletions p WHERE p.lesson_id=l.id) ORDER BY rowid").all().map(parseStoredRow) : undefined;
        const lessons = stored && (guard.visibleLessons?.(twin.id, stored) ?? stored.filter(lesson => lessonAllowed(twin.id, lesson)));
        return { ...state, twin: { ...twin, lessons }, allPersonal: enabled, scopeEpoch: scope.automaticEpoch };
      });
    },
    hostSources(workspace: string) {
      return readSnapshot(workspace, () => {
        const row = db.prepare("SELECT twin_id FROM twin_memory_profile WHERE workspace=?").get(workspace);
        if (typeof row?.twin_id !== "string") return [];
        const twinId = row.twin_id;
        assertOwner(workspace, twinId);
        return db.prepare("SELECT id,source_thread,updated_at,payload FROM twin_memory_lessons WHERE source_thread IS NOT NULL AND NOT EXISTS (SELECT 1 FROM twin_memory_pending_deletions p WHERE p.lesson_id=twin_memory_lessons.id)").all().flatMap(row => {
          const lesson = parseStoredRow(row);
          return typeof lesson.origin === "object" && lessonAllowed(twinId, lesson) ? [lesson.origin] : [];
        });
      });
    },
    hostMatches(workspace: string, twinId: string, expected: number, question: string) {
      const key = twinLessonKey(question);
      return readSnapshot(workspace, () => {
        assertOwner(workspace, twinId);
        const ctx = sourceContext(workspace, twinId, "");
        if (ctx.paused || ctx.revision !== expected) throw new TwinMemoryRevisionConflict("Twin changed");
        const rows = db.prepare("SELECT l.id,l.source_thread,l.updated_at,l.payload FROM twin_memory_keys k JOIN twin_memory_lessons l ON l.id=k.lesson_id WHERE k.key=? AND NOT EXISTS (SELECT 1 FROM twin_memory_pending_deletions p WHERE p.lesson_id=l.id)").all(key);
        return rows.map(parseStoredRow).filter(lesson => !sensitiveTwinLesson(lesson) && twinLessonKeys(lesson).includes(key) && lessonAllowed(twinId, lesson));
      });
    },
    commitHostEdit(workspace: string, expected: number, profile: unknown, lessons: readonly SqliteTwinLesson[], scope: { enabled: boolean; epoch?: string }) {
      const state = profileSchema.parse(profile);
      const twin = state.twin;
      if (!twin || twin.revision !== expected + 1 || lessons.length > SQLITE_TWIN_LESSON_CAPACITY ||
          new Set(lessons.map(lesson => lesson.id)).size !== lessons.length || (scope.epoch && (!scope.enabled || !z.uuid().safeParse(scope.epoch).success))) throw new TwinMemoryRevisionConflict("Twin changed");
      transaction(() => {
        assertOwner(workspace, twin.id);
        assertRevision(workspace, twin.id, expected);
        const prior = db.prepare("SELECT profile FROM twin_memory_profile WHERE singleton=1").get();
        const current = decodeProfile(JSON.parse(String(prior?.profile)), workspace, twin.id, expected + 1);
        if (current.creationEpoch !== state.creationEpoch || current.twin.creationId !== twin.creationId || current.twin.createdAt !== twin.createdAt) throw new TwinMemoryRevisionConflict("Twin changed");
        const previous = new Map(db.prepare("SELECT id,payload FROM twin_memory_lessons").all().map(row => [String(row.id), String(row.payload)]));
        for (const lesson of lessons) {
          const old = previous.get(lesson.id);
          previous.delete(lesson.id);
          if (old === JSON.stringify(lesson)) continue;
          if (!lessonAllowed(twin.id, lesson)) throw new TwinMemoryRevoked("Lesson withdrawn");
          insertLesson(lesson);
        }
        if (previous.size) {
          withdraw(twin.id, [...previous.keys()]);
          const keys = db.prepare("DELETE FROM twin_memory_keys WHERE lesson_id=?");
          const tokens = db.prepare("DELETE FROM twin_memory_tokens WHERE lesson_id=?");
          const signatures = db.prepare("DELETE FROM twin_memory_signatures WHERE lesson_id=?");
          const forget = db.prepare("DELETE FROM twin_memory_lessons WHERE id=?");
          for (const id of previous.keys()) {
            keys.run(id);
            tokens.run(id);
            signatures.run(id);
            forget.run(id);
          }
        }
        db.prepare("UPDATE twin_memory_profile SET profile=? WHERE singleton=1").run(encodeProfile(state, workspace, twin.id, twin.revision, current.twin));
        db.prepare("UPDATE twin_memory_scope SET all_personal=?, epoch=? WHERE singleton=1").run(Number(scope.enabled), scope.epoch ?? null);
      });
    },
    recover(workspace: string, authorize: (intent: Readonly<Intent>) => boolean) {
      assertSchema();
      guard.assertWorkspace(workspace);
      const intent = pendingIntent();
      if (!intent) {
        const reservation = guard.reservation();
        if (!reservation) {
          db.exec("BEGIN IMMEDIATE");
          try {
            assertSchema();
            assertNoIntent();
            if (guard.reservation()) throw new Error("Twin mutation requires recovery");
            const row = db.prepare("SELECT workspace,memory_id,generation FROM twin_memory_profile WHERE singleton=1").get();
            if (row && row.workspace !== workspace) throw new Error("Twin recovery state changed");
            guard.assertGeneration(row?.generation as string | undefined, row?.memory_id as string | undefined);
            db.exec("COMMIT");
            return false;
          } catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
        }
        const restored: Intent = { workspace, ...reservation };
        if (intentDigest(restored) !== restored.digest) throw new Error("Invalid Twin mutation intent");
        const review = { ...restored, changeset: restored.changeset.slice(), withdrawals: restored.withdrawals.map(item => ({ ...item, lessons: item.lessons?.slice() })) };
        if (authorize(review) !== true) throw new Error("Twin recovery requires authorization");
        db.exec("BEGIN IMMEDIATE");
        try {
          assertSchema();
          assertNoIntent();
          const row = db.prepare("SELECT workspace,memory_id,generation FROM twin_memory_profile WHERE singleton=1").get();
          if (reservation.previous === undefined ? Boolean(row) : !row || row.workspace !== workspace || row.memory_id !== reservation.memoryId || row.generation !== reservation.previous) throw new Error("Twin recovery state changed");
          guard.assertReservation(reservation.previous, reservation.next, reservation.memoryId, reservation.digest);
          db.prepare("INSERT INTO twin_memory_intent(singleton,workspace,memory_id,previous,next,withdrawals,changeset,digest) VALUES(1,?,?,?,?,?,?,?)")
            .run(workspace, restored.memoryId, restored.previous ?? null, restored.next, JSON.stringify(restored.withdrawals), restored.changeset, restored.digest);
          db.exec("COMMIT");
          guard.advanceGeneration(restored.previous, restored.next, restored.withdrawals, restored.memoryId, restored.digest);
          finishIntent(restored);
          return true;
        } catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
      }
      const review = { ...intent, changeset: intent.changeset.slice(), withdrawals: intent.withdrawals.map(item => ({ ...item, lessons: item.lessons?.slice() })) };
      if (intent.workspace !== workspace || authorize(review) !== true) throw new Error("Twin recovery requires authorization");
      let advanced = true;
      try { guard.assertGeneration(intent.next, intent.memoryId, intent.digest); } catch { advanced = false; }
      if (!advanced) {
        guard.assertReservation(intent.previous, intent.next, intent.memoryId, intent.digest);
        guard.advanceGeneration(intent.previous, intent.next, intent.withdrawals, intent.memoryId, intent.digest);
      }
      finishIntent(intent);
      return true;
    },
    initialize(workspace: string, twinId: string, revision: number, profile: unknown, lessons: readonly SqliteTwinLesson[], scope: { enabled: boolean; epoch?: string; verify?: () => boolean } = { enabled: false }) {
      guard.assertWorkspace(workspace);
      if (!workspace || !twinId || !Number.isSafeInteger(revision) || revision <= 0 || revision >= Number.MAX_SAFE_INTEGER || lessons.length > SQLITE_TWIN_LESSON_CAPACITY ||
          new Set(lessons.map(lesson => lesson.id)).size !== lessons.length) throw new Error("Invalid Twin migration");
      if (!guard.allows(twinId) || lessons.some(lesson => !guard.allows(twinId, lesson.id) || (typeof lesson.origin === "object" && !guard.allowsSource(twinId, lesson.origin.thread)))) throw new TwinMemoryRevoked("Twin access withdrawn");
      if (typeof scope.enabled !== "boolean" || (scope.epoch !== undefined && (!scope.enabled || !z.uuid().safeParse(scope.epoch).success))) throw new Error("Invalid Twin learning scope");
      if (scope.enabled && scope.verify?.() !== true) throw new TwinMemoryRevoked("Learning scope not authorized");
      const memoryId = randomUUID();
      transaction(() => {
        db.prepare("INSERT INTO twin_memory_profile(singleton,memory_id,workspace,generation,twin_id,revision,profile) VALUES(1,?,?,?,?,?,?)")
          .run(memoryId, workspace, randomUUID(), twinId, revision, encodeProfile(profile, workspace, twinId, revision));
        db.prepare("INSERT INTO twin_memory_used_ids(id) VALUES(?)").run(twinId);
        db.prepare("INSERT INTO twin_memory_scope(singleton,all_personal,epoch) VALUES(1,?,?)").run(scope.enabled ? 1 : 0, scope.epoch ?? null);
        for (const lesson of lessons) insertLesson(lesson, true);
      });
      return memoryId;
    },
    profile(workspace: string) {
      assertSchema();
      guard.assertWorkspace(workspace);
      assertNoIntent();
      const present = db.prepare("SELECT 1 FROM twin_memory_profile WHERE singleton=1").get();
      if (!present) { guard.assertGeneration(undefined); return; }
      return readSnapshot(workspace, () => {
      const row = db.prepare("SELECT memory_id,workspace,twin_id,revision,profile FROM twin_memory_profile WHERE singleton=1").get();
      if (!row) throw new TwinMemoryRevisionConflict("Twin changed");
      if (row.workspace !== workspace || typeof row.memory_id !== "string" || !z.uuid().safeParse(row.memory_id).success || typeof row.profile !== "string") throw new Error("Invalid Twin memory profile");
      const profile = profileSchema.parse(JSON.parse(row.profile));
      if (profile.workspace !== workspace || (profile.twin === null ? row.twin_id !== null || row.revision !== null :
        typeof row.twin_id !== "string" || typeof row.revision !== "number" || !Number.isSafeInteger(row.revision) || row.revision < 1 || profile.twin.id !== row.twin_id || profile.twin.revision !== row.revision)) throw new Error("Invalid Twin memory profile");
      if (profile.twin && [profile.twin.name, profile.twin.style].some(containsTwinCredential)) throw new TwinMemorySensitiveContent("Remove sensitive content before saving");
      if (profile.twin && !guard.allows(profile.twin.id)) throw new TwinMemoryRevoked("Twin access withdrawn");
      const twin = profile.twin;
      const visible = twin?.controls ? { ...profile, twin: { ...twin, controls: { ...twin.controls,
        delegations: twin.controls.delegations.filter(grant => guard.allows(twin.id, grant.lesson)) } } } : profile;
      return { memoryId: row.memory_id, twinId: row.twin_id, revision: row.revision, profile: visible };
      });
    },
    updateProfile(workspace: string, twinId: string, expected: number, profile: unknown) {
      return transaction(() => {
        assertOwner(workspace, twinId);
        assertRevision(workspace, twinId, expected);
        const row = db.prepare("SELECT profile FROM twin_memory_profile WHERE singleton=1").get();
        if (!row || typeof row.profile !== "string") throw new TwinMemoryRevisionConflict("Twin changed");
        const current = decodeProfile(JSON.parse(row.profile), workspace, twinId, expected + 1);
        const parsed = decodeProfile(profile, workspace, twinId, expected);
        if (parsed.schemaVersion !== current.schemaVersion || parsed.owner !== current.owner || parsed.creationEpoch !== current.creationEpoch ||
            parsed.twin.creationId !== current.twin.creationId || parsed.twin.createdAt !== current.twin.createdAt) throw new TwinMemoryRevisionConflict("Twin identity changed");
        if (JSON.stringify(parsed.twin.controls ?? null) !== JSON.stringify(current.twin.controls ?? null)) throw new TwinMemoryRevoked("Twin permissions require separate authorization");
        if (parsed.twin.controls?.sourceIds.some(source => !guard.allowsSource(twinId, source))) throw new TwinMemoryRevoked("Source access withdrawn");
        const next = { ...parsed, twin: { ...parsed.twin, revision: expected + 1, updatedAt: current.twin.updatedAt } };
        db.prepare("UPDATE twin_memory_profile SET profile=? WHERE singleton=1").run(encodeProfile(next, workspace, twinId, expected + 1));
        return expected + 1;
      });
    },
    learningScope(workspace: string, twinId: string) {
      return readSnapshot(workspace, () => {
        assertOwner(workspace, twinId);
        const row = db.prepare("SELECT all_personal,epoch FROM twin_memory_scope WHERE singleton=1").get();
        if (!row || (row.all_personal !== 0 && row.all_personal !== 1) || (row.epoch !== null && (typeof row.epoch !== "string" || !z.uuid().safeParse(row.epoch).success)) || (row.all_personal === 0 && row.epoch !== null)) throw new Error("Invalid Twin learning scope");
        return { enabled: row.all_personal === 1, ...(row.epoch === null ? {} : { epoch: row.epoch as string }) };
      });
    },
    mayLearnFrom(workspace: string, twinId: string, thread: string, verifySource: (thread: string, scope: { selected: boolean; automaticEpoch?: string }) => boolean) {
      return readSnapshot(workspace, () => {
        assertOwner(workspace, twinId);
        const context = sourceContext(workspace, twinId, thread);
        return !context.paused && (context.selected || context.automaticEpoch !== undefined) && guard.allowsSource(twinId, thread) && verifySource(thread, { selected: context.selected,
          ...(context.automaticEpoch ? { automaticEpoch: context.automaticEpoch } : {}) }) === true && guard.allows(twinId) && guard.allowsSource(twinId, thread);
      });
    },
    setLearningScope(workspace: string, twinId: string, expected: number, enabled: boolean, authorize: () => boolean) {
      return transaction(() => {
        assertOwner(workspace, twinId);
        if (typeof enabled !== "boolean" || !db.prepare("SELECT 1 FROM twin_memory_profile WHERE singleton=1 AND workspace=? AND twin_id=? AND revision=?").get(workspace, twinId, expected)) throw new TwinMemoryRevisionConflict("Twin changed");
        const current = db.prepare("SELECT all_personal,epoch FROM twin_memory_scope WHERE singleton=1").get();
        if (!current || (current.all_personal !== 0 && current.all_personal !== 1) || (current.epoch !== null && (typeof current.epoch !== "string" || !z.uuid().safeParse(current.epoch).success)) || (current.all_personal === 0 && current.epoch !== null)) throw new Error("Invalid Twin learning scope");
        if ((enabled && current.all_personal === 1 && typeof current.epoch === "string") || (!enabled && current.all_personal === 0)) return { revision: expected, enabled, ...(typeof current.epoch === "string" ? { epoch: current.epoch } : {}) };
        if (enabled && authorize() !== true) throw new TwinMemoryRevoked("Learning scope not authorized");
        assertRevision(workspace, twinId, expected);
        const epoch = enabled ? randomUUID() : null;
        if (db.prepare("UPDATE twin_memory_scope SET all_personal=?,epoch=? WHERE singleton=1").run(enabled ? 1 : 0, epoch).changes !== 1) throw new Error("Invalid Twin learning scope");
        return { revision: expected + 1, enabled, ...(epoch ? { epoch } : {}) };
      }, result => result.revision !== expected);
    },
    // This changes stored configuration only; each phone read still requires a live paired-device grant.
    setPhone(workspace: string, twinId: string, expected: number, enabled: boolean, ownerCurrent: () => boolean, grantCurrent: () => boolean) {
      let granting = false;
      const check = () => {
        if (ownerCurrent() !== true) throw new TwinMemoryRevoked("Owner access required");
        if (granting && grantCurrent() !== true) throw new TwinMemoryRevoked("Phone access not authorized");
      };
      return transaction(() => {
        check();
        assertOwner(workspace, twinId);
        if (typeof enabled !== "boolean") throw new Error("Invalid Twin permission");
        const row = db.prepare("SELECT profile FROM twin_memory_profile WHERE singleton=1 AND workspace=? AND twin_id=? AND revision=?").get(workspace, twinId, expected);
        if (!row || typeof row.profile !== "string") throw new TwinMemoryRevisionConflict("Twin changed");
        const profile = decodeProfile(JSON.parse(row.profile), workspace, twinId, expected);
        const controls = profile.twin.controls ?? { sourceIds: [], delegations: [], phone: false };
        if (controls.phone === enabled) return { revision: expected, phoneConfigured: enabled };
        granting = enabled;
        check();
        assertRevision(workspace, twinId, expected);
        const next = { ...profile, twin: { ...profile.twin, revision: expected + 1, updatedAt: Math.max(Date.now(), profile.twin.updatedAt), controls: { ...controls, phone: enabled } } };
        db.prepare("UPDATE twin_memory_profile SET profile=? WHERE singleton=1").run(encodeProfile(next, workspace, twinId, expected + 1));
        return { revision: expected + 1, phoneConfigured: enabled };
      }, result => result.revision !== expected, check);
    },
    // A stored room grant is not a live recipient authorization; the sender must check membership and revocation again.
    setDelegation(workspace: string, twinId: string, expected: number, room: string, lessonId: string, enabled: boolean,
      ownerCurrent: () => boolean, grantCurrent: (grant: { room: string; lessonId: string; digest: string }) => boolean) {
      let granting: { room: string; lessonId: string; digest: string } | undefined;
      const check = () => {
        if (ownerCurrent() !== true) throw new TwinMemoryRevoked("Owner access required");
        if (granting && grantCurrent({ ...granting }) !== true) throw new TwinMemoryRevoked("Room access not authorized");
      };
      return transaction(() => {
        check();
        assertOwner(workspace, twinId);
        if (typeof enabled !== "boolean" || !/^[\w-]{1,128}$/u.test(room) || !z.uuid().safeParse(lessonId).success) throw new Error("Invalid Twin permission");
        const row = db.prepare("SELECT profile FROM twin_memory_profile WHERE singleton=1 AND workspace=? AND twin_id=? AND revision=?").get(workspace, twinId, expected);
        if (!row || typeof row.profile !== "string") throw new TwinMemoryRevisionConflict("Twin changed");
        const profile = decodeProfile(JSON.parse(row.profile), workspace, twinId, expected);
        const controls = profile.twin.controls ?? { sourceIds: [], delegations: [], phone: false };
        const others = controls.delegations.filter(item => item.room !== room || item.lesson !== lessonId);
        const present = others.length !== controls.delegations.length;
        if (present === enabled) return { revision: expected, roomConfigured: enabled };
        if (enabled) {
          const source = db.prepare("SELECT l.id,l.source_thread,l.updated_at,l.payload FROM twin_memory_lessons l WHERE l.id=? AND NOT EXISTS (SELECT 1 FROM twin_memory_pending_deletions p WHERE p.lesson_id=l.id)").get(lessonId);
          if (!source || !guard.allows(twinId, lessonId)) throw new TwinMemoryRevoked("Lesson access withdrawn");
          const lesson = decodeLessonRow(source);
          if (lesson.origin !== "manual") throw new TwinMemoryRevoked("Lesson not authorized for room access");
          if (others.length >= 80) throw new TwinMemoryCapacityExceeded("Twin room grants full");
          granting = { room, lessonId, digest: createHash("sha256").update(JSON.stringify([lesson.question, lesson.answer, lesson.aliases ?? [], lesson.origin])).digest("hex") };
          check();
        }
        assertRevision(workspace, twinId, expected);
        const delegations = enabled ? [...others, { room, lesson: lessonId }] : others;
        const next = { ...profile, twin: { ...profile.twin, revision: expected + 1, updatedAt: Math.max(Date.now(), profile.twin.updatedAt), controls: { ...controls, delegations } } };
        db.prepare("UPDATE twin_memory_profile SET profile=? WHERE singleton=1").run(encodeProfile(next, workspace, twinId, expected + 1));
        return { revision: expected + 1, roomConfigured: enabled };
      }, result => result.revision !== expected, check);
    },
    createTwin(workspace: string, expectedEpoch: string, profile: unknown) {
      guard.assertWorkspace(workspace);
      return transaction(() => {
        const row = db.prepare("SELECT workspace,profile FROM twin_memory_profile WHERE singleton=1").get();
        if (!row || row.workspace !== workspace || typeof row.profile !== "string") throw new TwinMemoryRevisionConflict("Twin changed");
        const current = profileSchema.parse(JSON.parse(row.profile));
        const next = profileSchema.parse(profile);
        if (current.workspace !== workspace || next.workspace !== workspace || current.creationEpoch !== expectedEpoch ||
            next.creationEpoch !== expectedEpoch || !next.twin || next.twin.revision !== 1) throw new TwinMemoryRevisionConflict("Twin changed");
        if (current.twin) {
          if (!guard.allows(current.twin.id)) throw new TwinMemoryRevoked("Twin access withdrawn");
          if (current.twin.creationId !== next.twin.creationId) throw new TwinMemoryRevisionConflict("Twin already exists");
          return { created: false, profile: current };
        }
        if (db.prepare("SELECT 1 FROM twin_memory_used_ids WHERE id=?").get(next.twin.id)) throw new TwinMemoryRevisionConflict("Twin identity was already used");
        if (db.prepare("SELECT 1 FROM twin_memory_pending_deletions LIMIT 1").get()) throw new Error("Twin deletion cleanup pending");
        if (!guard.allows(next.twin.id)) throw new TwinMemoryRevoked("Twin access withdrawn");
        const encoded = encodeProfile(next, workspace, next.twin.id, 1);
        db.prepare("INSERT INTO twin_memory_used_ids(id) VALUES(?)").run(next.twin.id);
        const result = db.prepare("UPDATE twin_memory_profile SET twin_id=?,revision=1,profile=? WHERE singleton=1 AND workspace=? AND twin_id IS NULL AND revision IS NULL")
          .run(next.twin.id, encoded, workspace);
        if (result.changes !== 1) throw new TwinMemoryRevisionConflict("Twin changed");
        return { created: true, profile: next };
      }, result => result.created);
    },
    save(workspace: string, twinId: string, expected: number, input: SqliteTwinLesson, verifySource?: TwinSourceVerifier, authorizeProvider?: () => boolean) {
      let checked: SqliteTwinLesson | undefined, providerApprovalRequired = false;
      return transaction(() => {
        assertOwner(workspace, twinId);
        assertRevision(workspace, twinId, expected);
        const lesson = validatedLesson(input);
        checked = lesson;
        if (!guard.allows(twinId, lesson.id)) throw new TwinMemoryRevoked("Lesson access withdrawn");
        if (typeof lesson.origin === "object" && !guard.allowsSource(twinId, lesson.origin.thread)) throw new TwinMemoryRevoked("Source access withdrawn");
        if (typeof lesson.origin === "object") {
          const context = sourceContext(workspace, twinId, lesson.origin.thread);
          if (context.paused || verifySource?.(structuredClone(lesson.origin), { ...context, purpose: "store" }) !== "verified") throw new TwinMemoryRevoked("Source ownership not verified");
        }
        const existingRow = db.prepare("SELECT id,source_thread,updated_at,payload FROM twin_memory_lessons WHERE id=?").get(lesson.id);
        const existing = existingRow ? decodeLessonRow(existingRow) : undefined;
        if (existing && JSON.stringify(existing.origin ?? null) !== JSON.stringify(lesson.origin ?? null)) throw new TwinMemoryRevisionConflict("Lesson source changed");
        const content = (value: SqliteTwinLesson) => JSON.stringify([value.question, value.answer, value.aliases ?? [], value.origin ?? null]);
        providerApprovalRequired = Boolean(lesson.allowProvider && (!existing?.allowProvider || content(existing) !== content(lesson)));
        if (providerApprovalRequired && authorizeProvider?.() !== true) throw new TwinMemoryRevoked("Provider access not authorized");
        if (!existing && Number(db.prepare("SELECT COUNT(*) AS n FROM twin_memory_lessons").get()?.n) >= SQLITE_TWIN_LESSON_CAPACITY) throw new TwinMemoryCapacityExceeded("Twin memory full");
        insertLesson({ ...lesson, updatedAt: Math.max(Date.now(), existing?.updatedAt ?? 0) });
        if (existing) removeLessonGrants(workspace, twinId, expected + 1, new Set([lesson.id]));
        return expected + 1;
      }, undefined, () => {
        if (providerApprovalRequired && authorizeProvider?.() !== true) throw new TwinMemoryRevoked("Provider access not authorized");
        if (!checked || !guard.allows(twinId, checked.id)) throw new TwinMemoryRevoked("Lesson access withdrawn");
        if (typeof checked.origin === "object" && !guard.allowsSource(twinId, checked.origin.thread)) throw new TwinMemoryRevoked("Source access withdrawn");
      });
    },
    forget(workspace: string, twinId: string, expected: number, lessonId: string) {
      return transaction(() => {
        assertOwner(workspace, twinId);
        assertRevision(workspace, twinId, expected);
        if (!db.prepare("SELECT 1 FROM twin_memory_lessons WHERE id=?").get(lessonId)) throw new TwinMemoryRevisionConflict("Lesson changed");
        withdraw(twinId, [lessonId]);
        db.prepare("DELETE FROM twin_memory_keys WHERE lesson_id=?").run(lessonId);
        db.prepare("DELETE FROM twin_memory_tokens WHERE lesson_id=?").run(lessonId);
        db.prepare("DELETE FROM twin_memory_signatures WHERE lesson_id=?").run(lessonId);
        const result = db.prepare("DELETE FROM twin_memory_lessons WHERE id=?").run(lessonId);
        if (result.changes !== 1) throw new TwinMemoryRevisionConflict("Lesson changed");
        removeLessonGrants(workspace, twinId, expected + 1, new Set([lessonId]));
        return expected + 1;
      });
    },
    forgetSource(workspace: string, twinId: string, expected: number, thread: string, verifySource: (thread: string) => boolean) {
      return transaction(() => {
        assertOwner(workspace, twinId);
        if (!db.prepare("SELECT 1 FROM twin_memory_profile WHERE singleton=1 AND workspace=? AND twin_id=? AND revision=?").get(workspace, twinId, expected)) throw new TwinMemoryRevisionConflict("Twin changed");
        if (!guard.allowsSource(twinId, thread)) return { revision: expected, removed: 0 };
        if (verifySource(thread) !== true) throw new TwinMemoryRevoked("Source ownership not verified");
        assertRevision(workspace, twinId, expected);
        const ids = db.prepare("SELECT id FROM twin_memory_lessons WHERE source_thread=? AND id NOT IN (SELECT lesson_id FROM twin_memory_pending_deletions)").all(thread).map(row => String(row.id));
        withdraw(twinId, ids.length ? ids : undefined, thread);
        if (ids.length) {
          const result = db.prepare("INSERT INTO twin_memory_pending_deletions(lesson_id,twin_id) SELECT id,? FROM twin_memory_lessons WHERE source_thread=? AND id NOT IN (SELECT lesson_id FROM twin_memory_pending_deletions)").run(twinId, thread);
          if (result.changes !== ids.length) throw new TwinMemoryRevisionConflict("Source changed");
        }
        removeLessonGrants(workspace, twinId, expected + 1, new Set(ids), thread);
        return { revision: expected + 1, removed: ids.length };
      }, result => result.revision !== expected);
    },
    deleteTwin(workspace: string, twinId: string, expected: number) {
      return transaction(() => {
        assertOwner(workspace, twinId);
        assertRevision(workspace, twinId, expected);
        const row = db.prepare("SELECT profile FROM twin_memory_profile WHERE singleton=1").get();
        if (!row || typeof row.profile !== "string") throw new TwinMemoryRevisionConflict("Twin changed");
        const profile = decodeProfile(JSON.parse(row.profile), workspace, twinId, expected + 1);
        const next = { ...profile, creationEpoch: randomUUID(), twin: null };
        withdraw(twinId);
        db.prepare("UPDATE twin_memory_scope SET all_personal=0,epoch=NULL WHERE singleton=1").run();
        db.prepare("INSERT OR IGNORE INTO twin_memory_pending_deletions(lesson_id,twin_id) SELECT id,? FROM twin_memory_lessons").run(twinId);
        db.prepare("UPDATE twin_memory_profile SET twin_id=NULL,revision=NULL,profile=? WHERE singleton=1").run(JSON.stringify(next));
        return next.creationEpoch;
      });
    },
    finishWithdrawnTwin(workspace: string, twinId: string) {
      guard.assertWorkspace(workspace);
      return transaction(() => {
        const row = db.prepare("SELECT twin_id,revision,profile FROM twin_memory_profile WHERE singleton=1 AND workspace=?").get(workspace);
        if (!row || row.twin_id !== twinId || typeof row.revision !== "number" || typeof row.profile !== "string" || guard.allows(twinId)) {
          throw new TwinMemoryRevisionConflict("Twin changed");
        }
        const current = decodeProfile(JSON.parse(row.profile), workspace, twinId, row.revision);
        const next = { ...current, creationEpoch: randomUUID(), twin: null };
        db.prepare("UPDATE twin_memory_scope SET all_personal=0,epoch=NULL WHERE singleton=1").run();
        db.prepare("INSERT OR IGNORE INTO twin_memory_pending_deletions(lesson_id,twin_id) SELECT id,? FROM twin_memory_lessons").run(twinId);
        db.prepare("UPDATE twin_memory_profile SET twin_id=NULL,revision=NULL,profile=? WHERE singleton=1").run(JSON.stringify(next));
        if (guard.allows(twinId)) throw new TwinMemoryRevisionConflict("Twin changed");
        return next.creationEpoch;
      });
    },
    withdrawnTwin(workspace: string) {
      return readSnapshot(workspace, () => {
      const row = db.prepare("SELECT workspace,twin_id FROM twin_memory_profile WHERE singleton=1").get();
      if (!row || row.workspace !== workspace) throw new TwinMemoryRevisionConflict("Twin changed");
      if (row.twin_id === null) return;
      if (typeof row.twin_id !== "string" || !z.uuid().safeParse(row.twin_id).success) throw new Error("Invalid Twin memory profile");
      return guard.allows(row.twin_id) ? undefined : { twinId: row.twin_id };
      });
    },
    purgeWithdrawn(workspace: string, limit = 50) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error("Invalid Twin cleanup batch");
      return transaction(() => {
        const row = db.prepare("SELECT workspace,twin_id FROM twin_memory_profile WHERE singleton=1").get();
        if (!row || row.workspace !== workspace) throw new TwinMemoryRevisionConflict("Twin changed");
        const pending = db.prepare("SELECT lesson_id,twin_id FROM twin_memory_pending_deletions ORDER BY lesson_id LIMIT ?").all(limit);
        for (const item of pending) {
          if (typeof item.lesson_id !== "string" || !z.uuid().safeParse(item.lesson_id).success || typeof item.twin_id !== "string" || !z.uuid().safeParse(item.twin_id).success || (row.twin_id !== null && row.twin_id !== item.twin_id) || guard.allows(item.twin_id, item.lesson_id)) throw new TwinMemoryRevoked("Twin cleanup not authorized");
          db.prepare("DELETE FROM twin_memory_keys WHERE lesson_id=?").run(item.lesson_id);
          db.prepare("DELETE FROM twin_memory_tokens WHERE lesson_id=?").run(item.lesson_id);
          db.prepare("DELETE FROM twin_memory_signatures WHERE lesson_id=?").run(item.lesson_id);
          db.prepare("DELETE FROM twin_memory_pending_deletions WHERE lesson_id=?").run(item.lesson_id);
          db.prepare("DELETE FROM twin_memory_lessons WHERE id=?").run(item.lesson_id);
        }
        return pending.length;
      }, count => count > 0);
    },
    cleanupStatus(workspace: string, authorizeOwner: () => boolean) {
      if (authorizeOwner() !== true) throw new TwinMemoryRevoked("Owner access required");
      return readSnapshot(workspace, () => {
        const row = db.prepare("SELECT count(*) AS n FROM twin_memory_pending_deletions").get();
        if (typeof row?.n !== "number" || !Number.isSafeInteger(row.n) || row.n < 0 || row.n > SQLITE_TWIN_LESSON_CAPACITY) throw new Error("Invalid Twin cleanup state");
        return { remaining: row.n };
      });
    },
    exact(workspace: string, twinId: string, question: string, verifySource?: TwinSourceVerifier) {
      return readSnapshot(workspace, () => {
      assertOwner(workspace, twinId);
      if (sourceContext(workspace, twinId, "").paused) throw new TwinMemoryRevoked("Twin paused");
      const key = twinLessonKey(question);
      if (!key || !/[\p{L}\p{N}]/u.test(key)) return;
      const rows = db.prepare("SELECT l.id,l.source_thread,l.updated_at,l.payload FROM twin_memory_keys k JOIN twin_memory_lessons l ON l.id=k.lesson_id WHERE k.key=? AND NOT EXISTS (SELECT 1 FROM twin_memory_pending_deletions p WHERE p.lesson_id=l.id) LIMIT 2").all(key);
      if (rows.length > 1) throw new TwinMemoryAmbiguous("Twin knowledge is ambiguous");
      if (!rows[0]) return;
      const lesson = decodeLessonRow(rows[0]);
      if (!twinLessonKeys(lesson).includes(key)) throw new Error("Invalid Twin lesson index");
      if (!guard.allows(twinId, lesson.id)) return;
      if (typeof lesson.origin === "object") {
        if (!guard.allowsSource(twinId, lesson.origin.thread)) return;
        const proof = verifySource?.(structuredClone(lesson.origin), { ...sourceContext(workspace, twinId, lesson.origin.thread), purpose: "retrieve" });
        if (proof === "revoked") return;
        if (proof !== "verified") throw new TwinMemoryVerificationPending("Twin source verification pending");
        if (!guard.allows(twinId, lesson.id) || !guard.allowsSource(twinId, lesson.origin.thread)) return;
      }
      return lesson;
      });
    },
    providerConversationLesson(workspace: string, twinId: string, expected: number, lessonId: string, authorizeAudience: () => boolean, authorizeRecipient: (lesson: SqliteTwinLesson) => boolean, verifySource: TwinExternalSourceVerifier) {
      if (authorizeAudience() !== true) throw new TwinMemoryRevoked("Recipient access not authorized");
      const result = readSnapshot(workspace, () => {
        assertOwner(workspace, twinId);
        const profile = db.prepare("SELECT profile,revision FROM twin_memory_profile WHERE singleton=1").get();
        if (!profile || typeof profile.profile !== "string" || profile.revision !== expected) throw new TwinMemoryRevisionConflict("Twin changed");
        if (decodeProfile(JSON.parse(profile.profile), workspace, twinId, expected).twin.paused) throw new TwinMemoryRevoked("Twin paused");
        const row = db.prepare("SELECT l.id,l.source_thread,l.updated_at,l.payload FROM twin_memory_lessons l WHERE l.id=? AND NOT EXISTS (SELECT 1 FROM twin_memory_pending_deletions p WHERE p.lesson_id=l.id)").get(lessonId);
        if (!row) return;
        const lesson = decodeLessonRow(row);
        if (typeof lesson.origin !== "object" || !lesson.allowProvider || !guard.allows(twinId, lesson.id) || !guard.allowsSource(twinId, lesson.origin.thread)) return;
        const proof = verifySource(structuredClone(lesson.origin), { ...sourceContext(workspace, twinId, lesson.origin.thread), purpose: "external", twinId, lessonId: lesson.id, question: lesson.question, answer: lesson.answer });
        if (proof?.status === "revoked") return;
        if (proof?.status !== "verified" || !/^[a-f0-9]{64}$/u.test(proof.witness)) throw new TwinMemoryVerificationPending("Twin source verification pending");
        if (authorizeRecipient(structuredClone(lesson)) !== true) return;
        return { lesson, witness: proof.witness };
      });
      if (authorizeAudience() !== true) throw new TwinMemoryRevoked("Recipient access not authorized");
      if (result && !lessonAllowed(twinId, result.lesson)) throw new TwinMemoryRevoked("Twin candidate unavailable");
      return result;
    },
    candidatesForProvider(workspace: string, twinId: string, question: string, audience: "owner" | "recipient", audienceKey: string, authorizeAudience: (audience: "owner" | "recipient", audienceKey: string) => { binding: string; allowedLessonIds?: readonly string[] } | undefined, authorizeCandidate: (lesson: SqliteTwinLesson) => boolean, verifySource: TwinExternalSourceVerifier) {
      if ((audience !== "owner" && audience !== "recipient") || typeof audienceKey !== "string" || !audienceKey || audienceKey.length > 256) throw new TwinMemoryRevoked("Audience access not authorized");
      const grants = authorizeAudience(audience, audienceKey);
      if (!grants || typeof grants !== "object" || Array.isArray(grants) || ![Object.prototype, null].includes(Object.getPrototypeOf(grants))) throw new TwinMemoryRevoked("Audience access not authorized");
      if (typeof grants.binding !== "string" || !/^[a-f0-9]{64}$/u.test(grants.binding)) throw new TwinMemoryRevoked("Audience access not authorized");
      const audienceBinding = grants.binding;
      if (typeof question !== "string" || !question.trim() || question.length > AI_TWIN_QUESTION_MAX) throw new Error("Invalid Twin question");
      if (containsTwinCredential(question)) throw new TwinMemorySensitiveContent("Remove sensitive content before continuing");
      const questionDigest = createHash("sha256").update(question.trim()).digest("hex"), audienceDigest = createHash("sha256").update(JSON.stringify([audience, audienceKey, audienceBinding])).digest("hex");
      // Snapshot the grant: callers may revoke or mutate their authorization while
      // source and per-lesson checks run. Never return candidates on a stale grant.
      const permittedIds = Array.isArray(grants.allowedLessonIds) ? Array.from(grants.allowedLessonIds) : undefined;
      if (audience === "recipient" && (!Array.isArray(permittedIds) || permittedIds.length > 1_000 || new Set(permittedIds).size !== permittedIds.length || permittedIds.some(id => !z.uuid().safeParse(id).success))) throw new TwinMemoryRevoked("Recipient grants not available");
      const allowed = audience === "recipient" ? JSON.stringify(permittedIds) : null;
      const unavailable = (reason: "needs_refinement" | "verification_pending" | "permission_required" | "no_match") => ({ status: audience === "recipient" ? "unavailable" as const : reason, candidates: [] });
      const assertAudienceCurrent = () => {
        const current = authorizeAudience(audience, audienceKey);
        if (!current || current.binding !== audienceBinding || (audience === "recipient" &&
            (!Array.isArray(current.allowedLessonIds) || current.allowedLessonIds.length !== permittedIds!.length ||
             new Set(current.allowedLessonIds).size !== current.allowedLessonIds.length ||
             Array.from(current.allowedLessonIds).some(id => !z.uuid().safeParse(id).success || !permittedIds!.includes(id))))) {
          throw new TwinMemoryRevoked("Audience access not authorized");
        }
      };
      const selected: SqliteTwinLesson[] = [];
      const result = readSnapshot(workspace, generation => {
        assertOwner(workspace, twinId);
        if (sourceContext(workspace, twinId, "").paused) throw new TwinMemoryRevoked("Twin paused");
        const tokens = twinSearchTokens(question).slice(0, 16);
        if (tokens.length < 2) return unavailable("needs_refinement");
        const signature = twinSearchSafetySignature(question);
        const counts: { token: string; count: number }[] = [];
        const countPosting = db.prepare("SELECT count(*) AS n FROM (SELECT 1 FROM twin_memory_tokens t JOIN twin_memory_signatures s ON s.lesson_id=t.lesson_id AND s.signature=? WHERE t.token=? AND (? IS NULL OR t.lesson_id IN (SELECT value FROM json_each(?))) AND NOT EXISTS (SELECT 1 FROM twin_memory_pending_deletions p WHERE p.lesson_id=t.lesson_id) LIMIT 8001)");
        let postingBudget = 0;
        for (const token of tokens) {
          const count = Number(countPosting.get(signature, token, allowed, allowed)?.n);
          if (!Number.isSafeInteger(count) || count < 0) throw new Error("Invalid Twin search index");
          postingBudget += count;
          if (postingBudget > 8_000) return unavailable("needs_refinement");
          if (count) counts.push({ token, count });
        }
        if (counts.length < 2) return unavailable("no_match");
        const scores = new Map<string, { hits: number; topics: number; tokens: string[] }>();
        const posting = db.prepare("SELECT t.lesson_id FROM twin_memory_tokens t JOIN twin_memory_signatures s ON s.lesson_id=t.lesson_id AND s.signature=? WHERE t.token=? AND (? IS NULL OR t.lesson_id IN (SELECT value FROM json_each(?))) AND NOT EXISTS (SELECT 1 FROM twin_memory_pending_deletions p WHERE p.lesson_id=t.lesson_id) LIMIT 8000");
        for (const { token } of counts) for (const row of posting.all(signature, token, allowed, allowed)) if (typeof row.lesson_id === "string") {
          const score = scores.get(row.lesson_id) ?? { hits: 0, topics: 0, tokens: [] as string[] };
          score.hits++; score.tokens.push(token); if (twinSearchTopicToken(token)) score.topics++;
          scores.set(row.lesson_id, score);
        }
        const ids = [...scores].filter(([, score]) => score.hits >= 2 && score.topics >= 1).sort((a, b) => b[1].hits - a[1].hits || a[0].localeCompare(b[0])).map(([id]) => id);
        if (ids.length > 40) return unavailable("needs_refinement");
        const get = db.prepare("SELECT id,source_thread,updated_at,payload FROM twin_memory_lessons WHERE id=?");
        const approved: { handle: string; question: string; answer: string }[] = [];
        for (const id of ids) {
          const row = get.get(id);
          if (!row) throw new Error("Invalid Twin lesson index");
          const lesson = decodeLessonRow(row);
          const actualTokens = tokensForLesson(lesson);
          if (twinSearchSafetySignature(lesson.question) !== signature || scores.get(id)!.tokens.some(token => !actualTokens.has(token))) throw new Error("Invalid Twin lesson index");
          if (!guard.allows(twinId, lesson.id) || !candidateMatches(question, lesson)) continue;
          let sourceWitness: string | undefined;
          if (typeof lesson.origin === "object") {
            if (!guard.allowsSource(twinId, lesson.origin.thread)) continue;
            const proof = verifySource(structuredClone(lesson.origin), { ...sourceContext(workspace, twinId, lesson.origin.thread), purpose: "external", twinId, lessonId: lesson.id, question: lesson.question, answer: lesson.answer });
            if (proof?.status === "revoked") continue;
            if (proof?.status !== "verified" || !/^[a-f0-9]{64}$/u.test(proof.witness)) return unavailable("verification_pending");
            sourceWitness = proof.witness;
          }
          if (!lesson.allowProvider || authorizeCandidate(structuredClone(lesson)) !== true) return unavailable("permission_required");
          selected.push(lesson);
          approved.push({ handle: guard.sealCursor({ purpose: "candidate", twinId, generation, updatedAt: lesson.updatedAt, id: lesson.id, expiresAt: Date.now() + 15 * 60_000, questionDigest, audienceDigest, ...(sourceWitness ? { sourceWitness } : {}) }), question: lesson.question, answer: lesson.answer });
          if (approved.length > 8) return unavailable("needs_refinement");
        }
        if (!approved.length) return unavailable("no_match");
        return { status: "ready" as const, candidates: approved, requiresSemanticVerification: true as const, approvalRequired: true as const };
      });
      assertAudienceCurrent();
      if (selected.some(lesson => !lessonAllowed(twinId, lesson))) throw new TwinMemoryRevoked("Twin candidate unavailable");
      return result;
    },
    resolveCandidateForProvider(workspace: string, twinId: string, question: string, audience: "owner" | "recipient", audienceKey: string, handle: string, authorizeAudience: (audience: "owner" | "recipient", audienceKey: string) => { binding: string; allowedLessonIds?: readonly string[] } | undefined, authorizeCandidate: (lesson: SqliteTwinLesson) => boolean, verifySource: TwinExternalSourceVerifier) {
      if ((audience !== "owner" && audience !== "recipient") || typeof audienceKey !== "string" || !audienceKey || audienceKey.length > 256) throw new TwinMemoryRevoked("Audience access not authorized");
      const grants = authorizeAudience(audience, audienceKey);
      if (!grants || typeof grants !== "object" || Array.isArray(grants) || ![Object.prototype, null].includes(Object.getPrototypeOf(grants))) throw new TwinMemoryRevoked("Audience access not authorized");
      if (typeof grants.binding !== "string" || !/^[a-f0-9]{64}$/u.test(grants.binding)) throw new TwinMemoryRevoked("Audience access not authorized");
      const audienceBinding = grants.binding;
      if (typeof question !== "string" || !question.trim() || question.length > AI_TWIN_QUESTION_MAX || containsTwinCredential(question)) throw new TwinMemorySensitiveContent("Question unavailable");
      // Snapshot the grant: callers may revoke or mutate their authorization while
      // source and per-lesson checks run. Never return candidates on a stale grant.
      const permittedIds = Array.isArray(grants.allowedLessonIds) ? Array.from(grants.allowedLessonIds) : undefined;
      if (audience === "recipient" && (!Array.isArray(permittedIds) || permittedIds.length > 1_000 || new Set(permittedIds).size !== permittedIds.length || permittedIds.some(id => !z.uuid().safeParse(id).success))) throw new TwinMemoryRevoked("Recipient grants not available");
      const assertAudienceCurrent = () => {
        const current = authorizeAudience(audience, audienceKey);
        if (!current || current.binding !== audienceBinding || (audience === "recipient" &&
            (!Array.isArray(current.allowedLessonIds) || current.allowedLessonIds.length !== permittedIds!.length ||
             new Set(current.allowedLessonIds).size !== current.allowedLessonIds.length ||
             Array.from(current.allowedLessonIds).some(id => !z.uuid().safeParse(id).success || !permittedIds!.includes(id))))) {
          throw new TwinMemoryRevoked("Audience access not authorized");
        }
      };
      let selected: SqliteTwinLesson | undefined;
      const result = readSnapshot(workspace, generation => {
        assertOwner(workspace, twinId);
        if (sourceContext(workspace, twinId, "").paused) throw new TwinMemoryRevoked("Twin paused");
        const cursor = guard.openCursor(handle);
        const questionDigest = createHash("sha256").update(question.trim()).digest("hex"), audienceDigest = createHash("sha256").update(JSON.stringify([audience, audienceKey, audienceBinding])).digest("hex");
        if (cursor.purpose !== "candidate" || cursor.twinId !== twinId || cursor.generation !== generation || cursor.expiresAt < Date.now() || cursor.questionDigest !== questionDigest || cursor.audienceDigest !== audienceDigest || (audience === "recipient" && !permittedIds!.includes(cursor.id))) throw new TwinMemoryRevoked("Twin candidate unavailable");
        const row = db.prepare("SELECT l.id,l.source_thread,l.updated_at,l.payload FROM twin_memory_lessons l WHERE l.id=? AND NOT EXISTS (SELECT 1 FROM twin_memory_pending_deletions p WHERE p.lesson_id=l.id)").get(cursor.id);
        if (!row) throw new TwinMemoryRevoked("Twin candidate unavailable");
        const lesson = decodeLessonRow(row);
        if (lesson.updatedAt !== cursor.updatedAt || !guard.allows(twinId, lesson.id) || !lesson.allowProvider || !candidateMatches(question, lesson)) throw new TwinMemoryRevoked("Twin candidate unavailable");
        if (typeof lesson.origin === "object") {
          if (!guard.allowsSource(twinId, lesson.origin.thread)) throw new TwinMemoryRevoked("Twin candidate unavailable");
          const proof = verifySource(structuredClone(lesson.origin), { ...sourceContext(workspace, twinId, lesson.origin.thread), purpose: "external", twinId, lessonId: lesson.id, question: lesson.question, answer: lesson.answer });
          if (proof?.status === "revoked") throw new TwinMemoryRevoked("Twin candidate unavailable");
          if (proof?.status !== "verified" || !/^[a-f0-9]{64}$/u.test(proof.witness)) throw new TwinMemoryVerificationPending("Twin source verification pending");
          if (cursor.sourceWitness !== proof.witness) throw new TwinMemoryRevoked("Twin candidate unavailable");
        } else if (cursor.sourceWitness !== undefined) {
          throw new TwinMemoryRevoked("Twin candidate unavailable");
        }
        if (authorizeCandidate(structuredClone(lesson)) !== true) throw new TwinMemoryRevoked("Twin candidate unavailable");
        selected = lesson;
        return { handle, question: lesson.question, answer: lesson.answer, requiresSemanticVerification: true as const, approvalRequired: true as const };
      });
      assertAudienceCurrent();
      if (!selected || !lessonAllowed(twinId, selected)) throw new TwinMemoryRevoked("Twin candidate unavailable");
      return result;
    },
    page(workspace: string, twinId: string, limit: number, authorizeOwner: () => boolean, before?: string, verifySource?: TwinSourceVerifier, sourceSnapshot?: () => string | undefined) {
      if (authorizeOwner() !== true) throw new TwinMemoryRevoked("Owner access required");
      // The host must bind this witness to every source, consent and ownership
      // mutation relevant to the page; a per-row proof alone is not a snapshot.
      const witness = sourceSnapshot?.();
      const hasWitness = typeof witness === "string" && /^[a-f0-9]{64}$/u.test(witness);
      let sourced = false;
      const result = readSnapshot(workspace, generation => {
      assertOwner(workspace, twinId);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("Invalid Twin page");
      const cursor = before === undefined ? undefined : guard.openCursor(before);
      if (cursor && (cursor.purpose !== "page" || cursor.twinId !== twinId || cursor.generation !== generation || cursor.expiresAt < Date.now() || cursor.sourceWitness !== (hasWitness ? witness : undefined))) throw new TwinMemoryRevisionConflict("Twin changed during pagination");
      const rows = cursor
        ? db.prepare("SELECT l.id,l.source_thread,l.updated_at,l.payload FROM twin_memory_lessons l WHERE NOT EXISTS (SELECT 1 FROM twin_memory_pending_deletions p WHERE p.lesson_id=l.id) AND (l.updated_at < ? OR (l.updated_at = ? AND l.id > ?)) ORDER BY l.updated_at DESC, l.id LIMIT ?").all(cursor.updatedAt, cursor.updatedAt, cursor.id, limit)
        : db.prepare("SELECT l.id,l.source_thread,l.updated_at,l.payload FROM twin_memory_lessons l WHERE NOT EXISTS (SELECT 1 FROM twin_memory_pending_deletions p WHERE p.lesson_id=l.id) ORDER BY l.updated_at DESC, l.id LIMIT ?").all(limit);
      const raw = rows.map(decodeLessonRow);
      const last = raw.at(-1);
      let verificationPending = false;
      const items = raw.filter(lesson => {
        if (!guard.allows(twinId, lesson.id)) return false;
        if (typeof lesson.origin !== "object") return true;
        if (!guard.allowsSource(twinId, lesson.origin.thread)) return false;
        const proof = verifySource?.(structuredClone(lesson.origin), { ...sourceContext(workspace, twinId, lesson.origin.thread), purpose: "view" });
        if (proof === "verified" && hasWitness && guard.allows(twinId, lesson.id) && guard.allowsSource(twinId, lesson.origin.thread)) { sourced = true; return true; }
        if (proof !== "revoked") verificationPending = true;
        return false;
      });
      return { items, ...(verificationPending ? { verificationPending: true } : {}),
        ...(raw.length === limit && last ? { next: guard.sealCursor({ purpose: "page", twinId, generation, updatedAt: last.updatedAt, id: last.id, expiresAt: Date.now() + 15 * 60_000, ...(hasWitness ? { sourceWitness: witness } : {}) }) } : {}) };
      });
      if (authorizeOwner() !== true) throw new TwinMemoryRevoked("Owner access required");
      if (sourced && sourceSnapshot?.() !== witness) throw new TwinMemoryVerificationPending("Twin source verification pending");
      if (authorizeOwner() !== true) throw new TwinMemoryRevoked("Owner access required");
      if (result.items.some(lesson => !lessonAllowed(twinId, lesson))) throw new TwinMemoryRevoked("Twin lesson unavailable");
      return result;
    },
  };
}
