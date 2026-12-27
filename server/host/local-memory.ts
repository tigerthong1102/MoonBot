import type { RequestAuth } from "../request-auth.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { allowedMemory, withMemory } from "../../shared/account-memory.ts";

const active = new AsyncLocalStorage<{thread:string; sendId:string; source:unknown}>();

export function withLocalReferences<T>(thread:string, sendId:string, source:unknown, run:()=>T) {
  return active.run({thread,sendId,source},run);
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
