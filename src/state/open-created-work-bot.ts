import { t } from "@/lib/i18n";
import { keepLive, noteChosen, openPlacedBotThere, placeBot } from "@/lib/place-chat";
import { ownId, placeKeyOf } from "../../shared/place-ids";
import { api } from "./api";
import { readOneBot } from "./bot-read";
import { boundedWorkDecision } from "./work-decisions";
import { MESSAGE_PAGE_SIZE } from "./message-history";
import type { Action, AppState, BotAnnouncement } from "./store";

export function isRecoveredPlaceBot(threadId: string, id: string): boolean {
  const place = placeKeyOf(threadId);
  return !!place && placeKeyOf(id) === place && /^[\w-]+$/.test(ownId(id));
}

export async function openCreatedWorkBot(id: string, navigationAtDecision: number, deps: {
  revision(): number;
  state(): AppState;
  current(): AppState;
  dispatch(action: Action): void;
  withTaskWrites(bot: BotAnnouncement): BotAnnouncement;
  signal?: AbortSignal;
}): Promise<void> {
  if (deps.signal?.aborted || deps.revision() !== navigationAtDecision) return;
  const state = deps.state();
  const since = state.transcriptGeneration;
  const olderSince = state.olderPageRevision;
  const deletionRevision = state.botDeletionRevision[id] ?? 0;
  const heldAtStart = state.bots.find(item => item.id === id)?.messages ?? [];
  const bot = await boundedWorkDecision(signal => readOneBot(id, MESSAGE_PAGE_SIZE, signal));
  const place = placeKeyOf(id);
  if (!bot || bot.id !== id || bot.hidden || !Array.isArray(bot.messages) || placeKeyOf(bot.threadId) !== place) {
    throw new Error(t("serverError.owner.unavailable"));
  }
  if (deps.signal?.aborted || deps.revision() !== navigationAtDecision) return;
  const snapshot = place ? placeBot({ ...bot, messages: bot.messages }) : bot;
  deps.dispatch({ type: "createdBotSnapshot", bot: deps.withTaskWrites(snapshot), since, olderSince, deletionRevision, heldAtStart });
  const opened = deps.current();
  if (opened.selectedId === bot.id && opened.activeView === "chat" && opened.bots.some(item => item.id === bot.id && item.threadId === bot.threadId && !item.hidden)) {
    if (place) {
      noteChosen(id);
      keepLive(id, () => openPlacedBotThere(id));
    }
    void api(`/api/bots/${encodeURIComponent(id)}/read`, { method: "POST", body: JSON.stringify({ threadId: bot.threadId }) }).catch(() => {});
  }
}
