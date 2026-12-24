import { z } from "zod";
import { HTTPError, json } from "./http";

const person = z.string().min(1).max(128);
const agent = z.discriminatedUnion("kind", [
  z.strictObject({kind:z.literal("bot"),id:z.uuid()}),
  z.strictObject({kind:z.literal("twin"),stamp:z.string().regex(/^[a-f0-9]{32}$/)}),
]);
const assignment = z.strictObject({
  action: z.enum(["assignHost","voteHost"]),
  person,
  bot:z.uuid().optional(),
  agent:agent.optional(),
});
const retire = z.strictObject({action:z.literal("leaveHost"),agent:agent.optional()});
const moderator = z.strictObject({action:z.literal("moderator"),person,enabled:z.boolean()});
export const hostCommands = [assignment,retire,moderator] as const;
type HostCommand = z.infer<typeof assignment | typeof retire | typeof moderator>;

const actor = `FROM inbox_members a JOIN inbox_rooms r ON a.room=r.id
  JOIN inbox_hosts h ON h.room=r.id
  WHERE a.room=?1 AND a.person=?2 AND a.state='active' AND a.muted=0`;

export async function setHost(req:Request, db:D1Database, room:string, user:string, cmd:HostCommand) {
  const changed = (count:number) => {
    if (!count) throw new HTTPError(409,"unavailable");
    return json({ok:true});
  };
  if (cmd.action==="moderator") {
    const result=await db.prepare(`UPDATE inbox_members SET moderator=?4
      WHERE room=?1 AND person=?3 AND state='active' AND admin=0 AND muted=0 AND person!=?2
        AND EXISTS(SELECT 1 ${actor} AND r.owner!=?3 AND (r.owner=?2 OR a.admin=1))`)
      .bind(room,user,cmd.person,Number(cmd.enabled)).run();
    return changed(result.meta.changes);
  }
  const acting=cmd.agent;
  if (acting && req.headers.get("x-inbox-sender")!==user) throw new HTTPError(403,"account_changed");
  const bound = acting?.kind==="bot"
    ? " AND EXISTS(SELECT 1 FROM inbox_writable_bots b WHERE b.room=?1 AND b.owner=?2 AND b.bot=?3)"
    : acting?.kind==="twin"
      ? " AND EXISTS(SELECT 1 FROM inbox_group_twins t WHERE t.room=?1 AND t.owner=?2 AND t.stamp=?3)"
      : " AND ?3 IS NULL";
  const args=[room,user,acting?.kind==="bot" ? acting.id : acting?.stamp ?? null];
  if (cmd.action==="leaveHost") {
    const result=await db.prepare(`UPDATE inbox_members SET host_retired=1
      WHERE room=?1 AND person=?2 AND EXISTS(SELECT 1 ${actor}${bound} AND h.person=?2
        ${acting ? acting.kind==="bot" ? "AND h.bot=?3" : "AND h.bot IS NULL" : ""})`).bind(...args).run();
    return changed(result.meta.changes);
  }
  const vote=cmd.action==="voteHost";
  const permission=vote ? "h.person IS NULL" :
    "(a.person=r.owner OR (a.admin=1 AND (h.person IS NULL OR h.person=a.person OR (h.person!=r.owner AND NOT EXISTS(SELECT 1 FROM inbox_members p WHERE p.room=r.id AND p.person=h.person AND p.admin=1)))))";
  const table=vote ? "inbox_host_votes(room,person,bot,voter)" : "inbox_assigned_hosts(room,person,bot)";
  const result=await db.prepare(`INSERT OR REPLACE INTO ${table}
    SELECT ?1,?4,?5${vote ? ",?2" : ""} ${actor}${bound} AND ${permission}
    AND EXISTS(SELECT 1 FROM inbox_members candidate WHERE room=?1 AND person=?4 AND state='active' AND muted=0)
    AND (?5 IS NULL OR EXISTS(SELECT 1 FROM inbox_writable_bots WHERE room=?1 AND owner=?4 AND bot=?5))`)
    .bind(...args,cmd.person,cmd.bot ?? null).run();
  return changed(result.meta.changes);
}
