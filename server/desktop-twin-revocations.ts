import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { messageFileIdentity } from "./desktop-twin-database-identity.ts";

const table = "twin_source_generations";
const mark = (thread: string) => `UPDATE ${table} SET dirty=1 WHERE thread=${thread};`;
const events = [
  ["removed", "BEFORE DELETE ON messages", mark("OLD.thread_id")],
  ["changed", "BEFORE UPDATE ON messages", mark("OLD.thread_id") + mark("NEW.thread_id")],
  ["replaced", "BEFORE INSERT ON messages", mark("NEW.thread_id") + `UPDATE ${table} SET dirty=1 WHERE thread IN
    (SELECT thread_id FROM messages WHERE (thread_id=NEW.thread_id AND id=NEW.id) OR (NEW.rowid!=-1 AND rowid=NEW.rowid));`],
  ["leaf_added", "BEFORE INSERT ON thread_state", mark("NEW.thread_id")],
  ["leaf_changed", "BEFORE UPDATE ON thread_state WHEN NEW.active_leaf_id IS NOT OLD.active_leaf_id", mark("OLD.thread_id") + mark("NEW.thread_id")],
  ["leaf_removed", "BEFORE DELETE ON thread_state", mark("OLD.thread_id")],
  ["receipt_removed", "BEFORE DELETE ON desktop_twin_sends WHEN OLD.pending IS NULL", mark("OLD.thread")],
  ["receipt_changed", "BEFORE UPDATE ON desktop_twin_sends WHEN OLD.pending IS NULL", mark("OLD.thread")],
  ["owner_removed", "BEFORE DELETE ON desktop_twin_threads", mark("OLD.thread")],
  ["owner_changed", "BEFORE UPDATE ON desktop_twin_threads", mark("OLD.thread")],
] as const;

export function stripTwinSourceGenerations(db: DatabaseSync) {
  for (const [name] of events) db.exec(`DROP TRIGGER IF EXISTS twin_source_${name}`);
  db.exec(`DROP TABLE IF EXISTS ${table}`);
}

export function createTwinSourceGenerations(folder: string, transactionToken: () => string | undefined) {
  const file = join(folder, "revocations.sqlite");
  const marker = join(folder, "revocations.id");
  let ledger: DatabaseSync | undefined, identity: string | undefined, markerIdentity: string | undefined;
  function openLedger(create: boolean) {
    if (ledger) {
      if (!identity || identity !== messageFileIdentity(file) || markerIdentity !== messageFileIdentity(marker)) throw new Error("Twin source revocation history changed");
      return ledger;
    }
    const fresh = !existsSync(file) && !existsSync(marker);
    if (fresh && create) {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      writeFileSync(marker, randomUUID(), { flag: "wx", flush: true, mode: 0o600 });
    } else if (!existsSync(file) || !existsSync(marker)) throw new Error("Missing Twin source revocation history");
    if (!lstatSync(folder).isDirectory() || !lstatSync(marker).isFile() || (!fresh && !lstatSync(file).isFile())) throw new Error("Invalid Twin source revocation files");
    markerIdentity = messageFileIdentity(marker);
    if (!markerIdentity) throw new Error("Unknown Twin source revocation identity");
    const id = readFileSync(marker, "utf8");
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("Invalid Twin source revocation history");
    const before = messageFileIdentity(file);
    const db = new DatabaseSync(file);
    try {
      chmodSync(file, 0o600);
      identity = messageFileIdentity(file);
      if (!identity || (!fresh && identity !== before)) throw new Error("Twin source revocation history changed");
      db.exec("PRAGMA busy_timeout=1000; PRAGMA synchronous=FULL");
      if (fresh) {
        db.exec("CREATE TABLE store_id(id TEXT PRIMARY KEY); CREATE TABLE generations(key TEXT PRIMARY KEY, token TEXT NOT NULL)");
        db.prepare("INSERT INTO store_id VALUES(?)").run(id);
      }
      if (db.prepare("SELECT id FROM store_id").get()?.id !== id) throw new Error("Mismatched Twin source revocation history");
      ledger = db;
      return db;
    } catch (cause) { db.close(); throw cause; }
  }
  const key = (thread: string) => createHash("sha256").update(thread).digest("hex");
  const tokenFor = (db: DatabaseSync, id: string) => db.prepare("SELECT token FROM generations WHERE key=?").get(id)?.token;
  function install(db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS ${table}(thread TEXT PRIMARY KEY, token TEXT NOT NULL, dirty INTEGER NOT NULL DEFAULT 0)`);
    for (const [name, event, sql] of events) db.exec(`CREATE TRIGGER IF NOT EXISTS twin_source_${name} ${event} BEGIN ${sql} END`);
    db.function("twin_next_source_generation", (thread, previous) => {
      if (typeof thread !== "string" || typeof previous !== "string") throw new Error("Invalid Twin source revision");
      const next = transactionToken() ?? randomUUID();
      if (previous === next) return previous;
      const id = key(thread), db = openLedger(false);
      const result = db.prepare("UPDATE generations SET token=? WHERE key=? AND token=?").run(next, id, previous);
      return result.changes === 1 ? next : previous;
    });
    db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS twin_source_commit AFTER UPDATE OF dirty ON main.${table}
      WHEN NEW.dirty=1 BEGIN
        UPDATE ${table} SET token=twin_next_source_generation(OLD.thread,OLD.token), dirty=0 WHERE thread=OLD.thread;
      END`);
  }
  function current(db: DatabaseSync, thread: string) {
    try {
      const row = db.prepare(`SELECT token,dirty FROM ${table} WHERE thread=?`).get(thread);
      const registry = openLedger(!row), id = key(thread);
      const expected = tokenFor(registry, id);
      if (!row) {
        if (expected !== undefined) return false;
        const token = randomUUID();
        if (registry.prepare("INSERT OR IGNORE INTO generations VALUES(?,?)").run(id, token).changes !== 1) return false;
        db.prepare(`INSERT INTO ${table}(thread,token) VALUES(?,?)`).run(thread, token);
        return true;
      }
      if (!expected || row.token !== expected) return false;
      if (row.dirty) {
        db.prepare(`UPDATE ${table} SET dirty=1 WHERE thread=?`).run(thread);
        const observed = db.prepare(`SELECT token,dirty FROM ${table} WHERE thread=?`).get(thread);
        return observed?.dirty === 0 && observed.token === tokenFor(registry, id);
      }
      return true;
    } catch { return false; }
  }
  return { install, current, close() { ledger?.close(); ledger = undefined; } };
}
