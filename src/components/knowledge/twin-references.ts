import { browserRecord } from "@/lib/browser-records";
import { api } from "@/state/api";
import { AI_TWIN_PATH, type AiTwinProfile, type AiTwinView } from "../../../shared/ai-twin";
import { brainOwner, evidenceReader, matchingReference, type BrainPage, type VerifiedPage } from "./brain";
import { announceBrainChange, withCurrentBrainPage } from "./brain-erasure";

const batchSize = 12;
function scope(id: string, after?: string) {
  const prefix = ["twin-reference", id];
  return IDBKeyRange.bound(after ? [...prefix, after] : prefix, [...prefix, []], Boolean(after));
}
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
  await browserRecord("readwrite", store => {
    signal.throwIfAborted();
    return store.put({ id: page.id, version: page.version } satisfies Ref, key);
  });
  announceBrainChange();
}

export async function forgetReferences(twin: AiTwinProfile, signal: AbortSignal, pageId?: string) {
  await referenceTwin(signal, twin);
  await browserRecord("readwrite", store => { signal.throwIfAborted(); return store.delete(pageId ? ["twin-reference", twin.id, pageId] : scope(twin.id)); });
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
