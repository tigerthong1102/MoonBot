import { TWIN_ROUTINES_PATH, TWIN_ROUTINE_QUESTION } from "../../shared/twin-routine.ts";
import { twinRoutineInput, type createTwinRoutines } from "../host/twin-routines.ts";
import { desktopInboxAuthority } from "../ai-twin-inbox-authority.ts";
import { inboxLessonChoices } from "../ai-twin-inbox-release.ts";
import type { TwinLookupVerification } from "../../shared/ai-twin.ts";
import { generatedTwinPath, generatedTwinRoute } from "./ai-twin-generated.ts";
import { createTwinLessonPageRoute, type TwinLessonPages } from "./ai-twin-lesson-page.ts";
import { ZALO_OWNER_STYLE_PATH } from "../../shared/zalo-owner-style.ts";
import { ZALO_RECIPES, type ZaloRecipe } from "../../shared/zalo-intelligence.ts";
import type { TwinExampleSource } from "../ai-twin-lesson-sources.ts";
import { z } from "zod";
import { holdsCredential, redactSecretsInText } from "../../shared/redact.ts";
import {
  AI_TWIN_ALL_PERSONAL_PATH, AI_TWIN_DELEGATION_PATH, AI_TWIN_LEARNING_PATH, AI_TWIN_LESSONS_PATH, AI_TWIN_LESSON_PAGE_PATH, AI_TWIN_LOOKUP_PATH,
  AI_TWIN_PATH, AI_TWIN_PHONE_PATH, AI_TWIN_PREVIEW_PATH, AI_TWIN_QUESTION_MAX,
  AI_TWIN_FORGET_MANY_PATH,
  type AiTwinLearningView, type AiTwinView,
} from "../../shared/ai-twin.ts";
import {
  createTwinInput, deleteTwinLessonInput, forgetTwinLessonsInput, lookupTwinLessonInput, saveTwinLessonInput, twinDelegationInput,
  twinAllPersonalInput, twinLearningInput, twinPhoneInput, twinVersionInput, updateTwinInput, createAiTwinStore, TwinAliasMigrationRequired, TwinConflict, TwinLessonConflict,
} from "../ai-twin.ts";
import { twinLessonKey, twinLessonKeys } from "../ai-twin-lessons.ts";
import { type desktopReview, reviewed } from "../host/twin-owner-review.ts";
import { createAiTwinPreview, TwinPreviewError } from "../ai-twin-preview.ts";
import type { RequestAuth } from "../request-auth.ts";
import { createOwnerStyleRoutes, ownerStyleAllowed } from "./ai-twin-owner-style.ts";
import { PASS, type RouteHandler } from "./table.ts";

import { allowedMemory } from "../../shared/account-memory.ts";

class TwinReviewDeclined extends Error {}

const providerFields = { key: z.uuid(), useProvider: z.literal(true) };
const previewInput = twinVersionInput.extend({
  question: z.string().trim().min(1).max(AI_TWIN_QUESTION_MAX),
  ...providerFields,
  useMemory: z.literal(true).optional(),
  localMemory: z.array(z.strictObject({
    name:z.string().max(180), scope:z.literal("twin"), kind:z.enum(["document","skill","text"]), text:z.string().max(4800),
  })).min(1).max(5).optional(),
  zaloEvidence: z.strictObject({ citation: z.string().trim().min(1).max(180), quote: z.string().trim().min(1).max(1000) }).optional(),
  zaloRecipe: z.enum(ZALO_RECIPES).optional(),
  zaloSource: z.strictObject({ source: z.string().trim().min(1).max(120), line: z.int().min(1).max(5_000) }).optional(),
});
const semanticInput = lookupTwinLessonInput.extend({ ...providerFields, zaloEvidence: z.never().optional(), zaloRecipe: z.never().optional(), zaloSource: z.never().optional() });
const exactLessonsPath = AI_TWIN_PATH + "/inbox-exact-lessons";
const paths = new Map([
  [exactLessonsPath, ["GET"]],
  [TWIN_ROUTINE_QUESTION, ["POST"]],
  [TWIN_ROUTINES_PATH, ["GET", "PATCH"]],
  [AI_TWIN_PATH, ["GET", "POST", "PATCH", "DELETE"]],
  [AI_TWIN_LOOKUP_PATH, ["POST"]],
  [AI_TWIN_PREVIEW_PATH, ["POST"]],
  [AI_TWIN_LESSONS_PATH, ["POST", "DELETE"]],
  [AI_TWIN_FORGET_MANY_PATH, ["DELETE"]],
  [AI_TWIN_LEARNING_PATH, ["GET", "PATCH"]],
  [AI_TWIN_ALL_PERSONAL_PATH, ["PATCH"]],
  [AI_TWIN_DELEGATION_PATH, ["PATCH"]],
  [AI_TWIN_PHONE_PATH, ["PATCH"]],
]);

