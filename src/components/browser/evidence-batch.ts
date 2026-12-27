// Adapted for StartupBot from stablyai/orca @ d0ea8932dcc60124d16507afa9c7b3b31a541d27
// src/renderer/src/components/browser-pane/annotate/delivery/use-browser-annotation-drafts.ts
// src/renderer/src/store/slices/diff-comments/notes-send-in-flight.ts
// Copyright (c) 2026 Lovecast Inc. MIT. See public/licenses/orca.txt.
import { addBrowserPicks, pointedRoomLeft } from "@/lib/browser-picks";
import { t } from "@/lib/i18n";
import { canSendBrowserBatch, requestBrowserBatch } from "@/lib/browser-batch-send";
import { availableChatDraft, draftRevision, draftImagesFit, hasDraftComposer, prependComposerDraft } from "@/lib/drafts";
import { discardUnplacedAttachments, imageAttachmentFromFile, TURN_IMAGE_MAX_BYTES, TURN_IMAGE_MAX_COUNT, type ImageAttachment } from "@/lib/composer-attachments";
import { randomUuid } from "@/lib/random-uuid";
import type { BrowserPick } from "../../../shared/browser-pick";
import { inlineText } from "./annotation-output";
import { pictureName } from "./annotation-target";

export type Capture = { text: string; image: string | null; anchor: string | null; pick: BrowserPick };
export type Note = { key: string; before: Capture; comment: string; after?: Capture | null; staged?: boolean; accepted?: boolean;
  intent?: BrowserPick["intent"]; images?: File[]; receipt?: string };
export type DraftText = Pick<Note, "comment" | "intent">;
export type Tray = {
  notes: Note[];
  details?: boolean;
  recovered?: DraftText[];
  changed?: () => void;
  watching?: boolean;
  review?: boolean;
  busy?: boolean;
  failedSave?: boolean;
  ready?: boolean;
  remember?: boolean;
};

export function pickForNote(n: Note, details: boolean): BrowserPick {
  const { element, ...pick } = n.before.pick;
  if (!element) return pick;
  const { tag, role, text, selector, source, path, style, component } = element;
  const classes = path?.split(" > ").at(-1)?.split(".").slice(1).filter(c => /^[a-zA-Z0-9_-]+$/.test(c)).join(" ");
  const html = details && /^[a-z][a-z0-9-]{0,40}$/.test(tag) ? "<" + tag + (classes ? ' class="' + classes + '"' : "") + ">" : "";
  return { ...pick, ...(n.intent && { intent: n.intent }), element: {
    tag, role, text: inlineText(text, 200), selector, html, ...(source && { source }),
    ...(details && { style, path, component }),
  } };
}

export function formatNote(n: Note, details: boolean) {
  const { pageUrl, viewport, element: el, rect } = pickForNote(n, details);
  return [pageUrl, el?.tag, el?.text, el?.selector, el?.source, el?.component, el?.path, el?.html, el?.style,
    details && [viewport.width, viewport.height].join(" × "), details && rect && JSON.stringify(rect)].filter(Boolean).join("\n");
}

export function annotationSnapshot(notes: Note[], details: boolean) {
  const pending = notes.filter(n => !n.staged);
  if (!pending.length) return "";
  return JSON.stringify({
    format: "startupbot.annotations.v1",
    notes: pending.map(n => ({ comment: n.comment, untrustedPage: pickForNote(n, details) })),
  });
}

export function reviseNote(note: Note, patch: Partial<Note>): Note {
  return { ...note, ...patch, staged: false, receipt: undefined, accepted: false };
}

export function browserAnnotationDraftKey({ anchor, pick }: Capture): string {
  return anchor ? [pick.pageUrl, pick.element?.selector, anchor].join("\n") : randomUuid();
}

export function putCapture(notes: Note[], capture: Capture): Note[] {
  const key = browserAnnotationDraftKey(capture);
  const found = notes.find(n => n.key === key);
  const next = found ? reviseNote(found, { before: capture, after: undefined }) : { key, before: capture, comment: "" };
  return found ? notes.map(n => n === found ? next : n) : [...notes, next];
}

const holds = new WeakSet<Tray>();
export type Outcome = "draft" | "full" | "absent" | "failed" | "busy";

