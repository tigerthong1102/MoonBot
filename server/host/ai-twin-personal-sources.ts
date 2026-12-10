import type { BotRecord } from "../store.ts";

const DISCOVERY_BATCH = 64;
export const MAX_PERSONAL_SOURCES = 32;

export function createTwinPersonalSourceDiscovery() {
  const entries: { botId: string; threadId: string }[] = [];
  let botIndex = 0;
  let taskIndex = 0;
  let overflow = false;
  return {
    reset() {
      entries.length = 0;
      botIndex = taskIndex = 0;
      overflow = false;
    },
    advance(bots: readonly BotRecord[], owns?: (bot: string, thread: string) => boolean) {
      let remaining = DISCOVERY_BATCH;
      while (!overflow && botIndex < bots.length && remaining-- > 0) {
        const bot = bots[botIndex]!;
        const task = bot.tasks?.[taskIndex];
        if (!task) {
          botIndex++;
          taskIndex = 0;
          continue;
        }
        taskIndex++;
        if (task.botApi || task.outside || task.archivedAt || task.routineRunId || task.openedBy || (owns && !owns(bot.id, task.threadId))) continue;
        if (entries.length === MAX_PERSONAL_SOURCES) overflow = true;
        else entries.push({ botId: bot.id, threadId: task.threadId });
      }
      // This checkpoint contains metadata only. The caller checks visibility and ownership again on every use.
      if (overflow) return { status: "too_large" as const };
      if (botIndex < bots.length) return { status: "scanning" as const };
      return { entries };
    },
  };
}
