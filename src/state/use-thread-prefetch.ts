// Modified for StartupBot.
import { useEffect, useLayoutEffect, useMemo, useSyncExternalStore, type FocusEvent, type PointerEvent } from "react";
import { isPlaceId } from "../../shared/place-ids";
import { meteredConnection } from "@/lib/connection";
import { api } from "./api";
import { createThreadPrefetch, type PrefetchedPage } from "./thread-prefetch";
import { SWITCH_MESSAGE_COUNT, type AppState, type Bot } from "./store";

let readPageState: (() => AppState | null) | null = null;

/** The bot link's wire address for another computer's bot listed here: `link-<place key>-<its id>`. */
const fromAnotherComputer = (botId: string): boolean => botId.startsWith("link-");

/** Live page, a visible page on an unmetered link, and an owner of this server's own: a bot or room shown from
 * another place or another computer is never read ahead, so a hover never reaches past this server or opens a link. */
export function readAheadAllowed(state: AppState | null, ownerId: string, metered = meteredConnection()): boolean {
  if (!state || state.hydrated !== true || metered || isPlaceId(ownerId) || fromAnotherComputer(ownerId)) return false;
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

export function ownerMayReadAhead(state: AppState | null, ownerId: string, metered = meteredConnection()): boolean {
  if (!state || !readAheadAllowed(state, ownerId, metered)) return false;
  return state.bots.some((bot) => bot.id === ownerId && !bot.movedTo) || state.groups.some((group) => group.id === ownerId);
}

export const ownerMayReadAheadHere = (ownerId: string): boolean => ownerMayReadAhead(readPageState?.() ?? null, ownerId);

export function mayReadAhead(state: AppState | null, ownerId: string, threadId: string, metered = meteredConnection()): boolean {
  if (!state || !readAheadAllowed(state, ownerId, metered)) return false;
  const bot = state.bots.find((candidate) => candidate.id === ownerId);
  return Boolean(bot && !bot.movedTo && bot.threadId !== threadId && bot.tasks?.some((task) => task.threadId === threadId));
}

export const threadPrefetch = createThreadPrefetch({
  read: (threadId, signal) => api<PrefetchedPage>(`/api/threads/${encodeURIComponent(threadId)}/messages?limit=${SWITCH_MESSAGE_COUNT}`, { background: true, signal }),
  allowed: (ownerId, threadId) => mayReadAhead(readPageState?.() ?? null, ownerId, threadId),
  now: () => Date.now(),
  later: (run, ms) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
});

export function readAheadIntent(ownerId: string, threadId: string) {
  return {
    onPointerEnter: (event: PointerEvent) => {
      if (event.pointerType !== "touch") threadPrefetch.intend(ownerId, threadId);
    },
    onPointerLeave: () => threadPrefetch.leave(threadId),
    onFocus: (_event: FocusEvent) => threadPrefetch.intend(ownerId, threadId),
    onBlur: () => threadPrefetch.leave(threadId),
  };
}

export function usePrefetchedSwitch(bot: Bot | undefined): Bot | undefined {
  const target = bot?.switchingTo !== undefined && bot.switchingTo !== bot.threadId ? bot.switchingTo : null;
  const page = useSyncExternalStore(threadPrefetch.subscribe, () => (target ? threadPrefetch.peek(target) : undefined), () => undefined);
  useEffect(() => (target ? threadPrefetch.want(target) : undefined), [target]);
  return useMemo(() => (bot && target && page
    ? { ...bot, threadId: target, messages: page.messages, hasMore: Boolean(page.hasMore), activeLeafId: page.activeLeafId ?? null,
        busy: false, activity: undefined, turnStartedAt: null, waitingForTeammates: false, pinnedMessageId: undefined }
    : bot), [bot, target, page]);
}

export function useReadAhead(source: AppState | (() => AppState)): void {
  useLayoutEffect(() => {
    readPageState = typeof source === "function" ? source : () => source;
  });
}
