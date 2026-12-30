import type { ServerFrame } from "../../shared/wire";
import type { AppStore } from "./app-store";
import { reconcileDrafts } from "./draft-block";
import { foldSnapshotOntoStreamed } from "./room-frames";
import type { Action, AppState, Bot, Message } from "./store";

type Store = Pick<AppStore<AppState, Action, unknown>, "getState" | "dispatch" | "flushFrames">;
type Transcript = Pick<Bot, "messages" | "activeLeafId" | "hasMore">;
export type PlaceTranscript = { type: "placeTranscript"; id: string; threadId: string; transcript: Transcript };
let attached: Store | undefined;
let latest = 0;

export function attachPlaceTranscripts(store: Store) {
  attached = store;
  return () => { if (attached === store) attached = undefined; };
}

function mergeTranscript(before: Bot, current: Bot, snapshot: Bot, retryMessages: Message[]): Transcript {
  const first = snapshot.messages[0]?.id;
  const prefix = snapshot.hasMore && first ? Math.max(0, current.messages.findIndex(row => row.id === first)) : 0;
  const known = new Set(snapshot.messages.map(row => row.id));
  const held = new Set(before.messages);
  for (const row of retryMessages) if (known.has(row.id)) held.add(row);
  const messages = reconcileDrafts(current.messages, foldSnapshotOntoStreamed(current.messages.slice(prefix), held, snapshot.messages));
  let activeLeafId = snapshot.activeLeafId;
  if (current.activeLeafId && current.activeLeafId !== before.activeLeafId && !known.has(current.activeLeafId) &&
      messages.some(row => row.id === current.activeLeafId)) activeLeafId = current.activeLeafId;
  for (const row of messages) {
    if (!known.has(row.id) && row.parentId === activeLeafId) activeLeafId = row.id;
  }
  return {
    messages: prefix ? [...current.messages.slice(0, prefix), ...messages] : messages,
    activeLeafId,
    hasMore: prefix ? current.hasMore : snapshot.hasMore,
  };
}

export function beginPlaceRead(id: string) {
  const store = attached;
  if (!store) return;
  const read = ++latest;
  store.flushFrames();
  const start = store.getState();
  const before = start.bots.find(row => row.id === id);
  if (!before || before.hidden || before.switchingTo || before.awaitingThreadSnapshot || start.selectedId !== id) return;
  const { threadId } = before;
  const generation = start.transcriptGeneration[threadId];
  const deletion = start.botDeletionRevision[id];
  let held = new Set(before.messages.map(row => row.id));
  let retryMessages: Message[] = [];
  const patches = new Map<string, Message>();
  const patch = (frame: Extract<ServerFrame, { kind: "message.patch" }>) => {
    if (frame.threadId !== threadId || !frame.message?.id || held.has(frame.message.id)) return;
    patches.set(frame.message.id, frame.message as Message);
  };
  const currentBot = () => {
    if (read !== latest || store !== attached) return;
    store.flushFrames();
    const state = store.getState();
    const current = state.bots.find(row => row.id === id);
    if (state.selectedId !== id || !current || current.hidden || current.threadId !== threadId ||
        current.switchingTo || current.awaitingThreadSnapshot || generation !== state.transcriptGeneration[threadId] ||
        deletion !== state.botDeletionRevision[id]) return;
    return current;
  };
  const restart = () => {
    const current = currentBot();
    if (!current) return false;
    retryMessages = current.messages;
    held = new Set(retryMessages.map(row => row.id));
    patches.clear();
    return true;
  };
  const apply = (snapshot: Bot) => {
    if (snapshot.id !== id || snapshot.threadId !== threadId || snapshot.hidden) return;
    const current = currentBot();
    if (!current) return;
    const restored = patches.size ? {
      ...snapshot, messages: reconcileDrafts(snapshot.messages, snapshot.messages.map(row => patches.get(row.id) ?? row)),
    } : snapshot;
    store.dispatch({ type: "placeTranscript", id, threadId, transcript: mergeTranscript(before, current, restored, retryMessages) });
    return current === before;
  };
  return { patch, apply, restart };
}
