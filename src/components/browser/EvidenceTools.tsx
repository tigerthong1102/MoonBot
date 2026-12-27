import { Select } from "../Select";
import { useEffect, useState } from "react";
import { t } from "@/lib/i18n";
import { IMAGE_MAX_BYTES, TURN_IMAGE_MAX_BYTES, TURN_IMAGE_MAX_COUNT } from "@/lib/composer-attachments";
import { pastedImage } from "./annotation-output";
import { reviseNote, type Note, type Tray } from "./evidence-batch";

export type Destination = {
  draftId: string;
  threadId: string;
  name: string;
  portable: boolean;
  eligible(): boolean;
  open(): void;
};

export function notePaste(event: React.ClipboardEvent, tray: Tray, note: Note, change: (next: Note) => void, refuse: () => void) {
  const file = pastedImage(event);
  if (!file) return;
  event.preventDefault();
  event.stopPropagation();
  const files = tray.notes.flatMap(n => n.images ?? []);
  const crops = tray.notes.filter(n => n.before.image && !n.staged);
  const bytes = files.reduce((sum, f) => sum + f.size, file.size) + crops.reduce((sum, n) => sum + Math.ceil(n.before.image!.length * 3 / 4), 0);
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || !file.size || file.size > IMAGE_MAX_BYTES ||
      files.length + crops.length >= TURN_IMAGE_MAX_COUNT || bytes > TURN_IMAGE_MAX_BYTES) return refuse();
  change(reviseNote(note, { images: [...(note.images ?? []), file] }));
}

function ImagePreview({ image, remove }: { image: File; remove(): void }) {
  const [preview, set] = useState("");
  useEffect(() => {
    const url = URL.createObjectURL(image);
    set(url);
    return () => URL.revokeObjectURL(url);
  }, [image]);
  return <div className="inline-flex flex-col items-start">
    {preview && <img src={preview} alt={t("chat.unreadContext.images")} className="max-h-28 max-w-36 rounded-md" />}
    <button type="button" className="p-1 text-xs text-ink-secondary" onClick={remove}>{t("fileComments.remove")}</button>
  </div>;
}

export function NoteTools({ note, change }: { note: Note; change(next: Note): void }) {
  return <div className="flex flex-wrap items-center gap-1">
    {(["change", "question"] as const).map(intent =>
      <button type="button" key={intent} aria-pressed={note.intent === intent}
        className="rounded-md px-2 py-1 text-xs text-ink-secondary hover:bg-card aria-pressed:bg-card aria-pressed:text-accent-text"
        onClick={() => change(reviseNote(note, { intent: note.intent === intent ? undefined : intent }))}>
        {t(intent === "change" ? "settings.logins.change" : "studio.question")}
      </button>)}
    {note.images?.map((image, index) => <ImagePreview key={index} image={image}
      remove={() => change(reviseNote(note, { images: note.images?.filter((_, i) => i !== index) }))} />)}
  </div>;
}

export function AgentDraft({ message }: { message: string }) {
  const bridge = window.ogb?.localTerminal;
  const [panes, setPanes] = useState<Awaited<ReturnType<NonNullable<typeof bridge>["list"]>>>();
  const [id, select] = useState("");
  const [failed, fail] = useState(false);
  const [waiting, wait] = useState(false);
  const [last, sent] = useState("");
  const key = JSON.stringify([id,message]);
  if (!bridge?.annotation || !message) return null;
  const load = async () => {
    if (panes) { setPanes(undefined); select(""); return; }
    wait(true);
    try { setPanes(await bridge.list()); fail(false); } catch { fail(true); }
    finally { wait(false); }
  };
  const stage = async () => {
    if (!id || waiting || key === last || !bridge.annotation || message.length > 4096) return;
    wait(true);
    sent(key);
    try { await bridge.annotation(id, message); fail(false); }
    catch { fail(true); }
    finally { wait(false); }
  };
  return <div className="w-full text-xs">
    <button type="button" disabled={waiting} onClick={() => void load()} aria-expanded={!!panes} className="text-accent-text">{t("terminal.local.title")}</button>
    {panes && (panes.length ? <div className="my-1 grid gap-1">
      <Select className="w-full" value={id} aria-label={t("terminal.local.select")}
        disabled={waiting} onChange={e => select(e.target.value)}>
        <option value="">{t("terminal.local.select")}</option>
        {panes.map(item => <option key={item.id} value={item.id}>{item.name} · {item.id.split("/").at(-1)}</option>)}
      </Select>
      <pre dir="auto" className="max-h-28 overflow-auto whitespace-pre-wrap break-all rounded-md bg-inset p-2">{message}</pre>
      {message.length > 4096 && <p role="alert">{t("usageMeter.amount.characters", { used: message.length, max: 4096 })}</p>}
      <button type="button" className="ui-button" disabled={!id || waiting || last === key || message.length > 4096}
        onClick={() => void stage()}>{t("personalUpdates.addToDraft")}{last === key && !failed && !waiting ? " ✓" : ""}</button>
    </div> : <p>{t("terminal.local.empty")}</p>)}
    {failed && <p role="alert">{t("terminal.local.error")}</p>}
  </div>;
}
