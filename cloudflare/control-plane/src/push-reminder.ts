import { z } from "zod";
import type { ReminderPushRequest, ReminderPushTarget } from "../../../packages/phone-protocol/src/phone-push";
import { grantFields, liveReminderGrant, reminderGrantsEnabled, reminderService } from "./reminder-grant";
import { dbNow } from "./session-time";
import { errorResponse } from "./http";
import { sha256 } from "./installations";
import { ANY_TOKEN, HOUR_MS, pushLimits, rateLimited, sendToRegistered } from "./push";

const schema = z.strictObject({
  v: z.literal(1),
  token: z.string().regex(ANY_TOKEN),
  occurrence: z.uuidv4().refine(value => value === value.toLowerCase()),
  scheduledFor: z.number().int().positive(),
  language: z.enum(["en", "vi"]).optional(),
}) satisfies z.ZodType<ReminderPushRequest>;
const requests = z.discriminatedUnion("v", [schema, schema.extend({ v: z.literal(2), ...grantFields })]);
const windowMs = 300_000;

function eventId(installation: string, tokenHash: string, occurrence: string) {
  return sha256(JSON.stringify(["reminder", installation, tokenHash, occurrence]));
}

export function sendReminderPush(request: Request, env: Env, pushFetch: typeof fetch, requestId: string) {
  const allowed = (env as Env & { REMINDER_PUSH_INSTALLATION?: string }).REMINDER_PUSH_INSTALLATION;
  return sendToRegistered(request, env, pushFetch, requestId, requests, async (body, row, config, now, installation) => {
    const service = reminderService(env);
    const admitted = body.v === 2
      ? installation === service && reminderGrantsEnabled(env)
      : installation !== service && installation === allowed;
    if (!admitted) return errorResponse(503, "push_unavailable");
    if (row.purpose !== "alert") return errorResponse(404, "push_device_unknown");
    const ttl = Math.floor((body.scheduledFor + windowMs - now) / 1000);
    if (body.scheduledFor > now || ttl < 1) return errorResponse(400, "invalid_reminder_time");
    const event = await eventId(installation, await sha256(body.token), body.occurrence);
    const target: ReminderPushTarget = { kind: "reminder", destination: "today", event };
    const title = body.language === "vi" ? "Bạn có lời nhắc trong Hôm nay" : "You have a reminder in Today";
    if (row.platform === "apns" && config.apns?.environments.has(row.environment)) {
      return { kind: "apns", config: config.apns, pushType: "alert", priority: 10, expiresInSeconds: Math.floor((body.scheduledFor + windowMs) / 1000) - Math.floor(now / 1000),
        collapseId: event, payload: { aps: { alert: { title }, sound: "default" }, omb: target } };
    }
    if (row.platform === "fcm" && config.fcm) {
      return { kind: "fcm", config: config.fcm, payload: { message: {
        token: body.token, data: { ...target, title, tag: event }, android: { priority: "HIGH", ttl: ttl + "s" },
      } } };
    }
    return errorResponse(503, "push_unavailable");
  }, async (body, row, installation, lookup, tokenHash) => {
    const event = await eventId(installation, tokenHash, body.occurrence);
    const now = Date.now();
    if (now >= body.scheduledFor + windowMs) return errorResponse(400, "invalid_reminder_time");
    const scope = body.v === 2 ? [body.grantId, body.generation, body.owner, body.scheduledFor] : [];
    const nonce = crypto.randomUUID();
    const limits = pushLimits(tokenHash);
    // Only this batch's nonce can debit either window. A full window produces
    // a transient NULL admission removed before commit, leaving the event retryable.
    const [, claim, global, device, blocked] = await env.DB.batch([
      env.DB.prepare(`DELETE FROM reminder_push_attempts WHERE expires_at <= ${dbNow}`),
      env.DB.prepare(`INSERT OR IGNORE INTO reminder_push_attempts(event_hash,expires_at,claim_nonce,admitted_at)
        SELECT ?,${dbNow}+86400000,?,CASE WHEN NOT EXISTS (
          SELECT 1 FROM installation_action_rate_limits r
          WHERE r.installation_id=d.installation_id AND r.window_started_at > ${dbNow}-${HOUR_MS}
            AND ((r.action=? AND r.attempts>=?) OR (r.action=? AND r.attempts>=?))
        ) THEN ${dbNow} END FROM installation_push_devices d
        JOIN installations i ON i.id=d.installation_id
        JOIN installation_credentials c ON c.installation_id=i.id
        ${body.v === 2 ? liveReminderGrant : ""}
        WHERE i.id=? AND i.revoked_at IS NULL AND c.lookup_id=? AND c.revoked_at IS NULL AND c.expires_at>${dbNow}
          AND ?>=${dbNow}+1000
          AND d.token_hash=? AND d.platform=? AND d.environment=? AND d.purpose='alert'
          ${body.v === 2 ? "AND g.grant_id=? AND g.generation=? AND g.owner=? AND g.issued<=?" : ""}`)
        .bind(event, nonce, limits[0].action, limits[0].limit, limits[1].action, limits[1].limit,
          installation, lookup, body.scheduledFor + windowMs, tokenHash, row.platform, row.environment, ...scope),
      ...limits.map(({ action }) => env.DB.prepare(`INSERT INTO installation_action_rate_limits
          (installation_id,action,window_started_at,attempts,updated_at)
        SELECT ?,?,admitted_at,1,admitted_at FROM reminder_push_attempts
          WHERE event_hash=? AND claim_nonce=? AND admitted_at IS NOT NULL
        ON CONFLICT(installation_id,action) DO UPDATE SET
          window_started_at=CASE WHEN window_started_at<=excluded.updated_at-${HOUR_MS} THEN excluded.updated_at ELSE window_started_at END,
          attempts=CASE WHEN window_started_at<=excluded.updated_at-${HOUR_MS} THEN 1 ELSE attempts+1 END,
          updated_at=excluded.updated_at`).bind(installation, action, event, nonce)),
      env.DB.prepare("DELETE FROM reminder_push_attempts WHERE event_hash=? AND claim_nonce=? AND admitted_at IS NULL")
        .bind(event, nonce),
    ]);
    if (claim.meta.changes !== 1) return errorResponse(409, "reminder_not_claimed");
    if (blocked.meta.changes === 1) return rateLimited(60);
    if (global.meta.changes !== 1 || device.meta.changes !== 1) return errorResponse(503, "push_unavailable");
    return null;
  });
}