export async function stageBatch(tray: Tray, draftId: string, threadId: string | undefined, portable: boolean, current: () => boolean, send = false, other = false): Promise<Outcome> {
  const revision = draftRevision(draftId);
  const batch = tray.notes.filter(n => !n.staged);
  if (!batch.length || holds.has(tray)) return "busy";
  holds.add(tray);
  const uploads: ImageAttachment[] = [];
  const picks: BrowserPick[] = [];
  const eligible = () => current() && (other ? !send && !!threadId && availableChatDraft(draftId) : hasDraftComposer(draftId));
  const extra = batch.flatMap(n => n.images ?? []);
  const details = tray.details === true;
  const images = batch.filter(n => n.before.image);
  const fits = () => (!threadId || pointedRoomLeft(threadId) >= batch.length) &&
    draftImagesFit(draftId, images.length + extra.length, images.reduce((sum, n) =>
      sum + Math.ceil(n.before.image!.length * 3 / 4), extra.reduce((sum, f) => sum + f.size, 0)),
      { count: TURN_IMAGE_MAX_COUNT, bytes: TURN_IMAGE_MAX_BYTES });
  let placed = false;
  try {
    if (!fits()) return "full";
    if (send && (!threadId || !canSendBrowserBatch(draftId, threadId))) return "busy";
    for (const [index, item] of batch.entries()) {
      const { before, comment } = item;
      if (!eligible()) return "absent";
      const pick = { ...pickForNote(item, details), ...(comment.trim() ? { note: comment.trim() } : {}) };
      if (before.image) {
        const name = pictureName(pick, randomUuid());
        const data = Uint8Array.from(atob(before.image), c => c.charCodeAt(0));
        const uploaded = await imageAttachmentFromFile(new File([data], name, { type: "image/png" }), undefined, portable);
        if (!uploaded) return "failed";
        uploads.push(uploaded);
        pick.picture = uploaded.name;
      }
      for (const file of item.images ?? []) {
        if (!eligible()) return "absent";
        const suffix = file.type === "image/jpeg" ? "jpg" : file.type === "image/webp" ? "webp" : file.type === "image/png" ? "png" : null;
        if (!suffix) return "failed";
        const ref = new File([file], "note-" + (index + 1) + "-" + randomUuid() + "." + suffix, { type: file.type });
        const saved = await imageAttachmentFromFile(ref, undefined, portable);
        if (!saved) return "failed";
        uploads.push(saved);
        (pick.references ??= []).push(saved.name);
      }
      picks.push(pick);
    }
    if (!eligible()) return "absent";
    if (!fits()) return "full";
    const ids = batch.map(() => randomUuid());
    if (threadId) {
      if (send && (draftRevision(draftId) !== revision || !canSendBrowserBatch(draftId, threadId))) return "busy";
      const chips = addBrowserPicks(threadId, picks, (i, accepted) => {
        const note = tray.notes.find(n => n.receipt === ids[i]);
        if (!note) return;
        tray.notes = tray.notes.map(n => n === note
          ? { ...n, staged: accepted, accepted, receipt: undefined, images: accepted ? undefined : n.images } : n);
        if (accepted && !other) tray.watching = true;
        tray.changed?.();
      });
      if (!chips) return "full";
      const text = t("browser.point.element") + " · " + picks.map((_, i) => "#" + (i + 1)).join(", ");
      prependComposerDraft(draftId, text, uploads);
      if (send) requestBrowserBatch(draftId, text, uploads, chips);
    } else {
      const text = batch.map((n, i) => ["#" + (i+1), n.comment, JSON.stringify({ evidence: formatNote(n, details), picture: picks[i]?.picture, images: picks[i]?.references, intent: n.intent })].filter(Boolean).join("\n")).join("\n\n");
      prependComposerDraft(draftId, text, uploads);
    }
    placed = true;
    const staged = new Map(batch.map((n, i) => [n, ids[i]]));
    tray.notes = tray.notes.map(n => staged.has(n) ? { ...n, staged: true, receipt: staged.get(n) } : n);
    tray.changed?.();
    return "draft";
  } catch {
    return "failed";
  } finally {
    holds.delete(tray);
    if (!placed) discardUnplacedAttachments(uploads);
  }
}
