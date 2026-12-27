import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { REVIEW_PATH, changeReview, emptyReview, validReview, type WorkspaceReview } from "../../shared/workspace-review.ts";
import { PASS, type RouteHandler } from "./pass.ts";

/** The personal server owns one projection. Team members, shared services, clients and guest links never inherit it. */
export function reviewRoutes(dir: string, personal: () => boolean): RouteHandler {
  const file = join(dir, "workspace-review.json");
  function persist(value: WorkspaceReview) {
    const tmp = file + "." + randomUUID();
    try {
      writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
      renameSync(tmp, file);
    } finally { if (existsSync(tmp)) unlinkSync(tmp); }
  }
  return async ({ path, method, auth, req, res, readBody, json }) => {
    if (path !== REVIEW_PATH) return PASS;
    res.setHeader("Cache-Control", "private, no-store");
    if (!personal() || !auth.scopes.includes("admin") ||
        (auth.kind === "loopback" && !auth.desktopViewer && !auth.desktopOwner && !auth.companionDevice) ||
        (auth.kind === "session" && (auth.via === "ticket" || auth.session.installation))) {
      return json(res, 403, { error: "owner_required" });
    }
    if (method !== "GET" && method !== "POST") return json(res, 405, { error: "method_not_allowed" });
    const body = method === "POST" ? await readBody(req, 131072) : undefined;
    // No await between reading the revision and replacing the file on this server.
    const exists = existsSync(file);
    const state: unknown = exists ? JSON.parse(readFileSync(file, "utf8")) : emptyReview();
    if (!validReview(state)) return json(res, 503, { error: "review_unavailable" });
    if (method === "GET") {
      if (!exists) persist(state);
      return json(res, 200, state);
    }
    const result = changeReview(state, body);
    if (result.status !== 200) return json(res, result.status, { error: result.error });
    persist(result.review);
    return json(res, 200, result.review);
  };
}
