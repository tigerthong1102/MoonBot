import { createHash, timingSafeEqual } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdtempSync, openSync, readSync, realpathSync, rmSync, writeSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { acquireDataDirLease } from "./data-dir-lease.ts";
import { readOwnedTwinFile } from "./ai-twin.ts";
import { openTwinProfileGuard } from "./ai-twin-profile-guard-file.ts";
import { openTwinSqliteMemoryFile } from "./ai-twin-sqlite-file.ts";
import { renameWithRetry, syncDirectory, writeFileAtomic } from "./atomic.ts";

const markerShape = z.strictObject({ schemaVersion: z.literal(4), workspace: z.string().min(1), memoryId: z.uuid() });
const receiptShape = markerShape.extend({ signature: z.string().regex(/^[a-f0-9]{64}$/) });

function privateDirectory(path: string) {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) throw new Error("Choose a private Twin backup directory");
}

function copyAndHash(source: string, target: string) {
  const stat = lstatSync(source);
  if (!stat.isFile() || stat.nlink !== 1 || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) throw new Error("Invalid Twin backup file");
  const fd = openSync(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const initial = fstatSync(fd);
    if (initial.ino !== stat.ino || initial.dev !== stat.dev || initial.size > 512 * 1024 * 1024) throw new Error("Invalid Twin backup file");
    const out = openSync(target, "wx", 0o600);
    try {
      const digest = createHash("sha256"), chunk = Buffer.alloc(64 * 1024);
      let offset = 0;
      while (offset < initial.size) {
        const length = readSync(fd, chunk, 0, Math.min(chunk.length, initial.size - offset), offset);
        if (!length) throw new Error("Twin backup changed");
        digest.update(chunk.subarray(0, length));
        let written = 0;
        while (written < length) written += writeSync(out, chunk, written, length - written);
        offset += length;
      }
      const last = fstatSync(fd);
      if (last.size !== initial.size || last.mtimeMs !== initial.mtimeMs) throw new Error("Twin backup changed");
      fsyncSync(out);
      return digest.digest("hex");
    } finally { closeSync(out); }
  } finally { closeSync(fd); }
}

export function twinSqliteBackup(mode: "backup" | "restore", data: string, backup: string) {
  privateDirectory(backup);
  const distance = relative(realpathSync(data), realpathSync(backup));
  if (!distance || (!isAbsolute(distance) && distance.split(/[\\/]/)[0] !== "..")) throw new Error("Choose a backup directory outside this workspace");
  const lease = acquireDataDirLease(data);
  try {
    const twin = join(data, "ai-twin"), root = join(twin, "sqlite-v4");
    privateDirectory(twin); privateDirectory(root);
    const marker = markerShape.parse(JSON.parse(readOwnedTwinFile(join(twin, "profile.json")) ?? "null"));
    const ledger = openTwinProfileGuard(join(root, "authority"), marker.workspace);
    try {
      const verify = (path: string) => {
        const connection = openTwinSqliteMemoryFile(path, ledger.guard);
        try {
          if (connection.memory.profile(marker.workspace)?.memoryId !== marker.memoryId) throw new Error("Different Twin memory");
        } finally { connection.close(); }
      };
      const file = join(root, "memory.sqlite");
      const staging = mkdtempSync(join(mode === "backup" ? backup : root, "twin-snapshot-"));
      let keep = false;
      try {
        const staged = join(staging, "memory.sqlite");
        if (mode === "backup") verify(file);
        const digest = copyAndHash(mode === "backup" ? file : join(backup, "memory.sqlite"), staged);
        const signature = ledger.signBackup(marker.memoryId, digest);
        if (mode === "restore") {
          const receipt = receiptShape.parse(JSON.parse(readOwnedTwinFile(join(backup, "receipt.json")) ?? "null"));
          if (receipt.workspace !== marker.workspace || receipt.memoryId !== marker.memoryId ||
              !timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(receipt.signature, "hex"))) throw new Error("Invalid Twin backup signature");
        }
        verify(staged);
        if (mode === "restore") {
          renameWithRetry(staged, file);
          syncDirectory(root);
          verify(file);
          return file;
        }
        writeFileAtomic(join(staging, "receipt.json"), JSON.stringify({ ...marker, signature }), { mode: 0o600 });
        syncDirectory(staging);
        syncDirectory(backup);
        keep = true;
        return staging;
      } finally { if (!keep) rmSync(staging, { recursive: true, force: true }); }
    } finally { ledger.close(); }
  } finally { lease.release(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, data, snapshot, ...extra] = process.argv.slice(2);
  if ((mode !== "backup" && mode !== "restore") || !data || !snapshot || extra.length) throw new Error("Usage: twin-sqlite-backup.ts backup|restore DATA_DIR BACKUP_DIRECTORY");
  console.log(twinSqliteBackup(mode, data, snapshot));
}
