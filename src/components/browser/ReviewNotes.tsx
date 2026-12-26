import { useEffect, useRef, useState } from "react";
import { api } from "@/state/api";
import { t } from "@/lib/i18n";
import { randomUuid } from "@/lib/random-uuid";
import { REVIEW_PATH, validReview } from "../../../shared/workspace-review";
import type { Note } from "./evidence-batch";

export const boardChanged = "startupbot-workspace-review-changed";

export function selectedComments(notes: Note[]) {
  return notes.flatMap(note => {
    const comment = note.comment.trim();
    if (note.staged || !comment) return [];
    // Explicit comment text only. The browser page, evidence and attachments stay on the device.
    return [note.intent ? JSON.stringify({ intent: note.intent, comment }) : comment];
  });
}

export function ReviewNotes({ notes }: { notes: Note[] }) {
  const text = selectedComments(notes);
  const [state, setState] = useState<"ready" | "saving" | "failed" | "saved">("ready");
  const pending = useRef<AbortController | null>(null);
  const ids = useRef<string[]>([]);
  useEffect(() => () => { pending.current?.abort(); }, []);
  if (!text.length) return null;
  const fits = text.length <= 24 && text.every(s => s.length <= 2048);
  async function save() {
    if (!fits || pending.current || state === "saved") return;
    const controller = new AbortController();
    pending.current = controller;
    const init = { signal: controller.signal, timeoutMs: 15000 };
    setState("saving");
    try {
      const board = await api<unknown>(REVIEW_PATH, { ...init, cache: "no-store" });
      if (!validReview(board) || controller.signal.aborted) throw Error();
      const additions = text.map((value, i) => ({ id: ids.current[i] ??= randomUuid(), text: value, done: false }));
      const missing = additions.filter(a => !board.notes.some(n => n.id === a.id));
      if (missing.length) {
        const next = { ...board, notes: [...board.notes, ...missing] };
        if (!validReview(next)) throw Error();
        const response = await api<unknown>(REVIEW_PATH, { ...init, method: "POST", body: JSON.stringify(next) });
        if (!validReview(response) || !additions.every(a => response.notes.some(n => n.id === a.id))) throw Error();
      }
      window.dispatchEvent(new Event(boardChanged));
      if (!controller.signal.aborted) setState("saved");
    } catch {
      if (!controller.signal.aborted) setState("failed");
    } finally { pending.current = null; }
  }
  return <details className="max-w-full">
    <summary className="cursor-pointer">{t("room.kenNotes")} · {t("pair.deviceLabel")} ({text.length})</summary>
    <ol className="max-h-40 overflow-auto">{text.map((value, i) =>
      <li key={i} dir="auto" className="whitespace-pre-wrap break-words">{value}</li>)}</ol>
    <button type="button" className="ui-button" onClick={() => void save()} disabled={!fits || state === "saving" || state === "saved"}>
      {t(state === "saved" ? "common.saved" : "common.save")}
    </button>
    {(!fits || state === "failed") && <span role="alert">{t("botLimit.paused.saveFailed")}</span>}
  </details>;
}
