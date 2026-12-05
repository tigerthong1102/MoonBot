import { stripTwinSourceGenerations } from "./desktop-twin-revocations.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Message } from "./store.ts";
import type { RequestAuth } from "./request-auth.ts";
import type { DirectSendReceipt } from "./direct-send.ts";
import { MAX_TWIN_HISTORY_MESSAGES } from "./twin-evidence-limits.ts";

export const DESKTOP_TWIN_PROOF_SCHEMA = `
  CREATE TABLE IF NOT EXISTS desktop_twin_threads (thread TEXT PRIMARY KEY, bot TEXT NOT NULL, epoch TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS desktop_twin_sends (thread TEXT NOT NULL, message TEXT NOT NULL, epoch TEXT NOT NULL,
    digest TEXT NOT NULL, pending TEXT, PRIMARY KEY(thread, message));
  CREATE TRIGGER IF NOT EXISTS desktop_twin_changed AFTER UPDATE ON messages
  WHEN EXISTS(SELECT 1 FROM desktop_twin_sends WHERE thread=OLD.thread_id AND message=OLD.id)
    AND (OLD.thread_id != NEW.thread_id OR OLD.id != NEW.id OR OLD.role != NEW.role OR OLD.kind != NEW.kind OR OLD.text IS NOT NEW.text OR OLD.at != NEW.at
      OR CASE WHEN json_valid(OLD.json) AND json_valid(NEW.json)
        THEN json_remove(OLD.json,'$.requestPending','$.turnId') != json_remove(NEW.json,'$.requestPending','$.turnId') ELSE 1 END) BEGIN
    DELETE FROM desktop_twin_sends WHERE thread=OLD.thread_id AND message=OLD.id;
  END;
  CREATE TRIGGER IF NOT EXISTS desktop_twin_removed AFTER DELETE ON messages BEGIN
    DELETE FROM desktop_twin_sends WHERE thread=OLD.thread_id AND message=OLD.id;
  END;
  CREATE TRIGGER IF NOT EXISTS desktop_twin_inserted AFTER INSERT ON messages BEGIN
    DELETE FROM desktop_twin_sends WHERE thread=NEW.thread_id AND message=NEW.id;
  END;`;

export function stripDesktopTwinProvenance(db: DatabaseSync) {
  stripTwinSourceGenerations(db);
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name IN ('desktop_twin_threads','desktop_twin_sends') LIMIT 1").get()) return;
  db.exec("PRAGMA secure_delete=ON; DROP TRIGGER IF EXISTS desktop_twin_changed; DROP TRIGGER IF EXISTS desktop_twin_removed; DROP TRIGGER IF EXISTS desktop_twin_inserted; DROP TABLE IF EXISTS desktop_twin_sends; DROP TABLE IF EXISTS desktop_twin_threads; VACUUM");
}

type Capture = { thread: string; sendId: string; text: string; epoch: string; nonce: string; closed?: boolean; row?: Message };
const activeSend = new AsyncLocalStorage<Capture>();
const databaseIdentities = new WeakMap<DatabaseSync, number>();
let nextDatabaseIdentity = 0;
function rowDigest(row: Message): string | undefined {
  const { requestPending: _pending, turnId: _turnId, ...evidence } = row;
  const json = JSON.stringify(evidence);
  return Buffer.byteLength(json) <= 16_384 ? createHash("sha256").update(json).digest("hex") : undefined;
}
export type TwinReceiptFingerprint = { id: string; digest: string };
export function fingerprintDesktopTwinRows(rows: readonly Message[]): TwinReceiptFingerprint[] | undefined {
  if (!rows.length || rows.length > MAX_TWIN_HISTORY_MESSAGES) return;
  const result: TwinReceiptFingerprint[] = [];
  for (const row of rows) {
    const digest = rowDigest(row);
    if (!digest) return;
    result.push({ id: row.id, digest });
  }
  return result;
}

export function stageDesktopTwinRow(db: DatabaseSync, thread: string, row: Message) {
  const request = activeSend.getStore();
  if (request && !request.closed && !request.row && request.thread === thread && request.sendId === row.sendId && request.text === row.text &&
      row.kind === "text" && row.role === "user" && !row.sender && !row.queueId && !row.automated && !row.via && !row.relayed &&
      !row.aside && !row.peerAsk && !row.fromApp && !row.automation && !row.webhookPost && !row.routineRun && !row.dataContext &&
      !row.attachments?.length && !row.pointed?.length) {
    const digest = rowDigest(row);
    if (!digest) return;
    try {
      db.prepare("INSERT INTO desktop_twin_sends(thread,message,epoch,digest,pending) VALUES (?,?,?,?,?)")
        .run(thread, row.id, request.epoch, digest, request.nonce);
      request.row = row;
    } catch { /* The chat is valid without a learning receipt. */ }
  }
}

