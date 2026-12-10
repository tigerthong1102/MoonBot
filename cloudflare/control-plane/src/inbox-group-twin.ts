import { z } from "zod";
import { groupMandateViews, setHistoryConsent } from "./inbox-group-mandate";
import { availableCustomUsername, twinHandleInput } from "./inbox-twin-username";
import { HTTPError, json, readBoundedJSON } from "./http";

const groupSeat = `FROM inbox_rooms r JOIN inbox_members m ON m.room=r.id
  WHERE r.id=?1 AND r.kind='group' AND m.person=?2 AND m.state='active'`;
const manager = "m.muted=0 AND (r.owner=m.person OR m.admin=1)";

const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("history"), grant: z.uuid(), actor: z.uuid(), enabled: z.boolean() }),
  z.strictObject({ action: z.literal("invite"), actor: z.uuid(), handle: twinHandleInput.optional() }),
  z.strictObject({ action: z.literal("remove"), actor: z.uuid(), stamp: z.string().regex(/^[a-f0-9]{32}$/) }),
]);

interface TwinSeat {
  owner: string;
  email: string;
  stamp: string;
  handle: string | null;
}

export async function roomTwin(req: Request, db: D1Database, room: string, user: string) {
  if (req.method === "GET") {
    const [viewer, seats] = await db.batch([
      db.prepare(`SELECT ${manager} AS manages,(SELECT handle FROM inbox_twin_handles WHERE owner=?2) AS ownHandle ${groupSeat}`).bind(room, user),
      db.prepare(`SELECT t.owner,u.email,t.stamp,h.handle FROM inbox_group_twins t JOIN "user" u ON u.id=t.owner
        LEFT JOIN inbox_twin_handles h ON h.owner=t.owner AND t.named=1 WHERE t.room=?1 AND EXISTS(SELECT 1 ${groupSeat}) ORDER BY h.handle,t.owner`).bind(room, user),
    ]);
    const row = viewer.results[0] as { manages: number; ownHandle: string | null } | undefined;
    if (!row) throw new HTTPError(404, "unavailable");
    const mandates = await groupMandateViews(db, room, user);
    const twins = (seats.results as TwinSeat[]).map(seat => ({
      ...seat, name: "AI Twin", canRemove: Boolean(row.manages), mandate: mandates.get(seat.owner) ?? null,
    }));
    const twin = twins.length === 1 ? twins[0] : null;
    const own = twins.find(value => value.owner === user);
    return json({
      twin, mandate: twin?.mandate ?? null, canInvite: Boolean(row.manages) && !twins.length,
      canRemove: Boolean(twin?.canRemove), twins, ownHandle: row.ownHandle,
      canInviteMyTwin: Boolean(row.manages) && (!own || !own.handle),
    });
  }
  if (req.method !== "POST") throw new HTTPError(405, "method_not_allowed");
  const parsed = command.safeParse(await readBoundedJSON(req));
  if (!parsed.success) throw new HTTPError(400, "invalid_request");
  const action = parsed.data;
  if (action.actor !== user) throw new HTTPError(409, "account_changed");
  if (action.action === "history") return setHistoryConsent(db, room, user, action);
  const allowed = `EXISTS(SELECT 1 ${groupSeat} AND ${manager})`;
  if (action.action === "remove") {
    const result = await db.prepare(`DELETE FROM inbox_group_twins WHERE room=?1 AND stamp=?3 AND ${allowed}`)
      .bind(room,user,action.stamp).run();
    if (!result.meta.changes) throw new HTTPError(409, "twin_seat_unavailable");
    return json({ ok:true });
  }
  const handle = "(SELECT handle FROM inbox_twin_handles WHERE owner=?2)";
  const [, result] = await db.batch([
    db.prepare(`UPDATE OR IGNORE inbox_twin_handles SET handle=?3,automatic=0 WHERE owner=?2 AND automatic=1
       AND ?3 IS NOT NULL AND ${allowed}`)
      .bind(room,user,action.handle && availableCustomUsername(action.handle) ? action.handle : null),
    db.prepare(`INSERT INTO inbox_group_twins(room,owner,stamp,named) SELECT ?1,?2,lower(hex(randomblob(16))),${handle} IS NOT NULL WHERE ${allowed}
      AND CASE WHEN ?3 IS NOT NULL THEN ${handle}=?3 WHEN ${handle} IS NOT NULL THEN 1
        ELSE NOT EXISTS(SELECT 1 FROM inbox_group_twins WHERE room=?1 AND owner!=?2) END
      ON CONFLICT(room,owner) DO UPDATE SET named=excluded.named,
        stamp=CASE WHEN inbox_group_twins.named=0 AND excluded.named=1 THEN excluded.stamp ELSE inbox_group_twins.stamp END`).bind(room,user,action.handle ?? null),
  ]);
  if (!result.meta.changes) throw new HTTPError(409, action.handle ? "twin_handle_unavailable" : "twin_seat_unavailable");
  return json({ ok:true });
}

export const delegated = "COALESCE(json_extract(g.provider,'$.delegatedGroup'),0)=1";
export const invitedRef = (room: string, owner: string) =>
  `(SELECT t.room||'.'||t.stamp FROM inbox_group_twins t WHERE t.room=${room} AND t.owner=${owner})`;
export const seatHandle = (room: string, owner: string) =>
  `(SELECT h.handle FROM inbox_group_twins t JOIN inbox_twin_handles h ON h.owner=t.owner
    WHERE t.room=${room} AND t.owner=${owner} AND t.named=1)`;
export const soleTwin = (room: string) => `(SELECT count(*) FROM inbox_group_twins twins WHERE twins.room=${room})=1`;
export const twinAddress = (body: string) =>
  `(lower(substr(${body},1,6)) IN ('@twin.','@twin ') OR lower(substr(${body},1,9))='@ai twin ')`;
export const twinMention = (body: string, room: string, owner: string) => {
  const prefix = `('@twin.'||${seatHandle(room,owner)}||' ')`;
  return `(CASE WHEN lower(substr(${body},1,length(${prefix})))=${prefix} THEN length(trim(substr(${body},length(${prefix})+1),char(9,10,11,12,13,32)))
    WHEN ${soleTwin(room)} AND lower(substr(${body},1,6))='@twin ' THEN length(trim(substr(${body},7),char(9,10,11,12,13,32)))
    WHEN ${soleTwin(room)} AND lower(substr(${body},1,9))='@ai twin ' THEN length(trim(substr(${body},10),char(9,10,11,12,13,32)))
    ELSE 0 END > 0)`;
};
