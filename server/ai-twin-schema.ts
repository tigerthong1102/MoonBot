import { z } from "zod";
import { AI_TWIN_NAME_MAX, AI_TWIN_STYLE_MAX } from "../shared/ai-twin.ts";
import { OWNER_STYLE_TRAITS } from "../shared/zalo-owner-style.ts";
import { MAX_TWIN_LESSONS, storedTwinLesson, twinLessonAliases, twinLessonFields, twinLessonLookupFields } from "./ai-twin-lessons.ts";

export const id = z.uuid();
export const revision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const style = z.string().trim().max(AI_TWIN_STYLE_MAX);
const name = z.string().trim().min(1).max(AI_TWIN_NAME_MAX);
const epoch = z.union([z.literal("initial"), id]);
const scopeId = z.string().min(1).max(128).regex(/^[\w-]+$/);
export const createTwinInput = z.strictObject({ name, creationEpoch: epoch, creationId: id, createConsent: z.literal(true) });
export const twinVersionInput = z.strictObject({ id, revision });
export const updateTwinInput = twinVersionInput.extend({ name, style, paused: z.boolean() });
export const saveTwinLessonInput = twinVersionInput.extend({
  ...twinLessonFields, aliases: twinLessonAliases, lessonId: id.optional(), saveAsLesson: z.literal(true), allowProvider: z.boolean().optional(),
  example: z.strictObject({ thread: scopeId, message: scopeId, confirmMyAnswer: z.literal(true).optional(), digest: z.string().regex(/^[a-f0-9]{64}$/).optional() }).optional(),
});
export const deleteTwinLessonInput = twinVersionInput.extend({ lessonId: id });
export const forgetTwinLessonsInput = twinVersionInput.extend({
  lessonIds: z.array(id).min(1).max(MAX_TWIN_LESSONS).refine(items => new Set(items).size === items.length), confirmForget: z.literal(true),
});
export const lookupTwinLessonInput = twinVersionInput.extend(twinLessonLookupFields);
export const twinLearningInput = twinVersionInput.extend({ thread: scopeId, enabled: z.boolean() });
export const twinAllPersonalInput = twinVersionInput.extend({ enabled: z.boolean() });
export const twinDelegationInput = twinVersionInput.extend({ room: scopeId, lesson: id, enabled: z.boolean() });
export const twinPhoneInput = twinVersionInput.extend({ enabled: z.boolean() });
export const storedControls = z.strictObject({
  sourceIds: z.array(scopeId).max(12), delegations: z.array(z.strictObject({ room: scopeId, lesson: id })).max(80), phone: z.boolean(),
});
export const storedTwin = updateTwinInput.extend({
  ownerEditorStyle: z.strictObject({ provenance: z.literal("owner-desktop-editor"), traits: z.array(z.enum(OWNER_STYLE_TRAITS)).min(1).max(7),
    approvedAt: z.number().int().nonnegative() }).optional(),
  lessons: z.array(storedTwinLesson).max(MAX_TWIN_LESSONS).optional(), controls: storedControls.optional(), creationId: id,
  createdAt: z.number().int().nonnegative(), updatedAt: z.number().int().nonnegative(),
});
export const twinDiskState = z.strictObject({
  schemaVersion: z.union([z.literal(1), z.literal(2), z.literal(3)]), owner: z.literal("desktop-owner"), workspace: z.string().min(1),
  creationEpoch: epoch, twin: storedTwin.nullable(), migratedAliasDigest: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
});
export const aliasState = z.strictObject({ schemaVersion: z.literal(1), workspace: z.string().min(1), twinId: id.nullable(), revision: revision.nullable(),
  entries: z.array(z.strictObject({ lessonId: id, fingerprint: z.string().regex(/^[a-f0-9]{64}$/), aliases: twinLessonAliases.unwrap() })).max(MAX_TWIN_LESSONS) });
