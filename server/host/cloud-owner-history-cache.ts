import type { Message } from "../store.ts";

export function cachedOwnerHistory(
  cache: Map<string, { length: number; last?: string; owner: boolean }>, threadId: string,
  thread: readonly Message[], fresh: boolean, evaluate: () => boolean,
): boolean {
  const last = thread.at(-1);
  const cached = cache.get(threadId);
  // A card answered later changes the answer too: key on its answerer as well.
  const lastKey = last ? `${last.id}:${last.card?.answeredBy ? JSON.stringify(last.card.answeredBy) : ""}` : undefined;
  if (!fresh && cached && cached.length === thread.length && cached.last === lastKey) return cached.owner;
  const owner = evaluate();
  if (cache.size > 5_000) cache.clear();
  cache.set(threadId, { length: thread.length, last: lastKey, owner });
  return owner;
}
