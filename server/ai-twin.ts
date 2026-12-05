import type { CheckTwinSources, TwinExampleSource } from "./ai-twin-lesson-sources.ts";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { AI_TWIN_NAME_MAX, AI_TWIN_STYLE_MAX, type AiTwinControls, type AiTwinLesson, type AiTwinProfile, type AiTwinView } from "../shared/ai-twin.ts";
import { containsTwinCredential } from "../shared/ai-twin-sensitive.ts";
import { OWNER_STYLE_TRAITS, type ApprovedOwnerStyle } from "../shared/zalo-owner-style.ts";
import { renameWithRetry, writeFileAtomic } from "./atomic.ts";
import { MAX_TWIN_LESSONS, persistedTwinLesson, storedTwinLesson, twinLessonAliases, twinLessonFields, twinLessonKey, twinLessonKeys, twinLessonLookupFields } from "./ai-twin-lessons.ts";
import { twinQuestionsCompatible } from "./ai-twin-recall-guards.ts";

export const AI_TWIN_PRIVATE_DIR = "ai-twin";
export const TWIN_MAX_FILE_BYTES = 512 * 1024;
const id = z.uuid();
const revision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const style = z.string().trim().max(AI_TWIN_STYLE_MAX);
const name = z.string().trim().min(1).max(AI_TWIN_NAME_MAX);

const epoch = z.union([z.literal("initial"), id]);
export const createTwinInput = z.strictObject({ name, creationEpoch: epoch, creationId: id, createConsent: z.literal(true) });
export const twinVersionInput = z.strictObject({ id, revision });
export const updateTwinInput = twinVersionInput.extend({ name, style, paused: z.boolean() });
const scopeId = z.string().min(1).max(128).regex(/^[\w-]+$/);
export const saveTwinLessonInput = twinVersionInput.extend({
  ...twinLessonFields,
  aliases: twinLessonAliases,
  lessonId: id.optional(),
  saveAsLesson: z.literal(true),
  allowProvider: z.boolean().optional(),
  example: z.strictObject({ thread: scopeId, message: scopeId, confirmMyAnswer: z.literal(true).optional(), digest: z.string().regex(/^[a-f0-9]{64}$/).optional() }).optional(),
});
export const deleteTwinLessonInput = twinVersionInput.extend({ lessonId: id });
export const forgetTwinLessonsInput = twinVersionInput.extend({
  lessonIds: z.array(id).min(1).max(MAX_TWIN_LESSONS).refine((items) => new Set(items).size === items.length),
  confirmForget: z.literal(true),
});
export const lookupTwinLessonInput = twinVersionInput.extend(twinLessonLookupFields);

export const twinLearningInput = twinVersionInput.extend({ thread: scopeId, enabled: z.boolean() });
export const twinAllPersonalInput = twinVersionInput.extend({ enabled: z.boolean() });
export const twinDelegationInput = twinVersionInput.extend({ room: scopeId, lesson: id, enabled: z.boolean() });
export const twinPhoneInput = twinVersionInput.extend({ enabled: z.boolean() });
const storedControls = z.strictObject({
  sourceIds: z.array(scopeId).max(12),
  delegations: z.array(z.strictObject({ room: scopeId, lesson: id })).max(80),
  phone: z.boolean(),
});
const emptyControls: AiTwinControls = { sourceIds: [], delegations: [], phone: false };

const storedTwin = updateTwinInput.extend({
  ownerEditorStyle: z.strictObject({ provenance: z.literal("owner-desktop-editor"), traits: z.array(z.enum(OWNER_STYLE_TRAITS)).min(1).max(7),
    approvedAt: z.number().int().nonnegative() }).optional(),
  lessons: z.array(storedTwinLesson).max(MAX_TWIN_LESSONS).optional(),
  controls: storedControls.optional(),
  creationId: id,
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});
type StoredTwin = z.infer<typeof storedTwin>;
const storedState = z.strictObject({
  schemaVersion: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  owner: z.literal("desktop-owner"),
  workspace: z.string().min(1),
  creationEpoch: epoch,
  twin: storedTwin.nullable(),
  migratedAliasDigest: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
});
export const twinDiskState = storedState;
const aliasState = z.strictObject({ schemaVersion: z.literal(1), workspace: z.string().min(1), twinId: id.nullable(), revision: revision.nullable(),
  entries: z.array(z.strictObject({ lessonId: id, fingerprint: z.string().regex(/^[a-f0-9]{64}$/), aliases: twinLessonAliases.unwrap() })).max(MAX_TWIN_LESSONS) });
type StoredState = z.infer<typeof storedState> & { allPersonal?: boolean; scopeEpoch?: string };

export function aliasFingerprint(lesson: z.infer<typeof persistedTwinLesson>): string {
  return createHash("sha256").update(JSON.stringify([lesson.id, lesson.question, lesson.answer, lesson.origin ?? null, lesson.allowProvider ?? false, lesson.updatedAt])).digest("hex");
}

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

