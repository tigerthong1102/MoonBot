import { groupMandateView, setHistoryConsent } from "./inbox-group-mandate";
import { z } from "zod";
import { HTTPError, json, readBoundedJSON } from "./http";

const groupSeat = `FROM inbox_rooms r JOIN inbox_members m ON m.room=r.id
  WHERE r.id=?1 AND r.kind='group' AND m.person=?2 AND m.state='active'`;
const manager = "m.muted=0 AND (r.owner=m.person OR m.admin=1)";
interface SeatView {
  roomOwner: string;
  admin: number;
  muted: number;
  twinOwner: string | null;
  email: string | null;
  stamp: string | null;
}

const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("history"), grant: z.uuid(), actor: z.uuid(), enabled: z.boolean() }),
  z.strictObject({ action: z.literal("invite"), actor: z.uuid() }),
  z.strictObject({ action: z.literal("remove"), actor: z.uuid(), stamp: z.string().regex(/^[a-f0-9]{32}$/) }),
]);

export async function roomTwin(req: Request, db: D1Database, room: string, user: string) {
  if (req.method === "GET") {
    const row = await db.prepare(`SELECT r.owner AS roomOwner,m.admin,m.muted,
      (SELECT owner FROM inbox_group_twins WHERE room=r.id) AS twinOwner,
      (SELECT stamp FROM inbox_group_twins WHERE room=r.id) AS stamp,
      (SELECT u.email FROM inbox_group_twins t JOIN "user" u ON u.id=t.owner WHERE t.room=r.id) AS email
      ${groupSeat}`).bind(room, user).first<SeatView>();
    if (!row) throw new HTTPError(404, "unavailable");
    const manages = !row.muted && (row.roomOwner === user || Boolean(row.admin));
    return json({
      twin: row.twinOwner ? { owner: row.twinOwner, email: row.email, stamp: row.stamp, name: "AI Twin" } : null,
      mandate: await groupMandateView(db, room, user),
      canInvite: manages && !row.twinOwner,
      canRemove: Boolean(row.twinOwner) && manages,
    });
  }
  if (req.method !== "POST") throw new HTTPError(405, "method_not_allowed");
  const parsed = command.safeParse(await readBoundedJSON(req));
  if (!parsed.success) throw new HTTPError(400, "invalid_request");
  if (parsed.data.actor !== user) throw new HTTPError(409, "account_changed");
  if (parsed.data.action === "history") return setHistoryConsent(db, room, user, parsed.data);
  const allowed = `EXISTS(SELECT 1 ${groupSeat} AND ${manager})`;
  const sql = parsed.data.action === "invite"
    ? `INSERT INTO inbox_group_twins(room,owner,stamp) SELECT ?1,?2,lower(hex(randomblob(16))) WHERE ${allowed}
       ON CONFLICT(room) DO UPDATE SET owner=excluded.owner WHERE owner=excluded.owner`
    : `DELETE FROM inbox_group_twins WHERE room=?1 AND stamp=?3 AND ${allowed}`;
  const params = parsed.data.action === "remove" ? [room, user, parsed.data.stamp] : [room, user];
  const result = await db.prepare(sql).bind(...params).run();
  if (!result.meta.changes) throw new HTTPError(409, "twin_seat_unavailable");
  return json({ ok: true });
}

export const delegated = "COALESCE(json_extract(g.provider,'$.delegatedGroup'),0)=1";
export const invitedRef = (room: string, owner: string) =>
  `(SELECT t.room||'.'||t.stamp FROM inbox_group_twins t WHERE t.room=${room} AND t.owner=${owner})`;
export const twinMention = (body: string) =>
  `(CASE WHEN lower(substr(${body},1,6))='@twin ' THEN length(trim(substr(${body},7),char(9,10,11,12,13,32)))
     WHEN lower(substr(${body},1,9))='@ai twin ' THEN length(trim(substr(${body},10),char(9,10,11,12,13,32)))
     ELSE 0 END > 0)`;
