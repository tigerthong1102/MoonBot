import { z } from "zod";
import type { createZaloPersonalLogin } from "../zalo-personal-login.ts";
import { isZaloDesktopOwner } from "./zalo-official.ts";
import { PASS, type RouteHandler } from "./table.ts";

const action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("begin") }).strict(),
  z.object({ action: z.literal("status"), id: z.uuid() }).strict(),
  z.object({ action: z.literal("cancel"), id: z.uuid() }).strict(),
  z.object({ action: z.literal("save"), id: z.uuid(), accountId: z.string().regex(/^[1-9][0-9]{0,31}$/) }).strict(),
  z.object({ action: z.literal("remove"), accountId: z.string().regex(/^[1-9][0-9]{0,31}$/), confirmed: z.literal(true) }).strict(),
]);

export function createZaloPersonalLoginRoutes(local: boolean, login: ReturnType<typeof createZaloPersonalLogin>, enabled: () => boolean): RouteHandler {
  return async ({ req, res, path, method, auth, readBody, json }) => {
    if (path !== "/api/zalo-personal/login") return PASS;
    res.setHeader("Cache-Control", "no-store");
    if (!isZaloDesktopOwner(local, auth) || !enabled()) return json(res, 403, { error: "pilot-unavailable" });
    if (method === "GET") {
      try { return json(res, 200, { available: true, accounts: await login.list() }); }
      catch { return json(res, 503, { error: "login-unavailable" }); }
    }
    if (method !== "POST") return json(res, 405, { error: "method-not-allowed" });
    if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") return json(res, 415, { error: "json-required" });
    try {
      const body: unknown = await readBody(req, 1024), parsed = action.safeParse(body);
      if (!parsed.success) return json(res, 400, { error: "invalid-action" });
      const input = parsed.data;
      if (!enabled() || res.destroyed) return;
      if (input.action === "begin") return json(res, 200, { id: login.start() });
      if (input.action === "remove") { await login.remove(input.accountId); if (!res.destroyed) return json(res, 200, { state: "removed" }); return; }
      const current = login.status(input.id);
      if (!current) return json(res, 409, { error: "session-unavailable" });
      if (input.action === "status") return json(res, 200, current);
      if (input.action === "cancel") return json(res, login.cancel() ? 200 : 409, { state: "cancelled" });
      const controller = new AbortController(), disconnect = () => controller.abort();
      res.once("close", disconnect);
      try { await login.save(input.id, input.accountId, controller.signal); }
      finally { res.off("close", disconnect); }
      if (!res.destroyed) return json(res, 200, { state: "saved" });
    } catch { if (!res.destroyed) return json(res, 503, { error: "login-unavailable" }); }
  };
}
