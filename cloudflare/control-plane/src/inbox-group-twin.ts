import { discussionAction, discussionCommands, discussionView } from "./inbox-discussion";
import { z } from "zod";
import { groupMandateViews, setHistoryConsent } from "./inbox-group-mandate";
import { twinHandleInput } from "./inbox-twin-username";
import { HTTPError, json, readBoundedJSON } from "./http";

const groupSeat = `FROM inbox_rooms r JOIN inbox_members m ON m.room=r.id
  WHERE r.id=?1 AND r.kind='group' AND m.person=?2 AND m.state='active'`;
const manager = "m.muted=0 AND (r.owner=m.person OR m.admin=1)";

const command = z.discriminatedUnion("action", [
  ...discussionCommands,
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
      db.prepare(`SELECT ${manager} AS manages,(m.twin_removed=0 AND m.muted=0 AND r.announcements=0) AS canAdd,(SELECT handle FROM inbox_twin_handles WHERE owner=?2) AS ownHandle ${groupSeat}`).bind(room, user),
      db.prepare(`SELECT t.owner,CASE WHEN member.join_as!='person' OR room.handles_only=1
        THEN '@'||h.handle ELSE u.email END AS email,t.stamp,h.handle FROM inbox_group_twins t JOIN "user" u ON u.id=t.owner
        JOIN inbox_members member ON member.room=t.room AND member.person=t.owner JOIN inbox_rooms room ON room.id=t.room
        LEFT JOIN inbox_twin_handles h ON h.owner=t.owner AND t.named=1 WHERE t.room=?1 AND EXISTS(SELECT 1 ${groupSeat}) ORDER BY h.handle,t.owner`).bind(room, user),
    ]);
    const row = viewer.results[0] as { manages: number; canAdd:number; ownHandle: string | null } | undefined;
    if (!row) throw new HTTPError(404, "unavailable");
    const mandates = await groupMandateViews(db, room, user);
    const twins = (seats.results as TwinSeat[]).map(seat => ({
      ...seat, name: "AI Twin", canRemove: Boolean(row.manages) || user === seat.owner, mandate: mandates.get(seat.owner) ?? null,
    }));
    const twin = twins.length === 1 ? twins[0] : null;
    const own = twins.find(value => value.owner === user);
    const discussion = await discussionView(db,room,user,[...mandates.values()].map(m => m.id));
    return json({
      ...(discussion && {discussion}),
      twin, mandate: twin?.mandate ?? null, canInvite: Boolean(row.manages) && !twins.length,
      canRemove: Boolean(twin?.canRemove), twins, ownHandle: row.ownHandle,
      canInviteMyTwin: Boolean(row.manages || row.canAdd) && (!own || !own.handle),
    });
  }
  if (req.method !== "POST") throw new HTTPError(405, "method_not_allowed");
  const parsed = command.safeParse(await readBoundedJSON(req));
  if (!parsed.success) throw new HTTPError(400, "invalid_request");
  const action = parsed.data;
  if (action.actor !== user) throw new HTTPError(409, "account_changed");
  if (action.action === "ready" || action.action === "stopDiscussion")
    return discussionAction(db,room,user,action);
  if (action.action === "history") return setHistoryConsent(db, room, user, action);
  const allowed = `EXISTS(SELECT 1 ${groupSeat} AND ${manager})`;
  if (action.action === "remove") {
    const result = await db.prepare(`DELETE FROM inbox_group_twins WHERE room=?1 AND stamp=?3 AND (owner=?2 OR ${allowed})`)
      .bind(room,user,action.stamp).run();
    if (!result.meta.changes) throw new HTTPError(409, "twin_seat_unavailable");
    return json({ ok:true });
  }
  const result = await db.prepare(`INSERT INTO inbox_group_twins(room,owner,stamp,named)
    SELECT ?1,?2,lower(hex(randomblob(16))),1 WHERE (${allowed} OR
        (?3 IS NOT NULL AND EXISTS(SELECT 1 ${groupSeat} AND m.twin_removed=0 AND m.muted=0 AND r.announcements=0)))
      AND EXISTS(SELECT 1 FROM inbox_twin_handles WHERE owner=?2 AND (?3 IS NULL OR handle=?3))
    ON CONFLICT(room,owner) DO UPDATE SET named=1,
      stamp=CASE WHEN inbox_group_twins.named=0 THEN excluded.stamp ELSE inbox_group_twins.stamp END`)
    .bind(room,user,action.handle ?? null).run();
  if (!result.meta.changes) throw new HTTPError(409, "twin_seat_unavailable");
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
  `(lower(substr(${body},1,6)) IN ('@twin.','@twin ') OR lower(substr(${body},1,8))='@aitwin.' OR lower(substr(${body},1,9))='@ai twin ')`;
export const twinMention = (body: string, room: string, owner: string) => {
  const prefix = `((CASE WHEN lower(substr(${body},1,8))='@aitwin.' THEN '@aitwin.' ELSE '@twin.' END)||${seatHandle(room,owner)}||' ')`;
  return `(CASE WHEN lower(substr(${body},1,length(${prefix})))=${prefix} THEN length(trim(substr(${body},length(${prefix})+1),char(9,10,11,12,13,32)))
    WHEN ${soleTwin(room)} AND lower(substr(${body},1,6))='@twin ' THEN length(trim(substr(${body},7),char(9,10,11,12,13,32)))
    WHEN ${soleTwin(room)} AND lower(substr(${body},1,9))='@ai twin ' THEN length(trim(substr(${body},10),char(9,10,11,12,13,32)))
    ELSE 0 END > 0)`;
};
