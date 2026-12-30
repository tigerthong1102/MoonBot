import { useCallback, useSyncExternalStore } from "react";
import type { PhotoBatch } from "@/lib/browser-chat-intake";
import type { PasteAttachment } from "@/lib/composer-attachments";

// Paid prompts must never enter the ordinary provider's persisted draft or its send queue.
export type PaidFiles = { documents: PasteAttachment[]; photos?: PhotoBatch };
const emptyFiles: PaidFiles = { documents: [] };
type Saved = { text: string; model: string; files: PaidFiles; unconfirmed?: boolean; rejectedForSize?: boolean };
type Entry = Saved & { held?: Saved };
const drafts = new Map<string, Map<string, Entry>>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export const hasPaidDraft = (scope: string) => drafts.has(scope);
export const paidDraftFor = (scope: string, membership: string) => drafts.get(scope)?.get(membership);
const hasContent = (draft: Saved) => !!(draft.text || draft.files.documents.length || draft.files.photos?.images.length);

function savePaidDraft(scope: string, membership: string, value: Entry | undefined) {
  const byMembership = drafts.get(scope) ?? new Map<string, Entry>();
  if (value && (hasContent(value) || value.unconfirmed || value.held)) byMembership.set(membership, value);
  else byMembership.delete(membership);
  if (byMembership.size) drafts.set(scope, byMembership);
  else drafts.delete(scope);
  for (const listener of listeners) listener();
}

export function usePaidDraft(scope: string, membership: string | undefined, model: string) {
  const saved = useSyncExternalStore(subscribe, () => membership ? paidDraftFor(scope, membership) : undefined, () => undefined);
  const setText = useCallback((text: string) => {
    if (membership) savePaidDraft(scope, membership, {files:emptyFiles, ...paidDraftFor(scope,membership), model, text, rejectedForSize:false});
  }, [scope, membership, model]);
  const setFiles = useCallback((files: PaidFiles) => {
    if (membership) savePaidDraft(scope, membership, {text:"", ...paidDraftFor(scope,membership), model, files, rejectedForSize:false});
  }, [scope, membership, model]);
  const swap = () => {
    if (!membership || !saved?.held || saved !== paidDraftFor(scope, membership)) return;
    const {held, ...current} = saved;
    savePaidDraft(scope, membership, {...held, held:hasContent(current) ? current : undefined});
  };
  const discardInterrupted = () => {
    if (!membership || !saved?.unconfirmed || saved !== paidDraftFor(scope, membership)) return false;
    // Deleting the visible draft must never put a different message under the Send key.
    savePaidDraft(scope, membership, saved.held ? {text:"", model, files:emptyFiles, held:saved.held} : undefined);
    return true;
  };
  const discardHeld = () => {
    if (membership && saved?.held && saved === paidDraftFor(scope, membership))
      savePaidDraft(scope, membership, {...saved, held:undefined});
  };
  const takePrompt = (confirm:boolean) => {
    if (!membership || !saved || saved !== paidDraftFor(scope, membership) ||
        saved.held?.unconfirmed || confirm !== !!saved.unconfirmed || !hasContent(saved)) return;
    const {held, ...sent} = saved;
    savePaidDraft(scope, membership, held);
    return (reason?: "too_large") => {
      // A new draft can already be in the editor when an earlier reply is interrupted.
      // Keep the two sets of text and attachments separate until the author chooses.
      const current = paidDraftFor(scope, membership);
      // A rejection of an explicit retry says nothing about delivery of the earlier attempt.
      const rejectedForSize = reason === "too_large";
      const interrupted = {...sent, model, rejectedForSize, unconfirmed:!rejectedForSize || !!sent.unconfirmed};
      savePaidDraft(scope, membership, current ? {...current, held:interrupted} : interrupted);
    };
  };
  return { text:saved?.text ?? "", setText, files:saved?.files ?? emptyFiles, setFiles, takePrompt,
    rejectedForSize:!!saved?.rejectedForSize && saved.model === model,
    held:saved?.held, swap, discardHeld, discardInterrupted, needsConfirmation:!!saved?.unconfirmed,
    key: membership && JSON.stringify([scope, membership]), verified: !!membership };
}
