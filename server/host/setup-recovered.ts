// Modified for StartupBot.
// Only an engine response establishes recovery from sign-in or credit failures. Saved steps and stopped turns
// cannot clear a failure, and a response cannot clear a newer failure or a failure on another applicable engine.
import type { Store } from "../store.ts";

/** Imported context has no originating local engine. */
const EXTERNAL_CONTEXT = "__openmaus_external_context__:";

type Task = { lastInstanceId?: string; modelSelection?: { instanceId: string } };
type Turn = { replayed: boolean; stopped: boolean };

export function createSetupRecovery(store: Pick<Store, "bot" | "setTaskActivity">, now: () => number = Date.now) {
  const markedAt = new Map<string, number>();
  const key = (botId: string, threadId: string) => `${botId}\u0000${threadId}`;
  return {
    failed(botId: string, threadId: string): void {
      markedAt.set(key(botId, threadId), now());
    },
    succeeded(botId: string, threadId: string, turn: Turn): void {
      if (turn.replayed || turn.stopped) return;
      const bot = store.bot(botId);
      const done = bot?.tasks?.find((task) => task.threadId === threadId);
      const startedAt = done?.turnStartedAt;
      if (!bot || !done || startedAt === undefined) return;
      const nextEngineOf = (task: Task) => (task.modelSelection ?? bot.modelSelection).instanceId;
      const engineOf = (task: Task) => task.lastInstanceId && !task.lastInstanceId.startsWith(EXTERNAL_CONTEXT)
        ? task.lastInstanceId : nextEngineOf(task);
      const engine = engineOf(done);
      for (const task of bot.tasks ?? []) {
        if ((task.activity !== "dead" && task.activity !== "waiting-on-you") || (engineOf(task) !== engine && nextEngineOf(task) !== engine)) continue;
        const marked = markedAt.get(key(botId, task.threadId));
        if (task.activity === "waiting-on-you" && marked === undefined) continue;
        if ((marked ?? 0) >= startedAt) continue;
        markedAt.delete(key(botId, task.threadId));
        store.setTaskActivity(botId, task.threadId, "idle");
      }
    },
  };
}

export type SetupRecovery = ReturnType<typeof createSetupRecovery>;
