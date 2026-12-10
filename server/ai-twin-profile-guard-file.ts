import { createHmac, randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { bindTwinProfileGuard, createTwinProfileTombstones } from "./ai-twin-profile-tombstones.ts";

type Identity = { dev: bigint; ino: bigint; birthtimeNs: bigint };
function privateIdentity(path: string, directory: boolean): Identity {
  const stat = lstatSync(path, { bigint: true });
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1n) ||
      (process.platform !== "win32" && ((stat.mode & 0o077n) !== 0n || (typeof process.getuid === "function" && stat.uid !== BigInt(process.getuid()))))) {
    throw new Error("Twin profile ledger files unavailable");
  }
  return { dev: stat.dev, ino: stat.ino, birthtimeNs: stat.birthtimeNs };
}
function same(a: Identity, b: Identity) { return a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs; }
function readMarker(path: string) {
  const before = privateIdentity(path, false);
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const file = fstatSync(fd, { bigint: true });
    if (!same(before, file) || file.size > 64n) throw new Error("Twin profile ledger files unavailable");
    const buffer = Buffer.alloc(65), length = readSync(fd, buffer, 0, buffer.length, 0);
    if (length > 64) throw new Error("Twin profile ledger files unavailable");
    const id = z.uuid().parse(buffer.subarray(0, length).toString("utf8"));
    if (!same(before, privateIdentity(path, false))) throw new Error("Twin profile ledger files unavailable");
    return { id, identity: before };
  } finally { closeSync(fd); }
}

export function openTwinProfileGuard(folder: string, workspace: string, initialize = false) {
  const marker = join(folder, "profile-revocations.id"), path = join(folder, "profile-revocations.sqlite");
  if (!existsSync(folder)) {
    if (!initialize) throw new Error("Twin profile ledger files unavailable");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
  }
  const folderIdentity = privateIdentity(folder, true);
  const fresh = !existsSync(marker) && !existsSync(path);
  if (fresh) {
    if (!initialize) throw new Error("Twin profile ledger files unavailable");
    const fd = openSync(marker, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0), 0o600);
    try { writeFileSync(fd, randomUUID()); fsyncSync(fd); } finally { closeSync(fd); }
    const databaseFile = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0), 0o600);
    try { fsyncSync(databaseFile); } finally { closeSync(databaseFile); }
    if (process.platform !== "win32") {
      const directoryFile = openSync(folder, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0));
      try { fsyncSync(directoryFile); } finally { closeSync(directoryFile); }
    }
  }
  const markerInfo = readMarker(marker), fileIdentity = privateIdentity(path, false);
  const current = () => {
    try {
      const markerNow = readMarker(marker);
      return same(folderIdentity, privateIdentity(folder, true)) && same(fileIdentity, privateIdentity(path, false)) &&
        same(markerInfo.identity, markerNow.identity) && markerNow.id === markerInfo.id;
    } catch { return false; }
  };
  const db = new DatabaseSync(path);
  try {
    if (!current()) throw new Error("Twin profile ledger files unavailable");
    const ledger = createTwinProfileTombstones(db, { expectedStoreId: markerInfo.id, initialize: fresh, current });
    return {
      guard: bindTwinProfileGuard(ledger, workspace),
      signBackup: (memoryId: string, digest: string) => createHmac("sha256", ledger.cursorKey(workspace))
        .update(JSON.stringify(["twin-backup-v1", workspace, memoryId, digest])).digest("hex"),
      close: () => db.close(),
    };
  } catch (error) { db.close(); throw error; }
}
