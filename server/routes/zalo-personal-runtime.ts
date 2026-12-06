import { z } from "zod";
import type { DatabaseSync } from "node:sqlite";
import { createZaloInbox } from "../zalo-inbox.ts";
import { zaloWrite } from "../zalo-write.ts";
import type { createZaloPersonalRuntime } from "../zalo-personal-runtime.ts";
import type { createZaloPersonalLogin } from "../zalo-personal-login.ts";
import { isZaloDesktopOwner } from "./zalo-official.ts";
import { PASS, type RouteHandler } from "./table.ts";

const id = z.string().regex(/^[1-9][0-9]{0,31}$/), grantId = z.uuid();
const action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list"), accountId: id }).strict(),
  z.object({ action: z.literal("enroll"), accountId: id, conversationId: id, senderId: id,
    conversationType: z.enum(["direct", "group"]), confirmed: z.literal(true) }).strict(),
  z.object({ action: z.literal("self-enroll"), accountId: id, confirmed: z.literal(true) }).strict(),
  z.object({ action: z.literal("start"), accountId: id, grantId, automatic: z.boolean().optional(), autoConfirmed: z.literal(true).optional() }).strict(),
  z.object({ action: z.literal("stop"), accountId: id }).strict(),
  z.object({ action: z.literal("status"), accountId: id }).strict(),
  z.object({ action: z.literal("read"), accountId: id, grantId }).strict(),
  z.object({ action: z.literal("revoke"), accountId: id, grantId, confirmed: z.literal(true) }).strict(),
  z.object({ action: z.literal("send"), accountId: id, grantId, sourceId: id, text: z.string().min(1).max(2000).refine(text => !!text.trim()), confirmed: z.literal(true) }).strict(),
  z.object({ action: z.literal("directory"), accountId: id, page: z.number().int().min(1).max(200), confirmed: z.literal(true) }).strict(),
]);

