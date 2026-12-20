import { WorkerEntrypoint } from "cloudflare:workers";
import { createAuth } from "../control-plane/src/auth";
import { z } from "../control-plane/src/standalone-crypto";
import { issueSession } from "./session";
import { errorResponse, HTTPError, json, readBoundedJSON, withBoundedRequestBody } from "../control-plane/src/http";
import { attempt, challenge, cleanup, commit, consume, invalid, releaseValidAttempt } from "./challenge";

// Only the invitation-checking gateway has this service binding. Never route
// private challenges through the public signup or password enrollment handlers.
const address = z.string().trim().toLowerCase().max(254).pipe(z.email());
const verification = z.object({ email: address, otp: z.string().regex(/^\d{8}$/) });
const eligible = `SELECT u.id FROM user u WHERE u.email=? AND u.emailVerified=1
  AND NOT EXISTS (SELECT 1 FROM sb_security WHERE userId=u.id)`;

async function legacyCode(env: Env, ctx: ExecutionContext, value: unknown) {
  const result = address.safeParse(value);
  if (!result.success) return errorResponse(400, "invalid_email");
  const email = result.data;
  const existing = await env.DB.prepare(eligible).bind(email).first<{ id: string }>();
  if (!existing) return errorResponse(403, "browser_required");
  ctx.waitUntil(cleanup(env));
  await challenge(env, ctx, "legacy", email, existing.id);
  return json({ ok: true });
}

async function verify(request: Request, env: Env, ctx: ExecutionContext) {
  const result = verification.safeParse(await readBoundedJSON(request, 2048));
  if (!result.success) return errorResponse(400, "invalid_request");
  const { email, otp } = result.data;
  const row = await attempt(env, { purpose: "legacy", email }, otp);
  const userId = row.revision;
  if (!userId || !await env.DB.prepare(eligible + " AND u.id=?").bind(email, userId).first()) invalid();
  await releaseValidAttempt(env, row);
  await commit(env, [consume(env, row)]);
  const auth = createAuth(env, ctx, {
    authBaseURL: env.BETTER_AUTH_URL, allowedOrigins: new Set([env.BETTER_AUTH_URL]), emailFrom: env.EMAIL_FROM,
  }, crypto.randomUUID(), "StartupBot", "vi");
  // Check again after session creation in case enrollment raced verification.
  return issueSession(request, auth, userId, {}, async sessionId => {
    return !!await env.DB.prepare(eligible + " AND u.id=? AND EXISTS (SELECT 1 FROM session WHERE id=? AND userId=u.id)")
      .bind(email, userId, sessionId).first();
  });
}

export class LegacySignIn extends WorkerEntrypoint<Env> {
  async fetch(request: Request) {
    if (request.method !== "POST") return errorResponse(404, "not_found");
    try {
      if (request.url === "https://legacy.internal/code")
        return await legacyCode(this.env, this.ctx, await (await withBoundedRequestBody(request, 2048)).json());
      if (request.url === "https://legacy.internal/verify") {
        if (!this.env.BETTER_AUTH_SECRET || this.env.BETTER_AUTH_SECRET.length < 32)
          return errorResponse(503, "account_unavailable");
        return await verify(request, this.env, this.ctx);
      }
      return errorResponse(404, "not_found");
    } catch (e) {
      return e instanceof HTTPError ? errorResponse(e.status, e.code) : errorResponse(503, "account_unavailable");
    }
  }
}
