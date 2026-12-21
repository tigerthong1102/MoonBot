import { z } from "zod";
import { redactSecretsInText } from "../../../shared/redact";
import { contact, openContact } from "./inbox-contact";
import { checkOutreach, day, firstMessageLink } from "./inbox-safety";
import { HTTPError, json, readBoundedJSON } from "./http";

const safeLine = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine(
    (s) => !firstMessageLink.test(s.normalize("NFKC").replace(/\p{Cf}/gu, "")) && redactSecretsInText(s) === s,
  );
const base = z.strictObject({ id: z.uuid(), actor: z.uuid() });
const command = z.discriminatedUnion("action", [
  base.extend({
    action: z.literal("start"),
    target: contact.shape.target,
    message: safeLine,
    taxiRate: z
      .strictObject({
        base: z.number().min(0).max(1e8),
        perKm: z.number().positive().max(1e7),
        currency: z.string().regex(/^[A-Z]{3}$/),
      })
      .optional(),
    followups: z.array(safeLine).max(3),
    fare: z.union([z.literal(""), safeLine]),
  }),
  base.extend({ action: z.literal("stop") }),
  base.extend({ action: z.literal("reply"), source: z.int().positive(), message: safeLine }),
]);

export function taxiDistance(raw: string) {
  const match =
    /^(?:taxi (?:fare|price)|(?:check |estimate )?(?:the )?taxi (?:fare|price)|how much is (?:a |the )?taxi|(?:check |kiểm tra |xem )?giá taxi)(?: for| cho)? (\d{1,4}(?:[.,]\d)?)\s*km[?.!]?$/i.exec(
      raw.trim(),
    );
  const km = Number(match?.[1].replace(",", "."));
  return km >= 0.1 && km <= 1000 ? km : null;
}

// Exact, closed vocabulary. No substring classification, model-generated decisions, or peer-supplied tool calls.
// 0 = ordinary message, 1 = direct Twin inbox, 2 = next approved line, 3 = published fare, 4 = ask, 5 = end, 6 = taxi estimate.
export function missionSignal(raw: string, km: number | null) {
  if (raw.length > 128) return 4;
  if (km !== null) return 6;
  const text = raw
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/u, "")
    .trim();
  if (/^(?:no|no thanks|stop|cancel|không|khong|thôi|thoi|dừng|hủy|huỷ|huy)$/.test(text)) return 5;
  if (
    /^(?:yes|sure|ok|okay|i can|i will|i'm in|có|co|đi|di|được|duoc|ừ|ừ đi|taxi|bus|by taxi|by bus|xe buýt|xe bus|đi taxi|đi xe buýt|đi bus)$/.test(
      text,
    ) ||
    /^(?:at |lúc )?(?:[01]?\d|2[0-3])(?::[0-5]\d|h(?:[0-5]\d)?| giờ)?(?: ?[ap]m| chiều| tối)?$/.test(text)
  )
    return 2;
  if (
    /^(?:how much|how much is (?:the )?(?:taxi|bus|ticket)|(?:check |what is )?(?:the )?(?:(?:taxi|bus|ticket) )?(?:fare|price)|(?:check|kiểm tra|xem) giá(?: (?:taxi|xe buýt|vé))?(?: xem)?|giá(?: vé| taxi)? (?:bao nhiêu|sao)|vé ra sao)$/.test(
      text,
    )
  )
    return 3;
  return 4;
}

// Only return status to the owner. The original instruction, target address and plan are never room metadata.
export const missionSummary = `(SELECT json_object('id',x.id,'phase',x.phase,'source',x.last_in,'expires',x.expires)
  FROM inbox_twin_missions x WHERE x.owner=m.person AND x.room=r.id AND x.expires>?3 AND x.phase!='stopped')`;

