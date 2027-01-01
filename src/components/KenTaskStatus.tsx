import { ActionIcon } from "@/components/ActionIcon";
import { KenFigures } from "./KenFigures";
import { KenCycle } from "./KenCycle";
import { Activity, ArrowRight, CircleAlert, ClipboardList, MessageSquareText } from "lucide-react";
import { roomQuestion } from "@/lib/replies";
import { useStoreDispatch } from "@/state/store-select";
import { useModalDialog } from "@/hooks/use-modal-dialog";
import { Layer } from "./Layer";
import { useEffect, useId, useRef, useState } from "react";
import { t } from "@/lib/i18n";
import type { Group, GroupTask, Message } from "@/state/store";
import { api } from "@/state/api";

const fields = [
  ["progress", "widget.progress"],
  ["blocker", "kenGoal.company.blocker"],
  ["next", "kenGoal.next"],
] as const;

export function taskPhase(task: GroupTask) {
  if (task.archivedAt !== undefined) return "kenGoal.archived";
  if (task.closedAt !== undefined) return "task.closed";
  if (task.activity === "waiting-on-you") return "chat.handoff.waitingOnYou";
  if (task.working || task.busyBotId) return "chat.activity.working";
  if (task.kenBrief?.blocker) return "kenGoal.blocked";
  if (task.kenPulse === "issue") return "notifications.status.problem";
  if (task.kenPulse === "reply") return "question.status.answered";
  return "sidebar.newChat.open";
}

function KenReport({ messages, task, close }: { messages: readonly Message[]; task: GroupTask; close(): void }) {
  const dispatch = useStoreDispatch();
  const report = messages.findLast(m => m.kenDecision && m.role === "bot" && m.kind === "text" && m.text);
  if (!report?.text || report.at <= (task.kenBrief?.at ?? 0)) return null;
  const lines = report.text.split(/\r?\n/).slice(report.kenDecision === "solo" ? 0 : 1).map(line => line.trim()).filter(Boolean).slice(0, 3);
  const jump = () => {
    close();
    dispatch({ type: "focusMessage", threadId: task.threadId, messageId: report.id });
  };
  return <section className="mt-4 rounded-xl border border-hairline p-4 text-[length:var(--chat-text-font-size,15px)]">
    <div className="flex flex-wrap items-center justify-between gap-1">
      <h3 className="font-semibold">Ken</h3>
      <time className="text-xs text-ink-secondary">{new Date(report.at).toLocaleString()}</time>
    </div>
    {lines.map((line, index) => {
      const [, heading, body] = /^\*\*([^*]{1,55})\*\*\s*(.+)$/u.exec(line) ?? [];
      return <p key={index} dir="auto" className="mt-2 break-words leading-relaxed">
        {heading && <strong><KenFigures text={heading}/> </strong>}<KenFigures text={(body ?? line).replaceAll("**", "")}/>
      </p>;
    })}
    <button type="button" onClick={jump} className="mt-2 ui-button min-h-9 min-w-9 touch:min-h-11 touch:min-w-11 gap-1">
      <MessageSquareText size={15} aria-hidden/>{t("room.kenSource")}
    </button>
  </section>;
}

export function statusAvailable(group: Group, task: GroupTask) {
  return !group.dm && (task.archivedAt === undefined ||
    (group.kenReviewsAvailable === true && !!window.ogb?.platform && !window.ogb.remoteClient?.active));
}

export function useConversationStatus(group: Group, enabled: boolean, onSource?: () => void) {
  const task = enabled ? group.tasks?.find(t => t.threadId === group.threadId && statusAvailable(group, t)) : undefined;
  const id = task && group.id + "/" + task.threadId;
  const [viewing, setViewing] = useState<string>();
  useEffect(() => setViewing(undefined), [id]);
  return {
    openStatus: id ? () => setViewing(id) : undefined,
    statusDialog: task && viewing === id && <KenTaskStatus key={id} group={group} task={task} messages={group.messages}
      close={() => setViewing(undefined)} onSource={onSource} />,
  };
}

