import type { DatabaseSync } from "node:sqlite";

export function configureTwinBusyTimeout(db: DatabaseSync) {
  // Let SQLite finish the current statement across brief reader or writer locks.
  // Replaying the mutation here could duplicate an already reserved operation.
  if (db.prepare("PRAGMA busy_timeout").get()?.timeout === 0) {
    db.exec("PRAGMA busy_timeout=1000");
  }
}
