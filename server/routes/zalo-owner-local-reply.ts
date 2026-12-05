import { homedir } from "node:os";
import { z } from "zod";
import { openZaloPrivateDatabase } from "../zalo-private-database.ts";
import { createZaloOwnerLocalReply } from "../zalo-owner-local-reply.ts";
import { startZaloLocalServer } from "../zalo-owner-local-server.ts";
import type { createZaloClawbotSession } from "../zalo-clawbot-session.ts";
import { isZaloDesktopOwner, zaloOwnerLocalReplyEnabled } from "./zalo-official.ts";
import { PASS, type RouteHandler } from "./table.ts";

const schema = z.object({ token: z.string().min(1).max(289).optional(), connectionId: z.uuid().optional(), approvedByOwner: z.literal(true),
  grantId: z.uuid(), sourceId: z.string().min(1).max(128) }).strict().refine(value => !!value.token !== !!value.connectionId);
const identifier = /^[A-Za-z0-9_.:-]{1,128}$/;

export function createZaloOwnerLocalReplyRoutes(local: boolean, home = homedir,
  localRequest: typeof fetch | undefined = undefined, zaloRequest: typeof fetch = fetch, startLocalServer = startZaloLocalServer,
  sessions?: ReturnType<typeof createZaloClawbotSession>): RouteHandler {
  let busy = false;
  return async ({ req, res, path, method, auth, readBody, json }) => {
    if (path !== "/api/zalo-official/owner-local-reply") return PASS;
    res.setHeader("Cache-Control", "no-store");
    const accountId = process.env.STARTUPBOT_ZALO_OFFICIAL_ACCOUNT_ID;
    const senderId = process.env.STARTUPBOT_ZALO_OWNER_SENDER_ID;
    const conversationId = process.env.STARTUPBOT_ZALO_OWNER_CHAT_ID;
    const model = process.env.STARTUPBOT_ZALO_OWNER_LOCAL_MODEL;
    const configured = () => zaloOwnerLocalReplyEnabled() &&
      process.env.STARTUPBOT_ZALO_OFFICIAL_ACCOUNT_ID === accountId && process.env.STARTUPBOT_ZALO_OWNER_SENDER_ID === senderId &&
      process.env.STARTUPBOT_ZALO_OWNER_CHAT_ID === conversationId && process.env.STARTUPBOT_ZALO_OWNER_LOCAL_MODEL === model;
    if (!isZaloDesktopOwner(local, auth) || !configured()) return json(res, 403, { error: "pilot-unavailable" });
    if (method !== "POST") return json(res, 405, { error: "method-not-allowed" });
    if (!accountId || !senderId || !conversationId || !model || !identifier.test(accountId) ||
        !identifier.test(senderId) || !identifier.test(conversationId)) return json(res, 409, { error: "unconfigured" });
    if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") return json(res, 415, { error: "json-required" });
    if (busy) return json(res, 409, { error: "busy" });
    busy = true;
    const controller = new AbortController();
    const disconnect = () => controller.abort();
    res.once("close", disconnect);
    let db;
    try {
      const body: unknown = await readBody(req, 1024);
      const input = schema.safeParse(body);
      if (body && typeof body === "object") for (const key of Object.keys(body)) delete (body as Record<string, unknown>)[key];
      if (!input.success) return json(res, 400, { error: "invalid-action" });
      if (controller.signal.aborted) return;
      if (!configured()) return json(res, 403, { error: "pilot-unavailable" });
      const token = input.data.token ?? (input.data.connectionId && sessions?.token(input.data.connectionId, accountId));
      if (!token) return json(res, 409, { error: "connection-unavailable" });
      const allowed = () => configured() && (!input.data.connectionId || sessions?.token(input.data.connectionId, accountId) === token);
      db = openZaloPrivateDatabase(home(), "inbox.sqlite");
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='zalo_webhook_endpoints' AND type='table'").get()) {
        return json(res, 409, { error: "unconfigured" });
      }
      const runtime = createZaloOwnerLocalReply({ db, accountId, owner: { senderId, conversationId }, model,
        allowed, localRequest, zaloRequest, startLocalServer });
      const result = await runtime.replyOnce(input.data, token, controller.signal);
      if (!controller.signal.aborted) return json(res, 200, result);
    } catch {
      if (!controller.signal.aborted) return json(res, 503, { error: "status-unavailable" });
    } finally { res.off("close", disconnect); db?.close(); busy = false; }
  };
}
