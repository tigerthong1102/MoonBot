// Modified for StartupBot.
import { useCallback, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import { popoverClosesOnKey, usePopoverDismiss } from "@/hooks/use-popover-dismiss";
import { List } from "lucide-react";
import { Switch } from "./SettingsPrimitives";
import { t } from "@/lib/i18n";
import type { Message } from "@/state/store";
import { useStoreDispatch } from "@/state/store-select";

/** Advanced mode's "Chat activity": whether routine updates and finished tool entries show in the chat, kept on this device. */
export interface ChatActivity {
  routines: boolean;
  tools: boolean;
  toggleRoutines(): void;
  toggleTools(): void;
}

function useVisibility(key: string) {
  const [visible, setVisible] = useState(() => {
    try { return localStorage.getItem(key) !== "hide"; }
    catch { return true; }
  });
  const toggle = useCallback(() => {
    setVisible(!visible);
    try { localStorage.setItem(key, visible ? "hide" : "show"); }
    catch { /* Keep the preference for this visit. */ }
  }, [key, visible]);
  return [visible, toggle] as const;
}

export function useChatActivity(): ChatActivity {
  const [routines, toggleRoutines] = useVisibility("omb-advanced-chat-automation");
  const [tools, toggleTools] = useVisibility("omb-advanced-chat-tools");
  return useMemo(() => ({ routines, tools, toggleRoutines, toggleTools }), [routines, tools, toggleRoutines, toggleTools]);
}

/** The messages the chat draws: everything outside Advanced mode; there, without what the person hid. Anything that
 * still needs the person (a pending approval, a waiting or failed run) always stays. */
export function chatActivityMessages(messages: Message[], advanced: boolean, activity: ChatActivity, pinnedMessageId?: string): Message[] {
  if (!advanced || (activity.routines && activity.tools)) return messages;
  return messages.filter((message) => {
    if (message.role !== "bot" || message.id === pinnedMessageId) return true;
    const approval = message.kind === "options" && message.card?.requestId && message.card.tool ? message.card : undefined;
    if (approval && !approval.answered && !approval.dismissed && !approval.expired) return true;
    if (approval && !activity.tools) return false;
    if (activity.routines) return true;
    if (message.kind === "routine.run") return message.routineRun?.status === "waiting" || message.routineRun?.status === "failed";
    return !message.automation || Boolean(message.automation.needsYou || message.automation.failed || message.automation.partial || message.automation.copyOf);
  });
}

/** The chat header's Chat activity button and, once opened, its two switches and the way to the bot's run history. */
export function ChatActivityControls({ activity, botId, style, compact = false }: { compact?: boolean; activity: ChatActivity; botId: string; style?: CSSProperties }) {
  const dispatch = useStoreDispatch();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  usePopoverDismiss(open, root, () => setOpen(false));
  return (
    <section ref={root} aria-label={t("chat.automation.activity")} className={compact ? "shrink-0" : "flex min-w-0 flex-wrap items-center gap-1.5"} style={style}>
      <button
        type="button"
        ref={trigger}
        aria-controls={panelId}
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
        className={compact ? "grid size-10 place-items-center rounded-full text-ink-secondary hover:bg-raised aria-expanded:bg-raised" : "ui-pill shrink-0"}
        aria-label={t("chat.automation.activity")}
        data-chat-activity=""
        title={t("chat.automation.activity")}
      ><List size={compact ? 18 : 14} aria-hidden="true" />{!compact && <span className="@max-4xl/chathead:hidden">{t("chat.automation.activity")}</span>}</button>
      <section
        id={panelId}
        hidden={!open}
        onKeyDown={(event) => {
          if (!popoverClosesOnKey(event.nativeEvent)) return;
          event.preventDefault();
          setOpen(false);
          trigger.current?.focus();
        }}
        className={!open ? undefined : compact ? "absolute inset-x-3 top-full z-30 flex max-h-[65dvh] flex-col gap-1 overflow-auto rounded-2xl border border-hairline bg-card p-2 shadow-lg [&>*]:min-h-11 [&>*]:justify-between [&>*]:whitespace-normal" : "chat-run-log-actions flex min-w-0 flex-wrap items-center gap-1.5"}>
        <label className="ui-pill shrink-0">
          {t("chat.automation.showInChat")}
          <Switch compact aria-label={t("chat.automation.showInChat")} checked={activity.routines} onClick={activity.toggleRoutines} />
        </label>
        <label className="ui-pill shrink-0">
          {t("chat.automation.showTools")}
          <Switch compact aria-label={t("chat.automation.showTools")} checked={activity.tools} onClick={activity.toggleTools} />
        </label>
        <button type="button" className="ui-pill" onClick={() => { setOpen(false); dispatch({ type: "showRoutines", section: "logs", botId }); }}>
          {t("chat.automation.openLogs")}
        </button>
      </section>
    </section>
  );
}
