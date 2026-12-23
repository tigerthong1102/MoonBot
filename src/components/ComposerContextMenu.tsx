import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { Gauge, RotateCcw, Shrink } from "lucide-react";

import { usePopoverDismiss } from "@/hooks/use-popover-dismiss";
import { cn } from "@/lib/cn";
import { canCompactConversation, compactedSinceReading } from "@/lib/context-warning";
import { contextTokens, contextReading, contextRowLabel, contextRows, roomContextReadings, type ContextReading, type ContextRow } from "@/lib/context-usage";
import { intlLocale, t } from "@/lib/i18n";
import { useFittedMenu } from "./use-fitted-menu";
import { useAdvancedMode } from "@/lib/interface-mode";
import type { ContextTone } from "@/lib/usage";
import { api } from "@/state/api";
import { visibleMessages, type Bot, type Group, type Message } from "@/state/store";
import type { ContextBreakdown } from "../../shared/context-breakdown";
import { useContextAction } from "./ContextWarning";
import { MENU_ICON, MENU_LABEL, MENU_NOTE, MENU_ROW, MENU_SEPARATOR, MENU_SHEET } from "./menu-recipe";
import { ShortcutHint } from "./ShortcutHint";

const TONE_INK: Record<ContextTone, string> = { quiet: "", warning: "text-warning", danger: "text-danger" };
const TONE_FILL: Record<ContextTone, string> = { quiet: "bg-ink-tertiary", warning: "bg-warning", danger: "bg-danger" };
const RING = 16;
const RING_RADIUS = 6;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;
const PANEL_WRAP = "min-w-0 overflow-x-hidden overflow-y-auto overscroll-contain";
const WRAP_LABEL = `${MENU_LABEL} h-auto min-h-6 items-start whitespace-normal py-0.5`;
const WRAP_ACTION = cn(MENU_ROW, "h-auto min-h-[30px] whitespace-normal text-start touch:h-auto touch:min-h-11");
const WRAP_NOTE = `${MENU_NOTE} text-pretty break-words`;

function ContextRing({ percent }: { percent: number }) {
  const filled = RING_LENGTH * Math.min(100, Math.max(4, percent)) / 100;
  return (
    <svg aria-hidden="true" width={RING} height={RING} viewBox={`0 0 ${RING} ${RING}`} fill="none" stroke="currentColor" strokeWidth={1.75} className="-rotate-90">
      <circle cx={RING / 2} cy={RING / 2} r={RING_RADIUS} opacity={0.3} />
      <circle cx={RING / 2} cy={RING / 2} r={RING_RADIUS} strokeLinecap="round" strokeDasharray={`${filled} ${RING_LENGTH}`} />
    </svg>
  );
}

function tokensLine(reading: ContextReading): string {
  return reading.window
    ? t("contextMenu.tokensOfWindow", { tokens: contextTokens(reading.tokens), window: contextTokens(reading.window) })
    : t("contextMenu.tokens", { tokens: contextTokens(reading.tokens) });
}

function Meter({ reading, name, detailed }: { reading: ContextReading; name?: string; detailed: boolean }) {
  const tokens = detailed ? tokensLine(reading) : "";
  const used = reading.percent === undefined ? tokens : t("contextMenu.used", { percent: reading.percent.toLocaleString(intlLocale()) });
  return (
    <div data-context-meter={reading.percent ?? ""} className="flex flex-col gap-1.5 px-2 py-1">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[13px] leading-[18px]">
        <span className={cn("min-w-0 [overflow-wrap:anywhere] font-medium tabular-nums", TONE_INK[reading.tone] || "text-ink")}>{name ? <bdi>{name}</bdi> : used}</span>
        <span className="ms-auto min-w-0 text-end text-[12px] leading-4 tabular-nums text-ink-tertiary">
          {name ? used : reading.percent === undefined ? "" : tokens}
        </span>
      </div>
      {reading.percent !== undefined && (
        <div aria-hidden="true" className="h-1 overflow-hidden rounded-full bg-ink/[0.08]">
          <div className={cn("h-full rounded-full", TONE_FILL[reading.tone])} style={{ width: `${Math.min(100, reading.percent)}%` }} />
        </div>
      )}
      {name && detailed && reading.percent !== undefined && (
        <div className="min-w-0 [overflow-wrap:anywhere] text-[12px] leading-4 tabular-nums text-ink-tertiary">{tokens}</div>
      )}
    </div>
  );
}

