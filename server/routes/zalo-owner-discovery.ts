import { z } from "zod";
import type { createZaloOwnerDiscovery } from "../zalo-owner-discovery.ts";
import { isZaloDesktopOwner, zaloOwnerDiscoveryEnabled } from "./zalo-official.ts";
import { PASS, type RouteHandler } from "./table.ts";

const action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("connect"), token: z.string().min(1).max(289) }).strict(),
  z.object({ action: z.literal("begin") }).strict(),
  z.object({ action: z.literal("check"), id: z.uuid() }).strict(),
  z.object({ action: z.literal("approve"), id: z.uuid(), accountId: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/) }).strict(),
  z.object({ action: z.literal("cancel"), id: z.uuid() }).strict(),
]);

export function createZaloOwnerDiscoveryRoutes(local: boolean, sessions: ReturnType<typeof createZaloOwnerDiscovery>,
  enabled: () => boolean = zaloOwnerDiscoveryEnabled): RouteHandler {
  return async ({ req, res, path, method, auth, readBody, json }) => {
    if (path !== "/api/zalo-official/owner-discovery") return PASS;
    res.setHeader("Cache-Control", "no-store");
    if (!isZaloDesktopOwner(local, auth) || !enabled()) return json(res, 403, { error: "pilot-unavailable" });
    if (method !== "POST") return json(res, 405, { error: "method-not-allowed" });
    if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") return json(res, 415, { error: "json-required" });
    const controller = new AbortController(), disconnect = () => controller.abort();
    res.once("close", disconnect);
    try {
      const body: unknown = await readBody(req, 1024), parsed = action.safeParse(body);
      if (body && typeof body === "object") for (const key of Object.keys(body)) delete (body as Record<string, unknown>)[key];
      if (!parsed.success) return json(res, 400, { error: "invalid-action" });
      if (controller.signal.aborted) return;
      if (!enabled()) return json(res, 403, { error: "pilot-unavailable" });
      const input = parsed.data;
      if (input.action === "cancel") { sessions.cancel(input.id); return json(res, 200, { state: "cancelled" }); }
      const result = input.action === "connect" ? await sessions.connect(input.token, controller.signal) :
        input.action === "begin" ? await sessions.begin(controller.signal) : input.action === "check"
        ? await sessions.check(input.id, controller.signal) : sessions.approve(input.id, input.accountId);
      if (!controller.signal.aborted) return json(res, 200, result);
    } catch (error) {
      if (!controller.signal.aborted) {
        const status = (error as { status?: unknown })?.status;
        return json(res, status === 400 || status === 413 ? status : 503, { error: status === 400 || status === 413 ? "invalid-action" : "status-unavailable" });
      }
    }
    finally { res.off("close", disconnect); }
  };
}
