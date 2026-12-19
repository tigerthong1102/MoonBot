// Modified for StartupBot.
import type { Store } from "../store.ts";

/** A confined poster must stay in the current thread because the confinement belongs to that thread. */
export function roomPostThread(
  store: Pick<Store, "activeGroupTask" | "createGroupTask" | "titleGroupTaskFromFirstMessage">,
  room: { id: string; threadId: string },
  message: string,
  confined: boolean,
): string {
  if (confined || !store.activeGroupTask(room.id)?.archivedAt) return room.threadId;
  const task = store.createGroupTask(room.id);
  if (!task) return room.threadId;
  store.titleGroupTaskFromFirstMessage(room.id, message, task.threadId);
  return task.threadId;
}
