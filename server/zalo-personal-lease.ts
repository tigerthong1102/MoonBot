import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const held = new Set<string>();

export function acquireZaloPersonalLease(home: string, accountId: string) {
  if (process.platform === "win32" || !/^[1-9][0-9]{0,31}$/.test(accountId)) throw Error("unavailable");
  const owner = process.getuid?.(), homeStat = lstatSync(home);
  if (!homeStat.isDirectory() || (owner !== undefined && (homeStat.uid !== owner || (homeStat.mode & 0o022)))) throw Error("unsafe-home");
  let directory = realpathSync(home);
  for (const part of [".startupbot-qualification", "zalo-personal"]) {
    directory = join(directory, part); mkdirSync(directory, { mode: 0o700, recursive: true });
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || (owner !== undefined && (stat.uid !== owner || (stat.mode & 0o077)))) throw Error("unsafe-directory");
  }
  const path = join(directory, createHash("sha256").update(`personal:${accountId}`).digest("hex") + ".lock");
  if (held.has(path)) throw Error("listener-conflict");
  const fd = openSync(path, constants.O_RDWR | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    const stat = fstatSync(fd), visible = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1 || visible.isSymbolicLink() || stat.ino !== visible.ino || stat.dev !== visible.dev ||
      (owner !== undefined && (stat.uid !== owner || (stat.mode & 0o077)))) throw Error("unsafe-file");
    const db = new DatabaseSync(path, { timeout: 0, allowExtension: false });
    try { db.exec("BEGIN EXCLUSIVE"); }
    catch { db.close(); throw Error("listener-conflict"); }
    held.add(path);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      try { db.close(); } finally { try { closeSync(fd); } finally { held.delete(path); } }
    };
  } catch (error) { closeSync(fd); throw error; }
}
