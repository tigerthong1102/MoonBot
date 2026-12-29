import { HTTPError, json } from "./http";
import { sessionExpiry } from "./inbox-generated-authority";
import { visiblePost } from "./inbox-history";
import { limit } from "./inbox-safety";
import { deliverInboxAlert, parse, readPushConfig, registerSchema, unavailable, type DeviceRow } from "./push";
import type { InboxEnv } from "./personal-inbox-worker";
import labels from "./inbox-push-labels.json";

export const pushConfig = (env: InboxEnv) => readPushConfig(env as unknown as Env);
export async function registerInboxPush(req: Request, env: InboxEnv, session: string, user: string) {
  if (req.method !== "POST") throw new HTTPError(405,"method_not_allowed");
  await limit(env.DB,user,"inbox_device",120,3600000);
  const { searchParams } = new URL(req.url);
  if (searchParams.get("remove") === "1") {
    await env.DB.prepare("DELETE FROM inbox_push_devices WHERE session=?").bind(session).run();
    return json({ok:true});
  }
  const data = await parse(req,registerSchema);
  const sound = req.headers.get("X-Inbox-Message-Sound");
  if (sound !== null && sound !== "0" && sound !== "1") throw new HTTPError(400,"invalid_request");
  const config = pushConfig(env) ?? unavailable();
  const platform = data.platform ?? "apns";
  const environment = data.environment ?? "production";
  if ("purpose" in data && data.purpose && data.purpose !== "alert") throw new HTTPError(400,"invalid_request");
  if (!config[platform]) unavailable();
  if (platform === "apns" && !config.apns?.environments.has(environment))
    throw new HTTPError(400,"push_environment_not_allowed");
  const withSound = sound !== null && await env.DB.prepare(
    "SELECT 1 FROM pragma_table_info('inbox_push_devices') WHERE name='message_sound'"
  ).first();
  const now = Date.now();
  // Token rotation or an account switch must remove queued notifications for the old session.
  const [, , result] = await env.DB.batch([
    env.DB.prepare("DELETE FROM inbox_push_devices WHERE platform=? AND token=? AND session!=?")
      .bind(platform,data.token,session),
    env.DB.prepare("DELETE FROM inbox_push_devices WHERE session=? AND (token!=? OR platform!=? OR environment!=?)")
      .bind(session,data.token,platform,environment),
    env.DB.prepare(`INSERT INTO inbox_push_devices(session,platform,environment,token,updated${withSound ? ",message_sound" : ""})
      SELECT id,?2,?3,?4,?5${withSound ? ",?7" : ""} FROM session s WHERE s.id=?1 AND s.userId=?6 AND ${sessionExpiry("s")}>?5
      AND (SELECT COUNT(*) FROM inbox_push_devices d JOIN session x ON d.session=x.id
        WHERE x.userId=?6 AND x.id!=?1 AND ${sessionExpiry("x")}>?5)<8
      ON CONFLICT(session) DO UPDATE SET updated=excluded.updated${withSound ? ",message_sound=excluded.message_sound" : ""}`)
      .bind(session,platform,environment,data.token,now,user,...(withSound ? [Number(sound)] : [])),
  ]);
  if (!result.meta.changes) throw new HTTPError(409,"device_limit");
  return json({ok:true});
}

type Destination = Omit<DeviceRow,"purpose"> & { session: string; updated: number; state:string; locale: string };
export async function pushRoom(env: InboxEnv, room: string, pushFetch: typeof fetch = fetch) {
  const config = pushConfig(env);
  if (!config) return;
  const now = Date.now();
  // Atomically consume events once. A hidden, muted, blocked or expired conversation stays silent.
  const [destinations] = await env.DB.batch<Destination>([
    env.DB.prepare(`SELECT d.*, m.state,l.locale FROM inbox_push_events e
      JOIN inbox_push_devices d ON d.session=e.device JOIN session s ON s.id=d.session AND s.userId=e.person
      JOIN inbox_members m ON m.room=e.room AND m.person=e.person JOIN inbox_rooms r ON r.id=m.room
      LEFT JOIN inbox_languages l ON l.person=e.person LEFT JOIN inbox_posts p ON p.seq=e.seq AND p.room=m.room
      WHERE e.room=?1 AND e.created>?2-600000 AND ${sessionExpiry("s")}>?2 AND m.silenced=0
      AND ((e.seq IS NULL AND m.state='pending') OR (p.seq IS NOT NULL AND ${visiblePost}
        AND p.author!=m.person AND (m.state='active' OR (r.contact_peer=m.person AND r.intro_nonce=p.nonce))))
      AND NOT EXISTS(SELECT 1 FROM inbox_blocks b WHERE
        (b.person=m.person AND b.sender=coalesce(p.author,r.owner)) OR
        (b.sender=m.person AND b.person=coalesce(p.author,r.owner)))
      AND NOT EXISTS(SELECT 1 FROM inbox_group_bans b WHERE b.room=e.room AND b.person=e.person)`).bind(room,now),
    env.DB.prepare("DELETE FROM inbox_push_events WHERE room=?").bind(room),
  ]);
  await Promise.all(destinations.results.map(async device => {
    const copy = Object.hasOwn(labels,device.locale) ? labels[device.locale as keyof typeof labels] : labels.en;
    const result = await deliverInboxAlert(config,device,room,device.state === "pending" ? copy.invite : copy.newMessages,pushFetch,now);
    if (result.kind === "dead" && (!result.invalidSince || device.updated<=result.invalidSince))
      await env.DB.prepare("DELETE FROM inbox_push_devices WHERE session=? AND updated=? AND token=?")
        .bind(device.session,device.updated,device.token).run();
    else if (result.kind !== "sent") console.warn("Inbox push provider status", result.kind);
  }));
}
