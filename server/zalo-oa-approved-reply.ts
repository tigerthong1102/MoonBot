import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { verifyZaloOaIdentity } from "./zalo-oa-identity.ts";
import { claimZaloSendAccount, zaloSendLedger } from "./zalo-send-receipts.ts";
import { zaloWrite } from "./zalo-write.ts";

type Source = { grantId: string; sourceId: string; senderId: string; sourceTime: number; sourceExpires: number; sourceText: string };
type ActionInput = { grantId: string; sourceId: string; actionId: string; digest: string; text: string };
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const id = /^[0-9]{1,32}$/;

/** Owner-approved OA replies. The caller gates live use and supplies credentials only in the server. */
export function createZaloOaApprovedReply(db: DatabaseSync, appId: string, accountId: string, allowed: () => boolean,
  now = Date.now) {
  if (!id.test(appId) || !id.test(accountId)) throw Error("invalid-scope");
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS zalo_oa_reply_actions (
      grantId TEXT REFERENCES zalo_grants ON DELETE CASCADE, sourceId TEXT, actionId TEXT NOT NULL UNIQUE,
      digest TEXT NOT NULL, expires INTEGER NOT NULL, state TEXT NOT NULL, receiptId TEXT, PRIMARY KEY(grantId,sourceId));
    CREATE TRIGGER IF NOT EXISTS zalo_oa_forget_reply AFTER DELETE ON zalo_events BEGIN
      DELETE FROM zalo_oa_reply_actions WHERE grantId=OLD.grantId AND sourceId=OLD.messageId;
    END`);
  const ledger = zaloSendLedger(db, accountId);
  function source(grantId: string, sourceId: string) {
    if (!allowed()) return;
    return db.prepare(`SELECT g.grantId,e.messageId AS sourceId,g.senderId,e.timestamp AS sourceTime,
      e.expires AS sourceExpires,e.text AS sourceText FROM zalo_grants g
      JOIN zalo_events e ON e.grantId=g.grantId AND e.accountId=g.accountId AND e.conversationId=g.conversationId
      JOIN zalo_oa_endpoints b ON b.accountId=g.accountId
      WHERE b.appId=? AND g.accountId=? AND g.grantId=? AND e.messageId=? AND g.adapter='oa' AND e.adapter='oa'
        AND g.conversationType='direct' AND e.conversationType='direct' AND e.direction='incoming'
        AND g.senderId=g.conversationId AND e.expires>? AND e.timestamp>=g.since`).get(appId, accountId, grantId, sourceId, now()) as Source | undefined;
  }
  const digest = (actionId: string, row: Source, text: string, expires: number) => hash([
    "oa-approved-reply-v1", appId, accountId, actionId, row.grantId, row.sourceId, row.senderId,
    row.sourceTime, hash(row.sourceText), text, expires,
  ]);
  function checked(input: ActionInput) {
    const row = source(input.grantId, input.sourceId);
    const action = db.prepare("SELECT actionId,digest,expires,state FROM zalo_oa_reply_actions WHERE grantId=? AND sourceId=?")
      .get(input.grantId, input.sourceId) as { actionId: string; digest: string; expires: number; state: string } | undefined;
    if (!row || !action || ledger.held() || action.state !== "pending" || action.expires <= now() || action.actionId !== input.actionId ||
      action.digest !== input.digest || digest(action.actionId, row, input.text, action.expires) !== action.digest) return;
    return row;
  }
  return {
    preview(grantId: string, sourceId: string, text: string) {
      if (!text.trim() || text.length > 2000 || /[\p{Cf}\p{Cs}]/u.test(text) ||
        Array.from(text).some(c => c !== "\n" && c !== "\t" && /\p{Cc}/u.test(c))) return;
      return zaloWrite(db, () => {
        const row = source(grantId, sourceId);
        if (!row || ledger.held()) return;
        const prior = db.prepare("SELECT state FROM zalo_oa_reply_actions WHERE grantId=? AND sourceId=?").get(grantId, sourceId) as { state: string } | undefined;
        if (prior && prior.state !== "pending") return;
        const actionId = randomUUID(), expires = Math.min(row.sourceExpires, now() + 5 * 60_000);
        const proof = digest(actionId, row, text, expires);
        db.prepare(`INSERT OR REPLACE INTO zalo_oa_reply_actions(grantId,sourceId,actionId,digest,expires,state)
          VALUES(?,?,?,?,?,'pending')`).run(grantId, sourceId, actionId, proof, expires);
        return { actionId, digest: proof, expires, text, source: row };
      });
    },
    async send(input: ActionInput, token: string, signal: AbortSignal, request: typeof fetch = fetch) {
      if (db.isTransaction || signal.aborted || !checked(input)) return { state: "changed" } as const;
      try { await verifyZaloOaIdentity(accountId, token, signal, request); }
      catch { return { state: "identity-failed" } as const; }
      if (db.isTransaction || signal.aborted) return { state: "changed" } as const;
      const reserved = zaloWrite(db, () => {
        const row = checked(input);
        if (!row || signal.aborted) return;
        const lease = claimZaloSendAccount(db, accountId, now(), now() + 15_000);
        if (!lease) return;
        const confirm = lease.arm(row.senderId, row.senderId, row.sourceId, now());
        if (!confirm) { lease.release(); return; }
        db.prepare("UPDATE zalo_oa_reply_actions SET state='unknown' WHERE actionId=?").run(input.actionId);
        return { ...lease, confirm, senderId: row.senderId };
      });
      if (!reserved) return { state: "changed" } as const;
      try {
        const response = await request("https://openapi.zalo.me/v3.0/oa/message/cs", { method: "POST", redirect: "error",
          headers: { "content-type": "application/json", access_token: token },
          body: JSON.stringify({ recipient: { user_id: reserved.senderId }, message: { text: input.text, quote_message_id: input.sourceId } }),
          signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
        if (!response.ok || !response.body) { await response.body?.cancel().catch(() => {}); throw Error(); }
        const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
        try { for (;;) { const part = await reader.read(); if (part.done) break; size += part.value.length; if (size > 16384) throw Error(); chunks.push(part.value); } }
        finally { await reader.cancel().catch(() => {}); }
        const result = z.object({ error: z.literal(0), data: z.object({ message_id: z.string().min(1).max(256).regex(/^[^\p{C}\s]+$/u), user_id: z.string() }) })
          .parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))));
        if (result.data.user_id !== reserved.senderId || db.isTransaction) throw Error();
        const saved = zaloWrite(db, () => {
          const updated = db.prepare("UPDATE zalo_oa_reply_actions SET state='acknowledged',receiptId=? WHERE actionId=? AND state='unknown'")
            .run(result.data.message_id, input.actionId).changes === 1;
          if (updated) reserved.confirm();
          return updated;
        });
        return saved ? { state: "acknowledged" } as const : { state: "unknown" } as const;
      } catch { return { state: "unknown" } as const; }
      finally { reserved.release(); }
    },
  };
}
