// Modified for StartupBot.

import { hasThread, threadPosition } from "./thread-lookup.ts";

interface ThreadOwner { threadId: string; tasks?: ReadonlyArray<{ threadId: string }> }

const owns = (bot: ThreadOwner, threadId: string): boolean =>
  bot.threadId === threadId || hasThread(bot.tasks, threadId);

/** The first bot whose current thread or any of whose threads is `threadId`. */
export function scanBotByThread<Bot extends ThreadOwner>(bots: readonly Bot[], threadId: string): Bot | null {
  return bots.find((bot) => owns(bot, threadId)) ?? null;
}

const REMEMBERED_MAX = 50_000;

/** A duplicate thread ID added to an earlier bot can leave a still-valid cached owner ambiguous. */
export function createThreadBotIndex<Bot extends ThreadOwner>() {
  const remembered = new Map<string, { bot: Bot; at: number; taskAt: number | undefined }>();
  let list: readonly Bot[] | null = null, length = 0;
  return {
    find(bots: readonly Bot[], threadId: string): Bot | null {
      if (bots !== list || bots.length !== length) {
        remembered.clear();
        list = bots;
        length = bots.length;
      }
      const held = remembered.get(threadId);
      if (held && bots[held.at] === held.bot) {
        const { bot, taskAt } = held;
        if (bot.threadId === threadId || (taskAt !== undefined && bot.tasks?.[taskAt]?.threadId === threadId)) return bot;
        held.taskAt = threadPosition(bot.tasks, threadId);
        if (held.taskAt !== undefined) return bot;
      }
      for (let at = 0; at < bots.length; at++) {
        const bot = bots[at]!;
        const taskAt = bot.threadId === threadId ? undefined : threadPosition(bot.tasks, threadId);
        if (taskAt === undefined && bot.threadId !== threadId) continue;
        if (remembered.size >= REMEMBERED_MAX) remembered.clear();
        remembered.set(threadId, { bot, at, taskAt });
        return bot;
      }
      remembered.delete(threadId);
      return null;
    },
  };
}
