import { z } from "zod";
import { redactSecretsInText } from "../../../shared/redact";
import { HTTPError, json, readBoundedJSON } from "./http";
import type { InboxEnv } from "./personal-inbox-worker";
import { inboxLanguage, mailText } from "./inbox-language";
import { day } from "./inbox-safety";
import { live, pairing } from "./inbox-generated-authority";

const address = z
  .string()
  .regex(/^@(?:ai)?twin\.[a-z][a-z0-9_-]{2,29}$/i)
  .transform((s) => s.slice(s.indexOf(".") + 1).toLowerCase());
export const twinContact = z.strictObject({ kind: z.literal("twin"), id: z.uuid(), target: address });
const text = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine((value) => redactSecretsInText(value) === value);
const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("invite"), actor: z.uuid(), target: address }),
  z.strictObject({
    action: z.literal("save"),
    actor: z.uuid(),
    enabled: z.boolean(),
    mode: z.enum(["saved", "paired"]),
    model: z.string().max(128).nullable().optional(),
    missions: z.enum(["free", "ask", "off"]).default("free"),
    dailyLimit: z.int().min(1).max(720),
    fallback: z.union([z.literal(""), text]),
    answers: z.array(z.strictObject({ question: text, answer: text })).max(8),
  }),
]);

export const twinCanReceive = `(r.twin_dm=0 OR EXISTS(SELECT 1 FROM inbox_twin_direct t
  WHERE t.owner=r.contact_peer AND t.enabled=1 AND NOT EXISTS(
    SELECT 1 FROM inbox_blocks b WHERE (b.person=r.owner AND b.sender=r.contact_peer) OR (b.person=r.contact_peer AND b.sender=r.owner)
  ) AND (t.resets<=unixepoch()*1000 OR t.used<t.daily_limit)))`;
// Neither the sender's own grant nor a grant from before a pause may answer on behalf of the addressed Twin.
export function twinProvider(room: "r" | "room", owner: string, source?: string) {
  return `(${room}.twin_dm=0 OR (${room}.contact_peer=${owner} AND EXISTS(
    SELECT 1 FROM inbox_twin_direct config WHERE config.owner=${owner} AND config.enabled=1
    AND config.mode='paired' ${source ? "AND " + source + ">config.after_seq" : ""})))`;
}
export const allowsTwinModel = `(r.twin_dm=0 OR EXISTS(
  SELECT 1 FROM inbox_twin_direct config WHERE config.owner=g.owner AND
    (config.model IS NULL OR config.model=json_extract(g.provider,'$.model'))))`;

const unblocked = `NOT EXISTS(SELECT 1 FROM inbox_blocks b WHERE
  (b.person=?1 AND b.sender=h.owner) OR (b.person=h.owner AND b.sender=?1))`;
const target = `FROM inbox_twin_handles h JOIN "user" u ON u.id=h.owner
  LEFT JOIN inbox_twin_direct t ON t.owner=h.owner
  WHERE h.handle=?2 AND h.owner!=?1 AND u.emailVerified=1 AND ${unblocked}`;

export async function openTwin(
  db: D1Database,
  user: string,
  input: z.infer<typeof twinContact>,
  outreach: () => Promise<void>,
) {
  const peer = await db
    .prepare(`SELECT h.owner,t.enabled,t.used,t.daily_limit,t.resets ${target}`)
    .bind(user, input.target)
    .first<{ owner: string; enabled: number | null; used: number; daily_limit: number; resets: number }>();
  if (!peer) throw new HTTPError(404, "contact_unavailable");
  if (!peer.enabled) return json({ unavailable: peer.enabled === null ? "setup" : "off" });
  if (peer.resets > Date.now() && peer.used >= peer.daily_limit) return json({ unavailable: "budget" });
  const known = db
    .prepare(
      `SELECT r.id FROM inbox_rooms r JOIN inbox_members m ON m.room=r.id AND m.person=r.contact_peer
    WHERE r.twin_dm=1 AND r.owner=? AND r.contact_peer=? AND m.state='active'`,
    )
    .bind(user, peer.owner);
  const id = await known.first<string>("id");
  if (id) return json({ id });
  await outreach();
  const [, , room] = await db.batch<{ id: string }>([
    db
      .prepare(
        `INSERT OR IGNORE INTO inbox_rooms(id,kind,title,owner,contact_peer,created,twin_dm)
      SELECT ?3,'direct','@AITwin.'||h.handle,?1,h.owner,?4,1 ${target}
      AND h.owner=?5 AND t.enabled=1 AND (t.resets<=?4 OR t.used<t.daily_limit)
      AND (SELECT count(*) FROM inbox_rooms WHERE owner=?1)<100`,
      )
      .bind(user, input.target, input.id, Date.now(), peer.owner),
    db
      .prepare(
        `UPDATE inbox_members SET state='active' WHERE changes()=1 AND room=? AND person=? AND state='pending'`,
      )
      .bind(input.id, peer.owner),
    known,
  ]);
  const opened = room.results[0]?.id;
  if (!opened) throw new HTTPError(404, "contact_unavailable");
  return json({ id: opened });
}

