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
  z.object({ action: z.literal("start"), accountId: id, grantId }).strict(),
  z.object({ action: z.literal("stop"), accountId: id }).strict(),
  z.object({ action: z.literal("status"), accountId: id }).strict(),
  z.object({ action: z.literal("read"), accountId: id, grantId }).strict(),
  z.object({ action: z.literal("revoke"), accountId: id, grantId, confirmed: z.literal(true) }).strict(),
  z.object({ action: z.literal("send"), accountId: id, grantId, sourceId: id, text: z.string().min(1).max(2000).refine(text => !!text.trim()), confirmed: z.literal(true) }).strict(),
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
      if (input.action === "status") return json(res, 200, { state: runtime.status(input.accountId), activeGrantId: runtime.activeGrantId(input.accountId) });
      if (!(await login.list()).includes(input.accountId) || !enabled() || res.destroyed) return json(res, 409, { error: "account-unavailable" });
      if (input.action === "send") {
        const result = await runtime.send(input.accountId, input.grantId, input.sourceId, input.text);
        if (!res.destroyed) return json(res, 200, { state: result });
        return;
      }
      if (input.action === "start") {
        const controller = new AbortController(), disconnect = () => controller.abort(); res.once("close", disconnect);
        try { await runtime.start(input.accountId, input.grantId, controller.signal); } finally { res.off("close", disconnect); }
        if (!res.destroyed) return json(res, 200, { state: runtime.status(input.accountId) });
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
        if (input.action === "read") return json(res, 200, { events: inbox.readLatest(input.grantId, 100) });
        db.exec("CREATE TABLE IF NOT EXISTS zalo_personal_account_holds(accountId TEXT PRIMARY KEY)");
        const store = db;
        const removed = zaloWrite(store, () => {
          const receipts = store.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='zalo_personal_send_receipts'").get();
          if (receipts && store.prepare("SELECT 1 FROM zalo_personal_send_receipts WHERE accountId=? AND grantId=? AND state='unknown' LIMIT 1").get(input.accountId, input.grantId))
            store.prepare("INSERT OR IGNORE INTO zalo_personal_account_holds VALUES(?)").run(input.accountId);
          return inbox.revoke(input.grantId);
        });
        return json(res, 200, { removed });
      } finally { try { db?.close(); } finally { try { release?.(); } finally { unblock?.(); } } }
    } catch { if (!res.destroyed) return json(res, 503, { error: "runtime-unavailable" }); }
  };
}
