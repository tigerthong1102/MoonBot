import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync, constants, copyFileSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readFileSync, readSync, realpathSync, unlinkSync, renameSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { Ledger } from "./ledger.mjs";

export function sync(path) {
  const fd = openSync(path, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function stat(path) {
  return lstatSync(path, { throwIfNoEntry: false });
}

function identity(path) {
  const s = stat(path);
  if (!s?.isFile() || s.nlink !== 1) throw new Error("unsafe_ledger_file");
  return s.dev + ":" + s.ino;
}

export function fingerprint(path) {
  identity(path);
  const hash = createHash("sha256");
  const fd = openSync(path, "r");
  try {
    const chunk = Buffer.allocUnsafe(1024 * 1024);
    let n;
    while ((n = readSync(fd, chunk, 0, chunk.length, null))) hash.update(chunk.subarray(0, n));
    return hash.digest("hex");
  } finally { closeSync(fd); }
}

function rejectSidecars(file) {
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    if (stat(file + suffix)) throw new Error("ledger_sidecars_present");
  }
}

// One offline owner for the whole process, including timers, CLI and direct SQL.
// The authority directory must live outside the ledger's backup/restore domain.
export function acquireLedger(file, directory, command, checkpoint) {
  if (!directory) throw new Error("STARTUPBOT_PILOT_AUTHORITY required");
  file = resolve(file);
  const root = resolve(directory);
  const active = join(root, "active");
  const live = join(root, "live.sqlite");
  const seal = join(root, "sha256");
  const fresh = command === "init-empty";
  const interrupted = command === "recover-interrupted";
  const newTarget = fresh || interrupted || command === "restore-new";
  if (fresh) {
    if (stat(file)) throw new Error("refuse_existing_ledger");
    mkdirSync(root, { mode: 0o700 });
    sync(dirname(root));
  }
  const parent = realpathSync(dirname(file));
  if (!stat(root)?.isDirectory() || (stat(root).mode & 0o077) ||
      parent === realpathSync(root) || parent.startsWith(realpathSync(root) + sep))
    throw new Error("unsafe_authority");

  // OS locks go away on process death. The durable active marker does not.
  const owner = join(root, "owner.sqlite");
  if (command === "inspect") identity(owner);
  const lock = new DatabaseSync(owner);
  try {
    lock.exec("BEGIN EXCLUSIVE");
    rejectSidecars(file);
    if (newTarget && stat(file)) throw new Error("refuse_existing_ledger");
    if (interrupted) {
      if (!stat(active)) throw new Error("no_interrupted_owner");
      identity(active);
      if (readFileSync(active, "utf8") !== identity(live)) throw new Error("authority_replaced");
    } else {
      if (stat(active)) throw new Error("interrupted_owner");
      if (fresh) {
        closeSync(openSync(live, "wx", 0o600));
      } else {
        rejectSidecars(live);
        identity(seal);
        const expected = readFileSync(seal, "utf8");
        if (fingerprint(live) !== expected) throw new Error("checkpoint_corrupt");
        if (!newTarget && fingerprint(file) !== expected) throw new Error("ledger_rewind");
      }
      if (command === "inspect") {
        // Only a clean, sealed and exclusively locked checkpoint may be opened as immutable.
        // A normal read-only WAL connection can leave sidecars that prevent the next startup.
        const db = new DatabaseSync(pathToFileURL(live).href + "?immutable=1", { readOnly: true });
        return {
          db,
          finish() {
            try { db.close(); } finally { lock.close(); }
          },
        };
      }
    }
    if (stat(join(root, "checkpoint-id")) && !checkpoint) throw new Error("independent_checkpoint_required");
    if (!interrupted) {
      writeFileSync(active, identity(live), { flag: "wx", mode: 0o600, flush: true });
      sync(root);
    }
    checkpoint?.begin(fresh || interrupted ? null : readFileSync(seal, "utf8"));
    const original = identity(live);
    const target = newTarget ? null : identity(file);
    // All writes, including migrations, execute on the non-rewound volume.
    // SQLite replays its own WAL here. Never import bytes from the export.
    const ledger = new Ledger(live);
    ledger.db.exec("PRAGMA synchronous=FULL");
    return {
      ledger,
      finish() {
        try {
          const db = ledger.db;
          if (identity(live) !== original || db.isTransaction ||
              db.prepare("PRAGMA integrity_check").get().integrity_check !== "ok" ||
              db.prepare("PRAGMA foreign_key_check").get() ||
              db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get().busy)
            throw new Error("unsafe_ledger_shutdown");
          db.close();
          rejectSidecars(live);
          rejectSidecars(file);
          sync(live);
          const hash = fingerprint(live);
          if (newTarget) {
            copyFileSync(live, file, constants.COPYFILE_EXCL);
          } else {
            if (identity(file) !== target || fingerprint(file) !== readFileSync(seal, "utf8"))
              throw new Error("export_changed");
            const tmp = file + "." + randomUUID();
            copyFileSync(live, tmp, constants.COPYFILE_EXCL);
            sync(tmp);
            renameSync(tmp, file);
          }
          sync(file);
          sync(dirname(file));
          if (hash !== fingerprint(file)) throw new Error("checkpoint_copy_failed");
          const next = seal + "." + randomUUID();
          writeFileSync(next, hash, { flag: "wx", mode: 0o600, flush: true });
          renameSync(next, seal);
          sync(root);
          checkpoint?.publish(live, hash);
          unlinkSync(active);
          sync(root);
        } finally {
          lock.close();
        }
      },
    };
  } catch (error) {
    lock.close();
    throw error;
  }
}
