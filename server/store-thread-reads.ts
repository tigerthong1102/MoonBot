import { boundedActivePath } from "./bounded-active-path.ts";
import * as mdb from "./message-db.ts";
import type { Message } from "./store.ts";
import type { ThreadCache } from "./thread-cache.ts";
import type { TwinOwnerHistoryCursor } from "./ai-twin-owner-history.ts";

export function createStoreThreadReads(cache: ThreadCache, messagesFile: (id: string) => string) {
  /** Legacy rows without a parentId chain only on a full load, so a bounded page missing that context falls back to one. */
  function messagesTail(threadId: string, limit: number): { messages: Message[]; hasMore: boolean; activeLeafId: string | null } {
    let state = cache.get(threadId);
    if (!state) {
      const tail = mdb.readThreadTail(threadId, messagesFile(threadId), limit);
      const legacyRows = tail.hasMore !== undefined && tail.messages.some((m) => m.parentId === undefined);
      if (tail.hasMore !== true || legacyRows) {
        state = cache.load(threadId, legacyRows ? mdb.readThread(threadId, messagesFile(threadId)) : tail);
      } else {
        return {
          messages: tail.messages,
          hasMore: tail.hasMore,
          activeLeafId: tail.activeLeafId ?? tail.messages.at(-1)?.id ?? null,
        };
      }
    }
    const { messages, activeLeafId } = state;
    const start = Math.max(0, messages.length - limit);
    return { messages: messages.slice(start), hasMore: start > 0, activeLeafId };
  }

  function twinOwnerHistoryPage(threadId: string, cursor: TwinOwnerHistoryCursor | undefined, limit: number) {
    const state = cache.get(threadId);
    if (state && cursor?.source !== "sqlite") {
      const start = cursor?.position ?? 0;
      return { messages: state.messages.slice(start, start + limit), next: start + limit < state.messages.length ? { source: "memory" as const, position: start + limit } : undefined };
    }
    // Eviction restarts the scan from the first persisted row; memory offsets are not SQLite rowids.
    const page = mdb.readTwinOwnerPage(threadId, cursor?.source === "sqlite" ? cursor.position : 0, limit);
    return page && cursor?.source === "memory" ? { ...page, restarted: true } : page;
  }
  function boundedRecentTwinPath(threadId: string, limit: number) {
    const rowBytes = 16_384;
    const state = cache.get(threadId) ?? mdb.readBoundedThreadTail(threadId, messagesFile(threadId), limit, rowBytes);
    return boundedActivePath(state, limit, rowBytes);
  }
  return { messagesTail, twinOwnerHistoryPage, boundedRecentTwinPath, linearEvidence: mdb.readTwinLinearEvidence };
}
