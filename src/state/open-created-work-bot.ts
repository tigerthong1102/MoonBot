import { listenLiveFrames } from "@/lib/live-events";
import { botRoom } from "@/lib/bot-limit";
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

export function activeThreadOf(state: AppState) {
  const bot = state.bots.find(item => item.id === state.selectedId);
  return state.groups.find(item => item.id === state.selectedId)?.threadId ?? bot?.switchingTo ?? bot?.threadId;
}

const handoffPanels = [
  "settingsOpen", "computerOpen", "inspectorOpen", "activityOpen", "notificationsOpen",
  "appSettingsOpen", "pluginsOpen", "shortcutsOpen", "tourOpen", "welcomeOpen", "cloudAdd", "cloudHowTo",
] as const;

function workFocusChanged(action: Action, previous: AppState, current: AppState, creatingBot: boolean) {
  // These commands choose a new conversation only after their asynchronous creation succeeds.
  if (action.type === "newBot" && !action.preserveSelection && !creatingBot && !previous.botCreationPending && botRoom(previous) !== 0) return true;
  if (action.type === "duplicateBot" && botRoom(previous) !== 0 && previous.bots.some(bot => bot.id === action.botId)) return true;
  if (action.type === "createGroup" && previous.bots.some(bot => !bot.hidden && action.memberIds.includes(bot.id))) return true;
  if (action.type === "forkMessage" || action.type === "focusMessage") return true;
  if (previous === current) return false;
  return previous.forkPanel?.loadId !== current.forkPanel?.loadId
    || (action.type === "forkPanelActive" && previous.forkPanel?.activeLeafId !== current.forkPanel?.activeLeafId)
    || (current.settingsOpen && (previous.botSettingsSection !== current.botSettingsSection
      || previous.botSettingsExpandAccordion !== current.botSettingsExpandAccordion))
    || (action.type === "switchBranch" && (previous.bots.find(bot => bot.id === action.botId)?.activeLeafId !== current.bots.find(bot => bot.id === action.botId)?.activeLeafId
      || previous.forkPanel?.activeLeafId !== current.forkPanel?.activeLeafId))
    || (action.type === "openDataResult" && previous.dataResultFocus?.requestId !== current.dataResultFocus?.requestId)
    || (action.type === "openSignIn" && previous.signInFocus?.requestId !== current.signInFocus?.requestId)
    || (current.appSettingsOpen && (previous.appSettingsSection !== current.appSettingsSection
      || previous.appSettingsCloudLink !== current.appSettingsCloudLink || previous.appSettingsPhonePairing !== current.appSettingsPhonePairing))
    || (current.pluginsOpen && (previous.pluginsSurface !== current.pluginsSurface || previous.pluginsSearch !== current.pluginsSearch))
    || handoffPanels.some(key => previous[key] !== current[key]);
}

const noCreation = () => false;

export function recordWorkFocus(action: Action, previous: AppState, current: AppState, creatingBot: boolean,
  now: () => AppState, selectionRevision: { current: number }, handoffRevision: { current: number }) {
  if (workFocusChanged(action, previous, current, creatingBot)) handoffRevision.current++;
  if (action.type !== "createGroup" && action.type !== "duplicateBot" && action.type !== "newBot") return noCreation;
  const navigation = selectionRevision.current, focus = handoffRevision.current, thread = activeThreadOf(current);
  return () => {
    const state = now();
    return selectionRevision.current === navigation && handoffRevision.current === focus
      && state.selectedId === current.selectedId && state.activeView === current.activeView && activeThreadOf(state) === thread;
  };
}

export function trackWorkSource(
  current: () => AppState,
  action: Extract<Action, { type: "openCreatedWorkBot" | "decideRequest" }>,
  buffered: readonly ServerFrame[],
  stillSelected: () => boolean,
) {
  if (action.type === "decideRequest" && (!action.openCreatedBot || action.behavior !== "allow")) {
    return { isCurrent: () => false, isOpen: () => false, finish: () => {} };
  }
  const { threadId } = action;
  const start = current();
  const { bots, clearRevisions, botDeletionRevision, selectedId, activeView } = start;
  const selectedThread = activeThreadOf(start);
  const owner = bots.find(bot => bot.threadId === threadId)?.id;
  const cleared = new Set<string>();
  const deleted = new Set<string>();
  const onFrame = (frame: ServerFrame) => {
    if (frame.kind === "messages.cleared") cleared.add(frame.threadId);
    if (frame.kind === "bot.deleted") deleted.add(frame.botId);
  };
  buffered.forEach(onFrame);
  const finish = listenLiveFrames({ onFrame });
  const removed = (state: AppState, id: string) => deleted.has(id) || state.botDeletionRevision[id] !== botDeletionRevision[id];
  const erased = (state: AppState, id: string) => cleared.has(id) || state.clearRevisions[id] !== clearRevisions[id];
  const isCurrent = (targetId?: string, targetThread?: string) => {
    const state = current();
    return stillSelected() && state.selectedId === selectedId && state.activeView === activeView && activeThreadOf(state) === selectedThread
      && !erased(state, threadId) && (!owner || !removed(state, owner))
      && (!targetId || !removed(state, targetId)) && (!targetThread || !erased(state, targetThread));
  };
  const isOpen = (id: string, thread: string) => {
    const state = current();
    return stillSelected() && state.activeView === "chat" && state.selectedId === id
      && !removed(state, id) && !erased(state, thread)
      && state.bots.some(bot => bot.id === id && bot.threadId === thread && !bot.hidden);
  };
  return { isCurrent, isOpen, finish };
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
}): Promise<string | undefined> {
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
    return bot.threadId;
  }
}
