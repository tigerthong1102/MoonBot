// Only an engine response establishes recovery from sign-in or credit failures. Saved steps and stopped turns
// cannot clear a failure, and a response cannot clear a newer failure or a failure on another applicable engine.
import type { Store } from "../store.ts";

/** server/index.ts parks this in lastInstanceId when a conversation was carried in from elsewhere: no engine. */
const EXTERNAL_CONTEXT = "__openmaus_external_context__:";

type Task = { lastInstanceId?: string; modelSelection?: { instanceId: string } };
type Turn = { replayed: boolean; stopped: boolean };

export function createSetupRecovery(store: Pick<Store, "bot" | "setTaskActivity">, now: () => number = Date.now) {
  /** When each conversation was marked dead, by bot and thread. Marks do not outlive the server (store.ts resets them). */
  const markedAt = new Map<string, number>();
  const key = (botId: string, threadId: string) => `${botId}\u0000${threadId}`;
  return {
    /** A setup failure marked this conversation dead (server/index.ts, runtime.error). */
    failed(botId: string, threadId: string): void {
      markedAt.set(key(botId, threadId), now());
    },
    /** A turn of the bot completed successfully in this conversation. */
    succeeded(botId: string, threadId: string, turn: Turn): void {
      if (turn.replayed || turn.stopped) return;
      const bot = store.bot(botId);
      const done = bot?.tasks?.find((task) => task.threadId === threadId);
      const startedAt = done?.turnStartedAt;
      if (!bot || !done || startedAt === undefined) return;
      // The engine the conversation's next turn goes to: the bot's default may have moved off the one that failed.
      const nextEngineOf = (task: Task) => (task.modelSelection ?? bot.modelSelection).instanceId;
      // The engine a turn was last sent to (a stand-in after a failover included), else the one the conversation is set to.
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
