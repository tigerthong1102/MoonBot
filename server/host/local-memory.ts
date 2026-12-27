import type { RequestAuth } from "../request-auth.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { allowedMemory, withMemory, type MemoryExcerpt } from "../../shared/account-memory.ts";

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

export function localReferenceSend<T>(auth: RequestAuth, ownWindow: boolean, thread: string, sendId: string, source: unknown, send: () => T) {
  if (!ownWindow || !source || auth.kind !== "loopback" || !auth.desktopOwner || auth.companionDevice || auth.trust === "service") return send;
  return () => withLocalReferences(thread, sendId, source, send);
}

export function privateTurnText(thread:string, sendId:string|undefined, ken:boolean, text:string) {
  const request=active.getStore();
  if (!request || request.thread!==thread || request.sendId!==sendId) return text;
  return withMemory(text,allowedMemory(request.source,ken?"ken":"personal"));
}

export function recallLabel(main: boolean, room: { name: string } | undefined, getTask: () => { title: string } | undefined) {
  if (room) return `room ${JSON.stringify(room.name)}`;
  const task = getTask();
  if (task) return `chat ${JSON.stringify(task.title)}`;
  return main ? "your main chat" : "an earlier chat";
}
