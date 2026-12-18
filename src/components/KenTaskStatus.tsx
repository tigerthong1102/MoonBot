import { Activity, ArrowRight, CircleAlert, ClipboardList, MessageSquareText } from "lucide-react";
import { roomQuestion } from "@/lib/replies";
import { useStoreDispatch } from "@/state/store-select";
import { createPortal } from "react-dom";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { t } from "@/lib/i18n";
import type { Group, GroupTask, Message } from "@/state/store";
import { api } from "@/state/api";

const fields = [
  ["progress", "widget.progress"],
  ["blocker", "kenGoal.company.blocker"],
  ["next", "kenGoal.next"],
] as const;

export function taskPhase(task: GroupTask) {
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
  return <section className="mt-4 rounded-xl border border-hairline p-4 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-1">
      <h3 className="font-semibold">Ken</h3>
      <time className="text-xs text-ink-secondary">{new Date(report.at).toLocaleString()}</time>
    </div>
    {lines.map((line, index) => {
      const [, heading, body] = /^\*\*([^*]{1,55})\*\*\s*(.+)$/u.exec(line) ?? [];
      return <p key={index} dir="auto" className="mt-2 break-words leading-relaxed">
        {heading && <strong>{heading} </strong>}{(body ?? line).replaceAll("**", "")}
      </p>;
    })}
    <button type="button" onClick={jump} className="mt-2 inline-flex items-center gap-1 py-1 text-sm font-medium underline underline-offset-4">
      <MessageSquareText size={15} aria-hidden/>{t("room.kenSource")}
    </button>
  </section>;
}

export function RoomStatusButton({ group, style }: { group: Group; style?: CSSProperties }) {
  const [viewing, setViewing] = useState<string>();
  const task = group.tasks?.find(t => t.threadId === group.threadId && t.archivedAt === undefined);
  if (group.dm || !task) return null;
  const id = group.id + "/" + task.threadId;
  return <>
    <button type="button" data-thread-status="" style={style} aria-haspopup="dialog" className="ui-icon-button"
      title={t("room.kenStatus")} aria-label={t("room.kenStatus")} onClick={() => setViewing(id)}>
      <Activity size={16} aria-hidden="true"/>
    </button>
    {viewing === id && <KenTaskStatus key={id} group={group} task={task} messages={group.messages} close={() => setViewing(undefined)}/>}
  </>;
}

export function KenTaskStatus({ group, task, messages, close }: { group: Group; task: GroupTask; messages: readonly Message[]; close(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(() => task.kenBrief ?? { progress: "", blocker: "", next: "", at: 0 });
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const changed = draft.at !== (task.kenBrief?.at ?? 0);
  const dirty = fields.some(([key]) => draft[key] !== (task.kenBrief?.[key] ?? ""));
  const [editing, setEditing] = useState(false);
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
  return createPortal(<dialog ref={ref} aria-labelledby="ken-status-title"
    className="m-auto max-h-[86vh] w-[min(524px,94vw)] overflow-auto rounded-2xl border border-hairline bg-card text-ink shadow-xl backdrop:bg-black/35"
    onCancel={e => { e.preventDefault(); if (!pending) close(); }}>
    <header className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline px-5 py-4">
      <h2 id="ken-status-title" className="text-base font-semibold">{t("room.kenStatus")}</h2>
      <strong role="status" className="inline-flex items-center gap-1.5 rounded-full bg-control px-2.5 py-1 text-xs">
        {warning ? <CircleAlert size={15} className="text-amber-600 dark:text-amber-400" aria-hidden/> :
          <Activity size={15} aria-hidden/>}{t(phase)}
      </strong>
    </header>
    <div className="break-words px-5 py-4 text-sm">
      <div className="text-xs font-medium text-ink-secondary">{group.name}{group.description && " · " + group.description}</div>
      <div className="mt-1 text-base font-semibold" dir="auto">{roomQuestion(task.title)}</div>
      {!editing && <KenReport messages={messages} task={task} close={close}/>}
      <div className="mt-4 flex flex-wrap items-baseline justify-between gap-1 border-b border-hairline pb-2">
        <h3 className="font-semibold">{t("room.kenNotes")}</h3>
        {task.kenBrief && <time className="text-xs text-ink-secondary">{t("chat.preview.updated")} · {new Date(task.kenBrief.at).toLocaleString()}</time>}
      </div>
      {editing && <p className="mt-3 text-xs leading-relaxed text-ink-secondary">{t("room.kenStatusScope")}</p>}
      {fields.map(([key, label]) => {
        const Icon = key === "progress" ? ClipboardList : key === "blocker" ? CircleAlert : ArrowRight;
        const highlight = key === "blocker" && show?.blocker;
        const caption = <span className="flex items-center gap-2 text-sm font-semibold">
          <Icon size={16} className={highlight ? "text-amber-600 dark:text-amber-400" : "text-ink-secondary"} aria-hidden/>{t(label)}
        </span>;
        return editing ? <label key={key} className="mt-4 block">
          {caption}
          <textarea rows={3} maxLength={160} dir="auto" disabled={pending || changed}
            className="mt-1.5 block w-full resize-y rounded-lg border border-hairline bg-control px-3 py-2 text-sm leading-relaxed"
            value={draft[key]} onChange={event => { setFailed(false); setDraft({ ...draft, [key]: event.target.value }); }} />
        </label> : <section key={key} className="mt-4">{caption}
          <p className="mt-1 ps-6 leading-relaxed" dir="auto">{show?.[key] || "—"}</p>
        </section>;
      })}
      {editing && (changed || failed) && <p role="alert" className="mt-2 text-sm">{t("room.kenStatusRefresh")}</p>}
    </div>
    <footer className="sticky bottom-0 flex justify-end gap-4 border-t border-hairline bg-card px-5 py-3 text-sm">
      <button type="button" className="px-2 py-2" disabled={pending} onClick={close}>{t("common.close")}</button>
      {editing ? <button type="button" className="rounded-lg bg-blue-600 px-4 py-2 font-medium text-white disabled:opacity-40"
        disabled={pending || changed || !dirty} onClick={() => void save()}>{t("common.save")}</button> :
        <button type="button" className="rounded-lg bg-control px-4 py-2 font-medium" onClick={() => {
          setDraft(task.kenBrief ?? { progress: "", blocker: "", next: "", at: 0 });
          setEditing(true);
        }}>{t("kenGoal.company.edit")}</button>}
    </footer>
  </dialog>, document.body);
}
