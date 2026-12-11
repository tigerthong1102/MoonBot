import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { messageFileIdentity } from "./desktop-twin-database-identity.ts";

const table = "twin_source_generations";
const oldThread = "SELECT OLD.thread_id AS id";
const newThread = "SELECT NEW.thread_id AS id";
const receiptThread = "SELECT OLD.thread AS id";
const changedReceiptThread = receiptThread + " UNION SELECT NEW.thread AS id";
const inserted = (name: string, column: string) => `SELECT NEW.${column} AS id UNION SELECT ${column} FROM ${name} WHERE NEW.rowid!=-1 AND rowid=NEW.rowid`;
const events = [
  ["removed", "BEFORE DELETE ON messages", oldThread],
  ["changed", "BEFORE UPDATE ON messages", oldThread + " UNION " + newThread],
  ["replaced", "BEFORE INSERT ON messages", inserted("messages", "thread_id")],
  ["leaf_added", "BEFORE INSERT ON thread_state", inserted("thread_state", "thread_id")],
  ["leaf_changed", "BEFORE UPDATE ON thread_state WHEN NEW.active_leaf_id IS NOT OLD.active_leaf_id", oldThread + " UNION " + newThread],
  ["leaf_removed", "BEFORE DELETE ON thread_state", oldThread],
  ["receipt_inserted", "BEFORE INSERT ON desktop_twin_sends", inserted("desktop_twin_sends", "thread")],
  ["owner_inserted", "BEFORE INSERT ON desktop_twin_threads", inserted("desktop_twin_threads", "thread")],
  ["receipt_removed", "BEFORE DELETE ON desktop_twin_sends WHEN OLD.pending IS NULL", receiptThread],
  ["receipt_changed", "BEFORE UPDATE ON desktop_twin_sends", changedReceiptThread],
  ["owner_removed", "BEFORE DELETE ON desktop_twin_threads", receiptThread],
  ["owner_changed", "BEFORE UPDATE ON desktop_twin_threads", changedReceiptThread],
] as const;

function triggerDefinition(name: string, event: string, threads: string) {
  return `CREATE TRIGGER twin_source_${name} ${event} BEGIN UPDATE ${table} SET dirty=1 WHERE thread IN (${threads}); END`;
}

export function stripTwinSourceGenerations(db: DatabaseSync) {
  for (const [name] of events) db.exec(`DROP TRIGGER IF EXISTS twin_source_${name}`);
  db.exec(`DROP TABLE IF EXISTS ${table}`);
}

