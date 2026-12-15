import { HTTPError, json, readBoundedJSON } from "../control-plane/src/http";
import { digest, generateRandomString } from "../control-plane/src/standalone-crypto";

const trustedCookie = "__Host-startupbot-device";
const trustSeconds = 30 * 86400;

export async function trusted(req: Request, env: Env, userId: string, revision: string) {
  const value = req.headers.get("cookie")?.split(";").map(part => part.trim())
    .find(part => part.startsWith(trustedCookie + "="))?.slice(trustedCookie.length + 1);
  if (!value || value.length !== 40) return false;
  const hash = await digest(env, "trusted", userId, revision, value);
  const agent = req.headers.get("user-agent")?.slice(0, 256) ?? "";
  return !!await env.DB.prepare("SELECT 1 FROM sb_trusted_device WHERE userId=? AND digest=? AND userAgent=? AND expiresAt>?")
    .bind(userId, hash, agent, Date.now()).first();
}

export async function remember(req: Request, response: Response, env: Env, userId: string, revision: string) {
  try {
    const value = generateRandomString(40);
    const hash = await digest(env, "trusted", userId, revision, value);
    const agent = req.headers.get("user-agent")?.slice(0, 256) ?? "";
    const stored = await env.DB.prepare(`INSERT INTO sb_trusted_device (id,userId,digest,userAgent,expiresAt)
      SELECT ?,userId,?,?,? FROM sb_security WHERE userId=? AND revision=? AND totp IS NULL`)
      .bind(crypto.randomUUID(), hash, agent, Date.now() + trustSeconds * 1000, userId, revision).run();
    if (!stored.meta.changes) return response;
    response.headers.append("set-cookie",
      `${trustedCookie}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${trustSeconds}`);
  } catch {
    // Authentication already committed. Without a trust cookie the next login needs a code.
  }
  return response;
}

export async function trustedDevices(req: Request, env: Env, userId: string) {
  if (req.method === "GET") {
    const devices = await env.DB.prepare(`SELECT id,userAgent,expiresAt FROM sb_trusted_device
      WHERE userId=? AND expiresAt>? ORDER BY expiresAt DESC`).bind(userId, Date.now())
      .all<{ id: string; userAgent: string; expiresAt: number }>();
    return json({ devices: devices.results });
  }
  const body = await readBoundedJSON(req);
  if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.id !== "string")
    throw new HTTPError(400, "invalid_request");
  await env.DB.prepare("DELETE FROM sb_trusted_device WHERE id=? AND userId=?").bind(body.id, userId).run();
  return json({ success: true });
}
