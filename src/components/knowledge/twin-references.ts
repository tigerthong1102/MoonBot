import { browserRecord } from "@/lib/browser-records";
import { api } from "@/state/api";
import { AI_TWIN_PATH, type AiTwinProfile, type AiTwinView } from "../../../shared/ai-twin";
import { brainOwner, evidenceReader, matchingReference, type BrainPage, type VerifiedPage } from "./brain";
import { announceBrainChange, withCurrentBrainPage } from "./brain-erasure";

const limit = 12;
const scope = (id: string) => IDBKeyRange.bound(["twin-reference", id], ["twin-reference", id, []]);
type Ref = Pick<BrainPage, "id" | "version">;

export async function referenceTwin(signal: AbortSignal, expected?: AiTwinProfile) {
  const view = await api<AiTwinView>(AI_TWIN_PATH, { signal, background: true, timeoutMs: 8000 });
  if (!view.desktopForwardOnly || !view.canReviewOwnerStyle || !view.twin || view.twin.paused ||
    (expected && (view.twin.id !== expected.id || view.twin.revision !== expected.revision)) ||
    await brainOwner(signal, true) !== "local") throw Error("source_unavailable");
  signal.throwIfAborted();
  return view.twin;
}

export async function grantReference(page: BrainPage, signal: AbortSignal, expected: AiTwinProfile) {
  await referenceTwin(signal, expected);
  if (page.owner !== "local" || !await evidenceReader("local", signal, true)(page.source)) throw Error("source_unavailable");
  await referenceTwin(signal, expected);
  await withCurrentBrainPage(page, signal, () => {});
  const key = ["twin-reference", expected.id, page.id];
  let full = false;
  await browserRecord("readwrite", store => {
    signal.throwIfAborted();
    const request = store.getAllKeys(scope(expected.id), limit + 1);
    request.onsuccess = () => {
      if (signal.aborted) { store.transaction.abort(); return; }
      full = request.result.length >= limit && !request.result.some(k => Array.isArray(k) && k[2] === page.id);
      if (!full) store.put({ id: page.id, version: page.version } satisfies Ref, key);
    };
    return request;
  });
  if (full) throw Error("reference_limit");
  announceBrainChange();
}

export async function forgetReferences(twin: AiTwinProfile, signal: AbortSignal, pageId?: string) {
  await referenceTwin(signal, twin);
  await browserRecord("readwrite", store => { signal.throwIfAborted(); return store.delete(pageId ? ["twin-reference", twin.id, pageId] : scope(twin.id)); });
  announceBrainChange();
}

export async function findReference(twin: AiTwinProfile, question: string, signal: AbortSignal) {
  await referenceTwin(signal, twin);
  const refs: Ref[] = await browserRecord("readonly", store => store.getAll(scope(twin.id), limit + 1));
  if (refs.length > limit) throw Error("reference_limit");
  const read = evidenceReader("local", signal, true);
  const items: VerifiedPage[] = [];
  for (const ref of refs) {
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
  if (!best) return null;
  const evidence = await evidenceReader("local", signal, true)(best.page.source);
  if (!evidence) return null;
  await referenceTwin(signal, twin);
  await withCurrentBrainPage(best.page, signal, () => {});
  const grant: Ref | undefined = await browserRecord("readonly", store => store.get(["twin-reference", twin.id, best.page.id]));
  signal.throwIfAborted();
  return grant?.id === best.page.id && grant.version === best.page.version ? { page: best.page, evidence } : null;
}
