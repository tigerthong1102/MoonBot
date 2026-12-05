import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createTwinSqliteMemory, type TwinMemoryGuard } from "./ai-twin-sqlite.ts";

type Identity = { dev: bigint; ino: bigint; birthtimeNs: bigint };
function identity(path: string, directory: boolean): Identity {
  const stat = lstatSync(path, { bigint: true });
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1n) ||
      !stat.ino || !stat.birthtimeNs || (process.platform !== "win32" &&
      ((stat.mode & 0o077n) !== 0n || (typeof process.getuid === "function" && stat.uid !== BigInt(process.getuid()))))) {
    throw new Error("Twin memory file unavailable");
  }
  return stat;
}
function same(a: Identity, b: Identity) { return a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs; }

/** Opens a local memory file and fails closed if its path or private parent is replaced. */
export function openTwinSqliteMemoryFile(path: string, guard: TwinMemoryGuard, assertLease: () => void, create = false) {
  assertLease();
  const folder = dirname(path), parent = identity(folder, true);
  if (create) {
    const created = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0), 0o600);
    try { fsyncSync(created); } finally { closeSync(created); }
    if (process.platform !== "win32") {
      const directory = openSync(folder, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0));
      try { fsyncSync(directory); } finally { closeSync(directory); }
    }
  }
  const file = identity(path, false);
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let closed = false;
  let db: DatabaseSync | undefined;
  try {
    const current = () => {
      try { return !closed && same(parent, identity(folder, true)) && same(file, identity(path, false)) && same(file, fstatSync(fd, { bigint: true })); }
      catch { return false; }
    };
    const assertCurrent = () => { assertLease(); if (!current()) throw new Error("Twin memory file unavailable"); assertLease(); };
    assertCurrent();
    db = new DatabaseSync(path);
    assertCurrent();
    const checkedGuard = new Proxy(guard, {
      get(target, property, receiver) {
        const value: unknown = Reflect.get(target, property, receiver);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => { assertCurrent(); const result: unknown = Reflect.apply(value, target, args); assertCurrent(); return result; };
      },
    });
    const memory = createTwinSqliteMemory(db, checkedGuard);
    const checkedMemory = Object.freeze(Object.fromEntries(Object.entries(memory).map(([key, value]) => [key,
      (...args: unknown[]) => { assertCurrent(); const result: unknown = Reflect.apply(value, memory, args); assertCurrent(); return result; },
    ]))) as typeof memory;
    assertCurrent();
    const opened = db;
    return { memory: checkedMemory, close: () => { if (closed) return; closed = true; try { opened.close(); } finally { closeSync(fd); } } };
  } catch (error) { try { db?.close(); } finally { closeSync(fd); } throw error; }
}
