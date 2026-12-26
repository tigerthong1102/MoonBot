import { useState, useSyncExternalStore } from "react";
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
import { needsYouFold } from "./needs-you-fold";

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
  const rows = [
    ...waiting.map(row => ({
      key: JSON.stringify([view?.threadId, row.origin?.threadId, row.from.botId, row.id, row.card?.requestId]),
      approval: answerKindOf(row) === "approval",
      content: <Request {...{ view, row, now, onOpen }} />,
    })),
    ...needs.map(item => ({
      key: "need:" + item.id, approval: false,
      content: <NeedsYouLine item={item} onOpened={closeInbox} menuItem={false} />,
    })),
  ];
  const fold = needsYouFold(rows, { expanded, focusedKey, showAll: !view || offline });
  const shown = new Set(fold.visible);
  return <>
    {offline && <p role="status" className="px-2 py-1 text-xs text-ink-secondary">{t("liveConnection.offline")}</p>}
    <div role="list" inert={offline}>{fold.ordered.map(({ key, content }) =>
      <div key={key} role="listitem" hidden={!shown.has(key)} onFocus={() => setFocus(key)}
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocus(null); }}>
        {content}
      </div>)}</div>
    {fold.folds && (expanded || fold.hidden > 0) && <button type="button" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)} className="rounded-md px-2 py-1 text-[13px] text-accent-text hover:bg-raised">
      {expanded ? t("attach.showLess") : t("attach.showMore", { count: fold.hidden })}
    </button>}
  </>;
}