export function createZaloPersonalRuntimeRoutes(local: boolean, enabled: () => boolean, runtime: ReturnType<typeof createZaloPersonalRuntime>,
  login: ReturnType<typeof createZaloPersonalLogin>, openDatabase: () => DatabaseSync, acquireLease: (accountId: string) => () => void): RouteHandler {
  return async ({ req, res, path, method, auth, readBody, json }) => {
    if (path !== "/api/zalo-personal/runtime") return PASS;
    res.setHeader("Cache-Control", "no-store");
    if (!isZaloDesktopOwner(local, auth) || !enabled()) return json(res, 403, { error: "pilot-unavailable" });
    if (method !== "POST") return json(res, 405, { error: "method-not-allowed" });
    if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") return json(res, 415, { error: "json-required" });
    try {
      const parsed = action.safeParse(await readBody(req, 10000));
      if (!parsed.success) return json(res, 400, { error: "invalid-action" });
      const input = parsed.data;
      if (!enabled() || res.destroyed) return;
      if (input.action === "stop") return json(res, 200, { state: runtime.stop(input.accountId) ? "stopped" : "stopping" });
      if (input.action === "status") return json(res, 200, { state: runtime.status(input.accountId), activeGrantId: runtime.activeGrantId(input.accountId), autoAvailable: runtime.autoAvailable(), autoState: runtime.autoStatus(input.accountId), activeScope: runtime.activeScope(input.accountId), oversizedCount: runtime.oversizedCount(input.accountId), manualCount: runtime.manualCount(input.accountId), sendHeld: runtime.sendHeld(input.accountId) });
      if (!(await login.list()).includes(input.accountId) || !enabled() || res.destroyed) return json(res, 409, { error: "account-unavailable" });
      if (input.action === "directory") {
        const controller = new AbortController(), disconnect = () => controller.abort(); res.once("close", disconnect);
        try { const result = await runtime.directory(input.accountId, input.page, controller.signal); if (!res.destroyed) return json(res, 200, result); return; }
        finally { res.off("close", disconnect); }
      }
      if (input.action === "self-enroll") {
        const controller = new AbortController(), disconnect = () => controller.abort(); res.once("close", disconnect);
        try {
          const conversationId = await runtime.selfConversation(input.accountId, controller.signal);
          if (res.destroyed) return;
          if (!enabled()) return json(res, 403, { error: "pilot-unavailable" });
          const unblock = runtime.blockIdleAccount(input.accountId);
          let release: (() => void) | undefined, db: DatabaseSync | undefined;
          try {
            release = acquireLease(input.accountId);
            const accounts = await login.list();
            if (res.destroyed) return;
            if (!enabled() || !accounts.includes(input.accountId)) return json(res, 409, { error: "account-unavailable" });
            db = openDatabase(); const inbox = createZaloInbox(db);
            const existing = db.prepare("SELECT grantId FROM zalo_grants WHERE adapter='personal' AND accountId=? AND conversationId=? AND conversationType='direct' AND senderId=?")
              .get(input.accountId, conversationId, input.accountId) as { grantId: string } | undefined;
            const count = db.prepare("SELECT COUNT(*) AS count FROM zalo_grants WHERE adapter='personal' AND accountId=?").get(input.accountId) as { count: number };
            if (!existing && count.count >= 32) return json(res, 409, { error: "scope-limit" });
            const grantId = existing?.grantId ?? inbox.enroll({ adapter: "personal", accountId: input.accountId, conversationId,
              conversationType: "direct", senderId: input.accountId, retentionDays: 7 });
            return json(res, 200, { grantId, conversationId });
          } finally { try { db?.close(); } finally { try { release?.(); } finally { unblock(); } } }
        } finally { res.off("close", disconnect); }
      }
      if (input.action === "send") {
        const result = await runtime.send(input.accountId, input.grantId, input.sourceId, input.text);
        if (!res.destroyed) return json(res, 200, { state: result });
        return;
      }
      if (input.action === "start") {
        if (input.automatic && !input.autoConfirmed) return json(res, 400, { error: "confirmation-required" });
        const controller = new AbortController(), disconnect = () => controller.abort(); res.once("close", disconnect);
        try { await runtime.start(input.accountId, input.grantId, input.automatic === true, controller.signal); } finally { res.off("close", disconnect); }
        if (!res.destroyed) return json(res, 200, { state: runtime.status(input.accountId), autoState: runtime.autoStatus(input.accountId), ...(runtime.sendHeld(input.accountId) ? { sendHeld: true } : {}) });
        return;
      }
      let release: (() => void) | undefined, unblock: (() => void) | undefined;
      if (input.action === "revoke") { unblock = runtime.blockAccount(input.accountId); try { release = acquireLease(input.accountId); } catch { unblock(); throw Error("unavailable"); } }
      if (input.action === "enroll") release = acquireLease(input.accountId);
      let db: DatabaseSync | undefined;
      try {
        if ((input.action === "enroll" || input.action === "revoke") && (!(await login.list()).includes(input.accountId) || !enabled() || res.destroyed)) return json(res, 409, { error: "account-unavailable" });
        db = openDatabase(); const inbox = createZaloInbox(db);
        if (input.action === "list") return json(res, 200, { grants: db.prepare("SELECT grantId,conversationId,conversationType,senderId,retentionDays FROM zalo_grants WHERE adapter='personal' AND accountId=? ORDER BY since LIMIT 32").all(input.accountId) });
        if (input.action === "enroll") {
          if (input.conversationType === "direct" && input.senderId !== input.conversationId) return json(res, 400, { error: "invalid-scope" });
          const count = db.prepare("SELECT COUNT(*) AS count FROM zalo_grants WHERE adapter='personal' AND accountId=?").get(input.accountId) as { count: number };
          if (count.count >= 32) return json(res, 409, { error: "scope-limit" });
          const value = inbox.enroll({ adapter: "personal", accountId: input.accountId, conversationId: input.conversationId,
            conversationType: input.conversationType, senderId: input.senderId, retentionDays: 7 });
          return json(res, 200, { grantId: value });
        }
        const grant = inbox.grant(input.grantId);
        if (!grant || grant.adapter !== "personal" || grant.accountId !== input.accountId) return json(res, 404, { error: "scope-unavailable" });
        if (input.action === "read") {
          const events = inbox.readLatest(input.grantId, 100);
          const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='zalo_personal_oversized'").get();
          const overflowExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='zalo_personal_overflow'").get();
          const markers = `SELECT grantId,sourceId FROM zalo_personal_oversized${overflowExists ? " UNION SELECT grantId,sourceId FROM zalo_personal_overflow" : ""}`;
          const oversized = exists ? db.prepare(`SELECT e.adapter,e.accountId,e.conversationId,g.conversationType,e.messageId,g.senderId,e.timestamp,e.text,e.direction
            FROM (${markers}) o JOIN zalo_events e ON e.grantId=o.grantId AND e.messageId=o.sourceId JOIN zalo_grants g ON g.grantId=e.grantId
            WHERE o.grantId=? AND NOT EXISTS (SELECT 1 FROM zalo_personal_send_receipts r WHERE r.accountId=? AND r.grantId=o.grantId AND r.sourceId=o.sourceId)
            ORDER BY e.timestamp,e.messageId LIMIT 99`).all(input.grantId, input.accountId) : [];
          const sources = new Set(oversized.map(event => event.messageId));
          const pending = exists ? db.prepare(`SELECT 1 FROM (${markers}) o WHERE o.grantId=? AND o.sourceId=? AND NOT EXISTS
            (SELECT 1 FROM zalo_personal_send_receipts r WHERE r.accountId=? AND r.grantId=o.grantId AND r.sourceId=o.sourceId)`) : undefined;
          return json(res, 200, { events: [...oversized.map(event => ({ ...event, needsManualReply: true })),
            ...events.filter(event => !sources.has(event.messageId)).slice(-(100 - oversized.length)).map(event => ({ ...event, needsManualReply: !!pending?.get(input.grantId, event.messageId, input.accountId) }))] });
        }
        db.exec("CREATE TABLE IF NOT EXISTS zalo_personal_account_holds(accountId TEXT PRIMARY KEY)");
        const store = db;
        const removed = zaloWrite(store, () => {
          const receipts = store.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='zalo_personal_send_receipts'").get();
          if (receipts && store.prepare("SELECT 1 FROM zalo_personal_send_receipts WHERE accountId=? AND grantId=? AND state='unknown' LIMIT 1").get(input.accountId, input.grantId))
            store.prepare("INSERT OR IGNORE INTO zalo_personal_account_holds VALUES(?)").run(input.accountId);
          const removed = inbox.revoke(input.grantId);
          const quotaExists = store.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='zalo_personal_auto_quota'").get();
          if (removed && quotaExists && !store.prepare("SELECT 1 FROM zalo_grants WHERE adapter='personal' AND accountId=? AND senderId=? LIMIT 1").get(input.accountId, grant.senderId))
            store.prepare("DELETE FROM zalo_personal_auto_quota WHERE accountId=? AND senderId=?").run(input.accountId, grant.senderId);
          const dailyExists = store.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='zalo_personal_auto_daily'").get();
          if (removed && dailyExists && !store.prepare("SELECT 1 FROM zalo_grants WHERE adapter='personal' AND accountId=? AND senderId=? LIMIT 1").get(input.accountId, grant.senderId))
            store.prepare("DELETE FROM zalo_personal_auto_daily WHERE accountId=? AND senderId=?").run(input.accountId, grant.senderId);
          return removed;
        });
        const receiptsExist = store.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='zalo_personal_send_receipts'").get();
        const held = !!store.prepare("SELECT 1 FROM zalo_personal_account_holds WHERE accountId=?").get(input.accountId) ||
          (!!receiptsExist && !!store.prepare("SELECT 1 FROM zalo_personal_send_receipts WHERE accountId=? AND state='unknown' LIMIT 1").get(input.accountId));
        return json(res, 200, { removed, ...(held ? { sendHeld: true } : {}) });
      } finally { try { db?.close(); } finally { try { release?.(); } finally { unblock?.(); } } }
    } catch { if (!res.destroyed) return json(res, 503, { error: "runtime-unavailable" }); }
  };
}