export function createAiTwinStore(dataDir: string, workspace: string, checkSources?: CheckTwinSources, onWrite?: () => void) {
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

  function read(rememberGrant?: (fingerprint: string, epoch?: string) => void): StoredState {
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

  function safeLesson(lesson: z.infer<typeof storedTwinLesson>) {
    return ![lesson.question, lesson.answer, ...(lesson.aliases ?? [])].some(containsTwinCredential);
  }

  function view(state: StoredState): AiTwinView {
    const { twin, creationEpoch } = state;
    if (!twin) return { twin: null, creationEpoch };
    const saved = twin.lessons ?? [];
    const safe = saved.filter(safeLesson);
    const sources = safe.flatMap(({ id, origin, question, aliases }) => typeof origin === "object" ? [{ ...origin, lessonId: id, questions: [question, ...(aliases ?? [])] }] : []);
    const live = sources.length ? checkSources?.(sources) : undefined;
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

  function save(state: StoredState): AiTwinView {
    if (!directoryExists()) mkdirSync(directory, { mode: 0o700 });
    const { allPersonal, scopeEpoch, ...profile } = state;
    const content = JSON.stringify({ ...profile, schemaVersion: state.schemaVersion === 3 ? 3 : 2 });
    if (Buffer.byteLength(content) > TWIN_MAX_FILE_BYTES) throw new TwinLessonConflict("twin_lessons_full");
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
    providerConversationLesson(input: { id: string; revision: number; lessonId: string }) {
      const twin = read().twin;
      if (!twin || twin.paused || twin.id !== input.id || twin.revision !== input.revision) return;
      const lesson = twin.lessons?.find(entry => entry.id === input.lessonId);
      if (!lesson?.allowProvider || typeof lesson.origin !== "object") return;
      return { question: lesson.question, answer: lesson.answer, aliases: lesson.aliases ?? [], origin: lesson.origin };
    },
    conversationSources(): TwinExampleSource[] {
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
      const grants = twin.controls?.delegations;
      const lesson = twin.lessons?.find((entry) => entry.origin === "manual" && safeLesson(entry) && grants?.some((grant) => grant.room === room && grant.lesson === entry.id)
        && twinLessonKey(entry.question) === twinLessonKey(question));
      return lesson && { answer: lesson.answer, twinId: twin.id, revision: twin.revision };
    },
    get(lessonId?: string): AiTwinView {
      const state = read();
      if (!lessonId || !state.twin) return view(state);
      return view({ ...state, twin: { ...state.twin, lessons: state.twin.lessons?.filter(lesson => lesson.id === lessonId) } });
    },
    desktopProofEpoch() {
      const state = read();
      return state.allPersonal && state.twin && !state.twin.paused ? state.scopeEpoch : undefined;
    },
    reviewContext() {
      const { twin, allPersonal, scopeEpoch } = read();
      return { allPersonal, scopeEpoch, phoneEnabled: twin?.controls?.phone === true, twin: twin && publicProfile(twin), sourceIds: twin?.controls?.sourceIds ?? [] };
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
    update(input: z.infer<typeof updateTwinInput>): AiTwinView {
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
      const state = read();
      const twin = matching(state, input);
      if ([input.question, input.answer, ...(input.aliases ?? [])].some(containsTwinCredential)) throw new TwinLessonConflict("twin_lesson_sensitive");
      const lessons = twin.lessons ?? [];
      const existing = input.lessonId ? lessons.find((entry) => entry.id === input.lessonId) : undefined;
      if (Boolean(source) !== Boolean(input.example)) throw new TwinConflict("Source changed");
      const example = input.example;
      if (example && (!source || example.digest !== source.digest || example.thread !== source.thread
          || example.message !== source.message || !checkSources?.([{ ...source, questions: [input.question, ...(input.aliases ?? [])] }]).has(source.digest))) throw new TwinConflict("Source changed");
      if (existing && (input.example || !view(state).lessons?.some(lesson => lesson.id === existing.id))) throw new TwinConflict("Lesson unavailable");
      if (input.lessonId && !existing) throw new TwinConflict("Lesson changed");
      if (!existing && lessons.length === MAX_TWIN_LESSONS) throw new TwinLessonConflict("twin_lessons_full");
      const aliases = input.aliases ?? existing?.aliases ?? [];
      if (aliases.some(containsTwinCredential)) throw new TwinLessonConflict("twin_lesson_sensitive");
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
    lookupLesson(input: z.infer<typeof lookupTwinLessonInput>) {
      const state = read();
      const twin = matching(state, input);
      if (twin.paused) throw new TwinConflict("Twin paused");
      const key = twinLessonKey(input.question);
      if (!key) return null;
      const candidates = twin.lessons?.filter(entry => twinLessonKeys(entry).includes(key));
      if (!candidates?.length) return null;
      const matches = view({ ...state, twin: { ...twin, lessons: candidates } }).lessons;
      return matches?.length === 1 ? matches[0]! : null;
    },
    delete(input: z.infer<typeof twinVersionInput>): AiTwinView {
      const state = read();
      matching(state, input);
      return save({ ...state, creationEpoch: randomUUID(), twin: null });
    },
  };
}
