import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { messagesInbox, messageText } from "./inbox.ts";

const appleEpoch = Date.UTC(2001, 0, 1);
export type SmsLine = { id: string; from: string; at: number; text: string };
export type SmsSource = {
  access?(): "ready" | "unavailable" | "unsupported";
  watermark(): number;
  listen(wake: () => void, signal: AbortSignal): void;
  read(destination: string, senders: string[], cursor: number): { cursor: number; lines: SmsLine[] };
};

export function forwardedSms(file = join(homedir(), "Library/Messages/chat.db")): SmsSource {
  const { listen, watermark } = messagesInbox(file);
  return { listen, watermark, access() {
    // Prepare a zero-row query to check both file access and the schema. Never inspect a conversation here.
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(file, { readOnly: true, timeout: 120 });
      db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON");
      db.prepare(`SELECT m.guid, m.date, m.text, m.attributedBody, m.destination_caller_id, m.service, m.is_from_me,
        m.item_type, m.associated_message_type, h.id, c.guid, c.chat_identifier, c.service_name, k.handle_id
        FROM message m JOIN handle h ON h.ROWID=m.handle_id JOIN chat_message_join j ON m.ROWID=j.message_id
        JOIN chat c ON c.ROWID=j.chat_id JOIN chat_handle_join k ON k.chat_id=c.ROWID LIMIT 0`).all();
      return "ready";
    } catch (error) {
      return (error as { errcode?: number }).errcode === 1 ? "unsupported" : "unavailable";
    } finally { db?.close(); }
  }, read(destination, senders, cursor) {
    const db = new DatabaseSync(file, { readOnly: true, timeout: 120 });
    try {
      db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN");
      const last = Number(db.prepare("SELECT MAX(ROWID) AS n FROM message").get()?.n ?? 0);
      if (cursor > last || !Number.isSafeInteger(last) || !senders.length || senders.length > 12) throw new Error("sms_source_changed");
      const columns = db.prepare("PRAGMA table_info(message)").all().map(r => r.name);
      const exclusions = ["date_retracted","date_edited","is_deleted","cache_has_attachments"].filter(c => columns.includes(c))
        .map(c => " AND COALESCE(m." + c + ",0)=0").join("");
      // Only direct texts for the exact receiving line. Reject ambiguous SIMs, groups and outgoing echoes.
      const rows = db.prepare(`SELECT m.guid, h.id AS sender, CAST(m.date / 1000000 AS INTEGER) AS stamp,
        CASE WHEN length(m.text)<=1600 THEN m.text END AS text,
        CASE WHEN length(m.attributedBody)<=16384 THEN m.attributedBody END AS body
        FROM message m JOIN handle h ON h.ROWID=m.handle_id
        JOIN chat_message_join j ON j.message_id=m.ROWID JOIN chat c ON c.ROWID=j.chat_id
        WHERE m.ROWID>? AND m.ROWID<=? AND m.service='SMS' AND m.is_from_me=0 AND m.item_type=0
          AND COALESCE(m.associated_message_type,0)=0 AND h.id IN (${senders.map(() => "?").join(",")})
          AND m.destination_caller_id IN (?, ?, ?) AND c.chat_identifier=h.id AND c.service_name IN ('SMS','any')
          AND c.guid IN ('SMS;-;' || h.id,'any;-;' || h.id)
          AND (SELECT COUNT(*) FROM chat_message_join k WHERE k.message_id=m.ROWID)=1
          AND (SELECT COUNT(*) FROM chat_handle_join k WHERE k.chat_id=c.ROWID)=1
          AND EXISTS(SELECT 1 FROM chat_handle_join k WHERE k.chat_id=c.ROWID AND k.handle_id=m.handle_id)
          ${exclusions} ORDER BY m.ROWID LIMIT 257`).all(cursor, last, ...senders, destination, "tel:" + destination, "P:" + destination);
      if (rows.length > 256) throw new Error("sms_backlog");
      const lines: SmsLine[] = [];
      for (const row of rows) {
        const text = messageText(row);
        if (typeof row.guid === "string" && row.guid && typeof row.sender === "string" && text && text.length <= 1600) {
          lines.push({ id: row.guid, at: appleEpoch + Number(row.stamp), from: row.sender, text });
        }
      }
      return { cursor: last, lines };
    } finally { db.close(); }
  } };
}
