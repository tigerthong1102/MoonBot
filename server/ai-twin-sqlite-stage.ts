import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { aliasFingerprint } from "./ai-twin-alias-fingerprint.ts";
import { aliasState, twinDiskState } from "./ai-twin-schema.ts";
import { createTwinSqliteMemory, type SqliteTwinLesson, type TwinMemoryGuard } from "./ai-twin-sqlite.ts";

type FileIdentity = { dev: bigint; ino: bigint; birthtimeNs: bigint };
function identity(stat: FileIdentity) { return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`; }
function canonical(value: unknown): string | undefined {
  return JSON.stringify(value, (_key, entry: unknown) => entry && typeof entry === "object" && !Array.isArray(entry)
    ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b))) : entry);
}

function readLegacy(file: string) {
  const before = lstatSync(file, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n || !before.ino || !before.birthtimeNs || before.size > 512n * 1024n) throw new Error("Invalid Twin profile");
  const uid = process.getuid?.();
  if (uid !== undefined && (before.uid !== BigInt(uid) || (before.mode & 0o077n) !== 0n)) throw new Error("Invalid Twin profile permissions");
  const fd = openSync(file, constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NOFOLLOW));
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || opened.size > 512n * 1024n || identity(opened) !== identity(before)) throw new Error("Twin profile changed");
    const buffer = Buffer.alloc(512 * 1024 + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = readSync(fd, buffer, length, buffer.length - length, length);
      if (!read) break;
      length += read;
    }
    if (length > 512 * 1024) throw new Error("Invalid Twin profile");
    const bytes = buffer.subarray(0, length);
    const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { identity: identity(opened), digest: createHash("sha256").update(bytes).digest("hex"), content };
  } finally { closeSync(fd); }
}

export function stageTwinSqliteMigration(directory: string, input: {
  workspace: string; twinId: string; revision: number; profile: unknown; lessons: readonly SqliteTwinLesson[];
  expectedLegacyDigest: string; guard: TwinMemoryGuard;
}) {
  const dir = lstatSync(directory, { bigint: true });
  const uid = process.getuid?.();
  if (!dir.isDirectory() || dir.isSymbolicLink() || (uid !== undefined && (dir.uid !== BigInt(uid) || (dir.mode & 0o077n) !== 0n))) throw new Error("Invalid Twin directory");
  const legacy = join(directory, "profile.json");
  const first = readLegacy(legacy);
  if (first.digest !== input.expectedLegacyDigest) throw new Error("Twin profile changed");
  const scopeFile = join(directory, "personal-scope.json");
  let legacyScope: ReturnType<typeof readLegacy> | undefined;
  try { legacyScope = readLegacy(scopeFile); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  let scope: { enabled: boolean; epoch?: string } = { enabled: false };
  if (legacyScope && Buffer.byteLength(legacyScope.content) <= 1_024) {
    try {
      const receipt = z.strictObject({ epochs: z.record(z.string().regex(/^[0-9a-f]{64}$/u), z.uuid()).optional(), profiles: z.array(z.string().regex(/^[0-9a-f]{64}$/u)).max(2) }).parse(JSON.parse(legacyScope.content));
      const fingerprint = createHash("sha256").update(`${first.identity}:`).update(first.content).digest("hex");
      if (receipt.profiles.includes(fingerprint)) scope = { enabled: true, ...(receipt.epochs?.[fingerprint] ? { epoch: receipt.epochs[fingerprint] } : {}) };
    } catch { scope = { enabled: false }; }
  }
  const state: unknown = JSON.parse(first.content);
  twinDiskState.parse(state);
  const record = state as Record<string, unknown>;
  const twin = record.twin;
  if (record.workspace !== input.workspace || !twin || typeof twin !== "object" || Array.isArray(twin)) throw new Error("Invalid Twin profile");
  const profile = twin as Record<string, unknown>;
  const original = profile.lessons ?? [];
  if (profile.id !== input.twinId || profile.revision !== input.revision || !Array.isArray(original) || original.length !== input.lessons.length) throw new Error("Twin profile changed");
  const { lessons: _lessons, ...profileWithoutLessons } = profile;
  if (canonical({ ...record, twin: profileWithoutLessons }) !== canonical(input.profile)) throw new Error("Twin profile changed");
  const migrated = new Map(input.lessons.map(lesson => [lesson.id, lesson]));
  if (migrated.size !== original.length) throw new Error("Invalid Twin lessons");
  const aliasFile = join(directory, "aliases.json");
  let legacyAliases: ReturnType<typeof readLegacy> | undefined;
  try { legacyAliases = readLegacy(aliasFile); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (legacyAliases && record.schemaVersion === 3 && record.migratedAliasDigest !== legacyAliases.digest) throw new Error("Twin aliases changed");
  const aliases = new Map<string, { fingerprint: string; aliases: string[] }>();
  if (legacyAliases && record.schemaVersion !== 3) {
    const parsed = aliasState.parse(JSON.parse(legacyAliases.content));
    if (parsed.workspace !== input.workspace || parsed.twinId !== input.twinId || parsed.revision !== input.revision) throw new Error("Twin aliases changed");
    for (const entry of parsed.entries) {
      const next = migrated.get(entry.lessonId);
      if (!next || aliases.has(entry.lessonId) || aliasFingerprint(next) !== entry.fingerprint || canonical(next.aliases ?? []) !== canonical(entry.aliases)) throw new Error("Twin aliases changed");
      aliases.set(entry.lessonId, entry);
    }
  }
  for (const value of original) {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid Twin lessons");
    const row = value as Record<string, unknown>, next = typeof row.id === "string" ? migrated.get(row.id) : undefined;
    if (!next || row.question !== next.question || row.answer !== next.answer || row.source !== next.source || row.updatedAt !== next.updatedAt ||
        row.allowProvider !== next.allowProvider || (record.schemaVersion === 1 ? next.origin !== undefined : canonical(row.origin ?? null) !== canonical(next.origin ?? null)) ||
        (row.aliases !== undefined ? canonical(row.aliases) !== canonical(next.aliases) : !aliases.has(next.id) && (next.aliases?.length ?? 0) > 0)) throw new Error("Twin lesson changed");
    migrated.delete(next.id);
  }
  if (migrated.size) throw new Error("Invalid Twin lessons");
  const path = join(directory, `memory-${randomUUID()}.pending`);
  let stagedIdentity: string | undefined;
  try {
    const fd = openSync(path, "wx", 0o600);
    const initial = fstatSync(fd, { bigint: true });
    stagedIdentity = identity(initial);
    closeSync(fd);
    const db = new DatabaseSync(path);
    let memoryId: string;
    try {
      const opened = lstatSync(path, { bigint: true });
      if (!opened.isFile() || opened.nlink !== 1n || identity(opened) !== identity(initial)) throw new Error("Twin migration file changed");
      db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL");
      const stagingGuard: TwinMemoryGuard = {
        ...input.guard,
        assertGeneration: () => {},
        advanceGeneration: () => {},
        reserveGeneration: () => {},
        assertReservation: () => {},
        reservation: () => undefined,
      };
      const memory = createTwinSqliteMemory(db, stagingGuard);
      memoryId = memory.initialize(input.workspace, input.twinId, input.revision, input.profile, input.lessons, { ...scope, verify: () => scope.enabled });
      if (db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok" ||
          db.prepare("SELECT count(*) AS n FROM twin_memory_lessons").get()?.n !== input.lessons.length) throw new Error("Twin migration verification failed");
    } finally { db.close(); }
    const current = lstatSync(path, { bigint: true });
    if (!current.isFile() || current.nlink !== 1n || identity(current) !== identity(initial)) throw new Error("Twin migration file changed");
    // Windows requires a writable file handle for FlushFileBuffers.
    const sync = openSync(path, process.platform === "win32" ? constants.O_RDWR : constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const opened = fstatSync(sync, { bigint: true });
      if (!opened.isFile() || opened.nlink !== 1n || identity(opened) !== stagedIdentity) throw new Error("Twin migration file changed");
      fsyncSync(sync);
    } finally { closeSync(sync); }
    if (process.platform !== "win32") {
      const parent = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY);
      try { fsyncSync(parent); } finally { closeSync(parent); }
    }
    const last = readLegacy(legacy);
    if (last.identity !== first.identity || last.digest !== first.digest) throw new Error("Twin profile changed");
    if (legacyScope) {
      const latestScope = readLegacy(scopeFile);
      if (latestScope.identity !== legacyScope.identity || latestScope.digest !== legacyScope.digest) throw new Error("Twin learning scope changed");
    } else {
      try { lstatSync(scopeFile); throw new Error("Twin learning scope changed"); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
    if (legacyAliases) {
      const latestAliases = readLegacy(aliasFile);
      if (latestAliases.identity !== legacyAliases.identity || latestAliases.digest !== legacyAliases.digest) throw new Error("Twin aliases changed");
    } else {
      try { lstatSync(aliasFile); throw new Error("Twin aliases changed"); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
    return { path, memoryId, fileIdentity: identity(current), legacyDigest: first.digest, legacyIdentity: first.identity };
  } catch (error) {
    if (stagedIdentity) {
      try { if (identity(lstatSync(path, { bigint: true })) === stagedIdentity) rmSync(path, { force: true }); } catch {}
    }
    throw error;
  }
}
