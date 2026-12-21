import type { ControlPlaneAuth } from "../control-plane/src/auth";
import { errorResponse, json, readBoundedJSON } from "../control-plane/src/http";
import { passkey } from "../control-plane/src/standalone-passkey";
import { requireSecureSession } from "./security";
import { issueSession, sessionResponse } from "../control-plane/src/standalone-session";
import { limit } from "./challenge";
import { digest } from "../control-plane/src/standalone-crypto";
import { checkTurnstile, widgetKey } from "./turnstile";
import { accountPage } from "./web";
import { mobileCheck } from "./mobile-check";

const hex = (bytes: Uint8Array) => Array.from(bytes, (n) => n.toString(16).padStart(2, "0")).join("");
const pending = () => json({ pending: true }, 202);
const gone = () => errorResponse(410, "expired");
const invalid = () => errorResponse(400, "invalid_request");

async function start(env: Env, raw: unknown) {
  if (typeof raw !== "string") return invalid();
  const email = raw.trim().toLowerCase();
  if (email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return invalid();
  const code = hex(crypto.getRandomValues(new Uint8Array(5))).toUpperCase();
  const secret = hex(crypto.getRandomValues(new Uint8Array(32)));
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sb_device WHERE expires<=?").bind(now),
    env.DB.prepare("DELETE FROM sb_auth_limit WHERE expires<=?").bind(now),
    env.DB.prepare("INSERT INTO sb_device(code,digest,email,expires) VALUES(?,?,?,?)").bind(
      code,
      await digest(env, "poll", secret),
      await digest(env, "device", email),
      now + 600000,
    ),
  ]);
  return json({ code, secret });
}

async function poll(request: Request, env: Env, auth: ControlPlaneAuth, code: string, secret: unknown) {
  if (typeof secret !== "string" || !/^[a-f0-9]{64}$/.test(secret)) return invalid();
  const retry = request.headers.get("idempotency-key");
  if (retry !== null && !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(retry))
    return invalid();
  const hash = await digest(env, "poll", secret);
  // A completed grant no longer matches the original secret alone. Keep only
  // a keyed digest and reference the existing session for transport retries.
  const receipt = retry && await digest(env, "poll-retry", code, secret, retry);
  const row = await env.DB.prepare(`SELECT approvedBy,completedSession FROM sb_device
    WHERE code=? AND expires>? AND ((completedSession IS NULL AND digest=?) OR
    (completedSession IS NOT NULL AND digest=?))`)
    .bind(code, Date.now(), hash, receipt)
    .first<{ approvedBy: string | null; completedSession: string | null }>();
  if (!row) return gone();
  const userId = row.approvedBy;
  if (!userId) return pending();
  if (row.completedSession) {
    const token = await env.DB.prepare(`SELECT s.token FROM session s JOIN sb_device_session d ON s.id=d.sessionId
      WHERE s.id=? AND s.userId=?`).bind(row.completedSession, userId).first<string>("token");
    if (!token) return gone();
    const active = await (await auth.$context).internalAdapter.findSession(token);
    if (!active?.user.emailVerified || active.user.id !== userId || active.session.expiresAt.getTime() <= Date.now())
      return gone();
    return sessionResponse(request, auth, active.user, token);
  }
  return issueSession(request, auth, userId, {}, async (id) => {
    const now = Date.now();
    const where = " WHERE code=? AND digest=? AND approvedBy=? AND expires>? AND completedSession IS NULL";
    const args = [code, hash, userId, now];
    const [take] = await env.DB.batch([
      receipt
        ? env.DB.prepare("UPDATE sb_device SET digest=?,completedSession=?,expires=min(expires,?)" + where)
            .bind(receipt, id, now + 30000, ...args)
        : env.DB.prepare("DELETE FROM sb_device" + where).bind(...args),
      env.DB.prepare("INSERT INTO sb_device_session(sessionId) VALUES(?)").bind(id),
    ]);
    return take.meta.changes === 1;
  });
}

