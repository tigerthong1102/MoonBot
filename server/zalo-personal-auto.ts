import type { DatabaseSync } from "node:sqlite";
import { ZALO_CONTEXT_EXCEEDED } from "./zalo-owner-local-text.ts";
import { zaloWrite } from "./zalo-write.ts";

type AutoState = "idle" | "working" | "waiting" | "paused" | "unknown";
type Draft = (text: string, signal: AbortSignal, beforePrompt: () => boolean) => Promise<string | typeof ZALO_CONTEXT_EXCEEDED | undefined>;

export function createZaloPersonalAuto(options: { db: DatabaseSync; accountId: string; grantId: string; allowed: () => boolean;
  draft: Draft; send: (sourceId: string, text: string) => Promise<string>; pendingSend?: () => Promise<void> | undefined; now?: () => number }) {
  const { db, accountId, grantId } = options, now = options.now ?? Date.now, controller = new AbortController();
  let state: AutoState = "idle", running = false, retry: ReturnType<typeof setTimeout> | undefined;
  db.exec(`CREATE TABLE IF NOT EXISTS zalo_personal_auto_queue (
    grantId TEXT NOT NULL REFERENCES zalo_grants ON DELETE CASCADE, sourceId TEXT NOT NULL, PRIMARY KEY(grantId,sourceId));
    CREATE TABLE IF NOT EXISTS zalo_personal_auto_quota (
      accountId TEXT NOT NULL, senderId TEXT NOT NULL, windowStart INTEGER NOT NULL, count INTEGER NOT NULL, PRIMARY KEY(accountId,senderId));
    CREATE TABLE IF NOT EXISTS zalo_personal_auto_daily (
      accountId TEXT NOT NULL, senderId TEXT NOT NULL, windowStart INTEGER NOT NULL, count INTEGER NOT NULL, PRIMARY KEY(accountId,senderId));
    CREATE TABLE IF NOT EXISTS zalo_personal_send_receipts (
      accountId TEXT NOT NULL, grantId TEXT NOT NULL REFERENCES zalo_grants ON DELETE CASCADE,
      sourceId TEXT NOT NULL, state TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(accountId,grantId,sourceId));
    CREATE INDEX IF NOT EXISTS zalo_personal_unknown_receipts ON zalo_personal_send_receipts(accountId) WHERE state='unknown';
    CREATE TABLE IF NOT EXISTS zalo_personal_oversized (
      grantId TEXT NOT NULL REFERENCES zalo_grants ON DELETE CASCADE, sourceId TEXT NOT NULL, PRIMARY KEY(grantId,sourceId));
    CREATE TABLE IF NOT EXISTS zalo_personal_overflow (
      grantId TEXT NOT NULL REFERENCES zalo_grants ON DELETE CASCADE, sourceId TEXT NOT NULL, PRIMARY KEY(grantId,sourceId));
    CREATE TABLE IF NOT EXISTS zalo_personal_account_holds(accountId TEXT PRIMARY KEY);
    CREATE TRIGGER IF NOT EXISTS zalo_personal_forget_queue AFTER DELETE ON zalo_events BEGIN
      DELETE FROM zalo_personal_auto_queue WHERE grantId=OLD.grantId AND sourceId=OLD.messageId; END;
    CREATE TRIGGER IF NOT EXISTS zalo_personal_forget_oversized AFTER DELETE ON zalo_events BEGIN
      DELETE FROM zalo_personal_oversized WHERE grantId=OLD.grantId AND sourceId=OLD.messageId; END;
    CREATE TRIGGER IF NOT EXISTS zalo_personal_forget_overflow AFTER DELETE ON zalo_events BEGIN
      DELETE FROM zalo_personal_overflow WHERE grantId=OLD.grantId AND sourceId=OLD.messageId; END`);
  const allowed = () => !controller.signal.aborted && options.allowed();
  function source(sourceId: string) {
    if (!allowed()) return;
    const row = db.prepare(`SELECT e.text,e.timestamp,e.expires FROM zalo_events e JOIN zalo_grants g ON g.grantId=e.grantId
      WHERE e.grantId=? AND e.messageId=? AND e.direction='incoming' AND e.expires>? AND g.adapter='personal' AND g.accountId=?`)
      .get(grantId, sourceId, now(), accountId) as { text: string; timestamp: number; expires: number } | undefined;
    return row;
  }
  function enqueue(sourceId: string) {
    if (!allowed()) return false;
    if (db.prepare("SELECT 1 FROM zalo_personal_auto_queue WHERE grantId=? AND sourceId=?").get(grantId, sourceId)) return true;
    const size = db.prepare("SELECT count(*) AS count FROM zalo_personal_auto_queue WHERE grantId=?").get(grantId) as { count: number };
    if (size.count >= 1000) { db.prepare("INSERT OR IGNORE INTO zalo_personal_overflow VALUES(?,?)").run(grantId, sourceId); return true; }
    db.prepare("INSERT INTO zalo_personal_auto_queue VALUES(?,?)").run(grantId, sourceId); return true;
  }
  async function drain() {
    if (running || state === "paused" || state === "unknown" || controller.signal.aborted) return;
    running = true;
    let moved = 0;
    try {
      while (allowed()) {
        let pending: Promise<void> | undefined;
        while ((pending = options.pendingSend?.())) await pending;
        if (!allowed()) return;
        if (db.prepare("SELECT 1 FROM zalo_personal_account_holds WHERE accountId=?").get(accountId) ||
          db.prepare("SELECT 1 FROM zalo_personal_send_receipts WHERE accountId=? AND state='unknown' LIMIT 1").get(accountId)) { state = "unknown"; return; }
        const next = db.prepare("SELECT sourceId FROM zalo_personal_auto_queue WHERE grantId=? ORDER BY rowid LIMIT 1").get(grantId) as { sourceId: string } | undefined;
        if (!next) { state = "idle"; return; }
        if (db.prepare("SELECT 1 FROM zalo_personal_send_receipts WHERE accountId=? AND grantId=? AND sourceId=? AND state='sent'").get(accountId, grantId, next.sourceId)) {
          db.prepare("DELETE FROM zalo_personal_auto_queue WHERE grantId=? AND sourceId=?").run(grantId, next.sourceId); continue;
        }
        if (db.prepare("SELECT 1 FROM zalo_personal_oversized WHERE grantId=? AND sourceId=?").get(grantId, next.sourceId)) {
          db.prepare("DELETE FROM zalo_personal_auto_queue WHERE grantId=? AND sourceId=?").run(grantId, next.sourceId); continue;
        }
        if (db.prepare("SELECT 1 FROM zalo_personal_overflow WHERE grantId=? AND sourceId=?").get(grantId, next.sourceId)) {
          db.prepare("DELETE FROM zalo_personal_auto_queue WHERE grantId=? AND sourceId=?").run(grantId, next.sourceId); continue;
        }
        const original = source(next.sourceId);
        if (!original) { db.prepare("DELETE FROM zalo_personal_auto_queue WHERE grantId=? AND sourceId=?").run(grantId, next.sourceId); continue; }
        const time = now();
        const scope = db.prepare("SELECT senderId FROM zalo_grants WHERE grantId=? AND adapter='personal' AND accountId=?").get(grantId, accountId) as { senderId: string } | undefined;
        if (!scope) return;
        const daily = db.prepare("SELECT windowStart,count FROM zalo_personal_auto_daily WHERE accountId=? AND senderId=?").get(accountId, scope.senderId) as { windowStart: number; count: number } | undefined;
        if (daily && time < daily.windowStart) {
          db.prepare("UPDATE zalo_personal_auto_daily SET windowStart=? WHERE accountId=? AND senderId=?").run(time, accountId, scope.senderId);
          daily.windowStart = time;
        }
        if (daily && time - daily.windowStart < 86_400_000 && daily.count >= 30) {
          zaloWrite(db, () => {
            db.prepare("INSERT OR IGNORE INTO zalo_personal_overflow VALUES(?,?)").run(grantId, next.sourceId);
            db.prepare("DELETE FROM zalo_personal_auto_queue WHERE grantId=? AND sourceId=?").run(grantId, next.sourceId);
          });
          if (++moved % 20 === 0) await new Promise<void>(resolve => setImmediate(resolve));
          continue;
        }
        const quota = db.prepare("SELECT windowStart,count FROM zalo_personal_auto_quota WHERE accountId=? AND senderId=?").get(accountId, scope.senderId) as { windowStart: number; count: number } | undefined;
        if (quota && time < quota.windowStart) {
          db.prepare("UPDATE zalo_personal_auto_quota SET windowStart=?,count=10 WHERE accountId=? AND senderId=?").run(time, accountId, scope.senderId);
          quota.windowStart = time; quota.count = 10;
        }
        if (quota && (time < quota.windowStart || (time - quota.windowStart < 60_000 && quota.count >= 10))) {
          if (!retry) { retry = setTimeout(() => { retry = undefined; void drain(); }, time < quota.windowStart ? 60_000 : Math.max(1, 60_000 - (time - quota.windowStart))); retry.unref(); }
          state = "waiting"; return;
        }
        db.prepare(`INSERT INTO zalo_personal_auto_quota VALUES(?,?,?,1) ON CONFLICT(accountId,senderId) DO UPDATE SET
          windowStart=CASE WHEN excluded.windowStart-zalo_personal_auto_quota.windowStart>=60000 THEN excluded.windowStart ELSE zalo_personal_auto_quota.windowStart END,
          count=CASE WHEN excluded.windowStart-zalo_personal_auto_quota.windowStart>=60000 THEN 1 ELSE zalo_personal_auto_quota.count+1 END`).run(accountId, scope.senderId, time);
        db.prepare(`INSERT INTO zalo_personal_auto_daily VALUES(?,?,?,1) ON CONFLICT(accountId,senderId) DO UPDATE SET
          windowStart=CASE WHEN excluded.windowStart-zalo_personal_auto_daily.windowStart>=86400000 THEN excluded.windowStart ELSE zalo_personal_auto_daily.windowStart END,
          count=CASE WHEN excluded.windowStart-zalo_personal_auto_daily.windowStart>=86400000 THEN 1 ELSE zalo_personal_auto_daily.count+1 END`).run(accountId, scope.senderId, time);
        state = "working";
        const current = () => {
          if (!allowed()) return false;
          const value = source(next.sourceId);
          return !!value && value.text === original.text && value.timestamp === original.timestamp && value.expires === original.expires;
        };
        const draft = await options.draft(original.text, controller.signal, current);
        if (!allowed()) return;
        if (draft === ZALO_CONTEXT_EXCEEDED) {
          if (!current()) {
            if (source(next.sourceId)) { state = "paused"; return; }
            db.prepare("DELETE FROM zalo_personal_auto_queue WHERE grantId=? AND sourceId=?").run(grantId, next.sourceId); continue;
          }
          db.prepare("INSERT OR IGNORE INTO zalo_personal_oversized VALUES(?,?)").run(grantId, next.sourceId);
          db.prepare("DELETE FROM zalo_personal_auto_queue WHERE grantId=? AND sourceId=?").run(grantId, next.sourceId); continue;
        }
        if (!current()) {
          if (source(next.sourceId)) { state = "paused"; return; }
          db.prepare("DELETE FROM zalo_personal_auto_queue WHERE grantId=? AND sourceId=?").run(grantId, next.sourceId); continue;
        }
        if (typeof draft !== "string" || !draft.trim() || draft.length > 2000) { state = "paused"; return; }
        while ((pending = options.pendingSend?.())) await pending;
        if (!allowed()) return;
        if (!current()) {
          if (source(next.sourceId)) { state = "paused"; return; }
          db.prepare("DELETE FROM zalo_personal_auto_queue WHERE grantId=? AND sourceId=?").run(grantId, next.sourceId); continue;
        }
        const result = await options.send(next.sourceId, draft);
        if (!allowed()) return;
        if (result === "sent" || result === "already-sent") {
          db.prepare("DELETE FROM zalo_personal_auto_queue WHERE grantId=? AND sourceId=?").run(grantId, next.sourceId); continue;
        }
        state = result === "unknown" || result === "held" ? "unknown" : "paused"; return;
      }
    } catch { if (!controller.signal.aborted) state = "paused"; }
    finally { running = false; }
  }
  function kick() { void drain(); }
  function stop() { controller.abort(); if (retry) clearTimeout(retry); }
  return { enqueue, kick, stop, status: () => state };
}
