import { reviewed, type desktopReview } from "../host/twin-owner-review.ts";
import type { createPhoneTwinGrants } from "../phone-twin-grants.ts";
import { PASS, type RouteHandler } from "./table.ts";

export function createPhoneTwinGrantRoutes(
  grants: ReturnType<typeof createPhoneTwinGrants>, scope: () => string | undefined, invalidate: () => void, review?: typeof desktopReview,
): RouteHandler {
  return async ({ path, method, auth, req, res, readBody, json }) => {
    const match = /^\/api\/ai-twin\/owner-phones\/([\w-]{1,128})$/.exec(path);
    if (!match) return PASS;
    res.setHeader("Cache-Control", "private, no-store");
    if (auth.kind !== "loopback" || auth.desktopOwner !== true || auth.companionDevice || auth.trust === "service") {
      return json(res, 404, { error: "not_found" });
    }
    const device = match[1]!;
    try {
      const epoch = scope();
      if (!epoch) return json(res, 404, { error: "not_found" });
      if (method === "GET") {
        const state = grants.read(device, epoch);
        return state ? json(res, 200, state) : json(res, 404, { error: "not_found" });
      }
      if (method !== "POST") return json(res, 405, { error: "method_not_allowed" });
      if (req.headers["content-type"]?.split(";")[0]?.trim() !== "application/json") return json(res, 415, { error: "json_required" });
      const body = await readBody(req, 1024);
      if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.enabled !== "boolean" ||
          (body.version !== null && typeof body.version !== "string")) return json(res, 400, { error: "invalid_grant" });
      if (res.destroyed) return;
      if (body.scope !== epoch || scope() !== epoch) return json(res, 409, { error: "twin_changed" });
      let identity: string | undefined;
      if (body.enabled) {
        identity = grants.pairing(device);
        if (!identity || grants.read(device, epoch)?.version !== body.version) return json(res, 409, { error: "twin_changed" });
        if (!await reviewed(res, review, { operation: "allow-learning-from-paired-phone", device, scope: epoch, version: body.version })) {
          return json(res, 409, { error: "twin_review_declined" });
        }
        if (res.destroyed || scope() !== epoch) return json(res, 409, { error: "twin_changed" });
      }
      const next = grants.change(device, epoch, body.version, body.enabled, identity);
      if (!next) return json(res, 409, { error: "twin_changed" });
      invalidate();
      return json(res, 200, next);
    } catch { return json(res, 503, { error: "phone_grant_unavailable" }); }
  };
}