export function createTwinSourceGenerations(folder: string, transactionToken: () => string | undefined) {
  const marker = join(folder, "revocations.id");
  type PrivateFile = { path: string; schema: string; handle?: DatabaseSync; identity?: string; markerIdentity?: string };
  const primary: PrivateFile = { path: join(folder, "revocations.sqlite"), schema: "CREATE TABLE generations(key TEXT PRIMARY KEY, token TEXT NOT NULL); PRAGMA user_version=1" };
  const quarantine: PrivateFile = { path: join(folder, "revocations-quarantine.sqlite"), schema: "CREATE TABLE withdrawn(key TEXT PRIMARY KEY)" };
  function open(store: PrivateFile, fresh = false) {
    if (store.handle) {
      if (store.identity !== messageFileIdentity(store.path) || store.markerIdentity !== messageFileIdentity(marker)) throw new Error("Twin source revocation history changed");
      return store.handle;
    }
    if (!lstatSync(folder).isDirectory() || !lstatSync(marker).isFile() || (!fresh && !lstatSync(store.path).isFile())) throw new Error("Invalid Twin source revocation files");
    const markerIdentity = messageFileIdentity(marker), id = readFileSync(marker, "utf8");
    if (!markerIdentity || !/^[a-f0-9-]{36}$/.test(id)) throw new Error("Invalid Twin source revocation identity");
    const before = messageFileIdentity(store.path), db = new DatabaseSync(store.path);
    try {
      chmodSync(store.path, 0o600);
      const identity = messageFileIdentity(store.path);
      if (!identity || (!fresh && identity !== before)) throw new Error("Twin source revocation history changed");
      // Reuse the empty rollback journal: each independently durable revocation otherwise creates and deletes a file.
      db.exec("PRAGMA busy_timeout=1000; PRAGMA journal_mode=TRUNCATE; PRAGMA synchronous=FULL");
      if (fresh) {
        db.exec("CREATE TABLE store_id(id TEXT PRIMARY KEY); " + store.schema);
        db.prepare("INSERT INTO store_id VALUES(?)").run(id);
      }
      if (db.prepare("SELECT id FROM store_id").get()?.id !== id) throw new Error("Mismatched Twin source revocation history");
      Object.assign(store, { identity, markerIdentity, handle: db });
      return db;
    } catch (cause) { db.close(); throw cause; }
  }
  function registry(create: boolean) {
    if (create && !existsSync(marker) && !existsSync(primary.path) && !existsSync(quarantine.path)) {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      writeFileSync(marker, randomUUID(), { flag: "wx", flush: true, mode: 0o600 });
      open(quarantine, true);
      return open(primary, true);
    }
    const db = open(primary);
    const version = db.prepare("PRAGMA user_version").get()?.user_version;
    if (version === 0) {
      open(quarantine, !existsSync(quarantine.path));
      db.exec("PRAGMA user_version=1");
    } else if (version !== 1) throw new Error("Unsupported Twin source revocation history");
    return db;
  }
  const key = (thread: string) => createHash("sha256").update(thread).digest("hex");
  const tokenFor = (db: DatabaseSync, id: string) => db.prepare("SELECT token FROM generations WHERE key=?").get(id)?.token;
  function withdraw(id: string) {
    open(quarantine).prepare("INSERT OR IGNORE INTO withdrawn VALUES(?)").run(id);
    return "withdrawn";
  }
  const watching = new WeakSet<DatabaseSync>();
  function watchUnbound(db: DatabaseSync) {
    if (watching.has(db)) return;
    db.function("twin_check_unbound_write", (thread) => {
      if (typeof thread !== "string") throw new Error("Invalid Twin source");
      const id = key(thread);
      try { if (tokenFor(open(primary), id) === undefined) return 0; } catch {}
      withdraw(id);
      return 1;
    });
    for (const [name, event, threads] of events) db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS twin_unbound_${name} ${event} BEGIN
      UPDATE ${table} SET dirty=1 WHERE thread IN (${threads}) AND NOT EXISTS
        (SELECT 1 FROM sqlite_master WHERE name='twin_source_${name}' AND sql='${triggerDefinition(name, event, threads)}');
      SELECT twin_check_unbound_write(affected.id) FROM (${threads}) AS affected WHERE NOT EXISTS
      (SELECT 1 FROM ${table} WHERE thread=affected.id);
    END`);
    watching.add(db);
  }
  function install(db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS ${table}(thread TEXT PRIMARY KEY, token TEXT NOT NULL, dirty INTEGER NOT NULL DEFAULT 0)`);
    const triggers = new Map(db.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger' AND name LIKE 'twin_source_%'").all().map(row => [row.name, row.sql]));
    db.exec("SAVEPOINT twin_source_schema");
    try {
      for (const [name, event, threads] of events) {
        const sql = triggerDefinition(name, event, threads);
        if (triggers.get("twin_source_" + name) !== sql) db.exec(`DROP TRIGGER IF EXISTS twin_source_${name}; ${sql}`);
      }
      db.exec("RELEASE twin_source_schema");
    } catch (cause) { db.exec("ROLLBACK TO twin_source_schema; RELEASE twin_source_schema"); throw cause; }
    if (existsSync(marker)) {
      try { registry(false); } catch {}
      watchUnbound(db);
    }
    db.function("twin_next_source_generation", (thread, previous) => {
      if (typeof thread !== "string" || typeof previous !== "string") throw new Error("Invalid Twin source revision");
      const next = transactionToken() ?? randomUUID();
      if (previous === next || previous === "withdrawn") return previous;
      const id = key(thread);
      try {
        const result = open(primary).prepare("UPDATE generations SET token=? WHERE key=? AND token=?").run(next, id, previous);
        if (result.changes === 1) return next;
      } catch {}
      return withdraw(id);
    });
    db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS twin_source_commit AFTER UPDATE OF dirty ON main.${table}
      WHEN NEW.dirty=1 BEGIN
        UPDATE ${table} SET token=twin_next_source_generation(OLD.thread,OLD.token), dirty=0 WHERE thread=OLD.thread;
      END`);
  }
  function current(db: DatabaseSync, thread: string) {
    try {
      const row = db.prepare(`SELECT token,dirty FROM ${table} WHERE thread=?`).get(thread);
      const dbRegistry = registry(!row), id = key(thread);
      watchUnbound(db);
      if (open(quarantine).prepare("SELECT 1 FROM withdrawn WHERE key=?").get(id)) return false;
      const expected = tokenFor(dbRegistry, id);
      if (!row) {
        if (expected !== undefined) return false;
        const token = randomUUID();
        if (dbRegistry.prepare("INSERT OR IGNORE INTO generations VALUES(?,?)").run(id, token).changes !== 1) return false;
        db.prepare(`INSERT INTO ${table}(thread,token) VALUES(?,?)`).run(thread, token);
        return true;
      }
      if (!expected || row.token !== expected) return false;
      if (row.dirty) {
        db.prepare(`UPDATE ${table} SET dirty=1 WHERE thread=?`).run(thread);
        const observed = db.prepare(`SELECT token,dirty FROM ${table} WHERE thread=?`).get(thread);
        return observed?.dirty === 0 && observed.token === tokenFor(dbRegistry, id);
      }
      return true;
    } catch { return false; }
  }
  function enrollExisting(db: DatabaseSync, selected: readonly string[], epoch?: string) {
    const enrolled = db.prepare(`SELECT 1 FROM ${table} WHERE thread=?`);
    const manual = selected.filter(thread => !enrolled.get(thread));
    const missing = `SELECT thread FROM desktop_twin_threads t WHERE epoch=? AND NOT EXISTS (SELECT 1 FROM ${table} g WHERE g.thread=t.thread)`;
    if (!manual.length && (!epoch || !db.prepare(missing + " LIMIT 1").get(epoch))) return;
    const primaryDb = registry(true);
    watchUnbound(db);
    const enroll = (thread: string) => { if (!current(db, thread)) withdraw(key(thread)); };
    db.exec("SAVEPOINT twin_enrollment");
    try {
      primaryDb.exec("BEGIN IMMEDIATE");
      for (const thread of manual) enroll(thread);
      if (epoch) for (const row of db.prepare(missing).iterate(epoch)) if (typeof row.thread === "string") enroll(row.thread);
      primaryDb.exec("COMMIT");
      db.exec("RELEASE twin_enrollment");
    } catch (cause) {
      if (primaryDb.isTransaction) primaryDb.exec("ROLLBACK");
      db.exec("ROLLBACK TO twin_enrollment; RELEASE twin_enrollment");
      throw cause;
    }
  }
  // A restored transcript must never re-enable a grant the owner withdrew.
  // Keep device keys outside the namespace of hashed conversation IDs.
  const phoneAuthority = {
    current(device: string, scope: string, identity: string, version: string) {
      try { return tokenFor(registry(false), "phone:" + key(device)) === key(scope) + ":" + key(JSON.stringify([identity, version])); }
      catch { return false; }
    },
    replace(device: string, scope: string, identity: string, version: string) {
      registry(true).prepare("INSERT OR REPLACE INTO generations(key,token) VALUES(?,?)")
        .run("phone:" + key(device), key(scope) + ":" + key(JSON.stringify([identity, version])));
    },
    forget(device: string) {
      registry(true).prepare("DELETE FROM generations WHERE key=?").run("phone:" + key(device));
    },
    retain(scope?: string) {
      if (!existsSync(marker) && !existsSync(primary.path) && !existsSync(quarantine.path)) return;
      registry(false).prepare("DELETE FROM generations WHERE key GLOB 'phone:*' AND token NOT GLOB ?")
        .run(scope ? key(scope) + ":*" : "");
    },
  };
  return { install, current, enrollExisting, phoneAuthority, close() {
    for (const store of [primary, quarantine]) { store.handle?.close(); store.handle = undefined; }
  } };
}
