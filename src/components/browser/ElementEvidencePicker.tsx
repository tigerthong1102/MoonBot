import { ActionIcon } from "@/components/ActionIcon";
import { annotationKey, keyHint, useAnnotationKeys } from "@/lib/annotation-shortcuts";
import { Select } from "../Select";
import { ReviewNotes, selectedComments } from "./ReviewNotes";
import { useCopyFeedback } from "@/lib/copy-text";
import { canSendBrowserBatch } from "@/lib/browser-batch-send";
import { randomUuid } from "@/lib/random-uuid";
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useReducer, useState, type Ref } from "react";
import { t } from "@/lib/i18n";
import { POINT_LIMITS } from "../../../shared/app-frame/point";
import { AgentDraft, notePaste, NoteTools, type Destination } from "./EvidenceTools";
import { annotationSnapshot, formatNote, reviseNote, putCapture, stageBatch, type Capture, type Note, type Outcome, type Tray } from "./evidence-batch";

export type Highlight = { left: number; top: number; width: number; height: number };

export interface PickerHandle {
  receive(message: Readonly<Record<string, unknown>>): void;
}

export function ElementEvidencePicker({ ref, draftId, portable, pick, close, threadId, recipient, tray, destinations, newBot, switchTool, hover }: {
  ref: Ref<PickerHandle>;
  draftId: string;
  portable: boolean;
  threadId?: string;
  recipient: string;
  tray: Tray;
  destinations?: Destination[];
  newBot?: () => void;
  switchTool?: (tool: "element" | "pen") => void;
  hover?: (x: number, y: number) => Promise<Highlight | undefined>;
  pick: (x: number, y: number, id: string, anchor?: string) => boolean;
  close: () => void;
}) {
  const [, refresh] = useReducer(n => n + 1, 0);
  const shortcuts = useAnnotationKeys();
  const notes = tray.notes;
  const notify = () => { tray.changed?.(); refresh(); };
  const [to, setTo] = useState("");
  const destination = destinations?.find(d => d.draftId === to);
  const [highlight, setHighlight] = useState<Highlight>();
  const hoverId = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const details = !!tray.details;
  const recovered = tray.recovered ?? [];
  const queued = notes.filter(n => !n.staged);
  const exported = useCopyFeedback(newBot ? annotationSnapshot(notes, details) : "");
  const terminal = newBot && queued.length && !queued.some(n => n.images?.length) ? "StartupBot " + JSON.stringify(queued.map(n => ({
    intent:n.intent, note:n.comment, untrustedPage:formatNote(n,details),
  }))).replace(/[\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu, " ") : "";
  const [showSent, setShowSent] = useState(false);
  const [editing, setEditing] = useState<Note>();
  const sentCount = notes.filter(n => n.accepted).length;
  const recoveryCount = useRef(recovered.length);
  const [restoring, restore] = useState<number>();
  const checking = useRef<string[]>([]);
  const review = useRef(false);
  const clipboard = useCopyFeedback(notes.filter(n => !n.accepted || showSent).map((n, i) => [
    "#" + (i + 1), n.intent && t(n.intent === "change" ? "settings.logins.change" : "studio.question"),
    n.comment, t("activity.before"), formatNote(n, details),
    ...(n.after ? [t("activity.after"), formatNote({ ...n, before: n.after }, details)] : n.after === null ? [t("model.variant.unverified")] : []),
  ].filter(Boolean).join("\n")).join("\n\n"));
  const update = (next: Note[]) => {
    tray.notes = next;
    if (!next.some(n => n.accepted && n.before.anchor)) tray.review = tray.busy = tray.watching = false;
    notify();
  };
  const [phase, setPhase] = useState<"pick" | "waiting" | "review" | "adding">(notes.length || recovered.length ? "review" : "pick");
  const [error, setError] = useState<Outcome>();
  const pending = useRef<{ id: string; target?: Note } | null>(null);
  const adding = useRef(false);
  const mounted = useRef(false);
  const surface = useRef<HTMLButtonElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const [cursor, setCursor] = useState({ x: 50, y: 50 });
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; hoverId.current++; clearTimeout(timer.current); };
  }, []);
  useEffect(() => {
    const recoveredNow = recovered.length > recoveryCount.current;
    recoveryCount.current = recovered.length;
    if (phase === "pick" && recoveredNow && restoring === undefined) { setPhase("review"); return; }
    if (phase === "pick") surface.current?.focus();
    else { clearTimeout(timer.current); hoverId.current++; setHighlight(undefined); }
    if (phase === "review") addButton.current?.focus();
  }, [phase, recovered.length, restoring]);
  function finish(evidence?: Capture) {
    const target = pending.current?.target;
    pending.current = null;
    if (target) {
      update(tray.notes.map(n => n === target ? { ...n, after: evidence?.anchor === n.before.anchor ? evidence : null } : n));
    } else if (evidence) {
      const draft = restoring === undefined ? undefined : recovered[restoring];
      const next = putCapture(tray.notes, evidence);
      if (draft && next.length === tray.notes.length) setError("busy");
      else {
        if (draft) {
          tray.recovered = recovered.filter((_, i) => i !== restoring);
          Object.assign(next[next.length - 1]!, draft);
        }
        const retained = next.filter(n => n.accepted).slice(-POINT_LIMITS.perMessage);
        update(next.filter(n => !n.accepted || retained.includes(n)));
      }
      restore(undefined);
    } else setError("failed");
    setPhase(tray.notes.length || tray.recovered?.length ? "review" : "pick");
  }
  useEffect(() => {
    if (phase !== "waiting") return;
    const timer = setTimeout(() => finish(), 12_000);
    return () => clearTimeout(timer);
  }, [phase]);
  useImperativeHandle(ref, () => ({
    receive(message) {
      if (!pending.current || message.requestId !== pending.current.id) return;
      const c = message.evidence as Capture | null;
      finish(c && typeof c.text === "string" && c.pick?.element && typeof c.pick.pageUrl === "string"
        && (c.image === null || typeof c.image === "string") ? c : undefined);
    },
  }));
  function request(x: number, y: number, target?: Note) {
    if (pending.current || adding.current) return;
    setError(undefined);
    const id = randomUuid();
    pending.current = { id, target };
    if (pick(x, y, id, target?.before.anchor ?? undefined)) setPhase("waiting");
    else finish();
  }
  function checkBatch(acceptedOnly: boolean) {
    setShowSent(true);
    checking.current = notes.filter(n => n.before.anchor && (!acceptedOnly || n.accepted)).map(n => n.key);
    refresh();
  }
  useEffect(() => {
    if (phase !== "review" || pending.current) return;
    if (tray.review && !review.current) {
      review.current = true;
      tray.review = false;
      checkBatch(true);
      return;
    }
    while (checking.current.length) {
      const id = checking.current.shift();
      const n = notes.find(item => item.key === id);
      if (n?.before.anchor) { request(0, 0, n); return; }
    }
  });
  async function add(send = false) {
    if (adding.current) return;
    setEditing(undefined);
    adding.current = true;
    setPhase("adding");
    setError(undefined);
    const result = to && !destination ? "absent" : await stageBatch(tray, destination?.draftId ?? draftId,
      destination?.threadId ?? threadId, destination?.portable ?? portable,
      () => mounted.current && (!destination || destination.eligible()), send, !!destination);
    adding.current = false;
    if (!mounted.current) return;
    if (result === "draft" && tray.notes.every(n => n.staged) && !tray.recovered?.length) { close(); destination?.open(); return; }
    refresh();
    setError(result === "draft" ? undefined : result);
    setPhase("review");
  }
  return <div className="absolute inset-0 z-20 flex flex-col items-start" onKeyDown={event => {
    const key = annotationKey(event);
    if (event.target === surface.current && switchTool && (key === shortcuts.element || key === shortcuts.pen)) {
      event.preventDefault();
      event.stopPropagation();
      switchTool(key === shortcuts.element ? "element" : "pen");
    }
    if (event.key === "Escape" && !adding.current) { event.preventDefault(); close(); }
  }}>
    {phase === "pick" && <button ref={surface} type="button" aria-label={t("browser.evidence.pick")}
      aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Enter Space" className="group absolute inset-0 cursor-crosshair touch-none"
      onPointerLeave={() => { clearTimeout(timer.current); hoverId.current++; setHighlight(undefined); }}
      onPointerMove={event => {
        if (!hover || event.pointerType === "touch") return;
        const id = ++hoverId.current;
        const { clientX, clientY } = event;
        clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          void hover(clientX, clientY).then(box => {
            if (id !== hoverId.current || !surface.current) return;
            // The canvas reports viewport coordinates. The outline lives inside this button.
            const origin = surface.current.getBoundingClientRect();
            setHighlight(box && { ...box, left: box.left - origin.left, top: box.top - origin.top });
          }, () => {});
        }, 100);
      }}
      onKeyDown={event => {
        const delta = event.shiftKey ? 1 : 5;
        const moves: Record<string, [number, number]> = { ArrowLeft: [-delta, 0], ArrowRight: [delta, 0], ArrowUp: [0, -delta], ArrowDown: [0, delta] };
        const move = moves[event.key];
        if (!move) return;
        event.preventDefault();
        setCursor(point => ({ x: Math.max(0, Math.min(99.9, point.x + move[0])), y: Math.max(0, Math.min(99.9, point.y + move[1])) }));
      }} onClick={event => {
      const box = event.currentTarget.getBoundingClientRect();
      const x = event.detail === 0 ? box.left + box.width * cursor.x / 100 : event.clientX;
      const y = event.detail === 0 ? box.top + box.height * cursor.y / 100 : event.clientY;
      request(x, y);
    }}>
      {highlight && <span aria-hidden="true" className="pointer-events-none absolute rounded-sm border-2 border-accent bg-accent/10" style={highlight} />}
      <span aria-hidden="true" className="pointer-events-none absolute hidden -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-ink bg-card px-1 text-ink group-focus-visible:block"
        style={{ left: cursor.x + "%", top: cursor.y + "%" }}>+</span>
      <kbd aria-hidden="true" className="absolute bottom-2 left-2 hidden rounded bg-card px-2 text-ink group-focus-visible:block">← ↑ ↓ → · Enter</kbd>
    </button>}
    <div className="relative m-2 max-h-[calc(100%_-_1rem)] w-[min(26rem,95%)] overflow-auto rounded-xl border border-hairline bg-card p-3 text-sm text-ink shadow-lg">
      <p role="status" className="break-words font-medium">{recipient} · {t(phase === "waiting" || phase === "adding" ? "studio.working" : phase === "pick" ? "browser.evidence.pick" : "browser.evidence.add")}</p>
      {phase === "pick" && switchTool && <div className="mt-1 flex gap-3 text-xs text-ink-secondary">
        <button type="button" aria-keyshortcuts={shortcuts.element} onClick={() => switchTool("element")}>{keyHint(t("browser.point.element"), shortcuts.element)}</button>
        <button type="button" aria-keyshortcuts={shortcuts.pen} onClick={() => switchTool("pen")}>{keyHint(t("browser.annotate.pen"), shortcuts.pen)}</button>
      </div>}
      {phase === "review" && <div className="my-2 flex flex-wrap gap-3 text-xs">
        <label><input type="checkbox" checked={details} onChange={e => { tray.details = e.currentTarget.checked; notify(); }} /> {t("engineSetup.details")}</label>
        {tray.ready && <label><input type="checkbox" checked={!!tray.remember} onChange={e => { tray.remember = e.currentTarget.checked; notify(); }} /> {t("studio.save")} · {t("settings.account.onThisDevice")}</label>}
      </div>}
      {tray.failedSave && <p role="alert">{t("botLimit.paused.saveFailed")}</p>}
      {phase === "review" && recovered.map((item, i) => <div key={i} className="my-2 rounded-md bg-inset p-2">
        <p dir="auto" className="break-words">{item.comment}</p>
        <button type="button" className="me-2 text-accent-text" onClick={() => { setEditing(undefined); restore(i); setPhase("pick"); }}>{t("browser.evidence.pick")}</button>
        <button type="button" onClick={() => { tray.recovered = recovered.filter((_, j) => j !== i); notify(); }}>{t("fileComments.remove")}</button>
      </div>)}
      {error && <p role="alert">{t(error === "busy" ? "common.tryAgain" : error === "full" ? "browser.annotate.noRoom" : error === "absent" ? "browser.annotate.noComposer" : "browser.evidence.failed")}</p>}
      {phase === "review" && sentCount > 0 && <button className="my-1 text-xs text-accent-text" type="button" aria-expanded={showSent}
        onClick={() => setShowSent(!showSent)}>{t("widget.sent")} ({sentCount}) · {t(showSent ? "attach.showLess" : "engineSetup.details")}</button>}
      {phase !== "pick" && notes.map((n, index) => n.accepted && !showSent ? null : <article key={n.key} className="my-2 rounded-lg bg-inset p-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong dir="auto">#{index + 1} {n.staged && t(n.accepted ? "widget.sent" : "template.status.draft")}</strong>
          <button type="button" disabled={phase !== "review"} onClick={() => {
            if (editing?.key === n.key) setEditing(undefined);
            update(notes.filter(each => each !== n));
            if (notes.length === 1 && !recovered.length) setPhase("pick");
          }}>{t("fileComments.remove")}</button>
          {!n.staged && phase === "review" && <div className="flex gap-2 text-xs">
            {editing?.key === n.key ? <>
              <button type="button" onClick={() => setEditing(undefined)}>{t("common.save")}</button>
              <button type="button" data-note-cancel onClick={() => {
                update(notes.map(each => each === n ? reviseNote(n, { comment: editing.comment, intent: editing.intent, images: editing.images }) : each));
                setEditing(undefined);
              }}>{t("common.cancel")}</button>
            </> : <button type="button" data-note-edit disabled={!!editing} onClick={event => {
              setEditing(n);
              event.currentTarget.closest("article")?.querySelector("textarea")?.focus();
            }} title={t("email.edit")}><ActionIcon label={t("email.edit")} name="Pencil" /></button>}
          </div>}
        </div>
        <Evidence capture={n.before} context={details ? formatNote(n, true) : undefined} label={t("activity.before")} />
        {phase === "review" && !n.staged && <NoteTools note={n} change={next => update(tray.notes.map(each => each === n ? next : each))} />}
        <textarea onPaste={event => notePaste(event, tray, n, next => update(tray.notes.map(each => each === n ? next : each)), () => setError("full"))}
          aria-label={t("fileComments.comment") + " " + (index + 1)} placeholder={t("fileComments.comment")}
          dir="auto" rows={2} maxLength={POINT_LIMITS.note} disabled={phase === "waiting" || n.staged} value={n.comment}
          className="w-full rounded-md bg-card p-2 text-[13px] text-ink" onChange={event =>
            update(tray.notes.map(each => each === n ? reviseNote(each, { comment: event.target.value }) : each))} />
        {n.before.anchor && <button type="button" className="text-accent-text" disabled={phase !== "review"}
          onClick={() => request(0, 0, n)}>{t("vm.main.recheck")}</button>}
        {n.after && <>
          <span role="status" className="ms-2 text-xs text-ink-secondary">
            {n.after.text === n.before.text && n.after.image === n.before.image ? t("memory.noChanges") : t("changes.open")}
          </span>
          <Evidence capture={n.after} context={details ? formatNote({ ...n, before: n.after }, true) : undefined} label={t("activity.after")} />
        </>}
        {(!n.before.anchor || n.after === null) && <span role="status" className="ms-2 text-warning">{t("model.variant.unverified")}</span>}
      </article>)}
      <div className="flex flex-wrap items-center gap-2 bg-card py-1 text-xs">
        {phase === "review" && <>
          {newBot && <ReviewNotes key={JSON.stringify(selectedComments(notes))} notes={notes} />}
          {terminal && <AgentDraft message={terminal} />}
          {destinations && destinations.length > 0 && <Select aria-label={t("usage.history.byBot")} className="max-w-full" size="sm" value={to} onChange={e => setTo(e.target.value)}>
            <option value="">{recipient}</option>
            {destinations.map(d => <option key={d.draftId} value={d.draftId}>{d.name}</option>)}
          </Select>}
          {newBot && <button type="button" onClick={newBot}>{t("sidebar.newBot")}</button>}
          {notes.filter(n => n.before.anchor).length > 1 && <button type="button" onClick={() => checkBatch(false)}>{t("vm.main.recheck")} ({notes.filter(n => n.before.anchor).length})</button>}
          <button ref={addButton} type="button" className="ui-button ui-button-primary" disabled={notes.every(n => n.staged)} onClick={() => void add()}>{t("browser.evidence.add")} ({notes.filter(n => !n.staged).length})</button>
          {!to && threadId && notes.some(n => !n.staged) && canSendBrowserBatch(draftId, threadId) &&
            <button type="button" className="ui-button" onClick={() => void add(true)}>{t("chat.send")} · {recipient}</button>}
          {newBot && queued.length > 0 && <button type="button" title="startupbot browser tab annotations"
            onClick={exported.copy}>{t(exported.state === "copied" ? "code.copied" : exported.state === "failed" ? "common.copyFailed" : "common.copy")} JSON · CLI</button>}
          <button type="button" disabled={!notes.some(n => !n.accepted || showSent)} onClick={clipboard.copy}>{t(clipboard.state === "copied" ? "code.copied" : clipboard.state === "failed" ? "common.copyFailed" : "common.copy")}</button>
          <button type="button" disabled={notes.length - sentCount + recovered.length >= POINT_LIMITS.perMessage} onClick={() => { setEditing(undefined); restore(undefined); setError(undefined); setPhase("pick"); }}>+ {t("browser.evidence.pick")}</button>
        </>}
        <button type="button" className="rounded-md px-2 py-1 hover:bg-inset" onClick={close} title={t("common.close")}><ActionIcon label={t("common.close")} name="X" /></button>
      </div>
    </div>
  </div>;
}

function Evidence({ capture, context, label }: { capture: Capture; context?: string; label: string }) {
  return <details open className="my-1">
    <summary className="cursor-pointer break-words text-[12px]">{label} · {capture.pick.element?.text || capture.pick.element?.tag}</summary>
    <pre dir="auto" className="my-1 whitespace-pre-wrap break-all text-xs">{context ?? capture.text}</pre>
    {capture.image && <img className="mb-2 max-w-full" src={"data:image/png;base64," + capture.image} alt={label} />}
  </details>;
}
