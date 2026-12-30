// Modified for StartupBot.
import { type Dispatch, type ReactNode, useId, useMemo, useState } from "react";
import type { TranscriptItem } from "@/lib/activity-runs";
import { needsStamp } from "./chat-bubble";
import type { Action, Message } from "@/state/store";
import { useStoreSelector } from "@/state/store-select";
import { workDecisionKey, workIdInThread } from "@/state/work-decisions";
import { t } from "@/lib/i18n";
import { workBotMarkers } from "../../shared/work-bot-markers";

export function workBotCopyText(message: Pick<Message, "workBotCopy">, text: string) {
  if (!message.workBotCopy) return text;
  switch (text) {
    case workBotMarkers.assigned: return t("workBotRouting.assignedCopy");
    case workBotMarkers.held:
    case workBotMarkers.heldCopy: return t("workBotRouting.heldCopy");
    case workBotMarkers.cancelled: return t("workBotRouting.stoppedCopy");
    case workBotMarkers.interrupted:
    case workBotMarkers.uncertain: return t("workBotRouting.interrupted");
    default: return text;
  }
}

export function WorkBotRoutingStatus({ message, botId, threadId, dispatch }: { message: Message; botId: string; threadId: string; dispatch: Dispatch<Action> }) {
  const route = message.workBotRouting;
  const acknowledged = useStoreSelector(state => {
    if (!route?.requestId || (route.state !== "waiting_choice" && route.state !== "dispatching")) return;
    if (route.sourceBotId && workIdInThread(threadId, route.sourceBotId) !== botId) return;
    const decision = state.workDecisions?.get(workDecisionKey(threadId, route.requestId));
    if (decision?.phase !== "applied" || !decision.routingState || decision.verification) return;
    const result = decision.result;
    const target = result?.state === "denied" ? botId : workIdInThread(threadId, result?.bots.find(bot => bot.action === "created")?.id);
    if (!target || (route.targetBotId && workIdInThread(threadId, route.targetBotId) !== target)) return;
    if (result?.state === "denied" && route.targetThreadId && workIdInThread(threadId, route.targetThreadId) !== threadId) return;
    return decision.routingState;
  });
  const held = (message.workBotReviewHold && !message.workBotCopy) || route?.state === "held_for_review";
  if (held || (acknowledged === "held_for_review" && !message.workBotExecutionUncertain && !route?.recoveryBlocked)) return <div role="status" className="mt-1 text-[11px] font-medium text-danger">{t("workBotRouting.held_for_review")}</div>;
  if (message.workBotExecutionUncertain) return <div role="status" className="mt-1 text-[11px] text-ink-tertiary">{t("workBotRouting.interrupted")}</div>;
  if (route?.recoveryBlocked) return <div role="status" className="mt-1 text-[11px] text-ink-tertiary">{t("server.workBot.restartToRecover")}</div>;
  if (!route || route.state === "dispatched" || acknowledged === "dispatched") return null;
  return <div role="status" className="mt-1 text-[11px] text-ink-tertiary">
    {t(`workBotRouting.${route.state}`)}
    {(route.state === "classifying" || route.state === "waiting_choice" || route.state === "dispatching") && <button type="button" className="ml-2 underline" onClick={() => dispatch({ type: "interrupt", botId, threadId })}>{t("chat.stop")}</button>}
  </div>;
}

export function assignedCopyRuns(items: readonly TranscriptItem[], start: number, simple: boolean, protectedIds: ReadonlySet<string | null | undefined>) {
  const counts = new Map<number, number>();
  let first = -1, previous: Message | undefined;
  for (let i = start; i < items.length; i++) {
    const item = items[i];
    const m = item.kind === "message" ? item.message : undefined;
    if (!m || m.role !== "user" || m.kind !== "text" || !m.workBotCopy || m.text !== workBotMarkers.assigned
      || m.workBotRouting || m.workBotExecutionUncertain || ("workBotRecoveryPending" in m && m.workBotRecoveryPending)
      || m.attachments?.length || m.reactions?.length || m.reaction || ("dataContext" in m && m.dataContext) || m.replyToId || m.sender || protectedIds.has(m.id)) {
      previous = undefined;
      continue;
    }
    if (previous && previous.workBotReviewHold === m.workBotReviewHold && previous.workBotCopy?.sourceThreadId === m.workBotCopy.sourceThreadId
      && previous.workBotCopy.requestMessageId === m.workBotCopy.requestMessageId && !needsStamp(previous, m, simple)) {
      counts.set(first, i - first + 1);
      counts.set(i, 0);
    } else first = i;
    previous = m;
  }
  return counts;
}

export function useAssignedCopies(items: readonly TranscriptItem[], start: number, simple: boolean, threadId: string,
  focus: string | null | undefined, pinned: string | undefined, editing: string | null, unread: string | null) {
  const [expanded, setExpanded] = useState<{ threadId: string; ids: Set<string> }>();
  const runs = useMemo(() => assignedCopyRuns(items, start, simple, new Set([focus, pinned, editing, unread])),
    [items, start, simple, focus, pinned, editing, unread]);
  function toggle(id: string) {
    setExpanded(current => {
      const ids = new Set(current?.threadId === threadId ? current.ids : []);
      if (ids.has(id)) ids.delete(id);
      else ids.add(id);
      return { threadId, ids };
    });
  }
  return (render: (item: TranscriptItem, index: number, summary?: CopySummary) => ReactNode) =>
    items.map((item, index) => {
      const count = runs.get(index);
      if (count === 0) return null;
      if (!count || item.kind !== "message") return render(item, index);
      const id = item.message.id;
      const open = expanded?.threadId === threadId && expanded.ids.has(id);
      return render(item, index, {
        open,
        wrap: first => (
          <AssignedGroup count={count} open={open} toggle={() => toggle(id)}>
            {open && <div className="contents" data-mid={id}>{first}</div>}
            {open && items.slice(index + 1, index + count).map((copy, offset) => render(copy, index + offset + 1))}
          </AssignedGroup>
        ),
      });
    });
}

type CopySummary = { open: boolean; wrap: (first: ReactNode) => ReactNode };

function AssignedGroup({ count, open, toggle, children }: {
  count: number; open: boolean; toggle: () => void; children: ReactNode;
}) {
  const groupId = useId();
  return <>
    <button type="button" aria-expanded={open} aria-controls={groupId}
      className="mx-auto flex min-h-9 max-w-full touch:min-h-[44px] items-center gap-2 rounded-xl bg-inset px-3 py-2 text-start text-[13px] text-ink-secondary focus-visible:ring-2 focus-visible:ring-focus"
      onClick={toggle}>
      <span className="font-medium tabular-nums">×{count}</span>
      <span>{!open && t("workBotRouting.assignedCopy")} <span className="font-medium text-ink underline">{t(open ? "question.showLess" : "botPanel.showMore")}</span></span>
    </button>
    <div id={groupId} hidden={!open} className={open ? "contents" : undefined}>{children}</div>
  </>;
}
