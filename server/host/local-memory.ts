import type { RequestAuth } from "../request-auth.ts";
import type { BotRecord } from "../store.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { allowedMemory, withMemory, type MemoryExcerpt } from "../../shared/account-memory.ts";
import { isDefaultCeo } from "../../shared/default-bot.ts";

type LocalReferences = { thread: string; sendId: string; source: MemoryExcerpt[] };
const active = new AsyncLocalStorage<LocalReferences | undefined>();
// The durable follow-up, transcript and queue snapshots must contain only the original message.
const pending = new WeakMap<object, LocalReferences>();

export function withLocalReferences<T>(thread: string, sendId: string, source: unknown, run: () => T) {
  const excerpts = allowedMemory(source, "ken");
  return active.run(excerpts.length ? { thread, sendId, source: excerpts } : undefined, run);
}

export function retainLocalReferences(item: object, thread: string, sendId: string | undefined) {
  const current = active.getStore();
  if (current && current.thread === thread && current.sendId === sendId) pending.set(item, current);
}

export function hasQueuedReferences(item: object) {
  return pending.has(item);
}

export function dispatchWithReferences<T>(item: object | undefined, run: () => T) {
  return active.run(item && pending.get(item), run);
}

function desktopOwner(auth: RequestAuth) {
  return auth.kind === "loopback" && auth.desktopOwner === true && !auth.companionDevice && auth.trust !== "service";
}

export function canSteerReferences(auth: RequestAuth, items: readonly object[]) {
  // Manual steering sends the whole queue in one call. Keep private sends separate and within their individual budgets.
  return !items.some(hasQueuedReferences) || (items.length === 1 && desktopOwner(auth));
}

export function heldSteerPrompt(
  bot: BotRecord, items: readonly { prompt: string; sendId?: string }[], texts: readonly string[] | undefined,
  steer: ReturnType<typeof createLocalRecall>["steer"],
) {
  const plain = (texts ?? items.map(item => item.prompt)).join("\n\n");
  const first = items[0];
  return items.length === 1 && first && hasQueuedReferences(first)
    ? dispatchWithReferences(first, () => steer(bot, bot.threadId, first.sendId, plain))
    : plain;
}

export function localReferenceSend<T>(auth: RequestAuth, ownWindow: boolean, thread: string, sendId: string, source: unknown, send: () => T) {
  if (!ownWindow || !source || !desktopOwner(auth)) return send;
  return () => withLocalReferences(thread, sendId, source, send);
}

export function privateTurnText(thread: string, sendId: string | undefined, ken: boolean, text: string) {
  const request = active.getStore();
  if (!request || request.thread !== thread || request.sendId !== sendId) return text;
  return withMemory(text, allowedMemory(request.source, ken ? "ken" : "personal"));
}

type TurnOwner = { generation: string; stopped?: boolean };

export function createLocalRecall(deps: {
  current: (thread: string) => TurnOwner | undefined;
  allowed: (thread: string) => boolean;
}) {
  // A follow-up can join only the same private owner turn. Never keep the first send's excerpts here.
  const turns = new WeakMap<TurnOwner, { generation: string; botId: string; thread: string }>();
  function eligible(bot: BotRecord, thread: string) {
    const owner = deps.current(thread);
    return owner && !owner.stopped && bot.memoryEnabled !== false && deps.allowed(thread) ? owner : undefined;
  }
  return {
    begin(bot: BotRecord, thread: string, generation: string, sendId: string | undefined, text: string) {
      const owner = eligible(bot, thread);
      if (!owner || owner.generation !== generation) return text;
      turns.set(owner, { generation, botId: bot.id, thread });
      return privateTurnText(thread, sendId, isDefaultCeo(bot), text);
    },
    steer(bot: BotRecord, thread: string, sendId: string | undefined, text: string) {
      if (!active.getStore()) return text;
      const owner = eligible(bot, thread);
      const turn = owner && turns.get(owner);
      if (!turn || turn.generation !== owner?.generation || turn.botId !== bot.id || turn.thread !== thread) return text;
      return privateTurnText(thread, sendId, isDefaultCeo(bot), text);
    },
  };
}

export function recallLabel(main: boolean, room: { name: string } | undefined, getTask: () => { title: string } | undefined) {
  if (room) return `room ${JSON.stringify(room.name)}`;
  const task = getTask();
  if (task) return `chat ${JSON.stringify(task.title)}`;
  return main ? "your main chat" : "an earlier chat";
}
