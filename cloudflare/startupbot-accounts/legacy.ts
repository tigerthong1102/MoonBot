import { WorkerEntrypoint } from "cloudflare:workers";
import { errorResponse, HTTPError, json } from "../control-plane/src/http";
import { challenge, cleanup } from "./challenge";

// Only the invitation-checking gateway has this service binding. The public
// fetch handler does not dispatch to this class. No credentials are returned.
export async function legacyCode(env: Env, ctx: ExecutionContext, value: unknown) {
  if (typeof value !== "string" || value.length > 254) return errorResponse(400, "invalid_email");
  const email = value.trim().toLowerCase();
  const existing = await env.DB.prepare(`SELECT u.id FROM user u WHERE u.email=? AND u.emailVerified=1
    AND NOT EXISTS (SELECT 1 FROM sb_security WHERE userId=u.id)`).bind(email).first();
  if (!existing) return errorResponse(403, "browser_required");
  ctx.waitUntil(cleanup(env));
  await challenge(env, ctx, "signup", email, null);
  return json({ ok: true });
}

export class LegacySignIn extends WorkerEntrypoint<Env> {
  async fetch(request: Request) {
    if (request.method !== "POST" || request.url !== "https://legacy.internal/code")
      return errorResponse(404, "not_found");
    try {
      return await legacyCode(this.env, this.ctx, await request.json());
    } catch (e) {
      return e instanceof HTTPError ? errorResponse(e.status, e.code) : errorResponse(503, "account_unavailable");
    }
  }
}
