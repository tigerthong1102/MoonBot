import { browserRecord } from "@/lib/browser-records";
import { api } from "@/state/api";
import { sha256Hex } from "@/lib/sha256";
import { AI_TWIN_LESSON_ANSWER_MAX, AI_TWIN_LESSON_QUESTION_MAX, AI_TWIN_PATH, type AiTwinProfile, type AiTwinView } from "../../../shared/ai-twin";
import { holdsCredential, redactSecretsInText } from "../../../shared/redact";
import { brainOwner, evidenceReader, type BrainPage } from "./brain";
import { announceBrainChange, withCurrentBrainPage } from "./brain-erasure";

export async function referenceTwin(signal: AbortSignal, expected?: AiTwinProfile) {
  const view = await api<AiTwinView>(AI_TWIN_PATH, { signal, background: true, timeoutMs: 8000 });
  if (!view.desktopForwardOnly || !view.canReviewOwnerStyle || !view.twin || view.twin.paused ||
    (expected && (view.twin.id !== expected.id || view.twin.revision !== expected.revision)) ||
    await brainOwner(signal, true) !== "local") throw Error("source_unavailable");
  signal.throwIfAborted();
  return view.twin;
}

export type ReferenceGrant = Pick<BrainPage, "id" | "version"> & { lesson?: { question: string; start: number; end: number } };
const refKey = (twin: string, page: string) => ["twin-reference", twin, page];
const answerKey = (twin: string, question: string) => ["twin-source-answer", twin, question];

function privateText(text: string) {
  return !holdsCredential(text) && redactSecretsInText(text) === text;
}

async function questionDigest(question: string) {
  const normalized = question.trim().normalize("NFC").toLowerCase().replace(/\s+/gu, " ");
  if (!normalized || normalized.length > AI_TWIN_LESSON_QUESTION_MAX || !privateText(question)) return;
  return sha256Hex(new TextEncoder().encode(normalized));
}

export function unlinkAnswer(store: IDBObjectStore, twin: string, grant?: ReferenceGrant) {
  if (!grant?.lesson) return;
  const key = answerKey(twin, grant.lesson.question);
  const pointer = store.get(key);
  pointer.onsuccess = () => { if (pointer.result === grant.id) store.delete(key); };
}

export async function teachSourceLesson(twin: AiTwinProfile, page: BrainPage, question: string, selection: string, ownerConfirmed: boolean, signal: AbortSignal) {
  if (!ownerConfirmed || page.owner !== "local" || page.source.kind !== "document" || !selection.trim() || selection.length > AI_TWIN_LESSON_ANSWER_MAX || !privateText(selection)) throw Error("invalid_lesson");
  const digest = await questionDigest(question);
  if (!digest) throw Error("invalid_question");
  await referenceTwin(signal, twin);
  const evidence = await evidenceReader("local", signal, true)(page.source);
  const start = evidence?.quote.indexOf(selection) ?? -1;
  if (!evidence || start < 0 || start !== evidence.quote.lastIndexOf(selection)) throw Error("selection_changed");
  await referenceTwin(signal, twin);
  await withCurrentBrainPage(page, signal, () => {});
  let saved = false;
  await browserRecord("readwrite", store => {
    signal.throwIfAborted();
    const key = refKey(twin.id, page.id);
    const request = store.get(key);
    request.onsuccess = () => {
      const grant = request.result as ReferenceGrant | undefined;
      if (signal.aborted || grant?.id !== page.id || grant.version !== page.version) return;
      if (grant.lesson?.question !== digest) unlinkAnswer(store, twin.id, grant);
      store.put({ ...grant, lesson: { question: digest, start, end: start + selection.length } } satisfies ReferenceGrant, key);
      store.put(page.id, answerKey(twin.id, digest));
      saved = true;
    };
    return request;
  });
  if (!saved) throw Error("grant_changed");
  announceBrainChange();
}

export async function lookupSourceLesson(twin: AiTwinProfile, question: string, signal: AbortSignal) {
  const digest = await questionDigest(question);
  if (!digest) return null;
  await referenceTwin(signal, twin);
  const pointer = answerKey(twin.id, digest);
  const pageId: unknown = await browserRecord("readonly", store => store.get(pointer));
  if (typeof pageId !== "string") return null;
  const key = refKey(twin.id, pageId);
  const grant: ReferenceGrant | undefined = await browserRecord("readonly", store => store.get(key));
  if (grant?.id !== pageId || grant.lesson?.question !== digest) return null;
  const page: BrainPage | undefined = await browserRecord("readonly", store => store.get(["brain", "local", pageId, grant.version]));
  if (page?.source?.kind !== "document" || page.owner !== "local" || page.id !== pageId || page.version !== grant.version) return null;
  const evidence = await evidenceReader("local", signal, true)(page.source);
  if (!evidence) return null;
  const { start, end } = grant.lesson;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > evidence.quote.length || end - start > AI_TWIN_LESSON_ANSWER_MAX) return null;
  const text = evidence.quote.slice(start, end);
  if (!privateText(text)) return null;
  await referenceTwin(signal, twin);
  await withCurrentBrainPage(page, signal, () => {});
  let unchanged = false;
  await browserRecord("readonly", store => {
    const latest = store.get(key);
    const current = store.get(pointer);
    current.onsuccess = () => {
      const ref = latest.result as ReferenceGrant | undefined;
      unchanged = current.result === page.id && ref?.id === page.id && ref.version === page.version &&
        ref.lesson?.question === digest && ref.lesson.start === start && ref.lesson.end === end;
    };
    return current;
  });
  signal.throwIfAborted();
  return unchanged ? { page, evidence, text } : null;
}
