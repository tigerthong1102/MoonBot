import type { DatabaseSync } from "node:sqlite";
import { createZaloOwnerDraft, ZALO_CONTEXT_EXCEEDED } from "./zalo-owner-local-text.ts";
import { startZaloLocalServer } from "./zalo-owner-local-server.ts";
import { createZaloReplyStore } from "./zalo-approved-send.ts";
import { verifyZaloWebhookAbsent } from "./zalo-official.ts";

export function createZaloOwnerLocalReply(options: {
  db: DatabaseSync;
  accountId: string;
  owner: { senderId: string; conversationId: string };
  allowed: () => boolean;
  model: string;
  pollingGrantId?: string;
  localRequest?: typeof fetch;
  zaloRequest?: typeof fetch;
  startLocalServer?: typeof startZaloLocalServer;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const store = createZaloReplyStore(options.db, options.accountId, options.allowed, now, options.pollingGrantId);
  const draft = createZaloOwnerDraft(options.model, options.localRequest, options.startLocalServer);
  let busy = false;
  let used = false;
  return {
    async replyOnce(key: { grantId: string; sourceId: string }, token: string, signal: AbortSignal) {
      if (busy || used) return { status: "busy" } as const;
      if (!options.allowed() || signal.aborted) return { status: "disabled" } as const;
      busy = true;
      let sending = false;
      try {
        const source = store.source(key);
        if (!source || source.senderId !== options.owner.senderId ||
            source.conversationId !== options.owner.conversationId) return { status: "source-unavailable" } as const;
        if (source.accountHeld || source.delivery === "unknown") return { status: "unknown" } as const;
        if (source.delivery === "acknowledged") return { status: "already-replied", ...(source.receiptId ? { receiptId: source.receiptId } : {}) } as const;
        const sourceCurrent = () => {
          if (!options.allowed() || signal.aborted) return false;
          const current = store.source(key);
          return !!current && !current.delivery && !current.accountHeld && current.accountId === source.accountId &&
            current.senderId === source.senderId && current.conversationId === source.conversationId &&
            current.sourceText === source.sourceText && current.sourceTime === source.sourceTime;
        };
        const text = await draft(source.sourceText, signal, sourceCurrent);
        if (text === ZALO_CONTEXT_EXCEEDED) return { status: "source-too-large" } as const;
        if (!text || signal.aborted || !options.allowed()) return { status: "draft-unavailable" } as const;
        const preview = store.preview({ grantId: source.grantId, sourceId: source.sourceId }, text);
        if (!preview || preview.source.accountId !== source.accountId || preview.source.senderId !== source.senderId ||
            preview.source.conversationId !== source.conversationId || preview.source.sourceText !== source.sourceText ||
            preview.source.sourceTime !== source.sourceTime) return { status: "changed" } as const;
        used = true;
        sending = true;
        const beforeReserve = options.pollingGrantId ? async () => {
          return await verifyZaloWebhookAbsent(token, signal, options.zaloRequest) && sourceCurrent();
        } : undefined;
        return await store.send({ grantId: source.grantId, sourceId: source.sourceId, text,
          actionId: preview.actionId, digest: preview.digest }, token, signal, options.zaloRequest, beforeReserve);
      } catch {
        return { status: sending ? "unknown" : "unavailable" } as const;
      } finally { busy = false; }
    },
  };
}
