import { createHash } from "node:crypto";
import { chmodSync, existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { PhotonLine, PhotonOperation } from "./photon.ts";

type RecordRow = {
  owner: string; kind: "shared" | "dedicated"; peer: string | null; purchase: number;
  status: "pending" | "ready" | "failed" | "uncertain"; operation: string | null; binding: string | null;
};
function digest(...parts: string[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

// The provider's permanent idempotency key survives a lost response, a restart and even loss of the local DB.
// Retired numbers and shared assignments are never silently recycled to a different bot.
export function lineRegistry(path: string, project: string) {
  const db = new DatabaseSync(path);
  if (path !== ":memory:") chmodSync(path, 0o600);
  db.exec("PRAGMA busy_timeout=2500; BEGIN IMMEDIATE");
  try {
    db.exec("CREATE TABLE IF NOT EXISTS lines (owner TEXT PRIMARY KEY, kind TEXT NOT NULL, peer TEXT UNIQUE, status TEXT NOT NULL, operation TEXT UNIQUE, binding TEXT UNIQUE, numberKey TEXT UNIQUE, purchase INTEGER NOT NULL DEFAULT 0)");
    if (!db.prepare("SELECT 1 FROM pragma_table_info('lines') WHERE name='purchase'").get()) {
      // An uncertain legacy reservation might already have incurred a recurring charge.
      db.exec("ALTER TABLE lines ADD COLUMN purchase INTEGER NOT NULL DEFAULT 0");
      db.exec("UPDATE lines SET purchase=1 WHERE kind='dedicated' AND (operation IS NOT NULL OR status='uncertain')");
    }
    db.exec("COMMIT");
  } catch (error) {
    db.close();
    throw error;
  }
  const key = (bot: string) => digest("startupbot-line-v1", project, bot);
  const get = (bot: string) => db.prepare("SELECT * FROM lines WHERE owner = ?").get(key(bot)) as RecordRow | undefined;
  function reserve(bot: string, kind: "dedicated" | "shared", address: string, purchase = false) {
    const peer = kind === "shared" ? digest("sender", project, address) : null;
    db.prepare("INSERT OR IGNORE INTO lines(owner, kind, peer, status, purchase) VALUES (?, ?, ?, 'uncertain', ?)").run(key(bot), kind, peer, Number(purchase));
    const row = get(bot);
    if (!row || row.kind !== kind || row.peer !== peer || row.purchase !== Number(purchase) || row.status === "failed") throw new Error("conflict");
    return row;
  }
  function releaseRefusedShared(row: RecordRow) {
    db.prepare("DELETE FROM lines WHERE owner=? AND peer=? AND kind='shared' AND status='uncertain' AND binding IS NULL AND operation IS NULL")
      .run(row.owner, row.peer);
  }
  function record(bot: string, result: PhotonOperation) {
    const status = result.state === "failed" || result.state === "cancelled" ? "failed" : "pending";
    const change = db.prepare("UPDATE lines SET operation=?, status=? WHERE owner=? AND kind='dedicated' AND purchase=1 AND status IN ('uncertain','pending') AND (operation IS NULL OR operation=?)")
      .run(result.id, status, key(bot), result.id);
    if (!change.changes && get(bot)?.operation !== result.id) throw new Error("changed");
  }
  function bind(bot: string, line: PhotonLine) {
    const row = get(bot);
    if (!row || row.kind !== line.kind || !line.revision || row.status === "failed" ||
        (line.kind === "shared" && (!line.assignmentId || !line.peer || row.peer !== digest("sender", project, line.peer))) ||
        (line.kind === "dedicated" && (!line.resourceId || (row.purchase && !row.operation)))) throw new Error("unverified");
    const binding = digest(project, line.kind, line.resourceId ?? "", line.assignmentId ?? "", line.revision, line.number);
    const numberKey = digest(project, line.kind, line.number, row.peer ?? "");
    if (!db.prepare("UPDATE lines SET status='ready', binding=?, numberKey=? WHERE owner=? AND (binding IS NULL OR binding=?)")
      .run(binding, numberKey, key(bot), binding).changes) throw new Error("changed");
  }
  function allocate(bot: string, candidates: PhotonLine[]) {
    // No provider calls inside the transaction. Only pre-verified, project-owned lines are eligible.
    db.exec("BEGIN IMMEDIATE");
    try {
      const existing = get(bot);
      if (!existing?.binding && path !== ":memory:" && existsSync(path + ".review-required")) throw new Error("unresolved");
      if (existing && existing.status !== "ready") throw new Error("unresolved");
      const row = reserve(bot, "dedicated", "");
      if (row.operation) throw new Error("existing_order");
      const owner = db.prepare("SELECT owner FROM lines WHERE numberKey=?");
      const line = candidates.find(item => {
        if (item.kind !== "dedicated" || !item.resourceId || !item.revision) return false;
        const held = owner.get(digest(project, "dedicated", item.number, ""))?.owner;
        return row.binding ? held === row.owner : held === undefined;
      });
      if (!line) throw new Error("no_available_line");
      bind(bot, line);
      db.exec("COMMIT");
      return line;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  return { get, reserve, releaseRefusedShared, record, bind, allocate, key, close: () => db.close() };
}