async function invite(env: InboxEnv, user: string, handle: string) {
  const now = Date.now();
  const [, reservation] = await env.DB.batch<{ email: string; sender: string; token: string; locale: string }>([
    env.DB.prepare(
      `INSERT OR IGNORE INTO inbox_mail_preferences(email,token)
      SELECT u.email,?3 ${target} AND coalesce(t.enabled,0)=0`,
    ).bind(user, handle, crypto.randomUUID()),
    env.DB.prepare(
      `UPDATE inbox_mail_preferences SET last_attempt=?3
      WHERE disabled=0 AND last_attempt<?4 AND email IN (SELECT u.email ${target} AND coalesce(t.enabled,0)=0)
      RETURNING email,token,(SELECT handle FROM inbox_twin_handles WHERE owner=?1) AS sender,
      (SELECT l.locale FROM inbox_languages l JOIN "user" x ON x.id=l.person WHERE x.email=inbox_mail_preferences.email) AS locale`,
    ).bind(user, handle, now, now - day),
  ]);
  const row = reservation.results[0];
  if (!row?.sender) throw new HTTPError(409, "unavailable");
  const lang = inboxLanguage(String(row.locale || "en"));
  const login = env.BETTER_AUTH_URL + "/?lang=" + lang;
  const body = [
    mailText(lang, "emailIntro", { sender: "@" + row.sender }),
    login + "#contact=" + encodeURIComponent(String(row.sender)),
    mailText(lang, "emailStop", { url: env.BETTER_AUTH_URL + "/#stop=" + row.token + "&lang=" + lang }),
  ].join("\n\n");
  await env.EMAIL.send({
    from: { email: env.EMAIL_FROM, name: "StartupBot" },
    to: String(row.email),
    subject: mailText(lang, "emailSubject"),
    text: body,
  });
  return json({ ok: true });
}

async function desktopOptions(env: InboxEnv, user: string) {
  const paired = await env.DB.prepare(
    `SELECT 1 FROM inbox_twin_pairings WHERE owner=? AND signed=1 AND inbox_session IS NOT NULL
    AND (expires>? OR EXISTS(SELECT 1 FROM inbox_generated_grants g JOIN inbox_generated_leases l ON g.id=l.id
      WHERE g.pairing=inbox_twin_pairings.id AND l.lease_expires>?))`,
  )
    .bind(user, Date.now(), Date.now())
    .first();
  const model =
    env.INBOX_GENERATED_ANSWER === "1" &&
    (await env.DB.prepare(
      `SELECT json_extract(g.provider,'$.model') AS model
    FROM inbox_generated_grants g ${pairing} WHERE g.owner=? AND g.after_seq IS NOT NULL AND ${live}
      AND EXISTS(SELECT 1 FROM json_each(g.rooms) choice WHERE choice.value='all-direct' OR
        EXISTS(SELECT 1 FROM inbox_rooms r WHERE r.kind='direct' AND r.id=substr(choice.value,1,36)))`,
    )
      .bind(user)
      .first<string>("model"));
  return { paired: Boolean(paired), model: model || null };
}

export async function twinSettings(req: Request, env: InboxEnv, user: string, outreach: () => Promise<void>) {
  const db = env.DB;
  if (req.method === "GET") {
    const prefs = await db
      .prepare("SELECT * FROM inbox_twin_direct WHERE owner=?")
      .bind(user)
      .first<Record<string, string | number>>();
    const options = await desktopOptions(env, user);
    return json({
      enabled: prefs?.enabled !== 0,
      mode: prefs?.mode ?? (options.paired ? "paired" : "saved"),
      missions: prefs?.missions ?? "free",
      dailyLimit: prefs?.daily_limit ?? 20,
      used: Number(prefs?.resets) > Date.now() ? Number(prefs?.used) : 0,
      ...options,
      lockedModel: prefs?.model ?? null,
      answers: JSON.parse(String(prefs?.answers ?? "[]")),
      fallback: prefs?.fallback ?? "",
    });
  }
  if (req.method !== "POST") throw new HTTPError(405, "method_not_allowed");
  const parsed = command.safeParse(await readBoundedJSON(req, 40 * 1024));
  if (!parsed.success) throw new HTTPError(400, "invalid_request");
  const a = parsed.data;
  if (a.actor !== user) throw new HTTPError(409, "account_changed");
  if (a.action === "invite") {
    await outreach();
    return invite(env, user, a.target);
  }
  if (a.enabled && a.mode === "saved" && !a.fallback) throw new HTTPError(400, "invalid_request");
  if (a.enabled && a.mode === "paired") {
    const options = await desktopOptions(env, user);
    if (!options.paired || (a.model && options.model !== a.model)) throw new HTTPError(409, "unavailable");
  }
  await db
    .prepare(
      `INSERT INTO inbox_twin_direct(owner,enabled,mode,daily_limit,fallback,answers,missions,model,after_seq)
    VALUES(?,?,?,?,?,?,?,?,(SELECT coalesce(max(seq),0) FROM inbox_posts))
    ON CONFLICT(owner) DO UPDATE SET enabled=excluded.enabled,mode=excluded.mode,daily_limit=excluded.daily_limit,
      fallback=excluded.fallback,answers=excluded.answers,missions=excluded.missions,model=excluded.model,after_seq=CASE WHEN mode!=excluded.mode OR enabled!=excluded.enabled OR model IS NOT excluded.model
      THEN excluded.after_seq ELSE after_seq END`,
    )
    .bind(
      user,
      +a.enabled,
      a.mode,
      a.dailyLimit,
      a.fallback,
      JSON.stringify(a.answers),
      a.missions,
      a.mode === "paired" ? (a.model ?? null) : null,
    )
    .run();
  return json({ ok: true });
}