const allowed = `NOT EXISTS(SELECT 1 FROM inbox_twin_direct t WHERE t.owner=?1 AND (t.enabled=0 OR t.missions='off'))`;
const unavailable = () => new HTTPError(409, "mission_unavailable");
export async function twinMission(req: Request, db: D1Database, user: string, outreach: () => Promise<void>) {
  const parsed = command.safeParse(await readBoundedJSON(req));
  if (!parsed.success) throw new HTTPError(400, "invalid_request");
  const a = parsed.data;
  if (a.actor !== user) throw new HTTPError(409, "account_changed");
  if (a.action === "stop") {
    const row = await db
      .prepare("DELETE FROM inbox_twin_missions WHERE owner=? AND id=? RETURNING room")
      .bind(user, a.id)
      .first<string>("room");
    if (!row) throw unavailable();
    return json({ id: row });
  }
  const now = Date.now();
  if (a.action === "reply") {
    // Owner authorizes exactly one text reply to the same person and latest request. There is no transaction/booking action.
    const [updated] = await db.batch<{ room: string }>([
      db
        .prepare(
          `UPDATE inbox_twin_missions SET phase='waiting',followups='[]',fare='',taxi_rate=NULL
        WHERE owner=?1 AND id=?2 AND last_in=?3 AND expires>?4 AND phase='review' AND ${allowed}
          AND (SELECT count(*) FROM inbox_members m WHERE m.room=inbox_twin_missions.room AND m.state='active')=2
          AND NOT EXISTS(SELECT 1 FROM inbox_blocks b WHERE (b.person=?1 AND b.sender=peer) OR (b.person=peer AND b.sender=?1))
        RETURNING room`,
        )
        .bind(user, a.id, a.source, now),
      db
        .prepare(
          `INSERT INTO inbox_posts(room,author,nonce,kind,body,created,bot_name,twin_handle)
        SELECT x.room,x.owner,'review-'||x.last_in,'text',?3,?4,'AI Twin',h.handle FROM inbox_twin_missions x
        JOIN inbox_twin_handles h ON h.owner=x.owner WHERE x.owner=?1 AND x.id=?2 AND changes()=1`,
        )
        .bind(user, a.id, a.message, now),
    ]);
    const id = updated.results[0]?.room;
    if (!id) throw unavailable();
    return json({ id });
  }

  const previous = await db
    .prepare("SELECT room FROM inbox_twin_missions WHERE owner=? AND id=?")
    .bind(user, a.id)
    .first<string>("room");
  if (previous) return json({ id: previous });
  if (!(await db.prepare(`SELECT 1 WHERE ${allowed}`).bind(user).first())) throw unavailable();
  await checkOutreach(db, user);
  const contactResponse = await openContact(
    db,
    user,
    { kind: "contact", target: a.target, id: crypto.randomUUID() },
    outreach,
  );
  const { id: room } = await contactResponse.json<{ id: string }>();
  // Recheck identity, acceptance and blocks at the write. First contact permits one introduction only.
  const auto = `NOT EXISTS(SELECT 1 FROM inbox_twin_direct t WHERE t.owner=?1 AND t.missions='ask')`;
  const [_, started] = await db.batch([
    db
      .prepare(`DELETE FROM inbox_twin_missions WHERE room=?1 AND (expires<=?2 OR (owner=?3 AND phase='done'))`)
      .bind(room, now, user),
    db
      .prepare(
        `INSERT OR IGNORE INTO inbox_twin_missions(room,id,owner,peer,expires,first_body,followups,fare,taxi_rate)
      SELECT r.id,?3,?1,p.person,?4,?5,iif(${auto},?6,'[]'),iif(${auto},?7,''),iif(${auto},?9,NULL) FROM inbox_rooms r
      JOIN inbox_members m ON m.room=r.id AND m.person=?1 AND m.state='active'
      JOIN inbox_members p ON p.room=r.id AND p.person!=?1
      JOIN inbox_twin_handles h ON h.owner=p.person JOIN "user" u ON u.id=p.person
      WHERE r.id=?2 AND r.kind='direct' AND r.twin_dm=0 AND u.emailVerified=1 AND (?8='@'||h.handle OR ?8=u.email)
        AND (p.state='active' OR (p.state='pending' AND r.owner=?1 AND p.person=r.contact_peer AND r.intro_nonce IS NULL))
        AND ${allowed}
        AND NOT EXISTS(SELECT 1 FROM inbox_posts WHERE room=?2 AND author=?1 AND nonce='mission-'||?3)
        AND NOT EXISTS(SELECT 1 FROM inbox_blocks b WHERE (b.person=?1 AND b.sender=p.person) OR (b.person=p.person AND b.sender=?1))`,
      )
      .bind(
        user,
        room,
        a.id,
        now + day,
        a.message,
        JSON.stringify(a.followups),
        a.fare,
        a.target,
        a.taxiRate ? JSON.stringify(a.taxiRate) : null,
      ),
  ]);
  if (!started.meta.changes) throw unavailable();
  return json({ id: room });
}
