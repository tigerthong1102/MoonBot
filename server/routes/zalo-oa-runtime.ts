import { z } from "zod";
import type { createZaloOaRuntimeHost } from "../zalo-oa-runtime-host.ts";
import { isZaloDesktopOwner } from "./zalo-official.ts";
import { PASS, type RouteHandler } from "./table.ts";

const id = z.string().regex(/^[0-9]{1,32}$/);
const scope = { appId: id, accountId: id };
const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("activate"), ...scope, consent: z.literal(true), acceptFirstMessageLoss: z.literal(true) }).strict(),
  z.object({ action: z.literal("status"), ...scope }).strict(),
  z.object({ action: z.literal("approve"), ...scope, senderId: id, retentionDays: z.number().int().min(1).max(365), confirmed: z.literal(true) }).strict(),
  z.object({ action: z.literal("read"), ...scope, grantId: z.uuid(), after: z.object({ timestamp: z.number().int().nonnegative().safe(), messageId: z.string().min(1).max(256) }).strict().optional() }).strict(),
  z.object({ action: z.literal("previewReply"), ...scope, grantId: z.uuid(), sourceId: z.string().min(1).max(256), text: z.string().min(1).max(2000) }).strict(),
  z.object({ action: z.literal("sendReply"), ...scope, grantId: z.uuid(), sourceId: z.string().min(1).max(256), text: z.string().min(1).max(2000),
    actionId: z.uuid(), digest: z.string().regex(/^[a-f0-9]{64}$/), confirmed: z.literal(true), acknowledgePossibleFees: z.literal(true) }).strict(),
  z.object({ action: z.literal("revoke"), ...scope, grantId: z.uuid(), confirmed: z.literal(true) }).strict(),
  z.object({ action: z.literal("stop"), ...scope }).strict(),
]);

export function createZaloOaRuntimeRoutes(local: boolean, runtime: ReturnType<typeof createZaloOaRuntimeHost>,
  enabled = () => process.platform !== "win32" && process.env.STARTUPBOT_ZALO_OA_PILOT === "1"): RouteHandler {
  return async ({ req, res, path, method, auth, readBody, json }) => {
    if (path !== "/api/zalo-oa/runtime") return PASS;
    res.setHeader("Cache-Control", "no-store");
    if (!isZaloDesktopOwner(local, auth) || !enabled()) return json(res, 403, { error: "pilot-unavailable" });
    if (method !== "POST") return json(res, 405, { error: "method-not-allowed" });
    if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") return json(res, 415, { error: "json-required" });
    const controller = new AbortController(), cancel = () => controller.abort();
    res.once("close", cancel);
    try {
      const body: unknown = await readBody(req, 16384);
      const parsed = input.safeParse(body);
      if (body && typeof body === "object") for (const field of Object.keys(body)) delete (body as Record<string, unknown>)[field];
      if (!parsed.success) return json(res, 400, { error: "invalid-action" });
      if (res.destroyed) return;
      if (!enabled()) return json(res, 403, { error: "pilot-unavailable" });
      const action = parsed.data, { appId, accountId } = action;
      if (action.action === "activate") {
        const result = await runtime.activate(appId, accountId, controller.signal);
        if (!res.destroyed && enabled()) return json(res, result ? 200 : 503, result ?? { error: "runtime-unavailable" });
        runtime.stopAccount(appId, accountId); return;
      }
      if (action.action === "status") return json(res, 200, runtime.status(appId, accountId) ?? { state: "stopped" });
      if (action.action === "stop") {
        runtime.stopAccount(appId, accountId); return json(res, 200, { state: "stopped" });
      }
      if (action.action === "approve") {
        const grantId = runtime.approve(appId, accountId, action.senderId, action.retentionDays);
        return json(res, grantId ? 200 : 409, grantId ? { grantId } : { error: "approval-unavailable" });
      }
      if (action.action === "previewReply") {
        const preview = runtime.previewReply(appId, accountId, action.grantId, action.sourceId, action.text);
        return json(res, preview ? 200 : 409, preview ?? { error: "reply-unavailable" });
      }
      if (action.action === "sendReply") {
        const result = await runtime.sendReply(appId, accountId, action, controller.signal);
        if (!res.destroyed) return json(res, 200, result);
        return;
      }
      if (action.action === "revoke") return json(res, runtime.revoke(appId, accountId, action.grantId) ? 200 : 409, {});
      const events = runtime.read(appId, accountId, action.grantId, action.after);
      return json(res, events ? 200 : 409, events ? { events } : { error: "conversation-unavailable" });
    } catch { if (!res.destroyed) return json(res, 503, { error: "runtime-unavailable" }); }
    finally { res.off("close", cancel); }
  };
}
