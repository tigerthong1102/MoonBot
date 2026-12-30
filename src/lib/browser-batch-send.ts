import { useEffect, useLayoutEffect, useRef } from "react";
import type { Attachment } from "./composer-attachments";
import { browserPicksFor, type BrowserPickChip } from "./browser-picks";
import { fileCommentsFor, pointedChipCount } from "./pointed-chips";
import { draftRevision } from "./drafts";

type Batch = {
  text: string; images: Attachment[]; chips: BrowserPickChip[]; revision: number;
};
type Receiver = { empty: boolean; batch?: Batch };
const receivers = new Map<string, Set<Receiver>>();

export function canSendBrowserBatch(draftId: string, threadId: string) {
  const watchers = receivers.get(draftId);
  return watchers?.size === 1 && [...watchers][0]!.empty && !browserPicksFor(threadId).length &&
    !pointedChipCount(threadId) && !fileCommentsFor(threadId).some(c => c.status === "queued");
}

export function requestBrowserBatch(draftId: string, text: string, images: Attachment[], chips: BrowserPickChip[]) {
  const watchers = receivers.get(draftId);
  if (watchers?.size === 1) [...watchers][0]!.batch = { text, images, chips, revision: draftRevision(draftId) };
}

/** Only the composer mounted at handoff may send, once, on the render containing precisely the reviewed batch. */
export function useBrowserBatchSend(draftId: string, threadId: string, text: string, attachments: Attachment[], ready: boolean, send: () => void) {
  const receiver = useRef<Receiver>({ empty: false });
  useLayoutEffect(() => {
    const watchers = receivers.get(draftId) ?? new Set<Receiver>();
    const current = receiver.current;
    watchers.add(current);
    receivers.set(draftId, watchers);
    return () => {
      delete current.batch;
      watchers.delete(current);
      if (!watchers.size) receivers.delete(draftId);
    };
  }, [draftId, threadId]);
  useLayoutEffect(() => {
    receiver.current.empty = ready && !text && !attachments.length;
  });
  useEffect(() => {
    const batch = receiver.current.batch;
    if (!batch) return;
    delete receiver.current.batch;
    const picks = browserPicksFor(threadId);
    if (!ready || draftRevision(draftId) !== batch.revision || text !== batch.text ||
        attachments.length !== batch.images.length || attachments.some((a, i) => a !== batch.images[i]) ||
        picks.length !== batch.chips.length || picks.some((p, i) => p !== batch.chips[i]) ||
        pointedChipCount(threadId) || fileCommentsFor(threadId).some(c => c.status === "queued")) return;
    send();
  });
}
