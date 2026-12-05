import { spawnSync } from "node:child_process";
import { expect, it, onTestFinished } from "vitest";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { createTwinSourceGenerations } from "./desktop-twin-revocations.ts";

function setup() {
  const root = mkdtempSync(join(tmpdir(), "twin-revocation-"));
  const file = join(root, "messages.db"), folder = join(root, "ai-twin");
  const registry = createTwinSourceGenerations(folder, () => undefined);
  let db = new DatabaseSync(file);
  db.exec("CREATE TABLE messages(thread_id TEXT,id TEXT,PRIMARY KEY(thread_id,id)); CREATE TABLE desktop_twin_sends(thread TEXT,message TEXT,pending TEXT, PRIMARY KEY(thread,message)); CREATE TABLE desktop_twin_threads(thread TEXT PRIMARY KEY,epoch TEXT DEFAULT 'epoch'); CREATE TABLE thread_state(thread_id TEXT PRIMARY KEY,active_leaf_id TEXT)");
  registry.install(db);
  db.exec("INSERT INTO messages VALUES('a','a1'),('b','b1'); INSERT INTO desktop_twin_sends VALUES('a','a1',NULL); INSERT INTO desktop_twin_threads(thread) VALUES('a'); INSERT INTO thread_state VALUES('a','a1')");
  expect(registry.current(db, "a")).toBe(true);
  expect(registry.current(db, "b")).toBe(true);
  const snapshot = readFileSync(file);
  const reopen = (inPlace: boolean | Buffer = false) => {
    db.close(); registry.close();
    if (inPlace) writeFileSync(file, Buffer.isBuffer(inPlace) ? inPlace : snapshot);
    db = new DatabaseSync(file); registry.install(db);
  };
  onTestFinished(() => { db.close(); registry.close(); rmSync(root, { force: true, recursive: true }); });
  return { file, folder, registry, reopen, get db() { return db; } };
}

it.each([
  "DELETE FROM messages WHERE thread_id='a'",
  "DROP TRIGGER twin_source_removed; DELETE FROM messages WHERE thread_id='a'",
  "INSERT INTO messages VALUES('a','later-correction')",
  "UPDATE thread_state SET active_leaf_id=NULL WHERE thread_id='a'",
  "UPDATE messages SET id='a2' WHERE thread_id='a'",
  "INSERT OR REPLACE INTO messages(rowid,thread_id,id) VALUES(1,'c','c1')",
  "INSERT OR REPLACE INTO desktop_twin_sends VALUES('a','a1','pending')",
  "INSERT OR REPLACE INTO desktop_twin_threads(rowid,thread) VALUES(1,'c')",
  "INSERT OR REPLACE INTO thread_state(rowid,thread_id,active_leaf_id) VALUES(1,'c','c1')",
  "DELETE FROM desktop_twin_sends WHERE thread='a'",
  "DELETE FROM desktop_twin_threads WHERE thread='a'",
])("withholds an older in-place snapshot after %s and leaves other sources available", sql => {
  const f = setup();
  f.db.exec(sql);
  f.reopen(true);
  expect(f.registry.current(f.db, "a")).toBe(false);
  expect(f.registry.current(f.db, "b")).toBe(true);
  f.db.exec("UPDATE messages SET id='a3' WHERE thread_id='a'");
  expect(f.registry.current(f.db, "a")).toBe(false);
});

it("retains revocation after a primary rollback and after an external receipt removal was observed", () => {
  const f = setup();
  f.db.exec("BEGIN; DELETE FROM messages WHERE thread_id='b'; ROLLBACK");
  expect(f.registry.current(f.db, "b")).toBe(false);
  const external = new DatabaseSync(f.file);
  external.exec("DELETE FROM desktop_twin_sends WHERE thread='a'"); external.close();
  expect(f.registry.current(f.db, "a")).toBe(true);
  f.reopen(true);
  expect(f.registry.current(f.db, "a")).toBe(false);
  expect(f.registry.current(f.db, "b")).toBe(false);
});

it("holds evidence if its revocation registry is replaced or removed", () => {
  const f = setup();
  f.registry.close();
  const file = join(f.folder, "revocations.sqlite");
  renameSync(file, file + ".old");
  expect(f.registry.current(f.db, "a")).toBe(false);
  expect(f.registry.current(f.db, "new")).toBe(false);
  expect(() => f.db.exec("INSERT INTO messages VALUES('a','fresh')")).not.toThrow();
  expect(() => f.db.exec("DELETE FROM messages WHERE thread_id='a'")).not.toThrow();
  renameSync(file + ".old", file);
  f.reopen(true);
  expect(f.registry.current(f.db, "a")).toBe(false);
  expect(f.registry.current(f.db, "b")).toBe(true);
});

it("keeps the source unavailable when the writing process exits before committing its primary transaction", () => {
  const f = setup();
  const child = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", `
    import { DatabaseSync } from "node:sqlite";
    import { createTwinSourceGenerations } from ${JSON.stringify(new URL("./desktop-twin-revocations.ts", import.meta.url).href)};
    const db = new DatabaseSync(process.argv[1]);
    createTwinSourceGenerations(process.argv[2], () => undefined).install(db);
    db.exec("BEGIN; DELETE FROM messages WHERE thread_id='a'");
    process.exit(42);
  `, f.file, f.folder]);
  expect(child.status, child.stderr.toString()).toBe(42);
  expect(f.db.prepare("SELECT id FROM messages WHERE thread_id='a'").get()?.id).toBe("a1");
  expect(f.registry.current(f.db, "a")).toBe(false);
});

it("remembers a deletion performed on an older restore without enrolled source rows", () => {
  const f = setup();
  f.db.exec("DELETE FROM twin_source_generations WHERE thread='a'; DELETE FROM messages WHERE thread_id='a'");
  f.reopen(true);
  expect(f.registry.current(f.db, "a")).toBe(false);
  expect(f.registry.current(f.db, "b")).toBe(true);
});

it("adds a quarantine registry to an older valid ledger and withholds if the migrated registry goes missing", () => {
  const f = setup();
  f.registry.close();
  const file = join(f.folder, "revocations.sqlite"), second = join(f.folder, "revocations-quarantine.sqlite");
  const previous = new DatabaseSync(file);
  previous.exec("PRAGMA user_version=0"); previous.close();
  rmSync(second);
  expect(f.registry.current(f.db, "a")).toBe(true);
  f.registry.close();
  rmSync(second);
  expect(f.registry.current(f.db, "a")).toBe(false);
});

it("enrolls existing selections and same-epoch desktop receipts before any review after upgrading", () => {
  const f = setup();
  f.db.exec("INSERT INTO messages VALUES('manual','m'),('verified','v'),('other','o'); INSERT INTO desktop_twin_threads VALUES('verified','active'),('other','inactive')");
  f.registry.enrollExisting(f.db, ["manual"], "active");
  expect(f.db.prepare("SELECT thread FROM twin_source_generations WHERE thread IN ('manual','verified','other') ORDER BY thread").all().map(row => row.thread)).toEqual(["manual", "verified"]);
  const earlier = readFileSync(f.file);
  f.db.exec("DELETE FROM messages WHERE thread_id IN ('manual','verified')");
  f.reopen(earlier);
  expect(f.registry.current(f.db, "manual")).toBe(false);
  expect(f.registry.current(f.db, "verified")).toBe(false);
});
