import { z } from "zod";
import { accountSession, type ControlPlaneAuth } from "./auth";
import { HTTPError, json, readBoundedJSON } from "./http";
import { requireInstallation } from "./installations";
import { dbNow, sessionExpiry } from "./session-time";

export const reminderPath = "/v1/installations/self/push/reminder";

export function reminderService(env: Env) {
  return (env as Env & { REMINDER_GRANT_INSTALLATION?: string }).REMINDER_GRANT_INSTALLATION;
}

export function reminderGrantsEnabled(env: Env) {
  return Boolean(reminderService(env)) && (env as Env & { REMINDER_GRANTS_ENABLED?: string }).REMINDER_GRANTS_ENABLED === "1";
}

export function checkServicePush(request: Request, env: Env, installation: string, sending: boolean) {
  if (installation !== reminderService(env)) return;
  const url = new URL(request.url);
  if (url.protocol !== "https:" || url.search || (sending && url.pathname !== reminderPath))
    throw new HTTPError(403, "forbidden");
}

const generation = z.int().positive();
const owner = z.string().min(1).max(128);
export const grantFields = { grantId: z.uuidv4(), generation, owner };
const device = z.strictObject({ tokenHash: z.string().regex(/^[a-f0-9]{64}$/), generation });
const change = z.discriminatedUnion("action", [
  device.extend({ action: z.literal("revoke") }),
  device.extend({
    action: z.literal("issue"), owner, expires: z.int().positive(),
    accountToken: z.string().max(4096).regex(/^[!-~]+$/),
  }),
]);

export const liveReminderGrant = `
  JOIN reminder_grants g ON g.installation=d.installation_id AND g.token_hash=d.token_hash AND g.credential=c.lookup_id
  JOIN session s ON s.id=g.issuer_session AND s.userId=g.owner
  JOIN user u ON u.id=s.userId AND u.emailVerified=1
  AND ${sessionExpiry("s")}>${dbNow} AND g.expires>${dbNow}`;

export async function changeReminderGrant(request: Request, env: Env, auth: ControlPlaneAuth) {
  const service = reminderService(env);
  if (!service) throw new HTTPError(404, "not_found");
  const url = new URL(request.url);
  if (url.protocol !== "https:" || url.search) throw new HTTPError(400, "invalid_request");
  const installation = await requireInstallation(request, env);
  if (installation.installation_id !== service) throw new HTTPError(403, "forbidden");
  const parsed = change.safeParse(await readBoundedJSON(request, 6144));
  if (!parsed.success) throw new HTTPError(400, "invalid_request");
  const body = parsed.data;
  const lookup = installation.lookup_id;
  if (body.action === "revoke") {
    const revoked = await env.DB.prepare(`INSERT INTO reminder_grants(installation,token_hash,generation)
      SELECT i.id,?,? FROM installations i JOIN installation_credentials c ON c.installation_id=i.id
      WHERE i.id=? AND i.revoked_at IS NULL AND c.lookup_id=? AND c.revoked_at IS NULL AND c.expires_at>${dbNow}
      ON CONFLICT(installation,token_hash) DO UPDATE SET generation=excluded.generation,
        grant_id=NULL,owner=NULL,issuer_session=NULL,credential=NULL,issued=NULL,expires=NULL
      WHERE excluded.generation>=reminder_grants.generation`)
      .bind(body.tokenHash, body.generation, service, lookup).run();
    if (!revoked.meta.changes) throw new HTTPError(409, "reminder_grant_unavailable");
    return json({ ok: true });
  }

  if (!reminderGrantsEnabled(env)) throw new HTTPError(404, "not_found");
  const session = await accountSession(new Request(url.origin, {
    headers: { authorization: `Bearer ${body.accountToken}` },
  }), auth);
  if (!session?.user.emailVerified || session.user.id !== body.owner) throw new HTTPError(401, "unauthorized");
  const issuer = session.session.id;
  const expiry = sessionExpiry("s");
  const [, read] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO reminder_grants(installation,token_hash,generation,grant_id,owner,issuer_session,credential,issued,expires)
      SELECT i.id,d.token_hash,?,?,s.userId,s.id,c.lookup_id,${dbNow},
        min(?,${dbNow}+28800000,${expiry},c.expires_at)
      FROM installations i JOIN installation_credentials c ON c.installation_id=i.id
      JOIN installation_push_devices d ON d.installation_id=i.id
      JOIN session s ON s.id=? AND s.userId=? JOIN user u ON u.id=s.userId AND u.emailVerified=1
      WHERE i.id=? AND i.revoked_at IS NULL AND c.lookup_id=? AND c.revoked_at IS NULL AND c.expires_at>${dbNow}
        AND d.token_hash=? AND d.purpose='alert' AND ${expiry}>${dbNow} AND ?>${dbNow}
      ON CONFLICT(installation,token_hash) DO UPDATE SET generation=excluded.generation,grant_id=excluded.grant_id,
        owner=excluded.owner,issuer_session=excluded.issuer_session,credential=excluded.credential,
        issued=excluded.issued,expires=excluded.expires WHERE excluded.generation>reminder_grants.generation`)
      .bind(body.generation, crypto.randomUUID(), body.expires, issuer, session.user.id, service, lookup, body.tokenHash, body.expires),
    env.DB.prepare(`SELECT g.grant_id AS grantId,g.generation,g.expires FROM installation_push_devices d
      JOIN installations i ON i.id=d.installation_id JOIN installation_credentials c ON c.installation_id=i.id
      ${liveReminderGrant}
      WHERE i.id=? AND i.revoked_at IS NULL AND c.lookup_id=? AND c.revoked_at IS NULL AND c.expires_at>${dbNow}
        AND d.token_hash=? AND d.purpose='alert' AND g.issuer_session=? AND g.owner=? AND g.generation=? AND g.expires<=?`)
      .bind(service, lookup, body.tokenHash, issuer, session.user.id, body.generation, body.expires),
  ]);
  const grant = read.results[0] as { grantId: string; generation: number; expires: number } | undefined;
  if (!grant) throw new HTTPError(409, "reminder_grant_unavailable");
  return json({ ...grant, issuerSession: issuer });
}