// Translate a miss only when a translated search could add a permitted answer.
export function canExpandTwinLookup(observed: readonly string[], lessons: readonly {id:string; allowProvider?:boolean}[]) {
  return observed.length < 8 && lessons.some(entry => entry.allowProvider && !observed.includes(entry.id));
}

function uniqueLessons(lessons: NonNullable<AiTwinView["lessons"]>) {
  const seen = new Set<string>(), ambiguous = new Set<string>();
  for (const lesson of lessons) {
    for (const key of twinLessonKeys(lesson)) {
      if (seen.has(key)) ambiguous.add(key);
      seen.add(key);
    }
  }
  return lessons.filter(lesson => !twinLessonKeys(lesson).some(key => ambiguous.has(key)));
}

export function createAiTwinRoutes(deps: {
  store: ReturnType<typeof createAiTwinStore>;
  routineAssignments?: ReturnType<typeof createTwinRoutines>;
  assertUnattended?: (id: string) => void;
  storeFor: (auth: RequestAuth, releaseDetails: () => boolean, verifying?: (status: TwinLookupVerification, unavailable?: string[]) => void) => ReturnType<typeof createAiTwinStore>;
  source: (auth: RequestAuth, thread: string, message: string) => TwinExampleSource | undefined;
  preview: Parameters<typeof createAiTwinPreview>[0];
  zaloRecipe?: (id: ZaloRecipe) => string | undefined;
  owner: (auth: RequestAuth) => boolean;
  phone: (auth: RequestAuth) => boolean;
  canEnablePhone: boolean;
  verifiedAutomaticLearning: () => boolean;
  desktopForwardOnly?: boolean;
  review?: typeof desktopReview;
  desktop?: boolean;
  learning: (auth: RequestAuth, sources: readonly string[], target?: { thread: string; message: string; question?: string }, allPersonal?: boolean) => AiTwinLearningView;
  learnedStyle: (auth: RequestAuth, sources: readonly string[], allPersonal?: boolean) => AiTwinLearningView["style"];
  blocked: () => boolean;
  lessonPages?: TwinLessonPages;
}): RouteHandler {
  const generated = deps.desktop && deps.assertUnattended ? generatedTwinRoute({ ...deps.preview, choices(auth) { const view = deps.storeFor(auth, () => true).get(); return inboxLessonChoices(view, deps.learnedStyle(auth, view.controls?.sourceIds ?? [], view.controls?.allPersonal)); }, getTwin: () => deps.store.reviewContext().twin, blocked: deps.blocked, assertUnattended: deps.assertUnattended }) : null;
  const drafts = createAiTwinPreview({ ...deps.preview, desktop: deps.desktop });
  const ownerStyle = createOwnerStyleRoutes({ review: deps.review, store: deps.store, owner: auth => deps.desktop === true && deps.owner(auth), blocked: deps.blocked, cancelDrafts: () => drafts.cancel() });
  const pages = deps.desktop && deps.lessonPages && createTwinLessonPageRoute({ owner: deps.owner, blocked: deps.blocked, pages: deps.lessonPages });
  return async ctx => {
    if (ctx.path === AI_TWIN_LESSON_PAGE_PATH) {
      if (pages) return pages(ctx);
      ctx.res.setHeader("cache-control", "private, no-store");
      return ctx.json(ctx.res, 404, { error: "not_found" });
    }
    if (ctx.path === generatedTwinPath) return generated && deps.owner(ctx.auth) ? generated(ctx) : ctx.json(ctx.res,404,{error:"not_found"});
    if (ctx.path === ZALO_OWNER_STYLE_PATH) return ownerStyle(ctx);
    const { req, res, path, method, auth, json, readBody } = ctx;
    const allowed = paths.get(path);
    if (!allowed) return PASS;
    res.setHeader("cache-control", "private, no-store");
    const phone = deps.phone(auth) && ((path === AI_TWIN_PATH && method === "GET") ||
      ((path === AI_TWIN_LOOKUP_PATH || path === AI_TWIN_PREVIEW_PATH) && method === "POST"));
    const owner = deps.owner(auth);
    if (!owner && !phone) return json(res, 404, { error: "not_found" });
    let verification: TwinLookupVerification | undefined;
    let confirmedUnavailable = new Set<string>();
    let allowDetails = owner && !deps.desktop;
    const store = deps.storeFor(auth, () => allowDetails, (status, unavailable) => { verification = status; confirmedUnavailable = new Set(unavailable); });
    const authorized = () => deps.owner(auth) || (phone && deps.phone(auth) && store.reviewContext().phoneEnabled);
    function assertLive() {
      if (res.destroyed || !authorized() || deps.blocked()) throw new TwinConflict();
    }
    async function review(input: object, localForm?: { body: unknown }) {
      if (!deps.desktop) { assertLive(); return; }
      if ("revision" in input && "id" in input) {
        const current = store.reviewContext().twin;
        if (!current || current.id !== input.id || current.revision !== input.revision) throw new TwinConflict();
      }
      if (localForm && owner && ownerStyleAllowed(auth) && desktopInboxAuthority.consume(
        req.headers["x-twin-inbox-proof"], method, ctx.url.pathname + ctx.url.search, localForm.body)) {
        allowDetails = true;
        return;
      }
      const provider = "key" in input && "id" in input && typeof input.id === "string" ? drafts.provider(input.id) : undefined;
      if (!await reviewed(res, deps.review, { from: owner ? "desktop" : "phone", method, path, provider, input })) throw new TwinReviewDeclined();
      allowDetails = true;
    }
    function visibleLesson(lesson: NonNullable<AiTwinView["lessons"]>[number] | null) {
      if (!lesson || owner) return lesson;
      const visible = { ...lesson };
      delete visible.aliases;
      return visible;
    }

    function replyProfile(status: number, view: AiTwinView) {
      const provider = !view.statusOnly && view.twin && !view.twin.paused ? drafts.provider(view.twin.id) : null;
      if (!owner) return json(res, status, {
        twin: view.twin && { ...view.twin, style: "" }, creationEpoch: view.creationEpoch,
        ...(provider ? { preview: provider } : {}),
      });
      const unavailableLessonIds = verification === "incomplete" && confirmedUnavailable.size
        ? view.unavailableLessonIds?.filter(id => confirmedUnavailable.has(id))
        : undefined;
      return json(res, status, {
        ...view,
        ...(verification ? { savedVerification: verification, unavailableLessonIds } : {}),
        ...(provider ? { preview: provider } : {}),
        ...(deps.canEnablePhone ? { canEnablePhone: true } : {}),
        ...(deps.verifiedAutomaticLearning() ? { canEnableAllPersonal: true as const, ...(deps.desktopForwardOnly ? { desktopForwardOnly: true as const } : {}) } : {}),
        ...(deps.desktop && ownerStyleAllowed(auth) ? { canReviewOwnerStyle: true } : {}),
      });
    }

    try {
      if (!authorized()) return json(res, 404, { error: "not_found" });
      if (deps.desktop && method === "GET" && (path === AI_TWIN_PATH || path === exactLessonsPath)) {
        if (deps.blocked()) return json(res, 409, { error: "twin_workspace_busy" });
        allowDetails = Boolean(deps.desktop && owner && desktopInboxAuthority.consume(
          req.headers["x-twin-inbox-proof"], method, ctx.url.pathname + ctx.url.search, null));
        if (!allowDetails) {
          const before = store.reviewContext().twin;
          await review({ operation: path === exactLessonsPath ? "read-inbox-lessons" : "read-profile", ...before });
          assertLive();
          const after = store.reviewContext().twin;
          if (before?.id !== after?.id || before?.revision !== after?.revision) throw new TwinConflict();
        }
      }
      if (path === TWIN_ROUTINES_PATH) {
        if (!deps.routineAssignments || !deps.desktop || !owner || auth.kind !== "loopback" || auth.trust === "service" || auth.companionDevice) return json(res,404,{error:"not_found"});
        if (method === "GET") return json(res,200,deps.routineAssignments.list());
      }
      if (method === "GET" && path === exactLessonsPath) {
        if (deps.blocked()) return json(res, 409, { error: "twin_workspace_busy" });
        const { twin, lessons } = deps.store.get();
        const shareable = (s: string) => !holdsCredential(s) && redactSecretsInText(s) === s;
        return json(res, 200, {
          twin: twin && { id: twin.id, revision: twin.revision, paused: twin.paused },
          lessons:
            twin && !twin.paused
              ? (lessons ?? []).filter((l) => l.origin === "manual" && shareable(l.question) && shareable(l.answer)).map(lesson => {
                const released = { ...lesson };
                delete released.aliases;
                return released;
              })
              : [],
        });
      }
      if (method === "GET" && path === AI_TWIN_PATH) return replyProfile(200, store.get());
      if (method === "GET" && path === AI_TWIN_LEARNING_PATH) {
        if (deps.blocked()) return json(res, 409, { error: "twin_workspace_busy" });
        const before = store.reviewContext();
        await review({ operation: "read-learning-suggestions", twinId: before.twin?.id ?? null,
          revision: before.twin?.revision ?? null, allPersonal: before.allPersonal, sourceIds: before.sourceIds }, { body: null });
        assertLive();
        const view = store.reviewContext();
        if (view.twin?.id !== before.twin?.id || view.twin?.revision !== before.twin?.revision ||
            view.scopeEpoch !== before.scopeEpoch || view.allPersonal !== before.allPersonal ||
            JSON.stringify(view.sourceIds) !== JSON.stringify(before.sourceIds)) throw new TwinConflict();
        return json(res, 200, deps.learning(auth, view.twin?.paused ? [] : view.sourceIds, undefined, !view.twin?.paused && view.allPersonal));
      }
      if (!allowed.includes(method)) {
        res.setHeader("allow", allowed.join(", "));
        return json(res, 405, { error: "method_not_allowed" });
      }
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) {
        return json(res, 415, { error: "unsupported_media_type" });
      }
      const largeBody = (path === AI_TWIN_LESSONS_PATH && method === "POST") || path === TWIN_ROUTINES_PATH || path === AI_TWIN_PREVIEW_PATH;
      const body = await readBody(req, largeBody ? 24_576 : 8_192);
      if (!authorized()) return json(res, 404, { error: "not_found" });
      if (deps.blocked()) return json(res, 409, { error: "twin_workspace_busy" });
      if (path === TWIN_ROUTINE_QUESTION) {
        if (!owner || !deps.desktop || auth.kind !== "loopback" || auth.trust === "service" || auth.companionDevice || !deps.routineAssignments ||
            !desktopInboxAuthority.consume(req.headers["x-twin-inbox-proof"],method,path,body)) return json(res,404,{error:"not_found"});
        return json(res,200,await deps.routineAssignments.liveQuestion(body));
      }
      if (path === TWIN_ROUTINES_PATH && deps.routineAssignments) {
        const parsed=twinRoutineInput.safeParse(body);
        if (!parsed.success) return json(res,400,{error:"invalid_twin_routine"});
        const details=deps.routineAssignments.inspect(parsed.data);
        await review({...parsed.data,...details,operation:parsed.data.assignment ? "assign scheduled AI Twin work" : "remove assignment and pause routine"});
        assertLive();
        deps.routineAssignments.set(parsed.data,details.definition);
        return json(res,200,deps.routineAssignments.list());
      }
      if (path === AI_TWIN_FORGET_MANY_PATH) {
        const input = forgetTwinLessonsInput.safeParse(body);
        if (!input.success) return json(res, 400, { error: "invalid_twin" });
        const view = store.forgetLessons(input.data);
        drafts.cancel();
        return replyProfile(200, view);
      }
      if (path === AI_TWIN_LESSONS_PATH) {
        const next = method === "POST" ? saveTwinLessonInput.safeParse(body) : deleteTwinLessonInput.safeParse(body);
        if (!next.success) return json(res, 400, { error: "invalid_twin" });
        if (method === "POST") {
          const manual = "saveAsLesson" in next.data && !next.data.example && !next.data.allowProvider;
          await review(next.data, manual ? { body } : undefined);
          assertLive();
        }
        let source: TwinExampleSource | undefined;
        if ("saveAsLesson" in next.data && next.data.example) {
          const { thread, message } = next.data.example;
          const current = store.reviewContext();
          if (!current.twin || current.twin.id !== next.data.id || current.twin.revision !== next.data.revision || current.twin.paused || (!current.sourceIds.includes(thread) && !(current.allPersonal && deps.verifiedAutomaticLearning()))) {
            throw new TwinConflict();
          }
          const learning = deps.learning(auth, current.sourceIds, { thread, message, question: next.data.question }, current.allPersonal);
          const candidate = learning.examples.find(example => example.thread === thread && example.message === message);
          if (candidate?.needsOwnerConfirmation && !next.data.example.confirmMyAnswer) return json(res, 409, { error: "twin_source_review_needed" });
          if (!candidate) {
            if (learning.personalDiscovery || learning.incompleteSources?.length) return json(res, 409, { error: "twin_source_incomplete" });
            source = deps.source(auth, thread, message);
            if (!source || source.digest !== next.data.example.digest) return json(res, 409, { error: "twin_source_unavailable" });
            return json(res, 409, { error: "twin_source_review_needed" });
          }
          source = deps.source(auth, thread, message);
          if (!source || source.digest !== next.data.example.digest) return json(res, 409, { error: "twin_source_unavailable" });
        }
        const view = "saveAsLesson" in next.data ? store.saveLesson(next.data, source) : store.forgetLesson(next.data);
        drafts.cancel();
        return replyProfile(200, view);
      }
      if (path === AI_TWIN_LEARNING_PATH || path === AI_TWIN_ALL_PERSONAL_PATH || path === AI_TWIN_DELEGATION_PATH || path === AI_TWIN_PHONE_PATH) {
        const learning = path === AI_TWIN_LEARNING_PATH ? twinLearningInput.safeParse(body) : undefined;
        const allPersonal = path === AI_TWIN_ALL_PERSONAL_PATH ? twinAllPersonalInput.safeParse(body) : undefined;
        const delegation = path === AI_TWIN_DELEGATION_PATH ? twinDelegationInput.safeParse(body) : undefined;
        const mobile = path === AI_TWIN_PHONE_PATH ? twinPhoneInput.safeParse(body) : undefined;
        if (allPersonal?.success && allPersonal.data.enabled && !deps.verifiedAutomaticLearning()) {
          return json(res, 403, { error: "twin_personal_provenance_unavailable" });
        }
        const control = allPersonal ?? learning ?? delegation ?? mobile;
        if (control?.success && control.data.enabled) { await review(control.data); assertLive(); }
        let view: AiTwinView;
        if (allPersonal?.success) {
          view = store.setAllPersonal(allPersonal.data);
        } else if (learning?.success && (!learning.data.enabled || deps.learning(auth, []).conversations.some(({ id }) => id === learning.data.thread))) {
          view = store.setLearning(learning.data);
        } else if (delegation?.success && (!delegation.data.enabled || deps.learning(auth, []).rooms.some(({ id }) => id === delegation.data.room))) {
          view = store.setDelegation(delegation.data);
        } else if (mobile?.success && deps.canEnablePhone) {
          view = store.setPhone(mobile.data);
        } else {
          return json(res, 400, { error: "invalid_twin" });
        }
        drafts.cancel();
        return replyProfile(200, view);
      }
      if (path === AI_TWIN_LOOKUP_PATH || path === AI_TWIN_PREVIEW_PATH) {
        const isLookup = path === AI_TWIN_LOOKUP_PATH;
        const exact = isLookup ? lookupTwinLessonInput.safeParse(body) : null;
        if (exact?.success) {
          await review(exact.data, { body });
          assertLive();
          let ambiguous = false;
          const lesson = visibleLesson(store.lookupLesson(exact.data, () => { ambiguous = true; }));
          if (verification) return json(res, 200, { lesson: null, verification });
          return json(res, 200, ambiguous ? { lesson: null, ambiguous: true } : { lesson });
        }

        const input = (isLookup ? semanticInput : previewInput).safeParse(body);
        if (!input.success) return json(res, 400, { error: "invalid_twin" });
        const desktopSource = owner && auth.kind === "loopback" && auth.desktopOwner === true && !auth.companionDevice;
        const references = "localMemory" in input.data ? input.data.localMemory : undefined;
        if (references && (!desktopSource || input.data.zaloSource)) return json(res, 403, { error: "source_unavailable" });
        const localMemory = allowedMemory(references, "twin");
        if (references && !localMemory.length) return json(res, 400, { error: "invalid_twin" });
        await review(input.data);
        assertLive();
        const { id, revision, question, key } = input.data;
        const current = store.get();
        const twin = current.twin;
        if (!twin || twin.paused || id !== twin.id || revision !== twin.revision) throw new TwinConflict();
        const { zaloRecipe: recipeId, zaloSource, zaloEvidence } = input.data;
        if (Boolean(recipeId || zaloEvidence) !== Boolean(zaloSource) || (zaloEvidence && (recipeId || ("useMemory" in input.data && input.data.useMemory)))) return json(res, 400, { error: "invalid_zalo_source" });
        if (zaloEvidence && !desktopSource) return json(res, 403, { error: "source_unavailable" });
        const recipe = recipeId && desktopSource ? deps.zaloRecipe?.(recipeId) : undefined;
        if (recipeId && !recipe) return json(res, 403, { error: "recipe_unavailable" });
        const useMemory = isLookup || ("useMemory" in input.data && input.data.useMemory === true);
        if (useMemory && verification) return json(res, 409, { error: "twin_source_verifying", verification });
        const disconnected = new AbortController();
        const close = () => disconnected.abort();
        res.once("close", close);
        const originals = new Map(current.lessons?.map(entry => [entry.id, entry]));
        let observed: string[] = [];
        let observedExact: string | undefined;
        function assertCurrent() {
          if (!authorized() || deps.blocked()) throw new TwinConflict();
          const latest = store.get();
          if (useMemory && verification) throw new TwinConflict();
          if (latest.twin?.revision !== revision || latest.twin.id !== id || latest.twin.paused || latest.twin.style !== twin!.style) throw new TwinConflict();
          if (observedExact) {
            const matches = (latest.lessons ?? []).filter(entry => twinLessonKeys(entry).includes(twinLessonKey(question)));
            if (matches.length !== 1 || matches[0]!.id !== observedExact) throw new TwinConflict();
          }
          const usable = new Set(uniqueLessons(latest.lessons ?? []).map(entry => entry.id));
          if (observed.some(lessonId => !usable.has(lessonId))) throw new TwinConflict();
          const byId = new Map(latest.lessons?.map(entry => [entry.id, entry]));
          const relevant = observedExact ? [observedExact] : observed;
          for (const lessonId of relevant) {
            const original = originals.get(lessonId);
            const now = byId.get(lessonId);
            if (!original || !now || JSON.stringify(original) !== JSON.stringify(now)) throw new TwinConflict();
          }
        }
        try {
          const exactMatch = useMemory ? store.lookupLesson({ id, revision, question }) : null;
          const unique = uniqueLessons(current.lessons ?? []);
          const lessons = useMemory && !exactMatch ? store.providerShortlist(question, unique, twin, authorized) : [];
          const ambiguous = unique.length !== (current.lessons ?? []).length;
          if (useMemory) {
            if (exactMatch) observedExact = exactMatch.id;
            else observed = lessons.map(entry => entry.id);
          }
          assertCurrent();
          let lesson = exactMatch ? (isLookup || exactMatch.allowProvider ? exactMatch : null)
            : useMemory && !ambiguous ? await drafts.recall(twin, question, lessons, key, disconnected.signal, assertCurrent) : null;
          if (!lesson && !exactMatch && useMemory && !ambiguous && lessons !== unique && canExpandTwinLookup(observed,unique)) {
            const translated = await drafts.translateLookup(twin, question, key, disconnected.signal, assertCurrent);
            if (translated) {
              const additional = store.providerShortlist(translated, unique, twin, authorized).filter(entry => !observed.includes(entry.id));
              if (additional.length && lessons.length + additional.length <= 8) {
                const combined = [...lessons, ...additional];
                observed = combined.map(entry => entry.id);
                lesson = await drafts.recall(twin, question, combined, key, disconnected.signal, assertCurrent);
              }
            }
          }
          assertCurrent();
          if (isLookup) return json(res, 200, { lesson: visibleLesson(lesson), ...(lesson && !exactMatch ? { match: "semantic" } : {}) });

          const style = useMemory ? deps.learnedStyle(auth, current.controls?.sourceIds ?? [], current.controls?.allPersonal) : undefined;
          const assertDraftCurrent = () => {
            assertCurrent();
            if (style && JSON.stringify(style) !== JSON.stringify(deps.learnedStyle(auth, current.controls?.sourceIds ?? [], current.controls?.allPersonal))) throw new TwinConflict();
          };
          // A private or ambiguous lesson still rules out stale facts from a Skill.
          // Checking the key does not authorize sharing the lesson with a provider.
          const queryKey = twinLessonKey(question);
          const known = lesson || current.lessons?.some(entry => twinLessonKeys(entry).includes(queryKey));
          const draft = await drafts.draft(twin, question, key, disconnected.signal, { lesson, style, recipe, zaloSource, zaloEvidence, ...(!known && localMemory.length && {localMemory}) }, assertDraftCurrent);
          assertDraftCurrent();
          return json(res, 200, { draft, ...(lesson ? { lesson: visibleLesson(lesson), match: exactMatch ? "exact" : "semantic" } : {}) });
        } catch (error) {
          if (disconnected.signal.aborted) return;
          if (error instanceof TwinConflict) throw error;
          assertCurrent();
          const code = error instanceof TwinPreviewError ? error.code : "twin_preview_unavailable";
          return json(res, code === "twin_preview_unavailable" ? 503 : 409, { error: code });
        } finally {
          res.off("close", close);
        }
      }
      if (method === "POST") {
        const input = createTwinInput.safeParse(body);
        if (!input.success) return json(res, 400, { error: "invalid_twin" });
        await review(input.data, { body });
        assertLive();
        const result = store.create(input.data);
        return replyProfile(result.created ? 201 : 200, result.view);
      }
      if (method === "PATCH") {
        const pause = twinVersionInput.extend({ paused: z.literal(true) }).strict().safeParse(body);
        if (pause.success) {
          const view = store.pause(pause.data);
          drafts.cancel();
          return replyProfile(200, view);
        }
        const input = updateTwinInput.safeParse(body);
        if (!input.success) return json(res, 400, { error: "invalid_twin" });
        const view = await store.update(input.data, async proposal => {
          await review(proposal, { body });
          assertLive();
          return true;
        });
        drafts.cancel();
        return replyProfile(200, view);
      }
      const input = twinVersionInput.safeParse(body);
      if (!input.success) return json(res, 400, { error: "invalid_twin" });
      const deleted = store.delete(input.data);
      drafts.cancel();
      return replyProfile(200, deleted);
    } catch (error) {
      if (error instanceof TwinReviewDeclined) return json(res, 409, { error: "twin_review_declined" });
      if (error instanceof TwinAliasMigrationRequired) return json(res, 409, { error: "twin_alias_migration_required" });
      if (error instanceof TwinConflict) return json(res, 409, { error: "twin_changed" });
      if (error instanceof TwinLessonConflict) return json(res, error.code === "twin_lesson_empty" ? 400 : 409, { error: error.code });
      const status = (error as { status?: unknown })?.status;
      if (status === 400 || status === 413) return json(res, status, { error: "invalid_twin" });
      return json(res, 503, { error: "twin_store_unavailable" });
    }
  };
}