function Breakdown({ rows }: { rows: ContextRow[] }) {
  return (
    <dl data-context-breakdown className="flex flex-col gap-1 px-2 py-1 text-[12px] leading-4">
      {rows.map((row) => (
        <div key={row.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <dt className={cn("min-w-0 [overflow-wrap:anywhere]", row.id === "free" ? "text-ink-tertiary" : "text-ink-secondary")}>{contextRowLabel(row.id)}</dt>
          <dd className="ms-auto min-w-0 text-end tabular-nums text-ink-tertiary">
            {t("contextMenu.rowShare", { tokens: contextTokens(row.tokens), percent: row.percent.toLocaleString(intlLocale()) })}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A reading taken before the conversation was summarized says nothing about its size now. */
function currentContext(bot: Bot, messages: readonly Message[]) {
  if (import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1") {
    type WebMessage = Message & {webUsage?: {input: number}; modelSelection?: Bot["modelSelection"]};
    const last = messages.at(-1) as WebMessage | undefined;
    const selected = bot.tasks?.find(t => t.threadId === bot.threadId)?.modelSelection ?? bot.modelSelection;
    if (!last || last.kind !== "text" || !selected || last.modelSelection?.instanceId !== selected.instanceId || last.modelSelection?.model !== selected.model) return;
    const measured = last.webUsage;
    return measured ? {tokens: measured.input, window: undefined} : undefined;
  }
  return compactedSinceReading(messages) ? undefined : bot.tasks?.find((task) => task.threadId === bot.threadId)?.usage?.context;
}

/** A summary only reaches the engine's session with the next turn, so until that turn has ended the engine still counts
 * the conversation as it was before. */
function summaryNotCounted(messages: readonly Message[], busy: boolean): boolean {
  if (!busy) return compactedSinceReading(messages);
  const summary = messages.findLastIndex((message) => message.kind === "compaction");
  const asked = messages.findLastIndex((message) => message.role === "user");
  return compactedSinceReading(messages.slice(0, Math.max(asked, summary + 1)));
}

const lastBreakdown = new Map<string, { moment: string; breakdown: ContextBreakdown }>();
const newestRequest = new Map<string, number>();
let requests = 0;

/** The engine's own count, asked for while the panel is open in Advanced mode and again whenever a turn starts or ends. The last answer
 * shows until the new one lands; none is asked for or shown between a summary or fresh start and the end of the next turn,
 * and a count taken on one branch of the conversation is dropped when another is picked. */
function useContextBreakdown(bot: Bot | undefined, open: boolean): ContextBreakdown | null {
  const id = bot?.id;
  const threadId = bot?.threadId;
  const busy = Boolean(bot?.busy);
  const messages = bot ? visibleMessages(bot) : [];
  const slot = `${id}:${threadId ?? ""}`;
  const withheld = summaryNotCounted(messages, busy);
  const leaf = messages.at(-1)?.id;
  const [path, setPath] = useState({ slot, leaf, switches: 0 });
  if (path.slot !== slot || path.leaf !== leaf) {
    // A message that is still in the conversation but no longer shown means another branch was picked.
    const switched = path.slot === slot && !messages.some((message) => message.id === path.leaf) && Boolean(bot?.messages.some((message) => message.id === path.leaf));
    setPath({ slot, leaf, switches: path.slot === slot ? path.switches + Number(switched) : 0 });
  }
  const moment = `${messages.filter((message) => message.kind === "compaction").length}:${withheld}:${path.switches}`;
  const [answer, setAnswer] = useState<{ slot: string; moment: string; breakdown: ContextBreakdown | null } | null>(null);
  useEffect(() => {
    if (!path.switches) return;
    lastBreakdown.delete(slot);
    newestRequest.delete(slot);
  }, [slot, path.switches]);
  useEffect(() => {
    if (withheld) {
      lastBreakdown.delete(slot);
      newestRequest.delete(slot);
    }
    if (!open || !id || !threadId || withheld) return;
    let current = true;
    const request = ++requests;
    newestRequest.set(slot, request);
    void api<{ breakdown: ContextBreakdown | null }>(`/api/bots/${id}/context`, { method: "POST", body: JSON.stringify({ threadId }) })
      .then((reply) => reply?.breakdown ?? null, () => null)
      .then((breakdown) => {
        if (newestRequest.get(slot) !== request) return;
        if (breakdown) lastBreakdown.set(slot, { moment, breakdown }); else lastBreakdown.delete(slot);
        if (current) setAnswer({ slot, moment, breakdown });
      });
    return () => { current = false; };
  }, [open, id, threadId, slot, moment, busy, withheld]);
  if (!open || withheld) return null;
  if (answer?.slot === slot && answer.moment === moment) return answer.breakdown;
  const last = lastBreakdown.get(slot);
  return last?.moment === moment ? last.breakdown : null;
}

function ChatContext({ bot, reading, breakdown, detailed, onDone }: { bot: Bot; reading: ContextReading | null; breakdown: ContextBreakdown | null; detailed: boolean; onDone: () => void }) {
  const compact = useContextAction();
  const fresh = useContextAction();
  const messages = visibleMessages(bot);
  const rows = contextRows(breakdown);
  const web = import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1";
  const freshIndex = web ? messages.findLastIndex(m => m.compaction?.fresh) : -1;
  const tooShort = web && messages.slice(freshIndex + 1).filter(m => m.role === "user").length < 3;
  const submitCompact = () => {
    const selection = bot.tasks?.find(t => t.threadId === bot.threadId)?.modelSelection ?? bot.modelSelection;
    if (web && !window.confirm(t("contextMenu.browser.confirm", { model: selection.model }))) return;
    compact.run(`/api/bots/${bot.id}/compact`, {
      threadId: bot.threadId, ...(web && { leaf: messages.at(-1)?.id, confirm: true, selection }),
    });
  };
  const atFreshStart = messages.at(-1)?.compaction?.fresh === true;
  const idle = !bot.busy && !compact.pending && !fresh.pending && messages.length > 0 && !atFreshStart && !bot.switchingTo;
  return (
    <>
      <div className={MENU_LABEL}>{t("contextMenu.title")}</div>
      {web ? <p className={WRAP_NOTE}>
        {reading ? `${t("contextMenu.browser.lastRequest")} · ${tokensLine(reading)}` : null}
        {reading && <br />}
        {t("contextMenu.browser.history")} {tooShort && t("contextMenu.browser.minimum")}
      </p> : reading && (detailed || reading.percent !== undefined) ? <Meter reading={reading} detailed={detailed} /> : <p className={WRAP_NOTE}>{t("contextMenu.empty")}</p>}
      {rows && <Breakdown rows={rows} />}
      {breakdown?.autoCompact === true && <p className={WRAP_NOTE}>{t("contextMenu.providerCompacts")}</p>}
      <div className={MENU_SEPARATOR} />
      <button type="button" data-context-compact className={WRAP_ACTION} disabled={tooShort || compact.pending || fresh.pending || !canCompactConversation(bot, messages)}
        title={t(bot.busy ? "contextWarning.busy" : "contextMenu.compactHint")}
        onClick={submitCompact}>
        <Shrink size={16} className={MENU_ICON} />
        <span className="min-w-0 [overflow-wrap:anywhere]">{compact.pending ? t("contextWarning.compacting") : t("contextMenu.compact")}</span>
      </button>
      <button type="button" data-context-fresh className={WRAP_ACTION} disabled={!idle}
        title={t(bot.busy ? "contextWarning.busy" : "chat.startFresh.hint")}
        aria-keyshortcuts="Meta+Shift+K Control+Shift+K"
        onClick={() => { fresh.run(`/api/bots/${bot.id}/start-fresh`, { threadId: bot.threadId }); onDone(); }}>
        <RotateCcw size={16} className={MENU_ICON} />
        <span className="min-w-0 [overflow-wrap:anywhere]">{t("chat.startFresh")}</span>
        <span className="ms-auto"><ShortcutHint id="start-fresh" /></span>
      </button>
    </>
  );
}

function RoomContext({ group, members, detailed }: { group: Group; members: readonly Bot[]; detailed: boolean }) {
  const { pending, run } = useContextAction();
  const [target, setTarget] = useState<string | null>(null);
  const readings = roomContextReadings(group, members);
  return (
    <>
      <div className={WRAP_LABEL}>{t("contextMenu.roomTitle")}</div>
      {!readings.length && <p className={WRAP_NOTE}>{t("contextMenu.roomEmpty")}</p>}
      {readings.map(({ bot, reading, requested }) => (
        <div key={bot.id} data-context-member={bot.id} className="flex flex-col">
          <Meter reading={reading} name={bot.name} detailed={detailed} />
          {requested
            ? <p className={WRAP_NOTE}>{t("contextWarning.roomRequested")}</p>
            : <button type="button" data-context-compact className={WRAP_ACTION} disabled={pending} aria-busy={pending && target === bot.id} title={t("contextWarning.roomHint")}
              onClick={() => { setTarget(bot.id); run(`/api/groups/${group.id}/members/${bot.id}/compact`, {}); }}>
              <Shrink size={16} className={MENU_ICON} />
              <span className="min-w-0 [overflow-wrap:anywhere]">{t("contextMenu.compact")}</span>
            </button>}
        </div>
      ))}
    </>
  );
}

export function ComposerContextMenu({ bot, group, members, className, handle }: { bot?: Bot; group?: Group; members?: readonly Bot[]; className?: string; handle?: Ref<{ open: () => void }> }) {
  const [open, setOpen] = useState(false);
  useImperativeHandle(handle, () => ({ open: () => setOpen(true) }), []);
  const root = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = () => { setOpen(false); trigger.current?.focus(); };
  const advanced = useAdvancedMode();
  usePopoverDismiss(open, root, close);
  useFittedMenu(panel, open && Boolean(bot || group), "up", "end", 320);
  useEffect(() => {
    if (open) panel.current?.focus();
  }, [open]);
  const breakdown = useContextBreakdown(group || !advanced || import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1" ? undefined : bot, open);
  if (!bot && !group) return null;
  const context = bot && currentContext(bot, visibleMessages(bot));
  const fullest = group
    ? roomContextReadings(group, members ?? []).map((entry) => entry.reading).sort((a, b) => (b.percent ?? 0) - (a.percent ?? 0))[0]
    : contextReading(breakdown?.tokens, breakdown?.window) ?? contextReading(context?.tokens, context?.window);
  const name = fullest?.percent === undefined ? t("contextMenu.title") : t("contextMenu.button", { percent: fullest.percent.toLocaleString(intlLocale()) });
  return (
    <span ref={root} data-composer-context className="relative flex shrink-0">
      <button ref={trigger} type="button" aria-label={name} title={name} aria-haspopup="dialog" aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={cn("flex shrink-0 items-center justify-center rounded-full", className, fullest && TONE_INK[fullest.tone], open && "bg-ink/[0.09] text-ink")}>
        {fullest?.percent === undefined ? <Gauge size={16} /> : <ContextRing percent={fullest.percent} />}
      </button>
      {open && (
        <div ref={panel} role="dialog" tabIndex={-1} aria-label={t("contextMenu.title")} data-context-panel
          className={cn("animate-menu-in absolute bottom-full z-50 min-w-0 [overflow-wrap:anywhere] [&>*]:shrink-0 outline-none", PANEL_WRAP, MENU_SHEET)}>
          {group ? <RoomContext group={group} members={members ?? []} detailed={advanced} /> : bot && <ChatContext bot={bot} reading={fullest ?? null} breakdown={breakdown} detailed={advanced} onDone={close} />}
        </div>
      )}
    </span>
  );
}