const extensionPosts = new Set([
  "/v1/device/start", "/v1/device/approve", "/v1/device/poll", "/v1/sessions",
  "/v1/passkey/login", "/v1/passkey/login-options", "/v1/passkey/register",
  "/v1/passkey/register-options", "/v1/passkey/remove", "/v1/passkey/list",
]);
export function isExtensionRoute(path: string, method: string) {
  return method === "POST" ? extensionPosts.has(path) :
    method === "GET" && ["/account", "/account/mobile-check", "/v1/sessions", "/v1/passkey/list"].includes(path);
}

type PollBindings = { DEVICE_POLL_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> } };

export async function handleExtension(request: Request, env: Env & PollBindings, auth: ControlPlaneAuth) {
  const { pathname: path, origin } = new URL(request.url);
  const post = request.method === "POST";
  if (path === "/account/mobile-check" && !post) {
    const key = widgetKey(env);
    return key ? mobileCheck(key) : errorResponse(503, "verification_unavailable");
  }
  if (path === "/account" && request.method === "GET") {
    const key = widgetKey(env);
    return accountPage(key ?? "", key === null);
  }
  await checkTurnstile(request, env);
  if (!isExtensionRoute(path, request.method)) return null;
  if (path === "/v1/device/poll") {
    const key = request.headers.get("cf-connecting-ip") || "local";
    if (env.DEVICE_POLL_LIMITER) {
      if (!(await env.DEVICE_POLL_LIMITER.limit({ key })).success) return errorResponse(429, "rate_limited");
    } else {
      await limit(env, "poll", key, 120);
    }
  }
  const body = post ? await readBoundedJSON(request) : {};
  if (!body || typeof body !== "object" || Array.isArray(body)) return invalid();
  if (path.startsWith("/v1/device/")) {
    const { code, email, secret } = body;
    if (path.endsWith("/start")) {
      await limit(env, "start", request.headers.get("cf-connecting-ip") ?? "", 60);
      return start(env, email);
    }
    if (typeof code !== "string" || !/^[A-F0-9]{10}$/.test(code)) return invalid();
    if (path.endsWith("/poll")) return poll(request, env, auth, code, secret);
  }
  if (post && request.headers.get("origin") !== origin) return errorResponse(403, "origin_denied");
  const login = path.startsWith("/v1/passkey/login");
  if (login) await limit(env, "passkey", request.headers.get("cf-connecting-ip") ?? "", 30);
  const session = login
    ? null
    : post
      ? await requireSecureSession(request, env, auth)
      : await auth.api.getSession({ headers: request.headers });
  if (path.startsWith("/v1/passkey/")) {
    if (!login && !session) return errorResponse(403, "reauthenticate");
    return passkey(request, env, auth, session, path.slice(12), body);
  }
  if (!session) return errorResponse(403, "reauthenticate");
  const owner = session.user.id;
  if (path === "/v1/device/approve") {
    await limit(env, "approve", owner, 10);
    const email = await digest(env, "device", session.user.email.trim().toLowerCase());
    const result = await env.DB.prepare(
      `UPDATE sb_device SET approvedBy=?,approvedSession=?
      WHERE code=? AND email=? AND expires>? AND approvedBy IS NULL`,
    )
      .bind(owner, session.session.id, body.code, email, Date.now())
      .run();
    return result.meta.changes ? json({ ok: true }) : gone();
  }
  if (!post) {
    const sessions = await (await auth.$context).internalAdapter.listSessions(owner, { onlyActiveSessions: true });
    return json({
      sessions: sessions.map(({ id, userAgent, createdAt, expiresAt }) => ({
        id,
        current: id === session.session.id,
        userAgent: userAgent ?? "",
        createdAt: +createdAt,
        expiresAt: +expiresAt,
      })),
    });
  }
  if (typeof body.id !== "string" || body.id === session.session.id) return invalid();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM mobile_schedule_sessions WHERE owner=? AND session_id=?").bind(owner, body.id),
    env.DB.prepare("DELETE FROM session WHERE userId=? AND id=?").bind(owner, body.id),
  ]);
  return json({ ok: true });
}
