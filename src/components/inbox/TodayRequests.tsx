// Modified for StartupBot.
import { type MouseEvent, useRef, useState, useSyncExternalStore } from "react";
import type { InboxRow, InboxView } from "../../../shared/inbox";
import type { NeedsYouItem } from "../../../shared/today";
import { t } from "@/lib/i18n";
import { closeInbox } from "@/state/inbox";
import { NeedsYouLine } from "../TeamOwner";
import { InboxRowItem } from "./InboxRow";
import { InboxAnswer } from "./InboxAnswer";
import { answerKindOf, singleQuestion } from "./inbox-answer";
import { answerThread } from "./inbox-view";
import { useInboxActions, useInboxAsker } from "./use-inbox-actions";
import { NEEDS_YOU_CAP, needsYouFold } from "./needs-you-fold";
import { threadUpdatedLabel } from "../SidebarThreadRow";
import { ArrowDown } from "lucide-react";

type Props = {
  view: InboxView | null;
  waiting: InboxRow[];
  needs: NeedsYouItem[];
  now: number;
  onOpen(row: InboxRow): void;
};

function Request({ view, row, now, onOpen }: Pick<Props, "view" | "now" | "onOpen"> & { row: InboxRow }) {
  const asker = useInboxAsker(row);
  const { run } = useInboxActions(view);
  const kind = answerKindOf(row);
  const question = kind === "question" ? singleQuestion(row) : null;
  const inline = Boolean(row.card?.requestId && answerThread(view, row) && (kind === "approval" || kind === "question"));
  return <>
    <InboxRowItem inline={inline} row={row} now={now} onOpen={onOpen} onAction={run} />
    {inline && view && <div className="px-2 pb-3" data-today-answer={row.id}>
      {question && <p className="mb-2 whitespace-pre-wrap break-words text-[13px] text-ink">{question.question}</p>}
      <InboxAnswer inline kind={kind} row={row} view={view} asker={asker} />
    </div>}
  </>;
}

function watchConnection(check: () => void) {
  window.addEventListener("online", check);
  window.addEventListener("offline", check);
  return () => {
    window.removeEventListener("online", check);
    window.removeEventListener("offline", check);
  };
}

export function TodayRequests({ view, waiting, needs, now, onOpen }: Props) {
  const offline = useSyncExternalStore(watchConnection, () => navigator.onLine === false, () => true);
  const [expanded, setExpanded] = useState(false);
  const [focusedKey, setFocus] = useState<string | null>(null);
  const destination = useRef<HTMLDivElement>(null);
  const lastJump = useRef<{ x: number; y: number; at: number } | null>(null);
  const rows = [
    ...waiting.map(row => ({
      key: JSON.stringify([view?.threadId, row.origin?.threadId, row.from.botId, row.id, row.card?.requestId]),
      approval: answerKindOf(row) === "approval", source: row,
      content: <Request {...{ view, row, now, onOpen }} />,
    })),
    ...needs.map(item => ({
      key: "need:" + item.id, approval: false, source: null,
      content: <NeedsYouLine item={item} onOpened={closeInbox} menuItem={false} />,
    })),
  ];
  const fold = needsYouFold(rows, { expanded, focusedKey, showAll: !view || offline });
  const shown = new Set(fold.visible);
  const approvals = rows.filter(item => item.approval && item.source?.card?.requestId);
  const dated = approvals.filter(item => item.source && item.source.at > 0 && item.source.at <= now);
  const oldest = !offline && view && approvals.length >= NEEDS_YOU_CAP && dated.length
    ? dated.reduce((first, next) => next.source!.at < first.source!.at ? next : first)
    : null;
  const jump = oldest && oldest !== fold.ordered[0] ? oldest.source : null;
  const protectJump = (event: MouseEvent<HTMLDivElement>) => {
    const origin = lastJump.current;
    if (!origin || !event.detail || event.timeStamp - origin.at > 600) return;
    if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 12) return;
    event.preventDefault();
    event.stopPropagation();
  };
  return <>
    {offline && <p role="status" className="px-2 py-1 text-xs text-ink-secondary">{t("liveConnection.offline")}</p>}
    {jump && <button type="button" data-oldest-approval
      aria-label={[approvals.length, t("approval.pending"), t("inbox.longestWait"), jump.from.name, threadUpdatedLabel(jump.at, now), t("inbox.jumpToOldest")].join(" · ")}
      onClick={event => {
        lastJump.current = event.detail ? { x: event.clientX, y: event.clientY, at: event.timeStamp } : null;
        destination.current?.focus({ preventScroll: true });
        destination.current?.scrollIntoView({ block: "nearest" });
      }}
      className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-lg bg-raised px-2.5 py-1.5 text-start text-[13px] text-ink-secondary hover:bg-inset focus-visible:ring-2 focus-visible:ring-focus">
      <span className="min-w-0 flex-1">
        <span className="block font-medium text-ink"><bdi>{approvals.length}</bdi> · {t("approval.pending")}</span>
        <bdi className="block truncate text-start" title={jump.from.name}>{jump.from.name}</bdi>
      </span>
      <span className="max-w-[42%] shrink-0 text-end text-[12px] leading-4">
        <span className="block">{t("inbox.longestWait")}</span>
        <bdi className="font-medium tabular-nums text-ink">{threadUpdatedLabel(jump.at, now)}</bdi>
      </span>
      <ArrowDown size={14} aria-hidden="true" className="shrink-0" />
    </button>}
    <div role="list" inert={offline} onMouseDownCapture={protectJump} onClickCapture={protectJump}>{fold.ordered.map(({ key, content }) =>
      <div key={key} role="listitem" hidden={!shown.has(key)} onFocus={() => setFocus(key)}
        ref={jump && key === oldest?.key ? destination : null} tabIndex={jump && key === oldest?.key ? -1 : undefined}
        className="scroll-mt-2 rounded-lg focus:outline-none focus:ring-2 focus:ring-inset focus:ring-focus"
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocus(null); }}>
        {content}
      </div>)}</div>
    {fold.folds && (expanded || fold.hidden > 0) && <button type="button" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)} className="rounded-md px-2 py-1 text-[13px] text-accent-text hover:bg-raised">
      {expanded ? t("attach.showLess") : t("attach.showMore", { count: fold.hidden })}
    </button>}
  </>;
}
