import type { RoomThreadCloser, RoomThreadOwner } from "../shared/room-threads.ts";
import { endHeldUnread, isReply } from "./held-unread.ts";
import { boardChair, boardLeader } from "./room-council.ts";
import type { BotRecord, GroupRecord, GroupTaskRecord, Store } from "./store.ts";

type Line = { role: string; kind?: string };
type CloseStore = Pick<Store, "groupByThread" | "groupTaskByThread" | "patchGroupTask">;

/** A bot's close of the room thread its turn speaks in waits for that turn to end, so its own reply does not open the
 * thread again. Keyed by thread: a room thread has one speaker at a time. */
const closesAtTurnEnd = new Map<string, { by: RoomThreadCloser; revision?: number }>();

export function mayFinishRoomTask(store: Pick<Store, "bot">, room: GroupRecord, task: GroupTaskRecord, botId: string) {
  if (!room.memberIds.includes(botId) || task.archivedAt !== undefined) return false;
  if (!task.kenBrief?.next && !task.kenBrief?.blocker) return true;
  const leaders = room.memberIds.map(id => store.bot(id)).filter((b): b is BotRecord => !!b && boardLeader(b));
  if (!leaders.length) return true;
  const chairs = leaders.filter(leader => room.kenBoardIds?.includes(leader.id));
  const selected = room.defaultResponder.kind === "member" ? room.defaultResponder.botId : undefined;
  return boardChair(chairs.length ? chairs : leaders, selected)?.id === botId;
}

export function setRoomThreadClosed(store: Pick<Store, "patchGroupTask">, groupId: string, threadId: string, by: RoomThreadCloser | null) {
  return store.patchGroupTask(groupId, threadId, { closed: by ? { at: Date.now(), by } : null });
}

let botClosed: ((threadId: string, by: RoomThreadCloser, owner: RoomThreadOwner | undefined, at: number) => void) | null = null;

/** Who is told when a bot's close of a room thread takes effect (team-messages.ts threadChanged); one listener. */
export function onBotThreadClose(listener: typeof botClosed): void {
  botClosed = listener;
}

export function closeRoomThreadAtTurnEnd(threadId: string, bot: { id: string; name: string }, revision?: number): void {
  closesAtTurnEnd.set(threadId, { by: { kind: "bot", id: bot.id, name: bot.name }, revision });
}

export function settleRoomThreadClose(store: Pick<Store, "groupTaskByThread" | "patchGroupTask" | "groupByThread" | "bot">, groupId: string, threadId: string): void {
  const pending = closesAtTurnEnd.get(threadId);
  if (!pending) return;
  const { by, revision } = pending;
  closesAtTurnEnd.delete(threadId);
  const task = store.groupTaskByThread(groupId, threadId);
  const room = store.groupByThread(threadId);
  if (!room || room.id !== groupId || !task || task.closedAt !== undefined || task.kenBrief?.at !== revision ||
      !mayFinishRoomTask(store, room, task, by.id)) return;
  const closed = setRoomThreadClosed(store, groupId, threadId, by);
  if (closed?.closedAt !== undefined) botClosed?.(threadId, by, closed.owner, closed.closedAt);
}

/** A person's line or a bot's reply in a closed room thread opens it again, so nothing new hides under a fold. A
 * person's line also cancels a close the answering bot asked for, since that bot has not read it. */
function reopenOnLine(store: CloseStore, threadId: string, line: Line): void {
  const person = line.role === "user";
  if (!person && !isReply(line)) return;
  if (person) closesAtTurnEnd.delete(threadId);
  const group = store.groupByThread(threadId);
  if (!group || group.dm) return;
  if (store.groupTaskByThread(group.id, threadId)?.closedAt !== undefined) setRoomThreadClosed(store, group.id, threadId, null);
}

export function afterNewLine(store: CloseStore & Parameters<typeof endHeldUnread>[0], threadId: string, line: Line): void {
  endHeldUnread(store, threadId, line);
  reopenOnLine(store, threadId, line);
}