const isDesktopOwner = (auth: RequestAuth) => auth.kind === "loopback" && auth.desktopOwner === true && !auth.companionDevice && auth.trust !== "service";

export function createDesktopTwinProvenance(database: () => DatabaseSync, register?: (thread: string) => boolean) {
  function provesFingerprints(epoch: string, thread: string, rows: readonly TwinReceiptFingerprint[]): boolean {
    if (!rows.length || rows.length > MAX_TWIN_HISTORY_MESSAGES) return false;
    const query = database().prepare("SELECT message,digest FROM desktop_twin_sends WHERE thread=? AND epoch=? AND pending IS NULL AND message IN (SELECT value FROM json_each(?))");
    for (let start = 0; start < rows.length; start += 128) {
      const batch = rows.slice(start, start + 128);
      const found = query.all(thread, epoch, JSON.stringify(batch.map(row => row.id)));
      const receipts = new Map(found.map(row => [row.message, row.digest]));
      if (!batch.every(row => receipts.has(row.id) && receipts.get(row.id) === row.digest)) return false;
    }
    return true;
  }
  return {
    provesFingerprints,
    witness(): string | undefined {
      try {
        const db = database();
        let identity = databaseIdentities.get(db);
        if (!identity) { identity = ++nextDatabaseIdentity; databaseIdentities.set(db, identity); }
        const version = db.prepare("PRAGMA data_version").get()?.data_version;
        const changes = db.prepare("SELECT total_changes() AS count").get()?.count;
        if (typeof version !== "number" || typeof changes !== "number" || !Number.isSafeInteger(version) || !Number.isSafeInteger(changes)) return;
        return `${identity}:${version}:${changes}`;
      } catch { return; }
    },
    opened(auth: RequestAuth, bot: string, thread: string, currentEpoch: () => string | undefined) {
      if (!isDesktopOwner(auth)) return;
      try {
        const epoch = currentEpoch();
        if (epoch && register?.(thread) !== false) database().prepare("INSERT INTO desktop_twin_threads(thread,bot,epoch) VALUES(?,?,?) ON CONFLICT DO NOTHING").run(thread, bot, epoch);
      } catch { /* Without a receipt the conversation remains ineligible. */ }
    },
    ownsThread(epoch: string, bot: string, thread: string) {
      return Boolean(database().prepare("SELECT 1 FROM desktop_twin_threads WHERE thread=? AND bot=? AND epoch=?").get(thread, bot, epoch));
    },
    forgetThread(thread: string) {
      database().prepare("DELETE FROM desktop_twin_threads WHERE thread=?").run(thread);
      database().prepare("DELETE FROM desktop_twin_sends WHERE thread=?").run(thread);
    },
    retainEpoch(epoch?: string) {
      database().prepare("DELETE FROM desktop_twin_sends WHERE epoch IS NOT ?").run(epoch ?? null);
      database().prepare("DELETE FROM desktop_twin_threads WHERE epoch IS NOT ?").run(epoch ?? null);
    },
    async capture(auth: RequestAuth, thread: string, sendId: string, text: string, currentEpoch: () => string | undefined,
      send: () => Promise<DirectSendReceipt>): Promise<DirectSendReceipt> {
      if (!isDesktopOwner(auth)) return send();
      let epoch: string | undefined;
      try {
        epoch = currentEpoch();
        if (epoch && !database().prepare("SELECT 1 FROM desktop_twin_threads WHERE thread=? AND epoch=?").get(thread, epoch)) return send();
      } catch { return send(); }
      if (!epoch) return send();
      const request: Capture = { thread, sendId, text, epoch, nonce: randomUUID() };
      try {
        const result = await activeSend.run(request, send);
        if ("message" in result && request.row && request.row === result.message && result.threadId === thread) {
          try {
            if (epoch === currentEpoch()) database().prepare("UPDATE desktop_twin_sends SET pending=NULL WHERE thread=? AND message=? AND epoch=? AND pending=?")
              .run(thread, request.row.id, epoch, request.nonce);
          } catch { /* A failed proof write cannot undo an accepted chat message. */ }
        }
        return result;
      } finally {
        request.closed = true;
        if (request.row) {
          try { database().prepare("DELETE FROM desktop_twin_sends WHERE thread=? AND message=? AND pending=?").run(thread, request.row.id, request.nonce); } catch {}
        }
        request.row = undefined;
        request.text = "";
      }
    },
    proves(epoch: string, thread: string, rows: readonly Message[]): boolean {
      const fingerprints = fingerprintDesktopTwinRows(rows);
      return fingerprints ? provesFingerprints(epoch, thread, fingerprints) : false;
    },
  };
}
