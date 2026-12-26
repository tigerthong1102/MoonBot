import { createHash } from "node:crypto";
import { chmodSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { PhotonLine, PhotonOperation } from "./photon.ts";

type RecordRow = {
  owner: string; kind: "shared" | "dedicated"; peer: string | null;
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
  db.exec("PRAGMA busy_timeout=2500; CREATE TABLE IF NOT EXISTS lines (owner TEXT PRIMARY KEY, kind TEXT NOT NULL, peer TEXT UNIQUE, status TEXT NOT NULL, operation TEXT UNIQUE, binding TEXT UNIQUE, numberKey TEXT UNIQUE)");
  const key = (bot: string) => digest("startupbot-line-v1", project, bot);
  const get = (bot: string) => db.prepare("SELECT * FROM lines WHERE owner = ?").get(key(bot)) as RecordRow | undefined;
  function reserve(bot: string, kind: "dedicated" | "shared", address: string) {
    const peer = kind === "shared" ? digest("sender", project, address) : null;
    db.prepare("INSERT OR IGNORE INTO lines(owner, kind, peer, status) VALUES (?, ?, ?, 'uncertain')").run(key(bot), kind, peer);
    const row = get(bot);
    if (!row || row.kind !== kind || row.peer !== peer || row.status === "failed") throw new Error("conflict");
    return row;
  }
  function record(bot: string, result: PhotonOperation) {
    const status = result.state === "failed" || result.state === "cancelled" ? "failed" : "pending";
    const change = db.prepare("UPDATE lines SET operation=?, status=? WHERE owner=? AND kind='dedicated' AND status IN ('uncertain','pending') AND (operation IS NULL OR operation=?)")
      .run(result.id, status, key(bot), result.id);
    if (!change.changes && get(bot)?.operation !== result.id) throw new Error("changed");
  }
  function bind(bot: string, line: PhotonLine) {
    const row = get(bot);
    if (!row || row.kind !== line.kind || !line.revision || row.status === "failed" ||
        (line.kind === "shared" && (!line.assignmentId || !line.peer || row.peer !== digest("sender", project, line.peer))) ||
        (line.kind === "dedicated" && !line.resourceId)) throw new Error("unverified");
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
  return { get, reserve, record, bind, allocate, key, close: () => db.close() };
}
