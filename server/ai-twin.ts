import type { CheckTwinSources, TwinExampleSource } from "./ai-twin-lesson-sources.ts";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { AiTwinControls, AiTwinLesson, AiTwinProfile, AiTwinView } from "../shared/ai-twin.ts";
import { containsTwinCredential, sensitiveTwinLesson } from "../shared/ai-twin-sensitive.ts";
import type { ApprovedOwnerStyle } from "../shared/zalo-owner-style.ts";
import { renameWithRetry, syncDirectory, writeFileAtomic } from "./atomic.ts";
import { MAX_TWIN_LESSONS, storedTwinLesson, twinLessonKey, twinLessonKeys } from "./ai-twin-lessons.ts";
import { twinQuestionsCompatible } from "./ai-twin-recall-guards.ts";
import { aliasFingerprint } from "./ai-twin-alias-fingerprint.ts";
import { aliasState, createTwinInput, deleteTwinLessonInput, forgetTwinLessonsInput, id, lookupTwinLessonInput, revision, saveTwinLessonInput,
  storedControls, storedTwin, twinAllPersonalInput, twinDelegationInput, twinDiskState, twinLearningInput, twinPhoneInput, twinVersionInput, updateTwinInput } from "./ai-twin-schema.ts";
export { aliasFingerprint } from "./ai-twin-alias-fingerprint.ts";
export { createTwinInput, deleteTwinLessonInput, forgetTwinLessonsInput, lookupTwinLessonInput, saveTwinLessonInput,
  twinAllPersonalInput, twinDelegationInput, twinDiskState, twinLearningInput, twinPhoneInput, twinVersionInput, updateTwinInput } from "./ai-twin-schema.ts";

import { openTwinSqliteMemoryFile } from "./ai-twin-sqlite-file.ts";
import { openTwinProfileGuard } from "./ai-twin-profile-guard-file.ts";
import { SQLITE_TWIN_LESSON_CAPACITY, TwinMemoryDuplicateQuestion, TwinMemoryRevisionConflict, TwinMemoryCapacityExceeded } from "./ai-twin-sqlite.ts";

export const AI_TWIN_PRIVATE_DIR = "ai-twin";
export const TWIN_MAX_FILE_BYTES = 512 * 1024;
const emptyControls: AiTwinControls = { sourceIds: [], delegations: [], phone: false };
type StoredTwin = z.infer<typeof storedTwin>;
type StoredState = z.infer<typeof twinDiskState> & { allPersonal?: boolean; scopeEpoch?: string };

export class TwinConflict extends Error {}
export class TwinAliasMigrationRequired extends Error {}
export class TwinLessonConflict extends Error {
  readonly code: "twin_lesson_duplicate" | "twin_lessons_full" | "twin_lesson_empty" | "twin_lesson_alias_conflict" | "twin_lesson_sensitive";

  constructor(code: TwinLessonConflict["code"]) {
    super(code);
    this.code = code;
  }
}

function withOwnedTwinFile<T>(path: string, maxBytes: number, read: (fd: number) => T): T | undefined {
  let fd: number;
  let original;
  try {
    original = lstatSync(path);
    if (!original.isFile()) throw new Error("Invalid Twin file");
    const noFollow = process.platform === "win32" ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK;
    fd = openSync(path, constants.O_RDONLY | noFollow);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== original.dev || stat.ino !== original.ino || stat.size > maxBytes) {
      throw new Error("Invalid Twin file");
    }
    const uid = process.getuid?.();
    if (uid !== undefined && (stat.uid !== uid || (stat.mode & 0o077) !== 0)) throw new Error("Invalid Twin file permissions");
    return read(fd);
  } finally {
    closeSync(fd);
  }
}

export function readOwnedTwinFile(path: string): string | undefined {
  return withOwnedTwinFile(path, TWIN_MAX_FILE_BYTES, fd => readFileSync(fd, "utf8"));
}

