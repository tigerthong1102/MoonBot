// What the person pointed at, marked or drew in the bot's browser, waiting in the composer beside the page's own picks.
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import type { Attachment } from "./composer-attachments";
import { draftAttachmentNames, useDraftFileOffers } from "./drafts";
import { POINT_LIMITS } from "../../shared/app-frame/point";
import type { BrowserPick } from "../../shared/browser-pick";
import type { PointedItem } from "../../shared/file-comment";
import { fileCommentsFor, pointedChipCount, takePointedChips } from "./pointed-chips";
import { randomUuid } from "./random-uuid";

export interface BrowserPickChip extends BrowserPick {
  id: string;
}

let picks: Readonly<Record<string, readonly BrowserPickChip[]>> = {};
const listeners = new Set<() => void>();
const EMPTY: readonly BrowserPickChip[] = [];

function set(next: Readonly<Record<string, readonly BrowserPickChip[]>>) {
  picks = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function browserPicksFor(threadId: string): readonly BrowserPickChip[] {
  return picks[threadId] ?? EMPTY;
}

export function useBrowserPicks(threadId: string): readonly BrowserPickChip[] {
  return useSyncExternalStore(subscribe, () => browserPicksFor(threadId), () => EMPTY);
}

/** The page's picks and the browser's share one per-message limit, so every chip and its picture go in one send. */
export const pointedRoomLeft = (threadId: string): number => POINT_LIMITS.perMessage - pointedChipCount(threadId) - browserPicksFor(threadId).length
  - fileCommentsFor(threadId).filter(comment => comment.status === "queued").length;

/** Past the per-message limit a new pick is refused (null), so earlier ones are never dropped. */
export function addBrowserPick(threadId: string, pick: BrowserPick): BrowserPickChip | null {
  return addBrowserPicks(threadId, [pick])?.[0] ?? null;
}

type Receipt = (accepted: boolean) => void;
const receipts = new WeakMap<BrowserPick, Receipt>();

export function acceptBrowserPicks(items?: readonly unknown[]) {
  for (const item of items ?? []) {
    if (!item || typeof item !== "object") continue;
    const receipt = receipts.get(item as BrowserPick);
    receipts.delete(item as BrowserPick);
    receipt?.(true);
  }
}

export function addBrowserPicks(threadId: string, batch: readonly BrowserPick[], receipt?: (index: number, accepted: boolean) => void): BrowserPickChip[] | null {
  if (!batch.length || pointedRoomLeft(threadId) < batch.length) return null;
  const chips = batch.map(pick => ({ ...pick, id: randomUuid() }));
  if (receipt) chips.forEach((chip, i) => receipts.set(chip, ok => receipt(i, ok)));
  set({ ...picks, [threadId]: [...browserPicksFor(threadId), ...chips] });
  return chips;
}

/** The person's note on one pick; an empty note removes it. */
export function setBrowserPickNote(threadId: string, id: string, note: string): void {
  const list = picks[threadId];
  if (!list?.some((pick) => pick.id === id)) return;
  const clipped = Array.from(note).slice(0, POINT_LIMITS.note).join("");
  set({ ...picks, [threadId]: list.map((pick) => {
    if (pick.id !== id) return pick;
    const { note: _old, ...rest } = pick;
    const next = clipped.trim() ? { ...rest, note: clipped } : rest;
    const receipt = receipts.get(pick);
    if (receipt) receipts.set(next, receipt);
    return next;
  }) });
}

/** Takes one pick out; the caller takes its picture out of the message too. */
export function removeBrowserPick(threadId: string, id: string): BrowserPickChip | null {
  const list = picks[threadId];
  const removed = list?.find((pick) => pick.id === id) ?? null;
  if (removed) receipts.get(removed)?.(false);
  if (removed) set({ ...picks, [threadId]: list!.filter((pick) => pick.id !== id) });
  return removed;
}

/** Whether a chip in this conversation still names the picture, so a picture whose chip was removed while it was
 * being added is dropped. */
export const pictureStillPicked = (threadId: string, name: string): boolean => browserPicksFor(threadId).some((pick) => pick.picture === name || pick.references?.includes(name));

/** A goal, or the first message of a new conversation, carries none of this one's browser picks, so each picked picture
 * waits beside its pick for the next message here. Returns what the message sends and what stays in the box. */
export function picturesForSend<A extends Attachment>(threadId: string, attachments: readonly A[], carriesPicks: boolean): { sent: A[]; left: A[] } {
  const left = carriesPicks ? [] : attachments.filter((each) => each.kind === "image" && pictureStillPicked(threadId, each.name));
  return { sent: attachments.filter((each) => !left.includes(each)), left };
}

/** The message box's side of a pick's picture: it takes the picture as if the person picked it, unless the pick's chip
 * was removed while the picture was on its way, and tells the pick which pictures it took. */
export function usePickPictureIntake(draftId: string, threadId: string,
  intake: (files: File[], keep: (attachment: Attachment) => boolean) => Promise<Attachment[]>): void {
  const latest = useRef(intake);
  useEffect(() => { latest.current = intake; });
  useDraftFileOffers(draftId, useCallback(async (files: File[]) => {
    const added = await latest.current(files, (attachment) => attachment.kind === "image" && pictureStillPicked(threadId, attachment.name));
    // An image uploads straight into the draft, so the intake hands back nothing for it: a picture is taken once it
    // waits in the draft under its own name (a failed upload has left it) and its pick still names it.
    const waiting = draftAttachmentNames(draftId);
    return files.flatMap(({ name }) => (added.some((attachment) => attachment.kind === "image" && attachment.name === name)
      || (waiting.has(name) && pictureStillPicked(threadId, name)) ? [name] : []));
  }, [draftId, threadId]));
}

/** The file names of a message's attachments, which a pick's picture is named by. */
export function attachedNames(attachments: ReadonlyArray<{ kind: string; name?: string }>): ReadonlySet<string> {
  return new Set(attachments.flatMap((attachment) => (attachment.name ? [attachment.name] : [])));
}

/** The picks a send carries, at most `room` of them, taken out of the composer; a picture the person took off the
 * message is no longer named. `restore` puts them back when the send fails. */
export function takeBrowserPicks(threadId: string, attached: ReadonlySet<string>, room: number): { picks: BrowserPick[]; restore(): void } | null {
  const list = browserPicksFor(threadId);
  const sent = list.slice(0, Math.max(0, room));
  if (!sent.length) return null;
  set({ ...picks, [threadId]: list.slice(sent.length) });
  return {
    picks: sent.map((chip) => {
      const { id: _id, picture, note, references, ...pick } = chip;
      const part = {
        ...pick,
        ...(references?.length ? { references: references.filter(name => attached.has(name)) } : {}),
        ...(picture && attached.has(picture) ? { picture } : {}),
        ...(note?.trim() ? { note: note.trim() } : {}),
      };
      const receipt = receipts.get(chip);
      if (receipt) receipts.set(part, receipt);
      return part;
    }),
    restore: () => set({ ...picks, [threadId]: [...sent, ...browserPicksFor(threadId)].slice(0, POINT_LIMITS.perMessage) }),
  };
}

/** Everything one send points at within the per-message limit, in the chips' order: the page's picks, the browser's,
 * then comments on files (`commentIds` names those). `restore` puts all of it back when the message box has no page or
 * browser pick since; `fits` says whether it has. */
export function takeAllPointed(threadId: string, attachments: ReadonlyArray<{ kind: string; name?: string }>): { pointed: Array<PointedItem | BrowserPick>; commentIds: string[]; fits(): boolean; restore(): void } | null {
  const points = takePointedChips(threadId);
  const browser = takeBrowserPicks(threadId, attachedNames(attachments), POINT_LIMITS.perMessage - (points?.pointed.length ?? 0) - (points?.comments.length ?? 0));
  if (!points && !browser) return null;
  const fits = () => pointedChipCount(threadId) === 0 && browserPicksFor(threadId).length === 0;
  return {
    pointed: [...(points?.pointed ?? []), ...(browser?.picks ?? []), ...(points?.comments ?? [])],
    commentIds: points?.commentIds ?? [],
    fits,
    restore: () => { if (!fits()) return; points?.restore(); browser?.restore(); },
  };
}
