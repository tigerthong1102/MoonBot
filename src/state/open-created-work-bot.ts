import { listenLiveFrames } from "@/lib/live-events";
import { t } from "@/lib/i18n";
import { keepLive, noteChosen, openPlacedBotThere, placeBot, renewPlaceSession } from "@/lib/place-chat";
import type { ServerFrame } from "../../shared/wire";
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

export function trackWorkSource(
  current: () => AppState,
  threadId: string,
  buffered: readonly ServerFrame[],
  stillSelected: () => boolean,
) {
  const start = current();
  const owner = start.bots.find(bot => bot.threadId === threadId)?.id;
  const cleared = new Set<string>();
  const deleted = new Set<string>();
  const onFrame = (frame: ServerFrame) => {
    if (frame.kind === "messages.cleared") cleared.add(frame.threadId);
    if (frame.kind === "bot.deleted") deleted.add(frame.botId);
  };
  buffered.forEach(onFrame);
  const finish = listenLiveFrames({ onFrame });
  const isCurrent = (targetId?: string, targetThread?: string) => {
    const state = current();
    const removed = (id: string) => deleted.has(id) || state.botDeletionRevision[id] !== start.botDeletionRevision[id];
    const erased = (id: string) => cleared.has(id) || state.clearRevisions[id] !== start.clearRevisions[id];
    return stillSelected() && !erased(threadId) && (!owner || !removed(owner))
      && (!targetId || !removed(targetId)) && (!targetThread || !erased(targetThread));
  };
  return { isCurrent, finish };
}

export async function openCreatedWorkBot(id: string, deps: {
  sourceThreadId: string;
  targetThreadId?: string;
  isCurrent(targetId?: string, targetThread?: string): boolean;
  state(): AppState;
  current(): AppState;
  dispatch(action: Action): void;
  withTaskWrites(bot: BotAnnouncement): BotAnnouncement;
  signal?: AbortSignal;
}): Promise<void> {
  const cancelled = (thread = deps.targetThreadId) => deps.signal?.aborted || !deps.isCurrent(id, thread);
  if (cancelled()) return;
  const state = deps.state();
  const since = state.transcriptGeneration;
  const olderSince = state.olderPageRevision;
  const deletionRevision = state.botDeletionRevision[id] ?? 0;
  const heldAtStart = state.bots.find(item => item.id === id)?.messages ?? [];
  const place = placeKeyOf(id);
  const bot = await boundedWorkDecision(async signal => {
    try {
      return await readOneBot(id, MESSAGE_PAGE_SIZE, signal);
    } catch (error) {
      if (!place || signal.aborted || cancelled()) throw error;
      const panel = state.forkPanel;
      const source = panel?.kind === "bot" && panel.threadId === deps.sourceThreadId
        ? panel.ownerId : state.bots.find(row => row.threadId === deps.sourceThreadId)?.id;
      const listed = source && placeKeyOf(source) === place && isRecoveredPlaceBot(deps.sourceThreadId, source);
      if (!await renewPlaceSession(listed ? source : id, error)) throw error;
      if (signal.aborted || cancelled()) return null;
      return readOneBot(id, MESSAGE_PAGE_SIZE, signal);
    }
  }).catch(error => {
    if (!cancelled()) throw error;
    return null;
  });
  if (cancelled(bot?.threadId)) return;
  if (!bot || bot.id !== id || bot.hidden || !Array.isArray(bot.messages) || placeKeyOf(bot.threadId) !== place ||
      (deps.targetThreadId && bot.threadId !== deps.targetThreadId)) {
    throw new Error(t("serverError.owner.unavailable"));
  }
  const snapshot = place ? placeBot({ ...bot, messages: bot.messages }) : bot;
  deps.dispatch({ type: "createdBotSnapshot", bot: deps.withTaskWrites(snapshot), since, olderSince, deletionRevision, heldAtStart });
  const opened = deps.current();
  if (opened.selectedId === bot.id && opened.activeView === "chat" && opened.bots.some(item => item.id === bot.id && item.threadId === bot.threadId && !item.hidden)) {
    if (place) {
      noteChosen(id);
      keepLive(id, () => {
        if (deps.targetThreadId) return false;
        const current = deps.current();
        return current.selectedId === id && current.activeView === "chat" && openPlacedBotThere(id);
      });
    }
    void api(`/api/bots/${encodeURIComponent(id)}/read`, { method: "POST", body: JSON.stringify({ threadId: bot.threadId }) }).catch(() => {});
  }
}
