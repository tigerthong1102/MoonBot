import { hostCommands, setHost } from "./inbox-hosts";
import { deletePosts } from "./inbox-history";
import { z } from "zod";
import { HTTPError, json, readBoundedJSON } from "./http";

export const groupManager = `SELECT 1 FROM inbox_rooms r JOIN inbox_members actor ON actor.room=r.id
  WHERE r.id=?1 AND actor.person=?2 AND r.kind='group' AND actor.state='active' AND (r.owner=?2 OR actor.admin=1)`;
const owner = "SELECT 1 FROM inbox_rooms WHERE id=?1 AND owner=?2 AND kind='group'";
const target = `room=?1 AND person=?3 AND person!=?2 AND state='active' AND EXISTS
  (SELECT 1 FROM inbox_rooms r WHERE r.id=?1 AND r.owner!=?3 AND (r.owner=?2 OR inbox_members.admin=0))`;
const roomCapacity = `(SELECT count(*) FROM inbox_members WHERE room=r.id) +
  (SELECT count(*) FROM inbox_guest_invites WHERE room=r.id AND created>=?4)<20`;
const canJoin = `NOT EXISTS(SELECT 1 FROM inbox_group_bans WHERE room=r.id AND person=?2)
  AND NOT EXISTS(SELECT 1 FROM inbox_blocks WHERE person=?2 AND sender=r.owner)
  AND NOT EXISTS(SELECT 1 FROM inbox_blocks WHERE sender=?2 AND person=r.owner)
  AND (SELECT count(*) FROM inbox_members WHERE person=?2 AND state='active')<200`;
const boundary = "coalesce((SELECT max(seq) FROM inbox_posts WHERE room=r.id),0)";
const person = z.string().min(1).max(128);
export const groupAddress = z.string().regex(/^@(?:(?:ai)?twin\.)?[a-z][a-z0-9_-]{2,29}$/i)
  .transform(value => value.toLowerCase().replace(/^@twin\./, "@aitwin."));
const command = z.discriminatedUnion("action", [
  ...hostCommands,
  z.object({
    action: z.enum([
      "promote",
      "demote",
      "mute",
      "unmute",
      "remove",
      "ban",
      "unban",
      "transfer",
      "approve",
      "deny",
    ]),
    person,
  }),
  z.object({ action:z.literal("deleteSelection"), seqs:z.array(z.number().int().positive()).min(1).max(200), everyone:z.boolean() }),
  z.object({ action:z.literal("silence"), enabled:z.boolean() }),
  z.object({ action:z.literal("clearHistory"), through:z.number().int().positive() }),
  z.object({ action:z.literal("retention"), days:z.union([z.literal(1),z.literal(7),z.literal(30)]) }),
  z.object({ action:z.literal("transferLeave"), person }),
  z.object({ action: z.literal("deletePost"), seq: z.number().int().positive() }),
  z.object({ action: z.literal("cancelInvite"), email: z.union([z.email().max(254), groupAddress]) }),
  z.object({ action: z.literal("rename"), title: z.string().trim().min(1).max(80) }),
  z.object({ action: z.enum(["approval", "announcements", "visibility"]), enabled: z.boolean() }),
  z.object({ action: z.enum(["ensureLink", "newLink", "revokeLink"]) }),
]);
const week = 7 * 86400_000;
function changed(r: D1Result) {
  if (!r.meta.changes) throw new HTTPError(404, "unavailable");
  return json({ ok: true });
}

export const linkCondition = "(public_key=?1 OR (invite_key=?1 AND invite_until>?2)) AND kind='group'";

