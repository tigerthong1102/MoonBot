import type { Dispatch } from "react";
import type { Action, Message } from "@/state/store";
import { t } from "@/lib/i18n";
import { workBotMarkers } from "../../shared/work-bot-markers";

// Only translate a complete provider marker on a copied row. Never rewrite ordinary messages.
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
  if ((message.workBotReviewHold && !message.workBotCopy) || route?.state === "held_for_review") return <div role="status" className="mt-1 text-[11px] font-medium text-danger">{t("workBotRouting.held_for_review")}</div>;
  if (message.workBotExecutionUncertain) return <div role="status" className="mt-1 text-[11px] text-ink-tertiary">{t("workBotRouting.interrupted")}</div>;
  if (route?.recoveryBlocked) return <div role="status" className="mt-1 text-[11px] text-ink-tertiary">{t("server.workBot.restartToRecover")}</div>;
  if (!route || route.state === "dispatched") return null;
  return <div role="status" className="mt-1 text-[11px] text-ink-tertiary">
    {t(`workBotRouting.${route.state}`)}
    {(route.state === "classifying" || route.state === "waiting_choice" || route.state === "dispatching") && <button type="button" className="ml-2 underline" onClick={() => dispatch({ type: "interrupt", botId, threadId })}>{t("chat.stop")}</button>}
  </div>;
}
