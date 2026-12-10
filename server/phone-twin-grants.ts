import { createHash, randomUUID } from "node:crypto";
import { constants, closeSync, fstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

export const PHONE_TWIN_GRANTS_SCHEMA = `CREATE TABLE IF NOT EXISTS desktop_twin_phone_grants(
  device TEXT PRIMARY KEY, identity TEXT NOT NULL, scope TEXT NOT NULL, version TEXT NOT NULL UNIQUE, enabled INTEGER NOT NULL)`;

export function pairedTwinIdentities(): Map<string, string> {
  const file = join(process.env.OMB_COMPANION_DIR ?? join(homedir(), ".startupbot-companion"), "devices.json");
  const identities = new Map<string, string>();
  let fd: number | undefined;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 128 * 1024) return identities;
    const bytes = Buffer.alloc(stat.size);
    if (readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) return identities;
    const records: unknown = JSON.parse(bytes.toString()).devices;
    if (!Array.isArray(records)) return identities;
    for (const row of records) {
      if (typeof row?.id !== "string" || !/^[\w-]{1,128}$/.test(row.id) ||
          typeof row.tokenHash !== "string" || !/^[a-f0-9]{64}$/.test(row.tokenHash) || identities.has(row.id)) return new Map();
      identities.set(row.id, createHash("sha256").update(row.id + ":" + row.tokenHash).digest("hex"));
    }
    return identities;
  } catch { return new Map(); }
  finally { if (fd !== undefined) closeSync(fd); }
}

export type PhoneGrantAuthority = {
  current(device: string, scope: string, identity: string, version: string): boolean;
  replace(device: string, scope: string, identity: string, version: string): void;
  forget(device: string): void;
  retain(scope?: string): void;
};

export function createPhoneTwinGrants(database: () => DatabaseSync, fleet: () => ReadonlyMap<string, string>, authority: PhoneGrantAuthority) {
  function read(device: string, scope: string) {
    const identity = fleet().get(device);
    if (!identity) return;
    const row = database().prepare("SELECT version,enabled FROM desktop_twin_phone_grants WHERE device=? AND identity=? AND scope=?")
      .get(device, identity, scope);
    return { identity, version: row ? String(row.version) : null, enabled: row?.enabled === 1 && authority.current(device, scope, identity, String(row.version)) };
  }
  return {
    read(device: string, scope: string) {
      const current = read(device, scope);
      return current && { scope, version: current.version, enabled: current.enabled };
    },
    pairing(device: string) { return fleet().get(device); },
    change(device: string, scope: string, version: string | null, enabled: boolean, reviewedIdentity?: string) {
      const current = read(device, scope);
      if (!current || current.version !== version || (reviewedIdentity !== undefined && reviewedIdentity !== current.identity)) return;
      if (enabled && current.enabled) return { scope, version, enabled };
      const next = randomUUID();
      // Advance durable authority first. A failed transcript write then leaves the device disabled.
      if (enabled) authority.replace(device, scope, current.identity, next);
      else authority.forget(device);
      database().prepare(`INSERT INTO desktop_twin_phone_grants(device,identity,scope,version,enabled) VALUES(?,?,?,?,?)
        ON CONFLICT(device) DO UPDATE SET identity=excluded.identity,scope=excluded.scope,version=excluded.version,enabled=excluded.enabled`)
        .run(device, current.identity, scope, next, Number(enabled));
      return { scope, version: next, enabled };
    },
    active(scope: string): Map<string, string> {
      const rows = database().prepare("SELECT device,identity,version FROM desktop_twin_phone_grants WHERE enabled=1 AND scope=?").all(scope);
      if (!rows.length) return new Map();
      const identities = fleet();
      return new Map(rows.flatMap(row => identities.get(String(row.device)) === row.identity && authority.current(String(row.device), scope, String(row.identity), String(row.version)) ? [[String(row.device), String(row.version)]] : []));
    },
    forget(device: string) {
      authority.forget(device);
      database().prepare("DELETE FROM desktop_twin_phone_grants WHERE device=?").run(device);
    },
    retain(scope?: string) {
      const db = database();
      authority.retain(scope);
      db.prepare("DELETE FROM desktop_twin_phone_grants WHERE scope IS NOT ?").run(scope ?? null);
    },
  };
}
