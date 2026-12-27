// Modified for StartupBot.
import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type * as DuckDB from "@duckdb/node-api";
import { holdsCredential, redactSecretsInText } from "../../shared/redact.ts";

export const NATIVE_DATA_LIMITS = { tables: 64, columns: 12, rows: 20, cellCharacters: 96, bytes: 128 * 1024, fileBytes: 512 * 1024 * 1024, timeoutMs: 3_000 } as const;
export type NativeTableColumn = { name: string; type: "text" | "integer" | "decimal" | "number" | "boolean" | "date" | "datetime" };
export type NativeTable = { ref: string; name: string; columns: NativeTableColumn[]; partialColumns: boolean };
export type NativeDataSummary = { botId: string; tables: NativeTable[]; limited: boolean };
export type NativeCell = { text: string | null; omitted: boolean };
export type NativeDataPreview = { botId: string; table: NativeTable; rows: NativeCell[][]; moreRows: boolean };
export type NativeDataRequest = { kind: "summary" } | { kind: "preview"; ref: string };
export type NativeDataResult = NativeDataSummary | NativeDataPreview;
export class NativeDataUnavailable extends Error {}
export class NativeReaderHeld extends NativeDataUnavailable {}
export class NativeTableMissing extends Error {}

const REF = /^[A-Za-z0-9_-]{43}$/;
export function isNativeTableRef(value: unknown): value is string { return typeof value === "string" && REF.test(value); }
const NAME = /^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_ -]{0,79}$/u;
const SENSITIVE = /(?:password|passwd|passphrase|credential|private[ _-]?key|api[ _-]?key|secret|access[ _-]?token|refresh[ _-]?token|bearer|authorization|cookie)/iu;
function safeName(value: unknown): value is string {
  return typeof value === "string" && NAME.test(value) && !SENSITIVE.test(value) && !holdsCredential(value) && redactSecretsInText(value) === value;
}
function columnType(value: unknown): NativeTableColumn["type"] | null {
  if (typeof value !== "string") return null;
  if (value === "VARCHAR") return "text";
  if (/^(?:U?TINYINT|U?SMALLINT|U?INTEGER|U?BIGINT|U?HUGEINT)$/.test(value)) return "integer";
  if (/^DECIMAL\(\d{1,2},\s*\d{1,2}\)$/.test(value)) return "decimal";
  if (["FLOAT", "DOUBLE", "REAL"].includes(value)) return "number";
  if (value === "BOOLEAN") return "boolean";
  if (value === "DATE") return "date";
  if (["TIME", "TIME WITH TIME ZONE", "TIMESTAMP", "TIMESTAMP_S", "TIMESTAMP_MS", "TIMESTAMP_NS", "TIMESTAMP WITH TIME ZONE"].includes(value)) return "datetime";
  return null;
}
const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
const NO_CONTROL = /[\p{Cc}\p{Cf}\p{Cs}]/u;
function cell(raw: unknown, tooLong: unknown): NativeCell {
  if (tooLong === true) return { text: null, omitted: true };
  if (raw === null && tooLong === false) return { text: null, omitted: false };
  if (typeof raw !== "string" || tooLong !== false || [...raw].length > NATIVE_DATA_LIMITS.cellCharacters || NO_CONTROL.test(raw) || holdsCredential(raw) || redactSecretsInText(raw) !== raw) return { text: null, omitted: true };
  return { text: raw, omitted: false };
}

function fileStamp(stat: Awaited<ReturnType<typeof bigintStat>>): string {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.nlink].join(":");
}
const bigintStat = (path: string) => lstat(path, { bigint: true });
async function absent(path: string): Promise<boolean> {
  try { await bigintStat(path); return false; } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return true; throw error; }
}
type FileIdentity = { path: string; stamp: string };
async function protectedDatabase(folder: string): Promise<FileIdentity | null> {
  const root = await realpath(dirname(folder)).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return null; throw error; });
  if (root === null || await absent(folder)) return null;
  const parent = await bigintStat(dirname(folder));
  if (!parent.isDirectory() || parent.isSymbolicLink()) throw new NativeDataUnavailable();
  const folderInfo = await bigintStat(folder);
  const folderReal = await realpath(folder);
  if (!folderInfo.isDirectory() || folderInfo.isSymbolicLink() || folderReal !== join(root, basename(folder))) throw new NativeDataUnavailable();
  const path = join(folderReal, "data.duckdb");
  if (!await absent(`${path}.wal`)) throw new NativeDataUnavailable();
  if (await absent(path)) return null;
  const info = await bigintStat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1n || info.size < 1n || info.size > BigInt(NATIVE_DATA_LIMITS.fileBytes) || await realpath(path) !== path) throw new NativeDataUnavailable();
  const rootInfo = await bigintStat(root);
  return { path, stamp: `${rootInfo.dev}:${rootInfo.ino}:${folderInfo.dev}:${folderInfo.ino}:${fileStamp(info)}` };
}

