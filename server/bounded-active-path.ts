import type { Message } from "./store.ts";

export function boundedActivePath(state: { messages: Message[]; activeLeafId: string | null; hasMore?: boolean }, limit: number): Message[] | null {
  if (state.hasMore || state.messages.length > limit) return null;
  if (!state.activeLeafId) return state.messages.length ? null : [];
  const byId = new Map(state.messages.map(message => [message.id, message]));
  const path: Message[] = [], seen = new Set<string>();
  let id: string | null = state.activeLeafId;
  while (id) {
    if (seen.has(id)) return null;
    seen.add(id);
    const line = byId.get(id);
    if (!line || line.parentId === undefined) return null;
    path.push(line);
    id = line.parentId;
  }
  return path.reverse();
}
