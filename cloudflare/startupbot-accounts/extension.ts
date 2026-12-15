import type { ControlPlaneAuth } from "../control-plane/src/auth";
import { errorResponse, json, readBoundedJSON } from "../control-plane/src/http";
import { passkey } from "../control-plane/src/standalone-passkey";
import { requireSecureSession } from "./security";
import { issueSession } from "./session";
import { limit } from "./challenge";
import { digest } from "../control-plane/src/standalone-crypto";
import { checkTurnstile, widgetKey } from "./turnstile";
import { accountPage } from "./web";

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
  const hash = await digest(env, "poll", secret);
  const row = await env.DB.prepare("SELECT approvedBy FROM sb_device WHERE code=? AND digest=? AND expires>?")
    .bind(code, hash, Date.now())
    .first<{ approvedBy: string | null }>();
  if (!row) return gone();
  const userId = row.approvedBy;
  if (!userId) return pending();
  // Consume approval only while its issuing session still exists. Never release a token to a losing poll.
  return issueSession(request, auth, userId, {}, async (id) => {
    const [take] = await env.DB.batch([
      env.DB.prepare("DELETE FROM sb_device WHERE code=? AND digest=? AND approvedBy=? AND expires>?").bind(
        code,
        hash,
        userId,
        Date.now(),
      ),
      env.DB.prepare("INSERT INTO sb_device_session(sessionId) VALUES(?)").bind(id),
    ]);
    return take.meta.changes === 1;
  });
}

export async function handleExtension(request: Request, env: Env, auth: ControlPlaneAuth) {
  const { pathname: path, origin } = new URL(request.url);
  const post = request.method === "POST";
  if (path === "/account" && request.method === "GET") return accountPage(widgetKey(env));
  await checkTurnstile(request, env);
  if (
    !/^\/v1\/(device\/(start|approve|poll)|sessions|passkey\/(login|register|login-options|register-options|remove|list))$/.test(
      path,
    )
  )
    return null;
  if (!post && (request.method !== "GET" || !["/v1/sessions", "/v1/passkey/list"].includes(path)))
    return invalid();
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