/** The independent reader cannot initialize a DB, use tools/views, access other files or the network, spill or install extensions. */
const READ_ONLY_CONFIG = {
  access_mode: "READ_ONLY", enable_external_access: "false", autoinstall_known_extensions: "false", autoload_known_extensions: "false",
  allow_unsigned_extensions: "false", allow_community_extensions: "false", allow_persistent_secrets: "false", threads: "1",
  memory_limit: "64MB", max_temp_directory_size: "0B", lock_configuration: "true",
} as const;
const SETTINGS_SQL = "SELECT name, value FROM duckdb_settings() WHERE name IN ('access_mode','enable_external_access','autoinstall_known_extensions','autoload_known_extensions','allow_unsigned_extensions','allow_community_extensions','allow_persistent_secrets','threads','memory_limit','max_temp_directory_size','lock_configuration')";
async function verifySettings(connection: DuckDB.DuckDBConnection): Promise<void> {
  const settings = new Map((await connection.runAndReadAll(SETTINGS_SQL)).getRowsJson().map(row => [row[0], String(row[1]).toLowerCase()]));
  for (const key of Object.keys(READ_ONLY_CONFIG) as (keyof typeof READ_ONLY_CONFIG)[]) {
    const actual = settings.get(key);
    if (key === "memory_limit") {
      const size = /^(\d+(?:\.\d+)?)\s*(mib|mb)$/.exec(actual ?? "");
      if (!size || Number(size[1]) <= 0 || Number(size[1]) * (size[2] === "mib" ? 1024 ** 2 : 1000 ** 2) > 65 * 1000 ** 2) throw new NativeDataUnavailable();
      continue;
    }
    if (key === "max_temp_directory_size" ? !/^0(?:\.0+)?\s*(?:bytes?|b|kib|mib|gib|kb|mb|gb)?$/i.test(actual ?? "") : actual !== READ_ONLY_CONFIG[key].toLowerCase()) throw new NativeDataUnavailable();
  }
}

type InternalTable = { database: string; table: NativeTable };
function refFor(botId: string, stamp: string, name: string, columns: NativeTableColumn[]): string {
  return createHash("sha256").update(JSON.stringify([botId, stamp, name, columns])).digest("base64url");
}
async function catalog(connection: DuckDB.DuckDBConnection, botId: string, stamp: string): Promise<{ entries: InternalTable[]; limited: boolean }> {
  // Physical tables only. DuckDB 1.5.6 reports NULL is_generated even for generated columns;
  // a non-null column_default is conservatively excluded, including ordinary defaults.
  const sql = `WITH physical AS (
    SELECT database_oid, table_oid, database_name, table_name, column_count FROM duckdb_tables()
    WHERE database_name = current_database() AND schema_name = 'main' AND NOT internal AND NOT temporary
    ORDER BY table_name LIMIT ${NATIVE_DATA_LIMITS.tables + 1}
  ) SELECT p.database_name, p.table_oid::VARCHAR, CASE WHEN length(p.table_name) <= 80 THEN p.table_name END, p.column_count::VARCHAR,
    CASE WHEN length(c.column_name) <= 80 THEN c.column_name END,
    CASE WHEN length(c.data_type) <= 48 THEN c.data_type END,
    c.column_default IS NULL AS stored_column
    FROM physical p LEFT JOIN duckdb_columns() c
      ON c.database_oid = p.database_oid AND c.table_oid = p.table_oid AND c.schema_name = 'main' AND NOT c.internal AND c.column_index <= ${NATIVE_DATA_LIMITS.columns}
    ORDER BY p.table_name, c.column_index`;
  const rows = (await connection.runAndReadAll(sql)).getRowsJson();
  const group = new Map<string, { database: string; name: string | null; total: number; columns: NativeTableColumn[] }>();
  for (const [database, oid, name, total, column, actualType, stored] of rows) {
    if (typeof database !== "string" || typeof oid !== "string") throw new NativeDataUnavailable();
    let item = group.get(oid);
    if (!item) { item = { database, name: safeName(name) ? name : null, total: Number(total), columns: [] }; group.set(oid, item); }
    const type = columnType(actualType);
    if (stored === true && safeName(column) && type && !item.columns.some(value => value.name === column)) item.columns.push({ name: column, type });
  }
  const entries: InternalTable[] = [];
  let limited = group.size > NATIVE_DATA_LIMITS.tables;
  let responseBytes = 128;
  for (const item of [...group.values()].slice(0, NATIVE_DATA_LIMITS.tables)) {
    if (!item.name || !item.columns.length || !Number.isSafeInteger(item.total) || item.total < item.columns.length) { limited = true; continue; }
    const columns = item.columns;
    const table = { ref: refFor(botId, stamp, item.name, columns), name: item.name, columns, partialColumns: columns.length !== item.total };
    const bytes = Buffer.byteLength(JSON.stringify(table), "utf8") + 1;
    if (responseBytes + bytes > NATIVE_DATA_LIMITS.bytes) { limited = true; break; }
    responseBytes += bytes;
    entries.push({ database: item.database, table });
    limited ||= table.partialColumns;
  }
  return { entries, limited };
}
async function preview(connection: DuckDB.DuckDBConnection, entry: InternalTable, botId: string): Promise<NativeDataPreview> {
  const from = `${quote(entry.database)}."main".${quote(entry.table.name)}`;
  const values = entry.table.columns.flatMap(({ name }) => {
    const col = quote(name);
    const value = `CAST(${col} AS VARCHAR)`;
    const tooLong = `COALESCE(length(${value}) > ${NATIVE_DATA_LIMITS.cellCharacters}, false)`;
    return [`CASE WHEN ${tooLong} THEN NULL ELSE ${value} END`, tooLong];
  });
  // The phone supplies neither a table name nor a SELECT. Only the fixed catalog's physical columns are projected.
  const raw = (await connection.runAndReadAll(`SELECT ${values.join(",")} FROM ${from} LIMIT ${NATIVE_DATA_LIMITS.rows + 1}`)).getRowsJson();
  const rows = raw.slice(0, NATIVE_DATA_LIMITS.rows).map(row => entry.table.columns.map((_, index) => cell(row[index * 2], row[index * 2 + 1])));
  return { botId, table: entry.table, rows, moreRows: raw.length > NATIVE_DATA_LIMITS.rows };
}

