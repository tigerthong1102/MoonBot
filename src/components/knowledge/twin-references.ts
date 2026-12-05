import { referenceTwin, unlinkPageLessons, type ReferenceGrant } from "./twin-source-lessons";
import { browserRecord } from "@/lib/browser-records";
import type { AiTwinProfile } from "../../../shared/ai-twin";
import { evidenceReader, matchingReference, type BrainPage, type VerifiedPage } from "./brain";
import { announceBrainChange, withCurrentBrainPage } from "./brain-erasure";

const batchSize = 12;
function scope(id: string, after?: string) {
  const prefix = ["twin-reference", id];
  return IDBKeyRange.bound(after ? [...prefix, after] : prefix, [...prefix, []], Boolean(after));
}
type Ref = Pick<BrainPage, "id" | "version">;

export async function grantReference(page: BrainPage, signal: AbortSignal, expected: AiTwinProfile) {
  await referenceTwin(signal, expected);
  if (page.owner !== "local" || !await evidenceReader("local", signal, true)(page.source)) throw Error("source_unavailable");
  await referenceTwin(signal, expected);
  await withCurrentBrainPage(page, signal, () => {});
  const key = ["twin-reference", expected.id, page.id];
  await browserRecord("readwrite", store => {
    signal.throwIfAborted();
    const request = store.get(key);
    request.onsuccess = () => {
      const previous = request.result as ReferenceGrant | undefined;
      if (signal.aborted || previous?.version === page.version) return;
      unlinkPageLessons(store, expected.id, previous);
      store.put({ id: page.id, version: page.version } satisfies Ref, key);
    };
    return request;
  });
  announceBrainChange();
}

export async function forgetReferences(twin: AiTwinProfile, signal: AbortSignal, pageId?: string) {
  await referenceTwin(signal, twin);
  await browserRecord("readwrite", store => {
    signal.throwIfAborted();
    if (!pageId) {
      for (const namespace of ["twin-source-answer", "twin-source-excerpt"]) {
        const prefix = [namespace, twin.id];
        store.delete(IDBKeyRange.bound(prefix, [...prefix, []]));
      }
      return store.delete(scope(twin.id));
    }
    const key = ["twin-reference", twin.id, pageId];
    const request = store.get(key);
    request.onsuccess = () => {
      unlinkPageLessons(store, twin.id, request.result);
      store.delete(key);
    };
    return request;
  });
  announceBrainChange();
}

export async function findReferences(twin: AiTwinProfile, question: string, signal: AbortSignal, after?: string) {
  await referenceTwin(signal, twin);
  const refs: Ref[] = await browserRecord("readonly", store => store.getAll(scope(twin.id, after), batchSize + 1));
  const next = refs.length > batchSize ? refs[batchSize - 1]!.id : undefined;
  const read = evidenceReader("local", signal, true);
  const items: VerifiedPage[] = [];
  for (const ref of refs.slice(0, batchSize)) {
    signal.throwIfAborted();
    const page: BrainPage | undefined = await browserRecord("readonly", store => store.get(["brain", "local", ref.id, ref.version]));
    if (!page?.source || page.owner !== "local" || page.id !== ref.id || page.version !== ref.version) continue;
    try {
      await withCurrentBrainPage(page, signal, () => {});
      const evidence = await read(page.source);
      if (evidence) items.push({ page, evidence });
    } catch { signal.throwIfAborted(); }
  }
  const best = matchingReference(items, question);
  if (!best) {
    await referenceTwin(signal, twin);
    return { match: null, next };
  }
  const evidence = await evidenceReader("local", signal, true)(best.page.source);
  if (!evidence) return { match: null, next };
  await referenceTwin(signal, twin);
  await withCurrentBrainPage(best.page, signal, () => {});
  const grant: Ref | undefined = await browserRecord("readonly", store => store.get(["twin-reference", twin.id, best.page.id]));
  signal.throwIfAborted();
  const match = grant?.id === best.page.id && grant.version === best.page.version ? { page: best.page, evidence } : null;
  return { match, next };
}
