import { createHash } from "node:crypto";
import { watch, watchFile, unwatchFile } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { containsIMessageCode, isIMessageStop, normalizeIMessageAddress, type IMessageChat, type IMessageLine } from "../../shared/imessage.ts";

export type Target = { chat: IMessageChat; guid: string; id: number; account?: string };
export type Incoming = IMessageLine & { guid: string; row: number; destination: string | null; account?: string };
export type Inbox = Omit<ReturnType<typeof messagesInbox>, "listen"> & { listen?: (wake: () => void, signal: AbortSignal) => void };
type Row = Record<string, string | number | bigint | null | Uint8Array>;
const appleEpoch = Date.UTC(2001, 0, 1);
const instant = (value: unknown) => appleEpoch + Number(value);

// Messages on recent macOS often stores text only in an NSAttributedString typedstream.
// Decode its bounded UTF-8 string, never unarchive classes from an incoming message.
export function messageText(row: Row): string | null {
  if (typeof row.text === "string" && row.text.trim()) return row.text;
  if (!(row.body instanceof Uint8Array)) return null;
  const blob = Buffer.from(row.body);
  const marker = Buffer.from("NSString\x01\x94\x84\x01+", "latin1");
  const pos = blob.indexOf(marker);
  if (pos < 0) return null;
  let at = pos + marker.length;
  let length = blob[at++];
  if (length === 0x81 && at + 2 <= blob.length) {
    length = blob.readUInt16LE(at);
    at += 2;
  } else if (length >= 0x80) return null;
  if (!length || length > 16_384 || at + length > blob.length || blob[at + length] !== 0x86) return null;
  try { return new TextDecoder("utf8", { fatal: true }).decode(blob.subarray(at, at + length)); }
  catch { return null; }
}

function target(db: DatabaseSync, id: number): Target | null {
  const row = db.prepare(`SELECT guid, display_name AS name, chat_identifier AS identifier, service_name AS service
    FROM chat WHERE ROWID = ?`).get(id);
  if (!row || typeof row.guid !== "string" || !/^(iMessage|any);[+-];[^;\r\n]{1,256}$/.test(row.guid) ||
      !["iMessage", "any"].includes(String(row.service))) return null;
  const [, kind, identifier] = row.guid.split(";");
  if (identifier !== row.identifier) return null;
  const group = kind === "+";
  const members = db.prepare(`SELECT h.id FROM chat_handle_join j JOIN handle h ON h.ROWID=j.handle_id
    WHERE j.chat_id=? ORDER BY h.id LIMIT 33`).all(id).map(r => String(r.id));
  const addresses = members.map(normalizeIMessageAddress);
  if (addresses.some((value, i) => value !== members[i]!.toLowerCase()) || members.length > 32 ||
      new Set(addresses).size !== members.length || (group ? members.length < 2 : members.length !== 1 || members[0] !== row.identifier)) return null;
  const last = db.prepare(`SELECT m.service, m.is_from_me, m.is_read, CAST(m.date / 1000000 AS INTEGER) AS stamp
    FROM chat_message_join j JOIN message m ON m.ROWID=j.message_id
    WHERE j.chat_id=? AND m.item_type=0 ORDER BY j.message_id DESC LIMIT 1`).get(id);
  if (last?.service !== "iMessage") return null;
  const key = createHash("sha256").update(JSON.stringify([id, row.guid, members])).digest("hex");
  const name = group && typeof row.name === "string" ? row.name.slice(0, 100) : "";
  return { id, guid: row.guid, chat: { key, name, members, group, unread: !last.is_from_me && !last.is_read, at: instant(last.stamp) } };
}

function requireSame(db: DatabaseSync, pinned: Target) {
  const now = target(db, pinned.id);
  if (!now || now.chat.key !== pinned.chat.key) throw new Error("chat_changed");
  return now;
}

function lastMessageRow(db: DatabaseSync): number {
  return Number(db.prepare("SELECT MAX(ROWID) AS last FROM message").get()?.last ?? 0);
}