export function createAiTwinStore(dataDir: string, workspace: string, checkSources?: CheckTwinSources, onWrite?: () => void, releaseDetails: () => boolean = () => true) {
  const directory = join(dataDir, AI_TWIN_PRIVATE_DIR);
  const file = join(directory, "profile.json");
  const scopeFile = join(directory, "personal-scope.json");
  const staged = join(directory, "profile.pending");
  const aliasesFile = join(directory, "aliases.json");

  function directoryExists(): boolean {
    try {
      const stat = lstatSync(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Invalid Twin directory");
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }

  const empty: StoredState = { schemaVersion: 1, owner: "desktop-owner", workspace, creationEpoch: "initial", twin: null };

  function profileFingerprint(stat: { dev: bigint; ino: bigint; birthtimeNs: bigint }, content: string): string {
    if (!stat.ino || !stat.birthtimeNs) throw new Error("Twin consent requires a stable file identity");
    return createHash("sha256").update(`${stat.dev}:${stat.ino}:${stat.birthtimeNs}:`).update(content).digest("hex");
  }

  function readLegacy(rememberGrant?: (fingerprint: string, epoch?: string) => void): StoredState {
    if (!directoryExists()) return empty;
    // The host holds the data-directory lease. A leftover staged profile never reached the commit rename.
    rmSync(staged, { force: true });
    const profile = withOwnedTwinFile(file, TWIN_MAX_FILE_BYTES, fd => ({
      content: readFileSync(fd, "utf8"), identity: fstatSync(fd, { bigint: true }),
    }));
    if (!profile) return empty;
    const state: StoredState = twinDiskState.parse(JSON.parse(profile.content));
    if (state.workspace !== workspace) throw new Error("Twin belongs to another workspace");
    if (state.schemaVersion === 1) {
      for (const lesson of state.twin?.lessons ?? []) delete lesson.origin;
    }
    if (state.twin) {
      try {
        const value = withOwnedTwinFile(scopeFile, 1024, fd => readFileSync(fd, "utf8"));
        const scope: unknown = value === undefined ? undefined : JSON.parse(value);
        const parsed = z.strictObject({ twin: id, revision, enabled: z.literal(true) }).safeParse(scope);
        const receipts = z.strictObject({ epochs: z.record(z.string().regex(/^[0-9a-f]{64}$/u), z.uuid()).optional(), profiles: z.array(z.string().regex(/^[0-9a-f]{64}$/u)).max(2) }).safeParse(scope);
        if (parsed.success) {
          writeFileAtomic(scopeFile, "{}", { mode: 0o600 });
        }
        const fingerprint = profileFingerprint(profile.identity, profile.content);
        state.allPersonal = receipts.success && receipts.data.profiles.includes(fingerprint);
        if (receipts.success && state.allPersonal) {
          state.scopeEpoch = receipts.data.epochs?.[fingerprint];
          rememberGrant?.(fingerprint, state.scopeEpoch);
        }
      } catch { state.allPersonal = false; }
    }
    const savedAliases = state.schemaVersion !== 3 && state.twin ? readOwnedTwinFile(aliasesFile) : undefined;
    if (savedAliases !== undefined && state.twin) {
      const sidecar = aliasState.parse(JSON.parse(savedAliases));
      if (sidecar.workspace !== workspace) throw new Error("Twin alias owner changed");
      if (sidecar.twinId === state.twin.id && sidecar.revision === state.twin.revision) {
        const entries = new Map(sidecar.entries.map(entry => [entry.lessonId, entry]));
        if (entries.size !== sidecar.entries.length) throw new Error("Duplicate Twin alias entries");
        let matched = 0;
        for (const lesson of state.twin.lessons ?? []) {
          const entry = entries.get(lesson.id);
          if (!entry || entry.fingerprint !== aliasFingerprint(lesson)) continue;
          if (lesson.aliases && JSON.stringify(lesson.aliases) !== JSON.stringify(entry.aliases)) continue;
          lesson.aliases = entry.aliases;
          matched++;
        }
        if (matched === entries.size) {
          state.schemaVersion = 3;
          state.migratedAliasDigest = createHash("sha256").update(savedAliases).digest("hex");
        }
      }
    }
    return state;
  }

  const databaseDir = join(directory, "sqlite-v4");
  const migrationStage = join(directory, "sqlite-migration.pending");
  if (directoryExists() && existsSync(migrationStage)) rmSync(migrationStage, { recursive: true, force: true });
  type Memory = ReturnType<typeof openTwinSqliteMemoryFile>["memory"];
  const marker = z.strictObject({ schemaVersion: z.literal(4), workspace: z.string(), memoryId: z.uuid() });

  function openDatabase<T>(root: string, fn: (memory: Memory) => T, initialize: boolean, expectedId?: string) {
    if (!directoryExists()) throw new Error("Missing Twin directory");
    const databasePath = join(root, "memory.sqlite");
    const authority = openTwinProfileGuard(join(root, "authority"), workspace, initialize);
    try {
      const connection = openTwinSqliteMemoryFile(databasePath, authority.guard, initialize && !existsSync(databasePath));
      try {
        connection.memory.recover(workspace, intent => intent.workspace === workspace && (!expectedId || intent.memoryId === expectedId));
        if (expectedId && connection.memory.memoryId(workspace) !== expectedId) throw new TwinConflict("Twin memory changed");
        return fn(connection.memory);
      } catch (error) {
        if (error instanceof TwinMemoryRevisionConflict) throw new TwinConflict("Twin changed");
        if (error instanceof TwinMemoryDuplicateQuestion) throw new TwinLessonConflict("twin_lesson_duplicate");
        if (error instanceof TwinMemoryCapacityExceeded) throw new TwinLessonConflict("twin_lessons_full");
        throw error;
      } finally { connection.close(); }
    } finally { authority.close(); }
  }

  function sqliteMarker() {
    if (!directoryExists()) return;
    const content = readOwnedTwinFile(file);
    if (content === undefined) {
      if (existsSync(databaseDir)) throw new Error("Missing Twin profile");
      return;
    }
    const record = JSON.parse(content);
    if (record.schemaVersion !== 4) return;
    const parsed = marker.parse(record);
    if (parsed.workspace !== workspace) throw new Error("Twin belongs to another workspace");
    return parsed;
  }

  function withDatabase<T>(fn: (memory: Memory) => T) {
    const active = sqliteMarker();
    if (!active) throw new TwinConflict("Missing Twin database marker");
    return openDatabase(databaseDir, fn, false, active.memoryId);
  }

  function read(rememberGrant?: (fingerprint: string, epoch?: string) => void, includeLessons: boolean | { id: string } = true): StoredState {
    const active = sqliteMarker();
    if (!active) {
      if (existsSync(databaseDir)) activateDatabase();
      else return readLegacy(rememberGrant);
    }
    return withDatabase(memory => memory.hostState(workspace, includeLessons));
  }

  function activateDatabase() {
    const state = readLegacy();
    const twin = state.twin;
    if (!twin) throw new Error("Missing legacy Twin");
    const { allPersonal, scopeEpoch, ...record } = state;
    const { lessons = [], ...metadata } = twin;
    const profile = { ...record, twin: metadata };
    const aliases = readOwnedTwinFile(aliasesFile);
    if (aliases !== undefined && (record.schemaVersion !== 3 || createHash("sha256").update(aliases).digest("hex") !== record.migratedAliasDigest)) throw new TwinAliasMigrationRequired();
    if ([twin.name, twin.style].some(containsTwinCredential) || lessons.some(sensitiveTwinLesson)) throw new TwinLessonConflict("twin_lesson_sensitive");
    const stagedRoot = existsSync(databaseDir) ? undefined : migrationStage;
    if (stagedRoot) mkdirSync(stagedRoot, { mode: 0o700 });
    try {
      const memoryId = openDatabase(stagedRoot ?? databaseDir, memory => {
        if (stagedRoot) return memory.initialize(workspace, twin.id, twin.revision, profile, lessons,
          { enabled: Boolean(allPersonal), epoch: scopeEpoch, verify: () => { const current = readLegacy(); return current.scopeEpoch === scopeEpoch && current.allPersonal === true; } });
        const prior = memory.profile(workspace);
        const saved = memory.hostState(workspace);
        if (!prior || !saved.twin || prior.twinId !== twin.id || prior.revision !== twin.revision ||
            !isDeepStrictEqual(saved.twin.lessons ?? [], lessons) ||
            !isDeepStrictEqual(prior.profile, profile) || Boolean(saved.allPersonal) !== Boolean(allPersonal) || saved.scopeEpoch !== scopeEpoch) throw new TwinConflict("Twin migration changed");
        return prior.memoryId as string;
      }, Boolean(stagedRoot));
      if (stagedRoot) {
        syncDirectory(stagedRoot);
        renameWithRetry(stagedRoot, databaseDir);
        syncDirectory(directory);
      }
      writeFileAtomic(file, JSON.stringify({ schemaVersion: 4, workspace, memoryId }), { mode: 0o600 });
      syncDirectory(directory);
      rmSync(aliasesFile, { force: true });
      rmSync(scopeFile, { force: true });
      syncDirectory(directory);
    } finally { if (stagedRoot) rmSync(stagedRoot, { recursive: true, force: true }); }
  }

  function safeLesson(lesson: z.infer<typeof storedTwinLesson>) {
    return !sensitiveTwinLesson(lesson);
  }

  function view(state: StoredState): AiTwinView {
    const { twin, creationEpoch } = state;
    if (!twin) return { twin: null, creationEpoch };
    if (!releaseDetails()) {
      const { id, revision, paused, createdAt, updatedAt } = twin;
      return { twin: { id, revision, paused, createdAt, updatedAt, name: "AI Twin", style: "" }, creationEpoch, statusOnly: true };
    }
    const saved = twin.lessons ?? [];
    const safe = saved.filter(safeLesson);
    const sources = safe.flatMap(({ id, origin, question, aliases }) => typeof origin === "object" ? [{ ...origin, lessonId: id, questions: [question, ...(aliases ?? [])] }] : []);
    const live = sources.length ? checkSources?.(sources) : undefined;
    if (sources.length && sqliteMarker()) {
      const current = read(undefined, false).twin;
      if (!releaseDetails() || current?.id !== twin.id || current.revision !== twin.revision) throw new TwinConflict("Twin changed");
    }
    const lessons = safe.flatMap<AiTwinLesson>(({ origin, ...lesson }) => {
      if (origin === "manual") return [{ ...lesson, origin: "manual" }];
      if (origin && live?.has(origin.digest)) return [{ ...lesson, origin: "conversation" }];
      return [];
    });
    const ids = new Set(lessons.map(lesson => lesson.id));
    const unavailableLessonIds = saved.filter(lesson => !ids.has(lesson.id)).map(lesson => lesson.id);
    const manual = new Set(lessons.filter(lesson => lesson.origin === "manual").map(lesson => lesson.id));
    const controls = twin.controls ?? emptyControls;
    return {
      twin: publicProfile(twin), creationEpoch, lessons,
      controls: { ...controls, ...(state.allPersonal ? { allPersonal: true } : {}), delegations: controls.delegations.filter(grant => manual.has(grant.lesson)) },
      ...(unavailableLessonIds.length ? { unavailableLessonIds } : {}),
    };
  }

  function commitProfile(content: string, allPersonal: boolean, epoch?: string) {
    const profiles: string[] = [];
    const epochs: Record<string, string> = {};
    const retain = (fingerprint: string, grantEpoch?: string) => { profiles.push(fingerprint); if (grantEpoch) epochs[fingerprint] = grantEpoch; };
    read(retain);
    if (profiles.length || allPersonal) {
      try {
        writeFileAtomic(staged, content, { mode: 0o600 });
        if (allPersonal) retain(profileFingerprint(lstatSync(staged, { bigint: true }), content), epoch);
        // Only the profile rename commits the new state. A downgraded writer creates an unrelated inode.
        writeFileAtomic(scopeFile, JSON.stringify({ profiles, epochs }), { mode: 0o600 });
        renameWithRetry(staged, file);
      } finally {
        rmSync(staged, { force: true });
      }
    } else {
      writeFileAtomic(file, content, { mode: 0o600 });
    }
  }

  function save(state: StoredState, deleting?: { id: string; revision: number }): AiTwinView {
    if (!directoryExists()) mkdirSync(directory, { mode: 0o700 });
    const { allPersonal, scopeEpoch, ...profile } = state;
    const content = JSON.stringify({ ...profile, schemaVersion: state.schemaVersion === 3 ? 3 : 2 });
    if (sqliteMarker() || (state.twin?.lessons?.length ?? 0) > MAX_TWIN_LESSONS || Buffer.byteLength(content) > TWIN_MAX_FILE_BYTES) {
      if (!sqliteMarker()) activateDatabase();
      const result = withDatabase(memory => {
        const prior = memory.hostState(workspace, false);
        const twin = state.twin;
        if (!twin) {
          if (!deleting) throw new TwinConflict("Twin changed");
          memory.deleteTwin(workspace, deleting.id, deleting.revision);
          while (memory.purgeWithdrawn(workspace)) {}
        } else {
          const { lessons = [], ...metadata } = twin;
          const next = { ...profile, twin: metadata };
          if (!prior.twin) {
            while (memory.purgeWithdrawn(workspace)) {}
            memory.createTwin(workspace, state.creationEpoch, next);
          }
          else memory.commitHostEdit(workspace, twin.revision - 1, next, lessons, { enabled: Boolean(allPersonal), epoch: scopeEpoch });
        }
        return memory.hostState(workspace);
      });
      onWrite?.();
      return view(result);
    }
    const legacy = readOwnedTwinFile(aliasesFile);
    if (legacy !== undefined) {
      const current = read();
      const digest = createHash("sha256").update(legacy).digest("hex");
      if (current.schemaVersion !== 3 || current.migratedAliasDigest !== digest || state.migratedAliasDigest !== digest) {
        throw new TwinAliasMigrationRequired("Twin alias migration required");
      }
      const { allPersonal: currentGrant, scopeEpoch: currentEpoch, ...currentProfile } = current;
      const migrated = JSON.stringify(currentProfile);
      if (Buffer.byteLength(migrated) > TWIN_MAX_FILE_BYTES) throw new TwinAliasMigrationRequired("Twin alias migration required");
      commitProfile(migrated, Boolean(currentGrant && current.twin), currentEpoch);
      if (process.platform !== "win32") {
        const dir = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY);
        try { fsyncSync(dir); }
        finally { closeSync(dir); }
      }
      unlinkSync(aliasesFile);
    }
    commitProfile(content, Boolean(allPersonal && state.twin), scopeEpoch);
    onWrite?.();
    return view(state);
  }

  function publicProfile({ id, name, style, paused, revision, createdAt, updatedAt }: StoredTwin): AiTwinProfile {
    return { id, name: containsTwinCredential(name) ? "AI Twin" : name, style: containsTwinCredential(style) ? "" : style, paused, revision, createdAt, updatedAt };
  }

  function matching(state: StoredState, input: z.infer<typeof twinVersionInput>): StoredTwin {
    const twin = state.twin;
    if (!twin || twin.id !== input.id || twin.revision !== input.revision) throw new TwinConflict("Twin changed");
    return twin;
  }

  function updateControls(input: z.infer<typeof twinVersionInput>, change: (controls: AiTwinControls, twin: StoredTwin) => AiTwinControls): AiTwinView {
    const state = read();
    const twin = matching(state, input);
    const controls = storedControls.safeParse(change(twin.controls ?? emptyControls, twin));
    if (!controls.success) throw new TwinConflict("Too many Twin sources or grants");
    return save({ ...state, twin: { ...twin, controls: controls.data, revision: twin.revision + 1, updatedAt: Date.now() } });
  }

  function removeGrants(twin: StoredTwin, lesson: string): AiTwinControls | undefined {
    return twin.controls && { ...twin.controls, delegations: twin.controls.delegations.filter((grant) => grant.lesson !== lesson) };
  }

  return {
    providerShortlist(question: string, candidates: AiTwinLesson[], expected: AiTwinProfile, authorized: () => boolean) {
      if (!sqliteMarker()) return candidates;
      const byId = new Map(candidates.map(lesson => [lesson.id, lesson]));
      const byQuestion = new Map(candidates.map(lesson => [lesson.question, lesson]));
      const binding = createHash("sha256").update(JSON.stringify([workspace, expected.id, expected.revision])).digest("hex");
      const result = withDatabase(memory => memory.candidatesForProvider(workspace, expected.id, question, "owner", expected.id,
        () => authorized() ? { binding } : undefined,
        raw => { const lesson = byId.get(raw.id); return Boolean(lesson?.allowProvider && lesson.answer === raw.answer && lesson.question === raw.question); },
        (origin, context) => byId.get(context.lessonId)?.origin === "conversation" ? { status: "verified", witness: origin.digest } : { status: "revoked" }));
      return result.candidates.flatMap(candidate => {
        const lesson = byQuestion.get(candidate.question);
        return lesson && lesson.answer === candidate.answer ? [lesson] : [];
      });
    },
    conversationSources(): TwinExampleSource[] {
      if (sqliteMarker()) return withDatabase(memory => memory.hostSources(workspace));
      return read().twin?.lessons?.flatMap(lesson => typeof lesson.origin === "object" ? [lesson.origin] : []) ?? [];
    },
    discardConversation(thread: string, current?: () => (message: string) => string | undefined) {
      const state = read();
      const twin = state.twin;
      const affected = twin?.lessons?.filter(lesson => typeof lesson.origin === "object" && lesson.origin.thread === thread);
      if (!twin || !affected?.length) return;
      const digest = current?.();
      const remove = new Set(affected.filter(({ origin }) => typeof origin === "object" && digest?.(origin.message) !== origin.digest).map(lesson => lesson.id));
      if (!remove.size) return;
      save({ ...state, twin: { ...twin, lessons: twin.lessons?.filter(lesson => !remove.has(lesson.id)),
        controls: twin.controls && { ...twin.controls, delegations: twin.controls.delegations.filter(grant => !remove.has(grant.lesson)) },
        revision: twin.revision + 1, updatedAt: Date.now(),
      } });
    },
    setLearning(input: z.infer<typeof twinLearningInput>) {
      if (!input.enabled && read().allPersonal) throw new TwinConflict("Disable all-personal learning before removing a source");
      return updateControls(input, (controls) => ({
        ...controls, sourceIds: [...controls.sourceIds.filter((id) => id !== input.thread), ...(input.enabled ? [input.thread] : [])],
      }));
    },
    setAllPersonal(input: z.infer<typeof twinAllPersonalInput>) {
      const state = read();
      const twin = matching(state, input);
      return save({ ...state, allPersonal: input.enabled, scopeEpoch: input.enabled ? state.scopeEpoch ?? randomUUID() : undefined, twin: { ...twin, revision: twin.revision + 1, updatedAt: Date.now() } });
    },
    setDelegation(input: z.infer<typeof twinDelegationInput>) {
      return updateControls(input, (controls, twin) => {
        if (input.enabled && !twin.lessons?.some((lesson) => lesson.id === input.lesson && lesson.origin === "manual" && safeLesson(lesson))) throw new TwinConflict("Lesson changed");
        const others = controls.delegations.filter((grant) => grant.room !== input.room || grant.lesson !== input.lesson);
        return { ...controls, delegations: [...others, ...(input.enabled ? [{ room: input.room, lesson: input.lesson }] : [])] };
      });
    },
    setPhone(input: z.infer<typeof twinPhoneInput>) {
      return updateControls(input, (controls) => ({ ...controls, phone: input.enabled }));
    },
    roomReply(room: string, question: string) {
      const twin = read().twin;
      if (!twin || twin.paused || containsTwinCredential(question)) return undefined;
      const key = twinLessonKey(question);
      if (!key || !twin.controls?.delegations.some(grant => grant.room === room)) return;
      const matches = twin.lessons?.filter(entry => twinLessonKeys(entry).includes(key));
      if (matches?.length !== 1) return;
      const lesson = matches[0]!;
      if (lesson.origin !== "manual" || !safeLesson(lesson) || twinLessonKey(lesson.question) !== key ||
          !twin.controls.delegations.some(grant => grant.room === room && grant.lesson === lesson.id)) return;
      return { answer: lesson.answer, twinId: twin.id, revision: twin.revision };
    },
    get(): AiTwinView {
      return view(read(undefined, releaseDetails()));
    },
    desktopProofEpoch() {
      const state = read(undefined, false);
      return state.allPersonal && state.twin && !state.twin.paused ? state.scopeEpoch : undefined;
    },
    reviewContext(editLessonId?: string) {
      const { twin, allPersonal, scopeEpoch } = read(undefined, editLessonId ? { id: editLessonId } : false);
      return { allPersonal, scopeEpoch, twin: twin && { id: twin.id, revision: twin.revision, paused: twin.paused },
        ...(editLessonId && { manualLesson: twin?.lessons?.find(lesson => lesson.id === editLessonId)?.origin === "manual" }),
        phoneEnabled: twin?.controls?.phone === true, sourceIds: twin?.controls?.sourceIds ?? [] };
    },
    create(input: z.infer<typeof createTwinInput>): { view: AiTwinView; created: boolean } {
      const state = read();
      if (state.creationEpoch !== input.creationEpoch) throw new TwinConflict("Twin changed");
      if (state.twin) {
        if (state.twin.creationId !== input.creationId) throw new TwinConflict("Twin already exists");
        return { view: view(state), created: false };
      }
      if (containsTwinCredential(input.name)) throw new TwinLessonConflict("twin_lesson_sensitive");
      const now = Date.now();
      const twin: StoredTwin = {
        creationId: input.creationId, id: randomUUID(), name: input.name,
        style: "", paused: false, revision: 1, createdAt: now, updatedAt: now,
      };
      return { view: save({ ...state, twin }), created: true };
    },
    pause(input: z.infer<typeof twinVersionInput>): AiTwinView {
      const state = read();
      const twin = matching(state, input);
      return save({ ...state, twin: { ...twin, paused: true, revision: twin.revision + 1, updatedAt: Date.now() } });
    },
    async update(proposal: z.infer<typeof updateTwinInput>, approve?: (input: Readonly<typeof proposal>) => Promise<boolean>): Promise<AiTwinView> {
      const input = Object.freeze({ ...proposal });
      matching(read(), input);
      if (!approve || !await approve(input)) throw new TwinConflict("Twin changed");
      const state = read();
      const twin = matching(state, input);
      const visible = publicProfile(twin);
      const pauseOnly = input.paused && !twin.paused && (input.name === twin.name || input.name === visible.name) && (input.style === twin.style || input.style === visible.style);
      if (!pauseOnly && [input.name, input.style].some(containsTwinCredential)) throw new TwinLessonConflict("twin_lesson_sensitive");
      return save({
        ...state,
        twin: { ...twin, name: pauseOnly ? twin.name : input.name, style: pauseOnly ? twin.style : input.style, paused: input.paused, revision: twin.revision + 1, updatedAt: Date.now() },
      });
    },
    ownerEditorStyle(input: z.infer<typeof twinVersionInput>) {
      return matching(read(), input).ownerEditorStyle;
    },
    setOwnerEditorStyle(input: z.infer<typeof twinVersionInput>, approved?: ApprovedOwnerStyle) {
      const state = read();
      const twin = matching(state, input);
      if (approved && twin.paused) throw new TwinConflict("Twin paused");
      return save({ ...state, twin: { ...twin, ownerEditorStyle: approved, revision: twin.revision + 1, updatedAt: Date.now() } });
    },
    saveLesson(input: z.infer<typeof saveTwinLessonInput>, source?: TwinExampleSource): AiTwinView {
      if (!input.lessonId && !input.example && !source && sqliteMarker()) {
        const aliases = input.aliases ?? [];
        if (sensitiveTwinLesson(input)) throw new TwinLessonConflict("twin_lesson_sensitive");
        if (aliases.some(alias => !twinQuestionsCompatible(input.question, alias))) throw new TwinLessonConflict("twin_lesson_alias_conflict");
        const keys = [input.question, ...aliases].map(twinLessonKey);
        if (keys.some(key => !/[\p{L}\p{N}]/u.test(key))) throw new TwinLessonConflict("twin_lesson_empty");
        const lesson = storedTwinLesson.parse({ id: randomUUID(), question: input.question, answer: input.answer, source: "owner", origin: "manual",
          updatedAt: Date.now(), ...(aliases.length ? { aliases } : {}), ...(input.allowProvider && { allowProvider: true }) });
        withDatabase(memory => memory.save(workspace, input.id, input.revision, lesson, undefined, () => input.allowProvider === true));
        onWrite?.();
        return view(read(undefined, releaseDetails()));
      }
      const state = read();
      const twin = matching(state, input);
      const lessons = twin.lessons ?? [];
      const existing = input.lessonId ? lessons.find((entry) => entry.id === input.lessonId) : undefined;
      if (Boolean(source) !== Boolean(input.example)) throw new TwinConflict("Source changed");
      const example = input.example;
      if (example && (!source || example.digest !== source.digest || example.thread !== source.thread
          || example.message !== source.message || !checkSources?.([{ ...source, questions: [input.question, ...(input.aliases ?? [])] }]).has(source.digest))) throw new TwinConflict("Source changed");
      if (existing && (input.example || !view(state).lessons?.some(lesson => lesson.id === existing.id))) throw new TwinConflict("Lesson unavailable");
      if (input.lessonId && !existing) throw new TwinConflict("Lesson changed");
      if (!existing && lessons.length >= SQLITE_TWIN_LESSON_CAPACITY) throw new TwinLessonConflict("twin_lessons_full");
      const aliases = input.aliases ?? existing?.aliases ?? [];
      if (sensitiveTwinLesson({ ...input, aliases })) throw new TwinLessonConflict("twin_lesson_sensitive");
      if (aliases.some(alias => !twinQuestionsCompatible(input.question, alias))) throw new TwinLessonConflict("twin_lesson_alias_conflict");
      const rawKeys = [input.question, ...aliases].map(twinLessonKey);
      if (rawKeys.some(key => !/[\p{L}\p{N}]/u.test(key))) throw new TwinLessonConflict("twin_lesson_empty");
      const keys = new Set(rawKeys);
      if (keys.size !== rawKeys.length || view(state).lessons?.some((entry) => entry.id !== existing?.id && twinLessonKeys(entry).some(key => keys.has(key)))) {
        throw new TwinLessonConflict("twin_lesson_duplicate");
      }
      const updatedAt = Date.now();
      const lesson = storedTwinLesson.parse({
        id: existing?.id ?? randomUUID(), question: input.question, answer: input.answer, source: "owner", origin: existing?.origin ?? source ?? "manual", updatedAt,
        ...(aliases.length ? { aliases } : {}),
        ...(input.allowProvider ? { allowProvider: true } : {}),
      });
      const next = existing ? lessons.map((entry) => entry.id === existing.id ? lesson : entry) : [...lessons, lesson];
      return save({ ...state, twin: { ...twin, lessons: next, controls: existing ? removeGrants(twin, existing.id) : twin.controls, revision: twin.revision + 1, updatedAt } });
    },
    forgetLesson(input: z.infer<typeof deleteTwinLessonInput>): AiTwinView {
      const state = read();
      const twin = matching(state, input);
      const lessons = twin.lessons ?? [];
      const remaining = lessons.filter((entry) => entry.id !== input.lessonId);
      if (remaining.length === lessons.length) throw new TwinConflict("Lesson changed");
      return save({ ...state, twin: { ...twin, lessons: remaining, controls: removeGrants(twin, input.lessonId), revision: twin.revision + 1, updatedAt: Date.now() } });
    },
    forgetLessons(input: z.infer<typeof forgetTwinLessonsInput>): AiTwinView {
      const state = read(), twin = matching(state, input), lessons = twin.lessons ?? [], selected = new Set(input.lessonIds);
      if (!input.confirmForget || !selected.size || selected.size !== input.lessonIds.length || selected.size > MAX_TWIN_LESSONS ||
          input.lessonIds.some((id) => !lessons.some((lesson) => lesson.id === id))) throw new TwinConflict("Lesson changed");
      return save({ ...state, twin: { ...twin, lessons: lessons.filter((lesson) => !selected.has(lesson.id)),
        controls: twin.controls && { ...twin.controls, delegations: twin.controls.delegations.filter((grant) => !selected.has(grant.lesson)) },
        revision: twin.revision + 1, updatedAt: Date.now() } });
    },
    lookupLesson(input: z.infer<typeof lookupTwinLessonInput>, ambiguous?:()=>void) {
      if (sqliteMarker()) {
        const state = read(undefined, false);
        const twin = matching(state, input);
        if (twin.paused) throw new TwinConflict("Twin paused");
        if (!releaseDetails()) return null;
        const matches = withDatabase(memory => memory.hostMatches(workspace, input.id, input.revision, input.question));
        const visible = view({ ...state, twin: { ...twin, lessons: matches } }).lessons;
        matching(read(undefined, false), input);
        if (visible && visible.length>1 && releaseDetails()) ambiguous?.();
        return visible?.length === 1 && releaseDetails() ? visible[0]! : null;
      }
      const state = read();
      const twin = matching(state, input);
      if (twin.paused) throw new TwinConflict("Twin paused");
      const key = twinLessonKey(input.question);
      if (!key) return null;
      const candidates = twin.lessons?.filter(entry => twinLessonKeys(entry).includes(key));
      if (!candidates?.length) return null;
      const matches = view({ ...state, twin: { ...twin, lessons: candidates } }).lessons;
      if (matches && matches.length>1) ambiguous?.();
      return matches?.length === 1 ? matches[0]! : null;
    },
    delete(input: z.infer<typeof twinVersionInput>): AiTwinView {
      const state = read();
      matching(state, input);
      return save({ ...state, creationEpoch: randomUUID(), twin: null }, input);
    },
  };
}
