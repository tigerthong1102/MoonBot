import { z } from "zod";
import type { createZaloClawbotSession } from "../zalo-clawbot-session.ts";
import { isZaloDesktopOwner, zaloOwnerQrEnabled } from "./zalo-official.ts";
import { PASS, type RouteHandler } from "./table.ts";

const schema = z.discriminatedUnion("action", [z.object({ action: z.literal("begin") }).strict(),
  z.object({ action: z.literal("check"), id: z.uuid() }).strict(), z.object({ action: z.literal("cancel"), id: z.uuid() }).strict()]);

export function createZaloClawbotSessionRoutes(local: boolean, sessions: ReturnType<typeof createZaloClawbotSession>): RouteHandler {
  return async ({ req, res, path, method, auth, readBody, json }) => {
    if (path !== "/api/zalo-official/owner-qr") return PASS;
    res.setHeader("Cache-Control", "no-store");
    if (!isZaloDesktopOwner(local, auth) || !zaloOwnerQrEnabled()) return json(res, 403, { error: "pilot-unavailable" });
    if (method !== "POST") return json(res, 405, { error: "method-not-allowed" });
    if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") return json(res, 415, { error: "json-required" });
    const accountId = process.env.STARTUPBOT_ZALO_OFFICIAL_ACCOUNT_ID;
    if (!accountId) return json(res, 409, { error: "unconfigured" });
    const controller = new AbortController();
    const disconnect = () => controller.abort();
    res.once("close", disconnect);
    try {
      const body: unknown = await readBody(req, 1024);
      const input = schema.safeParse(body);
      if (body && typeof body === "object") for (const key of Object.keys(body)) delete (body as Record<string, unknown>)[key];
      if (!input.success) return json(res, 400, { error: "invalid-action" });
      if (controller.signal.aborted) return;
      if (!zaloOwnerQrEnabled() || process.env.STARTUPBOT_ZALO_OFFICIAL_ACCOUNT_ID !== accountId) return json(res, 403, { error: "pilot-unavailable" });
      if (input.data.action === "cancel") { sessions.cancel(input.data.id, accountId); return json(res, 200, { state: "cancelled" }); }
      const result = input.data.action === "begin" ? await sessions.begin(accountId, controller.signal) :
        await sessions.check(input.data.id, accountId, controller.signal);
      if (!controller.signal.aborted) return json(res, 200, result);
    } catch { if (!controller.signal.aborted) return json(res, 503, { error: "status-unavailable" }); }
    finally { res.off("close", disconnect); }
  };
}
