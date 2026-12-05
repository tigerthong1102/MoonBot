import { DatabaseSync } from "node:sqlite";
import { statSync } from "node:fs";

export function messageFileIdentity(file: string) {
  try {
    const stat = statSync(file, { bigint: true });
    return stat.isFile() && stat.ino && stat.birthtimeNs ? `${stat.dev}:${stat.ino}:${stat.birthtimeNs}` : undefined;
  } catch { return; }
}

export function createVerifiedMessageFile(path: () => string, ensureOpen: () => DatabaseSync) {
  let opened: string | undefined;
  return {
    open(file: string) {
      const before = messageFileIdentity(file);
      const db = new DatabaseSync(file);
      opened = before === messageFileIdentity(file) ? before : undefined;
      return db;
    },
    current() {
      try { ensureOpen(); return opened === undefined ? undefined : opened === messageFileIdentity(path()); }
      catch { return false; }
    },
  };
}
