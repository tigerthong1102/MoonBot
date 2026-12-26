// Modified for StartupBot.
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, statSync, rmSync, symlinkSync, linkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import * as DuckDB from "@duckdb/node-api";
import { createDataEngine } from "./engine.ts";
import { NativeDataUnavailable, NativeTableMissing, NATIVE_DATA_LIMITS, type NativeDataPreview, type NativeDataSummary } from "./native-table-preview.ts";

const dirs: string[] = [];
const scratch = () => { const d = mkdtempSync(join(tmpdir(), "native-data-tables-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const dbFile = (dir: string, id: string) => join(dir, id, "data.duckdb");
async function seed(dir: string, id: string, sql: string) {
  mkdirSync(join(dir, id), { recursive: true });
  const instance = await DuckDB.DuckDBInstance.create(dbFile(dir, id));
  const connection = await instance.connect();
  try { await connection.run(sql); } finally { connection.closeSync(); instance.closeSync(); }
}
function fingerprint(folder: string) {
  return readdirSync(folder).sort().map(name => { const p = join(folder, name); const stat = statSync(p); return [name, stat.size, stat.mtimeMs, stat.ctimeMs, stat.isFile() ? createHash("sha256").update(readFileSync(p)).digest("hex") : "dir"]; });
}
const engine = (d: string) => createDataEngine({ botFolder: id => join(d, id), dataDir: d, binding: DuckDB });
const summary = async (e: ReturnType<typeof engine>, id: string) => await e.readNativeTables(id, { kind: "summary" }) as NativeDataSummary;
const preview = async (e: ReturnType<typeof engine>, id: string, ref: string) => await e.readNativeTables(id, { kind: "preview", ref }) as NativeDataPreview;

it("opens only a cold physical main table, previews exact scalar values, rejects foreign/stale refs, writes nothing", async () => {
  const d = scratch(); const read = engine(d);
  await seed(d, "one", `CREATE TABLE "Báo cáo" (id BIGINT, amount DECIMAL(20,3), note VARCHAR, done BOOLEAN, day DATE, password VARCHAR, generated BIGINT GENERATED ALWAYS AS (id + 1), def VARCHAR DEFAULT 'secret-fixture', nested INTEGER[]);
    INSERT INTO "Báo cáo" (id,amount,note,done,day,password,nested) VALUES(9007199254740993,12.345,'Xin chào 🌱',true,'2026-12-26','not-for-display',[1,2]), (2,3.125,'sk-proj-abcdefghijklmnopqrstuvwx',false,NULL,'private',[3]), (3,4.444,repeat('x',500),true,'2026-12-25','private',[4]);
    CREATE VIEW "hidden view" AS SELECT id FROM "Báo cáo";
    CREATE SCHEMA omb_results; CREATE TABLE omb_results.q_1 AS SELECT 99 AS internal;
    CREATE SCHEMA elsewhere; CREATE TABLE elsewhere.other AS SELECT 98 AS internal;
    CREATE TABLE "private/path" AS SELECT 97 AS internal;
    CREATE TABLE only_generated (a INTEGER DEFAULT 4, b INTEGER GENERATED ALWAYS AS (a+1));
    CREATE TABLE "token secret" AS SELECT 'x' AS value;`);
  await seed(d, "two", `CREATE TABLE other AS SELECT 22 AS id;`);
  const before = [fingerprint(join(d, "one")), fingerprint(join(d, "two"))];
  const list = await summary(read, "one");
  expect(list).toMatchObject({ botId: "one", tables: [{ name: "Báo cáo", partialColumns: true, columns: [
    { name: "id", type: "integer" }, { name: "amount", type: "decimal" }, { name: "note", type: "text" }, { name: "done", type: "boolean" }, { name: "day", type: "date" },
  ] }], limited: true });
  expect(list.tables).toHaveLength(1);
  const ref = list.tables[0]!.ref;
  expect(await preview(read, "one", ref)).toEqual({ botId: "one", table: list.tables[0], moreRows: false, rows: [
    ["9007199254740993", "12.345", "Xin chào 🌱", "true", "2026-12-26"].map(text => ({ text, omitted: false })),
    [{ text: "2", omitted: false }, { text: "3.125", omitted: false }, { text: null, omitted: true }, { text: "false", omitted: false }, { text: null, omitted: false }],
    [{ text: "3", omitted: false }, { text: "4.444", omitted: false }, { text: null, omitted: true }, { text: "true", omitted: false }, { text: "2026-12-25", omitted: false }],
  ] });
  await expect(preview(read, "two", ref)).rejects.toBeInstanceOf(NativeTableMissing);
  expect((await summary(read, "two")).tables.map(t => t.name)).toEqual(["other"]);
  expect([fingerprint(join(d, "one")), fingerprint(join(d, "two"))]).toEqual(before);
  const writer = await read.forBot("one"); await writer.run(`INSERT INTO "Báo cáo"(id,amount) VALUES(4,1.000)`, { connection: "bot" });
  await expect(summary(read, "one")).rejects.toBeInstanceOf(NativeDataUnavailable);
  await expect(preview(read, "one", ref)).rejects.toBeInstanceOf(NativeDataUnavailable);
  expect(await read.release()).toEqual([]);
  await expect(preview(read, "one", ref)).rejects.toBeInstanceOf(NativeTableMissing);
  expect((await summary(read, "one")).tables[0]!.ref).not.toBe(ref);
  await read.closeAll();
});
it("returns missing DB empty without creation, refuses WAL, symlink and hardlink", async () => {
  const d = scratch(); const read = engine(d);
  expect(await summary(read, "missing")).toEqual({ botId: "missing", tables: [], limited: false });
  expect(existsSync(join(d, "missing"))).toBe(false);
  await seed(d, "one", `CREATE TABLE actual AS SELECT 1 AS id`);
  mkdirSync(join(d,"link")); symlinkSync(dbFile(d,"one"), dbFile(d,"link"));
  await expect(summary(read,"link")).rejects.toBeInstanceOf(NativeDataUnavailable);
  mkdirSync(join(d,"hard")); linkSync(dbFile(d,"one"), dbFile(d,"hard"));
  await expect(summary(read,"hard")).rejects.toBeInstanceOf(NativeDataUnavailable);
  rmSync(dbFile(d,"hard"));
  symlinkSync(join(d,"one"),join(d,"folder-link"));
  await expect(summary(read,"folder-link")).rejects.toBeInstanceOf(NativeDataUnavailable);
  writeFileSync(`${dbFile(d,"one")}.wal`, "fixture stale wal");
  const before = fingerprint(join(d,"one"));
  await expect(summary(read,"one")).rejects.toBeInstanceOf(NativeDataUnavailable);
  expect(fingerprint(join(d,"one"))).toEqual(before);
});
it("caps rows and columns, provides no raw metadata or truncated cell prefixes", async () => {
  const d = scratch(); const read = engine(d);
  const columns = Array.from({length: 16},(_,i)=>`repeat('🌱',96) AS c${i}`).join(", ");
  await seed(d,"large",`CREATE TABLE records AS SELECT ${columns} FROM range(100);`);
  const list = await summary(read,"large");
  expect(list.tables[0]!.columns).toHaveLength(NATIVE_DATA_LIMITS.columns);
  const result = await preview(read,"large",list.tables[0]!.ref);
  expect(result.rows).toHaveLength(NATIVE_DATA_LIMITS.rows);
  expect(result.moreRows).toBe(true);
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(NATIVE_DATA_LIMITS.bytes);
  expect(result.rows[0]![0]).toEqual({ text: "🌱".repeat(96), omitted: false });
});
it("reserves the read before a writer starts, rejects simultaneous views, waits before release/delete", async () => {
  const d = scratch(); const read = engine(d);
  await seed(d,"one",`CREATE TABLE initial AS SELECT 1 AS id`);
  const reading = summary(read,"one");
  await expect(summary(read,"one")).rejects.toBeInstanceOf(NativeDataUnavailable);
  const opened = await read.forBot("one");
  let completed = false;
  const writing = opened.run("INSERT INTO initial VALUES(2)", {connection:"bot"}).then(() => { completed = true; });
  expect((await reading).tables[0]?.name).toBe("initial");
  expect(completed).toBe(false);
  await writing;
  await expect(summary(read,"one")).rejects.toBeInstanceOf(NativeDataUnavailable);
  await read.release();
  const pending = summary(read,"one");
  expect(() => read.assertNativeDataDeletionAllowed("one")).toThrow(/preview/);
  await expect(read.deleteBot("one")).rejects.toThrow(/preview/);
  expect(await read.release()).toEqual([{ botId: "one", why: "running" }]);
  expect((await pending).tables[0]?.name).toBe("initial");
  await read.deleteBot("one");
  expect(existsSync(dbFile(d,"one"))).toBe(false);
});
it("keeps the lease after caller abort until the actual cold handle is closed; backup/delete/global reads fail busy", async () => {
  const d = scratch();
  await seed(d,"one",`CREATE TABLE records AS SELECT 1 AS id`); await seed(d,"two",`CREATE TABLE other AS SELECT 2 AS id`);
  let arrived!: () => void; const entered = new Promise<void>(resolve => { arrived = resolve; });
  let unblock!: () => void; const blocked = new Promise<void>(resolve => { unblock = resolve; });
  const original = DuckDB.DuckDBInstance;
  const binding = { ...DuckDB, DuckDBInstance: { create: async (...args: Parameters<typeof original.create>) => {
    arrived(); await blocked; return original.create(...args);
  } } } as unknown as typeof DuckDB;
  const read = createDataEngine({ botFolder: id => join(d,id), dataDir:d, binding });
  const cancel = new AbortController();
  const result = read.readNativeTables("one",{kind:"summary"},cancel.signal);
  await entered;
  cancel.abort(); await expect(result).rejects.toBeInstanceOf(NativeDataUnavailable);
  expect(read.nativeReadBlocked("one")).toBe(true);
  expect(await read.release()).toEqual([{botId:"one",why:"running"}]);
  await expect(read.closeAll()).rejects.toThrow(/held/);
  await expect(read.readNativeTables("two",{kind:"summary"})).rejects.toBeInstanceOf(NativeDataUnavailable);
  expect(() => read.assertNativeDataDeletionAllowed("one")).toThrow(/preview/);
  await expect(read.deleteBot("one")).rejects.toThrow(/preview/);
  const before = fingerprint(join(d,"one"));
  unblock(); await expect.poll(()=>read.nativeReadBlocked("one"),{timeout:3000}).toBe(false);
  expect(fingerprint(join(d,"one"))).toEqual(before);
  expect(await read.release()).toEqual([]);
});

it.each(["connection", "instance"])("retains the cold read lease if the %s fails to close after a query error", async (failed) => {
  const dir = scratch();
  mkdirSync(join(dir, "one"));
  writeFileSync(dbFile(dir, "one"), "fixture");
  const closed: string[] = [];
  const close = (name: string) => {
    closed.push(name);
    if (name === failed) throw new Error("close failed");
  };
  const binding = { DuckDBInstance: { create: async () => ({
    connect: async () => ({
      runAndReadAll: async () => { throw new Error("query failed"); },
      closeSync: () => close("connection"),
    }),
    closeSync: () => close("instance"),
  }) } } as unknown as typeof DuckDB;
  const read = createDataEngine({ botFolder: id => join(dir, id), dataDir: dir, binding });
  await expect(read.readNativeTables("one", { kind: "summary" })).rejects.toBeInstanceOf(NativeDataUnavailable);
  expect(closed).toEqual(["connection", "instance"]);
  expect(read.nativeReadBlocked("one")).toBe(true);
  expect(() => read.assertNativeDataDeletionAllowed("one")).toThrow(/preview/);
  expect(existsSync(dbFile(dir, "one"))).toBe(true);
});