export async function publicGroups(db: D1Database, user: string, term: string) {
  const query = term.trim().toLowerCase();
  if (query.length < 2 || query.length > 80) return json({ groups: [] });
  const rows = await db.prepare(`SELECT r.title,r.public_key AS token,
    (SELECT count(*) FROM inbox_members WHERE room=r.id AND state='active') AS members
    FROM inbox_rooms r WHERE r.public_key IS NOT NULL AND r.kind='group' AND instr(lower(r.title),?1)>0
    AND NOT EXISTS(SELECT 1 FROM inbox_members WHERE room=r.id AND person=?2)
    AND NOT EXISTS(SELECT 1 FROM inbox_group_bans WHERE room=r.id AND person=?2)
    AND NOT EXISTS(SELECT 1 FROM inbox_blocks WHERE (person=?2 AND sender=r.owner) OR (sender=?2 AND person=r.owner))
    ORDER BY CASE WHEN lower(r.title)=?1 THEN 0 WHEN instr(lower(r.title),?1)=1 THEN 1 ELSE 2 END,
      r.title COLLATE NOCASE,r.id LIMIT 10`).bind(query,user).all<{title:string;token:string;members:number}>();
  return json({ groups:rows.results });
}

export async function previewGroup(req: Request, db: D1Database) {
  const input = z.object({ token: z.uuid() }).safeParse(await readBoundedJSON(req));
  if (!input.success) throw new HTTPError(400, "invalid_request");
  const group = await db
    .prepare(`SELECT title,approval FROM inbox_rooms WHERE ${linkCondition}`)
    .bind(input.data.token, Date.now())
    .first<{ title: string; approval: number }>();
  if (!group) throw new HTTPError(404, "unavailable");
  return json(group);
}

export async function joinGroup(req: Request, db: D1Database, user: string) {
  const input = z.object({ token: z.uuid() }).safeParse(await readBoundedJSON(req));
  if (!input.success) throw new HTTPError(400, "invalid_request");
  const now = Date.now(),
    args = [input.data.token, user, now, now - week];
  const matches = `r.kind='group' AND (r.public_key=?1 OR (r.invite_key=?1 AND r.invite_until>?3))`;
  const valid = `${matches} AND ${canJoin} AND ${roomCapacity}
    AND NOT EXISTS(SELECT 1 FROM inbox_members WHERE room=r.id AND person=?2)`;
  const [, , , state] = await db.batch<{ id: string; state: string }>([
    db.prepare(`UPDATE inbox_members SET state='active',join_as='person',
      after_seq=coalesce((SELECT max(seq) FROM inbox_posts WHERE room=inbox_members.room),0)
      WHERE person=?2 AND state='pending' AND room IN
        (SELECT r.id FROM inbox_rooms r WHERE ${matches} AND ${canJoin})`).bind(...args.slice(0,3)),
    db
      .prepare(
        `INSERT OR IGNORE INTO inbox_members(room,person,state,after_seq)
      SELECT r.id,?2,'active',${boundary} FROM inbox_rooms r WHERE ${valid} AND approval=0`,
      )
      .bind(...args),
    db
      .prepare(
        `INSERT OR IGNORE INTO inbox_group_requests(room,person)
      SELECT r.id,?2 FROM inbox_rooms r WHERE ${valid} AND approval=1
      AND (SELECT count(*) FROM inbox_group_requests WHERE room=r.id)<50
      AND (SELECT count(*) FROM inbox_group_requests WHERE person=?2)<50`,
      )
      .bind(...args),
    db
      .prepare(
        `SELECT r.id,coalesce(m.state,'requested') AS state FROM inbox_rooms r
      LEFT JOIN inbox_members m ON m.room=r.id AND m.person=?2
      WHERE ${matches} AND (m.person IS NOT NULL OR EXISTS
      (SELECT 1 FROM inbox_group_requests WHERE room=r.id AND person=?2))`,
      )
      .bind(...args.slice(0, 3)),
  ]);
  if (!state.results[0]) throw new HTTPError(404, "unavailable");
  return json(state.results[0]);
}

