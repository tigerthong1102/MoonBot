import type { Message } from "./store.ts";
import { isFreshStart } from "./fresh-start.ts";
import { MAX_BOUNDED_SCREEN_BYTES, MAX_BOUNDED_SCREEN_TOTAL_BYTES } from "./bounded-message-limits.ts";

function withinRowBytes(value: unknown, max: number): boolean {
  let budget = max;
  const stack: unknown[] = [value];
  while (stack.length) {
    const item = stack.pop();
    if (--budget < 0) return false;
    if (typeof item === "string") { budget -= item.length; if (budget < 0) return false; }
    else if (Array.isArray(item)) {
      for (const entry of item) { if (--budget < 0) return false; stack.push(entry); }
    } else if (item && typeof item === "object") {
      for (const key in item) if (Object.hasOwn(item, key)) {
        const entry = (item as Record<string, unknown>)[key];
        if (entry === undefined || typeof entry === "function" || typeof entry === "symbol") continue;
        budget -= key.length + 1;
        if (budget < 0) return false;
        stack.push(entry);
      }
    }
  }
  try { return Buffer.byteLength(JSON.stringify(value)) <= max; } catch { return false; }
}

export function boundedActivePath(state: { messages: Message[]; activeLeafId: string | null; hasMore?: boolean }, limit: number, maxRowBytes: number, mode: boolean | "suffix" = false, omitBotText = false): Message[] | null {
  const requireComplete = mode === true;
  const hasMore = state.hasMore || state.messages.length > limit;
  if (requireComplete && hasMore) return null;
  const tail = state.messages.slice(-limit);
  const bounded: Message[] = [];
  let screenBytes = 0;
  for (const message of tail) {
    if (withinRowBytes(message, maxRowBytes)) { bounded.push(message); continue; }
    if (omitBotText && !requireComplete && message.kind === "text" && message.role === "bot" && withinRowBytes(message, MAX_BOUNDED_SCREEN_BYTES)) {
      const { text: _text, ...metadata } = message;
      if (!withinRowBytes(metadata, maxRowBytes)) return null;
      screenBytes += Buffer.byteLength(JSON.stringify(message));
      if (screenBytes > MAX_BOUNDED_SCREEN_TOTAL_BYTES) return null;
      bounded.push(metadata as Message);
      continue;
    }
    if (message.kind !== "screen" || message.role !== "bot" || !withinRowBytes(message, MAX_BOUNDED_SCREEN_BYTES)) return null;
    const { png: _png, ...metadata } = message;
    if (!withinRowBytes(metadata, maxRowBytes)) return null;
    screenBytes += Buffer.byteLength(JSON.stringify(message));
    if (screenBytes > MAX_BOUNDED_SCREEN_TOTAL_BYTES) return null;
    bounded.push(metadata as Message);
  }
  const messages = hasMore ? bounded : bounded.map((message, index) => message.parentId === undefined ? { ...message, parentId: index ? bounded[index - 1]!.id : null } : message);
  const leaf = state.activeLeafId ?? messages.at(-1)?.id;
  if (!leaf) return messages.length || hasMore ? null : [];
  const byId = new Map(messages.map(message => [message.id, message]));
  const path: Message[] = [], seen = new Set<string>();
  let id: string | null = leaf;
  while (id) {
    if (seen.has(id)) return null;
    seen.add(id);
    const line = byId.get(id);
    if (!line || line.parentId === undefined) return null;
    path.push(line);
    if (!requireComplete && isFreshStart(line)) break;
    if (mode === "suffix" && path.length === limit) {
      if (line.parentId && seen.has(line.parentId)) return null;
      break;
    }
    id = line.parentId;
  }
  return path.reverse();
}

export function boundedCompleteEvidence(state: { messages: Message[]; activeLeafId: string | null; hasMore?: boolean }, limit: number, maxRowBytes: number): { path: Message[]; history: Message[] } | null {
  const path = boundedActivePath(state, limit, maxRowBytes, true);
  if (!path) return null;
  const history = state.messages.map(message => {
    if (message.kind !== "screen" || message.role !== "bot") return message;
    const { png: _png, ...metadata } = message;
    return metadata as Message;
  });
  return { path, history };
}

export function chargeCachedTwinHistory(messages: readonly Message[], limit: number, budget: { rows: number; bytes: number }): boolean {
  const start = Math.max(0, messages.length - limit);
  const count = messages.length - start;
  if (count > budget.rows) { budget.rows = 0; return false; }
  budget.rows -= count;
  for (let index = start; index < messages.length; index++) {
    const bytes = Buffer.byteLength(JSON.stringify(messages[index]));
    if (bytes > budget.bytes) { budget.bytes = 0; return false; }
    budget.bytes -= bytes;
  }
  return true;
}

export function activeMessagePath(t: { messages: Message[]; activeLeafId: string | null }, branchLeafId?: string): Message[] {
  const byId = new Map(t.messages.map((m) => [m.id, m]));
  const path: Message[] = [];
  const leafId = branchLeafId ?? t.activeLeafId;
  let cur = leafId ? byId.get(leafId) : undefined;
  while (cur) {
    path.push(cur);
    byId.delete(cur.id);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return path.reverse();
}
