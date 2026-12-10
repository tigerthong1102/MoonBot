import type { Message } from "./store.ts";

const envelope = new Set(["id", "at", "parentId", "role", "kind", "turnId", "requestMessageId", "turnSucceeded"]);
const activityFields = new Set([...envelope, "tool", "itemId"]);
const digestFields = new Set([...envelope, "text", "digest"]);

/** Normal bot tool receipts and turn summaries are not evidence. Every user request is proven separately. */
export function isTwinTurnMetadata(row: Message, userIds: ReadonlySet<string>, bot: string, thread: string): boolean {
  if (row.role !== "bot" || !row.turnId || !row.requestMessageId || !userIds.has(row.requestMessageId)) return false;
  if (row.kind === "activity" && typeof row.tool?.name === "string") {
    return Object.entries(row).every(([key, value]) => value === undefined || activityFields.has(key));
  }
  return row.kind === "digest" && row.digest?.turnId === row.turnId && row.digest.botId === bot && row.digest.threadId === thread && Object.entries(row).every(([key, value]) => value === undefined || digestFields.has(key));
}