export async function moderate(req: Request, db: D1Database, room: string, user: string) {
  const parsed = command.safeParse(await readBoundedJSON(req));
  if (!parsed.success) throw new HTTPError(400, "invalid_request");
  const cmd = parsed.data,
    args = [room, user];
  if (cmd.action==="assignHost" || cmd.action==="voteHost" || cmd.action==="leaveHost" || cmd.action==="moderator")
    return setHost(req,db,room,user,cmd);
  const manager = `EXISTS (${groupManager})`;
  if (cmd.action === "cancelInvite") {
    const [allowed] = await db.batch([
      db.prepare(groupManager).bind(room, user),
      db
        .prepare(
          `DELETE FROM inbox_members WHERE room=?1 AND state='pending'
        AND person IN (SELECT id FROM "user" WHERE email=?3 UNION ALL
        SELECT owner FROM inbox_twin_handles WHERE '@'||handle=?3 OR '@aitwin.'||handle=?3) AND ${manager}`,
        )
        .bind(room, user, cmd.email.toLowerCase()),
      db
        .prepare(`DELETE FROM inbox_guest_invites WHERE room=?1 AND email=?3 AND ${manager}`)
        .bind(room, user, cmd.email.toLowerCase()),
    ]);
    if (!allowed.results.length) throw new HTTPError(404, "unavailable");
    return json({ ok: true });
  }
  if (cmd.action === "deletePost") return deletePosts(db,room,user,[cmd.seq],true);
  if (cmd.action === "deleteSelection") return deletePosts(db,room,user,cmd.seqs,cmd.everyone);
  if (cmd.action === "silence") return changed(await db.prepare(`UPDATE inbox_members SET silenced=?3
    WHERE room=?1 AND person=?2 AND state='active'`).bind(room,user,Number(cmd.enabled)).run());
  if (cmd.action === "clearHistory") return changed(await db.prepare(`UPDATE inbox_members SET cleared_through=?3
    WHERE room=?1 AND person=?2 AND state='active' AND cleared_through<?3 AND after_seq<?3
    AND EXISTS(SELECT 1 FROM inbox_posts WHERE room=?1 AND seq=?3)`).bind(room,user,cmd.through).run());
  if (cmd.action === "retention") return changed(await db.prepare(`UPDATE inbox_rooms SET ttl_days=?3,revision=revision+1
    WHERE id=?1 AND ${manager}`).bind(room,user,cmd.days).run());
  if (cmd.action === "transferLeave") {
    const [transfer] = await db.batch([
      db.prepare(`UPDATE inbox_rooms SET owner=?3,revision=revision+1 WHERE id=?1 AND owner=?2 AND kind='group'
        AND ?2!=?3 AND EXISTS(SELECT 1 FROM inbox_members WHERE room=?1 AND person=?3 AND state='active' AND join_as!='twin')`).bind(room,user,cmd.person),
      db.prepare("DELETE FROM inbox_members WHERE room=?1 AND person=?2 AND changes()=1").bind(room,user),
    ]);
    return changed(transfer);
  }
  if (cmd.action === "rename")
    return changed(
      await db
        .prepare(`UPDATE inbox_rooms SET title=?3,revision=revision+1 WHERE id=?1 AND ${manager}`)
        .bind(...args, cmd.title)
        .run(),
    );
  if (cmd.action === "visibility") {
    return changed(await db.prepare(`UPDATE inbox_rooms SET public_key=?3,handles_only=1,invite_key=NULL,invite_until=0,
      revision=revision+1 WHERE id=?1 AND EXISTS(${owner}) AND (public_key IS NULL)=?4`)
      .bind(room,user,cmd.enabled ? crypto.randomUUID() : null,Number(cmd.enabled)).run());
  }
  if (cmd.action === "approval" || cmd.action === "announcements")
    return changed(
      await db
        .prepare(`UPDATE inbox_rooms SET ${cmd.action}=?3,revision=revision+1 WHERE id=?1 AND ${manager}`)
        .bind(...args, Number(cmd.enabled))
        .run(),
    );
  if (cmd.action === "ensureLink") {
    const now = Date.now();
    const [, link] = await db.batch<{ token: string }>([
      db
        .prepare(
          `UPDATE inbox_rooms SET invite_key=?3,invite_until=?4,revision=revision+1
        WHERE id=?1 AND ${manager} AND public_key IS NULL AND (invite_key IS NULL OR invite_until<=?5)`,
        )
        .bind(...args, crypto.randomUUID(), now + week, now),
      db
        .prepare(`SELECT coalesce(public_key,invite_key) AS token FROM inbox_rooms WHERE id=?1 AND ${manager} AND (public_key IS NOT NULL OR invite_until>?3)`)
        .bind(...args, now),
    ]);
    if (!link.results[0]) throw new HTTPError(404, "unavailable");
    return json(link.results[0]);
  }
  if (cmd.action === "newLink" || cmd.action === "revokeLink")
    return changed(
      await db
        .prepare(
          `UPDATE inbox_rooms SET invite_key=?3,invite_until=?4,revision=revision+1 WHERE id=?1 AND ${manager} AND public_key IS NULL`,
        )
        .bind(
          ...args,
          cmd.action === "newLink" ? crypto.randomUUID() : null,
          cmd.action === "newLink" ? Date.now() + week : 0,
        )
        .run(),
    );
  if (!("person" in cmd)) throw new HTTPError(400, "invalid_request");
  args.push(cmd.person);
  switch (cmd.action) {
    case "promote":
    case "demote":
      return changed(
        await db
          .prepare(`UPDATE inbox_members SET admin=?4,moderator=0,muted=0 WHERE join_as!='twin' AND ${target} AND EXISTS(${owner})`)
          .bind(...args, Number(cmd.action === "promote"))
          .run(),
      );
    case "transfer":
      return changed(
        await db
          .prepare(
            `UPDATE inbox_rooms SET owner=?3,revision=revision+1 WHERE id=?1 AND owner=?2 AND kind='group'
        AND ?2!=?3 AND EXISTS(SELECT 1 FROM inbox_members WHERE room=?1 AND person=?3 AND state='active' AND join_as!='twin')`,
          )
          .bind(...args)
          .run(),
      );
    case "mute":
    case "unmute":
      return changed(
        await db
          .prepare(`UPDATE inbox_members SET muted=?4 WHERE ${target} AND admin=0 AND ${manager}`)
          .bind(...args, Number(cmd.action === "mute"))
          .run(),
      );
    case "remove":
      return changed(
        await db
          .prepare(`DELETE FROM inbox_members WHERE ${target} AND ${manager}`)
          .bind(...args)
          .run(),
      );
    case "ban":
      return changed(
        await db
          .prepare(
            `INSERT INTO inbox_group_bans(room,person)
        SELECT room,person FROM inbox_members WHERE ${target} AND ${manager}
        UNION SELECT room,person FROM inbox_group_requests WHERE room=?1 AND person=?3 AND ?2!=?3 AND ${manager}`,
          )
          .bind(...args)
          .run(),
      );
    case "unban": {
      const [result] = await db.batch([
        db.prepare(`DELETE FROM inbox_group_bans WHERE room=?1 AND person=?3 AND ${manager}`).bind(...args),
        db.prepare("UPDATE inbox_rooms SET revision=revision+1 WHERE id=? AND changes()=1").bind(room),
      ]);
      return changed(result);
    }
    case "deny":
      return changed(
        await db
          .prepare(`DELETE FROM inbox_group_requests WHERE room=?1 AND person=?3 AND ${manager}`)
          .bind(...args)
          .run(),
      );
    case "approve":
      return changed(
        await db
          .prepare(
            `INSERT INTO inbox_members(room,person,state,after_seq)
        SELECT r.id,?3,'active',${boundary} FROM inbox_rooms r WHERE r.id=?1 AND ${manager}
        AND (r.public_key IS NOT NULL OR r.invite_until>?5) AND ${roomCapacity}
        AND (SELECT count(*) FROM inbox_members WHERE person=?3 AND state='active')<200
        AND NOT EXISTS(SELECT 1 FROM inbox_blocks WHERE (person=?3 AND sender=r.owner) OR (sender=?3 AND person=r.owner))
        AND NOT EXISTS(SELECT 1 FROM inbox_group_bans WHERE room=r.id AND person=?3)
        AND EXISTS(SELECT 1 FROM inbox_group_requests WHERE room=r.id AND person=?3)`,
          )
          .bind(...args, Date.now() - week, Date.now())
          .run(),
      );
  }
}