function rows(db: DatabaseSync, pinned: Target, cursor?: number) {
  requireSame(db, pinned);
  if (cursor !== undefined && cursor > lastMessageRow(db)) throw new Error("chat_changed");
  const columns = db.prepare("PRAGMA table_info(message)").all().map(r => r.name);
  const filters = ["date_retracted", "date_edited", "is_deleted"].filter(name => columns.includes(name))
    .map(name => `AND COALESCE(m.` + name + ", 0) = 0").join(" ");
  const recipient = columns.includes("destination_caller_id") ? "m.destination_caller_id" : "NULL";
  const account = columns.includes("account_guid") ? "m.account_guid" : "NULL";
  const order = cursor === undefined ? "DESC LIMIT 80" : "ASC LIMIT 257";
  const records = db.prepare(`SELECT m.ROWID AS row, m.guid, CAST(m.date / 1000000 AS INTEGER) AS stamp, m.is_from_me, h.id AS sender, ${recipient} AS destination,
      ${account} AS account,
      CASE WHEN length(m.text)<=16384 THEN m.text END AS text,
      CASE WHEN length(m.attributedBody)<=65536 THEN m.attributedBody END AS body
    FROM chat_message_join j JOIN message m ON m.ROWID=j.message_id LEFT JOIN handle h ON m.handle_id=h.ROWID
    WHERE j.chat_id=? AND j.message_id>? AND m.service='iMessage' AND m.item_type=0
      AND COALESCE(m.associated_message_type,0)=0 ` + filters + " ORDER BY j.message_id " + order).all(pinned.id, cursor ?? 0);
  // An incomplete snapshot could hide a later STOP. Suspend before using any of it.
  if (cursor !== undefined && records.length > 256) throw new Error("chat_backlog");
  const lines: Incoming[] = [];
  for (const row of records) {
    const text = messageText(row);
    const from = row.is_from_me === 1 ? null : String(row.sender);
    if (!text?.trim() || text.includes("\ufffc") || typeof row.guid !== "string" || !row.guid ||
        (from !== null && !pinned.chat.members.includes(from))) continue;
    const destination = typeof row.destination === "string" ? normalizeIMessageAddress(row.destination.replace(/^(?:tel:|mailto:|[EP]:)/i, "")) : null;
    lines.push({ text, from, destination, row: Number(row.row), guid: row.guid, at: instant(row.stamp),
      ...(typeof row.account === "string" && row.account ? { account: row.account } : {}) });
  }
  return { lines, cursor: Number(records.at(-1)?.row ?? cursor ?? 0) };
}

export function messagesInbox(file = join(homedir(), "Library/Messages/chat.db")) {
  function read<T>(fn: (db: DatabaseSync) => T): T {
    const db = new DatabaseSync(file, { readOnly: true, timeout: 100 });
    try {
      db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN");
      return fn(db);
    } finally { db.close(); }
  }
  return {
    listen(wake: () => void, signal: AbortSignal) {
      // macOS can coalesce directory changes until SQLite closes its WAL. Follow the file itself,
      // and also detect replacements/checkpoints without holding chat.db or its journal open.
      const wal = file + "-wal";
      const changed = () => { if (!signal.aborted) wake(); };
      try {
        const changes = watch(wal, { persistent: false, signal }, changed);
        changes.on("error", () => changes.close());
      } catch { /* The WAL need not exist at session start. */ }
      watchFile(wal, { persistent: false, interval: 180 }, changed);
      signal.addEventListener("abort", () => unwatchFile(wal, changed), { once: true });
      // A commit can land after the cursor read but before the watchers establish their baseline.
      changed();
    },
    watermark: () => read(lastMessageRow),
    recent: () => read(db => {
      const ids = db.prepare(`SELECT DISTINCT chat_id FROM (SELECT chat_id FROM chat_message_join ORDER BY message_id DESC LIMIT 2500)
        LIMIT 100`).all();
      return ids.flatMap(({ chat_id }) => target(db, Number(chat_id)) ?? []).sort((a,b) => b.chat.at - a.chat.at);
    }),
    direct: (address: string) => read(db => {
      const ids = db.prepare(`SELECT ROWID AS id FROM chat WHERE chat_identifier = ? COLLATE NOCASE
        AND service_name IN ('iMessage', 'any') AND (guid LIKE 'iMessage;-;%' OR guid LIKE 'any;-;%') LIMIT 9`).all(address);
      if (ids.length > 8) return [];
      return ids.flatMap(row => target(db, Number(row.id)) ?? []);
    }),
    recentLines: (item: Target) => read(db => rows(db, item).lines),
    history: (item: Target) => read(db => rows(db, item).lines.reverse().filter(line => !containsIMessageCode(line.text))
      .map(({ from, at, text }) => ({ from, at, text }))),
    verify: (item: Target) => read(db => requireSame(db, item)),
    start: (item: Target, reviewedCursor?: number) => read(db => {
      if (reviewedCursor === undefined) requireSame(db, item);
      else if (rows(db, item, reviewedCursor).lines.some(line => line.from && isIMessageStop(line.text))) throw new Error("stopped");
      return lastMessageRow(db);
    }),
    poll: (item: Target, cursor: number) => read(db => rows(db, item, cursor)),
  };
}