function closeColdReader(connection: DuckDB.DuckDBConnection | undefined, instance: DuckDB.DuckDBInstance): void {
  let failed = false;
  try { connection?.closeSync(); } catch { failed = true; }
  try { instance.closeSync(); } catch { failed = true; }
  if (failed) throw new NativeReaderHeld();
}

/** Caller holds Engine's exclusive cold read lease, including through all failure cleanup. */
export async function nativeReadColdDatabase(folder: string, botId: string, request: NativeDataRequest, binding: () => typeof DuckDB, signal?: AbortSignal): Promise<NativeDataResult> {
  if (signal?.aborted) throw new NativeDataUnavailable();
  const before = await protectedDatabase(folder);
  if (signal?.aborted) throw new NativeDataUnavailable();
  if (before === null) {
    if (request.kind === "preview") throw new NativeTableMissing();
    return { botId, tables: [], limited: false };
  }
  const instance = await binding().DuckDBInstance.create(before.path, READ_ONLY_CONFIG);
  let connection: DuckDB.DuckDBConnection | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let redeliver: ReturnType<typeof setInterval> | undefined;
  let interrupted = signal?.aborted === true;
  let result: NativeDataResult;
  const interruptOnce = () => { try { connection?.interrupt(); } catch { /* An interrupt cannot prove that a native handle is safe to reuse. */ } };
  const interrupt = () => {
    interrupted = true;
    interruptOnce();
    if (!redeliver) {
      const until = Date.now() + 1_000;
      redeliver = setInterval(() => { if (Date.now() >= until) { clearInterval(redeliver); } else interruptOnce(); }, 10);
      redeliver.unref();
    }
  };
  signal?.addEventListener("abort", interrupt, { once: true });
  try {
    if (interrupted) throw new NativeDataUnavailable();
    connection = await instance.connect();
    timer = setTimeout(interrupt, NATIVE_DATA_LIMITS.timeoutMs);
    if (interrupted) throw new NativeDataUnavailable();
    await verifySettings(connection);
    if (interrupted) throw new NativeDataUnavailable();
    // No writes, including transaction commits. A single snapshot binds the catalog and rows.
    await connection.run("BEGIN TRANSACTION READ ONLY");
    try {
      const { entries, limited } = await catalog(connection, botId, before.stamp);
      if (interrupted) throw new NativeDataUnavailable();
      if (request.kind === "summary") result = { botId, tables: entries.map(({ table }) => table), limited };
      else {
        const entry = entries.find(({ table }) => table.ref === request.ref);
        if (!entry) throw new NativeTableMissing();
        result = await preview(connection, entry, botId);
      }
      if (interrupted || Buffer.byteLength(JSON.stringify(result), "utf8") > NATIVE_DATA_LIMITS.bytes) throw new NativeDataUnavailable();
    } finally { await connection.run("ROLLBACK"); }
  } finally {
    if (timer) clearTimeout(timer);
    if (redeliver) clearInterval(redeliver);
    signal?.removeEventListener("abort", interrupt);
    // If a native handle cannot be released, Engine must not open/delete the same file or promise backup release.
    closeColdReader(connection, instance);
  }
  const after = await protectedDatabase(folder);
  if (interrupted || signal?.aborted || !after || after.path !== before.path || after.stamp !== before.stamp) throw new NativeDataUnavailable();
  return result!;
}