export function KenTaskStatus({ group, task, messages, close, onSource }: { group: Group; task: GroupTask; messages: readonly Message[]; close(): void; onSource?(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(() => task.kenBrief ?? { progress: "", blocker: "", next: "", at: 0 });
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const changed = draft.at !== (task.kenBrief?.at ?? 0);
  const dirty = fields.some(([key]) => draft[key] !== (task.kenBrief?.[key] ?? ""));
  const archived = task.archivedAt !== undefined;
  const [edit, setEditing] = useState(false);
  const editing = edit && !archived;
  const scopeId = useId();
  const scopeNote = useRef<HTMLParagraphElement>(null);
  const firstField = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!editing) return;
    firstField.current?.focus({ preventScroll: true });
    scopeNote.current?.scrollIntoView?.({ block: "start" });
  }, [editing]);
  useModalDialog(ref, () => { if (!pending) close(); });
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const save = async () => {
    if (pending || changed || !dirty) return;
    setPending(true);
    try {
      const result = await api<{ task: GroupTask }>(`/api/groups/${group.id}/tasks/${task.threadId}`, {
        method: "PATCH", body: JSON.stringify({ kenBrief: { at: draft.at,
          ...Object.fromEntries(fields.map(([key]) => [key, draft[key].replace(/[\r\n]+/g, " ").trim()])),
        } }),
      });
      if (!result.task.kenBrief || result.task.threadId !== task.threadId) throw new Error("Update missing");
      close();
    } catch {
      setFailed(true);
    } finally { setPending(false); }
  };
  const phase = taskPhase(task);
  const warning = phase === "kenGoal.blocked" || phase === "notifications.status.problem" || task.activity === "waiting-on-you";
  const show = editing ? draft : task.kenBrief;
  return <Layer modal><dialog ref={ref} aria-modal="true" aria-labelledby="ken-status-title"
    className="ui-modal m-auto max-h-[88dvh] w-[min(524px,94vw)] flex-col overflow-auto text-ink open:flex"
    onCancel={e => { e.preventDefault(); if (!pending) close(); }}>
    <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-hairline px-5 py-4">
      <h2 id="ken-status-title" className="min-w-0 break-words text-[length:max(20px,var(--chat-text-font-size,15px))] font-semibold">{t("room.kenStatus")}</h2>
      <strong role="status" title={t(phase)} className="ui-chip bg-control">
        {warning ? <CircleAlert size={15} className="text-warning" aria-hidden/> :
          <Activity size={15} aria-hidden/>}
        <span>{t(phase)}</span>
      </strong>
    </header>
    <div className="relative min-h-0 overflow-auto overscroll-contain break-words px-5 py-4 text-[length:var(--chat-text-font-size,15px)]">
      <div dir="auto" className="font-medium text-ink-secondary">{group.name}{group.description && " · " + group.description}</div>
      <div className="mt-1 font-semibold" dir="auto">{roomQuestion(task.title)}</div>
      {!editing && <KenReport messages={messages} task={task} close={() => { close(); onSource?.(); }}/>}
      {!editing && group.kenReviewsAvailable === true && <KenCycle closed={archived || task.closedAt !== undefined} key={group.id + "/" + task.threadId} group={group} threadId={task.threadId}/>}
      <div className="mt-4 flex flex-wrap items-baseline justify-between gap-1 border-b border-hairline pb-2">
        <h3 className="font-semibold">{t("room.kenNotes")}</h3>
        {task.kenBrief && <time className="text-xs text-ink-secondary">{t("chat.preview.updated")} · {new Date(task.kenBrief.at).toLocaleString()}</time>}
      </div>
      {editing && <p ref={scopeNote} id={scopeId} dir="auto" className="mt-3 scroll-mt-2 text-xs leading-relaxed text-ink-secondary">{t("room.kenStatusScope")}</p>}
      {fields.map(([key, label]) => {
        const Icon = key === "progress" ? ClipboardList : key === "blocker" ? CircleAlert : ArrowRight;
        const highlight = key === "blocker" && show?.blocker;
        const caption = <span className="flex items-center gap-2 text-[length:var(--chat-text-font-size,15px)] font-semibold">
          <Icon size={16} className={highlight ? "text-warning" : Icon === ArrowRight ? "text-ink-secondary rtl:-scale-x-100" : "text-ink-secondary"} aria-hidden/>{t(label)}
        </span>;
        return editing ? <label key={key} className="mt-4 block">
          {caption}
          <textarea ref={key === "progress" ? firstField : undefined} aria-describedby={scopeId} rows={3} maxLength={160} dir="auto" disabled={pending || changed}
            className="mt-1.5 block w-full resize-y rounded-lg border border-ink-tertiary bg-control px-3 py-2 text-[length:var(--chat-text-font-size,15px)] touch:text-[length:max(16px,var(--chat-text-font-size,15px))] leading-relaxed"
            value={draft[key]} onChange={event => { setFailed(false); setDraft({ ...draft, [key]: event.target.value }); }} />
        </label> : <section key={key} className="mt-4">{caption}
          <p className="mt-1 ps-6 leading-relaxed" dir="auto">{show?.[key] || "—"}</p>
        </section>;
      })}
      {editing && (changed || failed) && <p role="alert" className="mt-2 text-[length:var(--chat-text-font-size,15px)]">{t("room.kenStatusRefresh")}</p>}
    </div>
    <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-hairline px-4 py-1.5 text-[length:var(--chat-text-font-size,15px)]">
      <button type="button" className="ui-button min-h-9 min-w-9 touch:min-h-11 touch:min-w-11" disabled={pending} onClick={close} title={t("common.close")}><ActionIcon label={t("common.close")} name="X" /></button>
      {archived ? null : editing ? <button type="button" className="ui-button min-h-9 min-w-9 touch:min-h-11 touch:min-w-11 ui-button-primary"
        disabled={pending || changed || !dirty} onClick={() => void save()} title={t("common.save")}><ActionIcon label={t("common.save")} name="Check" /></button> :
        <button type="button" className="ui-button min-h-9 min-w-9 touch:min-h-11 touch:min-w-11" onClick={() => {
          setDraft(task.kenBrief ?? { progress: "", blocker: "", next: "", at: 0 });
          setEditing(true);
        }} title={t("kenGoal.company.edit")}><ActionIcon label={t("kenGoal.company.edit")} name="Pencil" /></button>}
    </footer>
  </dialog></Layer>;
}
