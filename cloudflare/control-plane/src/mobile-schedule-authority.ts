import { accountSession, type ControlPlaneAuth } from "./auth";
import { HTTPError, json, readBoundedJSON, readOptionalBoundedJSON } from "./http";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
function decode(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length > 4096) throw new HTTPError(401, "unauthorized");
  try { return Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0)); }
  catch { throw new HTTPError(401, "unauthorized"); }
}
async function key(secret: string) {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name:"HMAC", hash:"SHA-256" }, false, ["sign", "verify"]);
}
async function limit(env: Env, owner: string, action: string): Promise<void> {
  const now = Date.now(), cutoff = now - 60_000;
  const result = await env.DB.prepare(`INSERT INTO control_action_rate_limits
    (user_id,action,window_started_at,attempts,updated_at)
    SELECT id,?,?,1,? FROM "user" WHERE id=?
    ON CONFLICT(user_id,action) DO UPDATE SET
      attempts=CASE WHEN window_started_at<=? THEN 1 ELSE attempts+1 END,
      window_started_at=CASE WHEN window_started_at<=? THEN excluded.window_started_at ELSE window_started_at END,
      updated_at=excluded.updated_at WHERE window_started_at<=? OR attempts<120`)
    .bind(action,now,now,owner,cutoff,cutoff,cutoff).run();
  if (!result.meta.changes) throw new HTTPError(429,"rate_limited");
}

/** An issuer-bound proof authorizes only a liveness query, never account access. */
export async function issueScheduleProof(request: Request, env: Env, auth: ControlPlaneAuth): Promise<Response> {
  const account = await accountSession(request, auth);
  if (!account?.user.emailVerified) throw new HTTPError(401, "unauthorized");
  await limit(env,account.user.id,"schedule_proof_issue");
  const body = await readOptionalBoundedJSON(request);
  const persistent = body && typeof body === "object" && !Array.isArray(body) && body.afterLogout === true;
  const expiresAt = persistent ? Date.now() + 31 * 86400000 : account.session.expiresAt.getTime();
  if (persistent) {
    const saved = await env.DB.prepare(`INSERT INTO mobile_schedule_sessions(session_id,owner,expires)
      SELECT id,userId,? FROM "session" WHERE id=? AND userId=?
      ON CONFLICT(session_id) DO UPDATE SET expires=max(excluded.expires,expires)`)
      .bind(expiresAt,account.session.id,account.user.id).run();
    if (!saved.meta.changes) throw new HTTPError(401,"unauthorized");
    await env.DB.prepare("DELETE FROM mobile_schedule_sessions WHERE owner=? AND expires<=?").bind(account.user.id,Date.now()).run();
  }
  const payload = encode(encoder.encode(JSON.stringify({
    v:persistent ? 2 : 1, owner:account.user.id, session:account.session.id,
    ...(persistent ? { expiresAt } : {}),
  })));
  const signature = await crypto.subtle.sign("HMAC", await key(env.BETTER_AUTH_SECRET), encoder.encode(`mobile-schedule:${payload}`));
  return json({ proof:`${payload}.${encode(new Uint8Array(signature))}`, expiresAt, ...(persistent ? {afterLogout:true} : {}) });
}

export async function checkScheduleProof(request: Request, env: Env): Promise<Response> {
  const body = await readBoundedJSON(request, 8192);
  if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.proof !== "string" || body.proof.length > 4096) throw new HTTPError(400, "invalid_request");
  const parts = body.proof.split(".");
  if (parts.length !== 2 || !await crypto.subtle.verify("HMAC", await key(env.BETTER_AUTH_SECRET), decode(parts[1]), encoder.encode(`mobile-schedule:${parts[0]}`))) throw new HTTPError(401, "unauthorized");
  let proof: { v?: unknown; owner?: unknown; session?: unknown; expiresAt?: unknown };
  try { proof = JSON.parse(decoder.decode(decode(parts[0]))); } catch { throw new HTTPError(401, "unauthorized"); }
  if ((proof.v !== 1 && proof.v !== 2) || typeof proof.owner !== "string" || typeof proof.session !== "string" || proof.owner.length > 256 || proof.session.length > 256) throw new HTTPError(401, "unauthorized");
  await limit(env,proof.owner,"schedule_proof_check");
  if (proof.v === 2) {
    const active = typeof proof.expiresAt === "number" && Number.isSafeInteger(proof.expiresAt) &&
      proof.expiresAt > Date.now() && !!await env.DB.prepare(`SELECT 1 FROM mobile_schedule_sessions g JOIN "user" u ON g.owner=u.id
        WHERE g.owner=? AND g.session_id=? AND g.expires>=? AND u.emailVerified=1`)
        .bind(proof.owner,proof.session,proof.expiresAt).first();
    return json({ active, owner:proof.owner });
  }
  const row = await env.DB.prepare('SELECT s."expiresAt" FROM "session" s JOIN "user" u ON u.id=s."userId" WHERE s.id=? AND s."userId"=? AND u."emailVerified"=1').bind(proof.session, proof.owner).first<{ expiresAt: number | string }>();
  const expiry = row && (typeof row.expiresAt === "number" ? row.expiresAt : Date.parse(row.expiresAt));
  return json({ active: typeof expiry === "number" && Number.isFinite(expiry) && expiry > Date.now(), owner:proof.owner });
}

export async function handleAccountAuth(request:Request,env:Env,auth:ControlPlaneAuth) {
  const path = new URL(request.url).pathname.replace(/\/+$/, "");
  if (request.method !== "POST" || !/^\/api\/auth\/revoke-(?:session|sessions|other-sessions)$/.test(path))
    return auth.handler(request);
  const session = await auth.api.getSession({headers:request.headers,query:{disableCookieCache:true,disableRefresh:true}});
  if (!session) throw new HTTPError(401,"unauthorized");
  const owner = session.user.id;
  let withdrawal;
  if (path.endsWith("/revoke-session")) {
    const body = await readBoundedJSON(request.clone() as Request);
    if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.token !== "string")
      throw new HTTPError(400,"invalid_request");
    const target = await env.DB.prepare('SELECT id FROM "session" WHERE userId=? AND token=?').bind(owner,body.token).first<{id:string}>();
    if (target) withdrawal=env.DB.prepare("DELETE FROM mobile_schedule_sessions WHERE owner=? AND session_id=?").bind(owner,target.id);
  } else if (path.endsWith("/revoke-other-sessions")) {
    withdrawal=env.DB.prepare("DELETE FROM mobile_schedule_sessions WHERE owner=? AND session_id<>?").bind(owner,session.session.id);
  } else {
    withdrawal=env.DB.prepare("DELETE FROM mobile_schedule_sessions WHERE owner=?").bind(owner);
  }
  const response=await auth.handler(request);
  if (response.ok && withdrawal) await withdrawal.run();
  return response;
}
