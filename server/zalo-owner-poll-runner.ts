import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { createZaloInbox } from "./zalo-inbox.ts";
import { createZaloOfficialReader, receiveOfficialIntoInbox, ZaloOfficialError } from "./zalo-official.ts";
import { createZaloOwnerLocalReply } from "./zalo-owner-local-reply.ts";
import { startZaloLocalServer } from "./zalo-owner-local-server.ts";
import { zaloSendLedger } from "./zalo-send-receipts.ts";
import { zaloWrite } from "./zalo-write.ts";

const active = new Set<string>();

async function runZaloOwnerPollInner(options: {
  db: DatabaseSync;
  accountId: string;
  grantId: string;
  owner: { senderId: string; conversationId: string };
  token: string;
  model: string;
  allowed: () => boolean;
  signal: AbortSignal;
  zaloRequest?: typeof fetch;
  localRequest?: typeof fetch;
  startLocalServer?: typeof startZaloLocalServer;
  now?: () => number;
}) {
  if (active.has(options.accountId)) return "busy" as const;
  if (options.db.isTransaction) return "unavailable" as const;
  const inbox = createZaloInbox(options.db, options.now);
  const ledger = zaloSendLedger(options.db, options.accountId);
  options.db.exec(`CREATE TABLE IF NOT EXISTS zalo_owner_auto_queue (
    grantId TEXT NOT NULL REFERENCES zalo_grants ON DELETE CASCADE, sourceId TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending', PRIMARY KEY(grantId,sourceId));
    CREATE TABLE IF NOT EXISTS zalo_owner_auto_lease (
      accountId TEXT PRIMARY KEY, grantId TEXT NOT NULL REFERENCES zalo_grants ON DELETE CASCADE, nonce TEXT NOT NULL, until INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS zalo_forget_auto_queue AFTER DELETE ON zalo_events BEGIN
      DELETE FROM zalo_owner_auto_queue WHERE grantId=OLD.grantId AND sourceId=OLD.messageId;
    END`);
  const queueColumns = options.db.prepare("PRAGMA table_info(zalo_owner_auto_queue)").all();
  if (!queueColumns.some(column => column.name === "state")) {
    options.db.exec("ALTER TABLE zalo_owner_auto_queue ADD COLUMN state TEXT NOT NULL DEFAULT 'pending'");
  }
  options.db.exec("CREATE INDEX IF NOT EXISTS zalo_owner_auto_pending ON zalo_owner_auto_queue(grantId,state)");
  const now = options.now ?? Date.now;
  const scopeAllowed = () => {
    const grant = inbox.grant(options.grantId);
    return process.env.STARTUPBOT_ZALO_OFFICIAL_PILOT === "1" && options.allowed() && !options.signal.aborted && grant?.adapter === "official" &&
      grant.accountId === options.accountId && grant.senderId === options.owner.senderId &&
      grant.conversationId === options.owner.conversationId && grant.conversationType === "direct";
  };
  const nonce = randomUUID();
  let claimed: "disabled" | "busy" | "claimed";
  try {
    claimed = zaloWrite(options.db, () => {
      if (!scopeAllowed()) return "disabled";
      const time = now();
      if (options.db.prepare("SELECT 1 FROM zalo_poll_leases WHERE accountId=? AND until>?")
        .get(options.accountId, time)) return "busy";
      const lease = options.db.prepare(`INSERT INTO zalo_owner_auto_lease VALUES(?,?,?,?) ON CONFLICT(accountId)
        DO UPDATE SET grantId=excluded.grantId,nonce=excluded.nonce,until=excluded.until WHERE zalo_owner_auto_lease.until<=?`)
        .run(options.accountId, options.grantId, nonce, time + 180_000, time);
      return lease.changes === 1 ? "claimed" : "busy";
    });
  } catch { return "unavailable" as const; }
  if (claimed !== "claimed") return claimed;
  const matches = () => scopeAllowed() && !!options.db.prepare(
    "SELECT 1 FROM zalo_owner_auto_lease WHERE accountId=? AND nonce=? AND until>?"
  ).get(options.accountId, nonce, now());
  active.add(options.accountId);
  try {
    const reader = createZaloOfficialReader(options.accountId, options.token, options.zaloRequest);
    while (matches()) {
      const time = now();
      if (options.db.prepare("UPDATE zalo_owner_auto_lease SET until=? WHERE accountId=? AND nonce=? AND until>?")
        .run(time + 180_000, options.accountId, nonce, time).changes !== 1) return "disabled" as const;
      inbox.read(options.grantId, 1);
      if (ledger.held()) return "unknown" as const;
      const pending = options.db.prepare(`SELECT sourceId FROM zalo_owner_auto_queue
        WHERE grantId=? AND state='pending' ORDER BY rowid LIMIT 1`).get(options.grantId);
      if (typeof pending?.sourceId === "string") {
        const status = await reader.probe(options.signal);
        if (!matches()) return "disabled" as const;
        if (status.webhookConfigured !== false) return "unavailable" as const;
        const reply = createZaloOwnerLocalReply({ db: options.db, accountId: options.accountId, owner: options.owner,
          pollingGrantId: options.grantId, allowed: matches, model: options.model, now: options.now,
          localRequest: options.localRequest, zaloRequest: options.zaloRequest, startLocalServer: options.startLocalServer });
        const result = await reply.replyOnce({ grantId: options.grantId, sourceId: pending.sourceId }, options.token, options.signal);
        if (options.db.isTransaction) return result.status;
        if (result.status === "source-too-large") {
          const marked = zaloWrite(options.db, () => {
            if (!matches()) return false;
            return options.db.prepare("UPDATE zalo_owner_auto_queue SET state='oversized' WHERE grantId=? AND sourceId=? AND state='pending'")
              .run(options.grantId, pending.sourceId).changes === 1;
          });
          if (!marked) return "disabled";
          continue;
        }
        if (result.status !== "acknowledged" && result.status !== "already-replied") return result.status;
        options.db.prepare("DELETE FROM zalo_owner_auto_queue WHERE grantId=? AND sourceId=?").run(options.grantId, pending.sourceId);
        await delay(1000, undefined, { signal: options.signal });
        continue;
      }
      const receipt = await receiveOfficialIntoInbox(reader, inbox, options.grantId, options.signal, event => {
        options.db.prepare("INSERT OR IGNORE INTO zalo_owner_auto_queue(grantId,sourceId) VALUES(?,?)")
          .run(options.grantId, event.messageId);
      }, matches, true, nonce);
      if (!matches()) return "disabled" as const;
      if (receipt !== "persisted" && receipt !== "idle" && receipt !== "ignored" && receipt !== "duplicate" && receipt !== "expired" && receipt !== "erased") {
        return receipt;
      }
      if (receipt !== "persisted") await delay(1000, undefined, { signal: options.signal });
    }
    return "disabled" as const;
  } catch (error) {
    if (error instanceof ZaloOfficialError && error.code === "receipt-unknown") return "receipt-unknown" as const;
    if (error instanceof ZaloOfficialError && error.code === "poll-in-progress") return "busy" as const;
    return options.signal.aborted ? "disabled" as const : "unavailable" as const;
  } finally {
    try { if (!options.db.isTransaction) options.db.prepare("DELETE FROM zalo_owner_auto_lease WHERE accountId=? AND nonce=?").run(options.accountId, nonce); }
    catch {}
    finally { active.delete(options.accountId); }
  }
}

export async function runZaloOwnerPoll(options: Parameters<typeof runZaloOwnerPollInner>[0]) {
  try { return await runZaloOwnerPollInner(options); }
  catch { return options.signal.aborted ? "disabled" as const : "unavailable" as const; }
}
