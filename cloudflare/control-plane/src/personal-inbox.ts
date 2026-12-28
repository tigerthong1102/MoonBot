import { groupContacts } from "./inbox-contacts";
import { inspectSkill } from "./inbox-scanner";
import { exportHistory, roomUnreadCount, searchHistory, visiblePost } from "./inbox-history";
import { checkOutreach, day, limit, unsafeIntroduction, requestBanner, spamReport } from "./inbox-safety";
import { actOnSkill, skillAction } from "./inbox-skill";
import { conversationSteps } from "./inbox-discussion";
import { contact, introduction, openContact, requireAccounts } from "./inbox-contact";
import { groupAuthorUsername } from "./inbox-twin-username";
import { grantedNoticeAtPost } from "./inbox-generated-scope";
import { pendingBotTurns, roomBots } from "./inbox-bots";
import { botIdentities } from "./inbox-bot-identities";
import { routineQuestion } from "./inbox-routine-question";
import { missionSignal, taxiDistance, missionSummary, twinMission } from "./inbox-twin-mission";
import { openTwin, twinContact, twinSettings, twinCanReceive } from "./inbox-twin-direct";
import { canPost, inboxFile } from "./inbox-files";
import { groupAddress, groupManager, joinGroup, moderate, publicGroups } from "./inbox-group";
import { z } from "zod";
import { redactSecretsInText } from "../../../shared/redact";
import { HTTPError, json, readBoundedJSON } from "./http";

import type { InboxEnv } from "./personal-inbox-worker";
import { guestOptions, inviteAddress } from "./inbox-guest";
import { inviteMember } from "./inbox-invitation";

type Row = Record<string, string | number>;

const email = z
  .email()
  .max(254)
  .transform((value) => value.toLowerCase());
const groupTarget = z.union([email, groupAddress]);
const create = z.discriminatedUnion("kind", [
  twinContact,
  contact,
  z.object({ kind: z.literal("direct"), id: z.uuid(), encrypted:z.boolean().optional(), email, guest: guestOptions.optional(), instant: z.boolean().default(false) }),
  z.object({
    kind: z.literal("group"), id: z.uuid(), encrypted:z.boolean().optional(), title: z.string().trim().min(1).max(80),
    invitees: z.array(groupTarget).max(8).default([]), accountsOnly: z.boolean().optional(), guest: guestOptions.optional(),
  }),
]);
const maxPostLength = 8000;
export const maxPostBytes = 6 * maxPostLength + 1024;
const post = z.object({
  nonce: z.uuid(),
  bot: z.uuid().optional(), afterSeq:z.number().int().nonnegative().optional(),
  generatedNotice: z.uuid().optional(),
  kind: z.enum(["text", "skill", "task"]),
  body: z.string().trim().min(1).max(maxPostLength),
});
const invite = z.object({ email:groupTarget, accountsOnly: z.boolean().optional(), guest: guestOptions.optional(), instant: z.boolean().default(false) });
const remove = z.object({ person: z.string().min(1).max(128) });
const pageSize = 50;
export const inboxRetention = 30 * 86400_000;

async function body<T>(req: Request, schema: z.ZodType<T>, maxBytes?: number) {
  const parsed = schema.safeParse(await readBoundedJSON(req, maxBytes));
  if (!parsed.success) throw new HTTPError(400, "invalid_request");
  return parsed.data;
}

export { limit as limitInboxAction };

const memberAccess = "SELECT 1 FROM inbox_members WHERE room=? AND person=? AND state='active'";
const ownerAccess = "SELECT 1 FROM inbox_rooms WHERE id=? AND owner=?";

function inviteGroupMember(db: D1Database, room: string, owner: string, address: string, instant: boolean) {
  return db
    .prepare(
      `INSERT OR IGNORE INTO inbox_members(room,person,state,join_as,after_seq)
    SELECT room,person,state,CASE WHEN ?3 LIKE '@aitwin.%' THEN 'twin' WHEN ?3 LIKE '@%' AND encrypted=0 THEN 'both' ELSE 'person' END,CASE WHEN state='active' THEN coalesce((SELECT MAX(seq) FROM inbox_posts WHERE room=eligible.room),0) ELSE 0 END
    FROM (SELECT r.id AS room,u.id AS person,r.encrypted,CASE WHEN ?4=1 AND r.membership_history_complete=1
      AND NOT EXISTS(SELECT 1 FROM inbox_group_departures WHERE room=r.id AND person=u.id)
      AND (SELECT count(*) FROM inbox_members WHERE person=u.id AND state='active')<200
      THEN 'active' ELSE 'pending' END AS state
    FROM inbox_rooms r JOIN "user" u ON u.id IN
      (SELECT id FROM "user" WHERE email=?3 UNION ALL SELECT owner FROM inbox_twin_handles
       WHERE handle=CASE WHEN ?3 LIKE '@aitwin.%' THEN substr(?3,9) WHEN ?3 LIKE '@%' THEN substr(?3,2) END)
    WHERE (r.encrypted=0 OR ?3 NOT LIKE '@aitwin.%') AND u.emailVerified=1 AND u.id NOT IN (?2,r.owner) AND r.id=?1 AND r.kind='group' AND EXISTS (${groupManager})
    AND NOT EXISTS (SELECT 1 FROM inbox_blocks WHERE (person=u.id AND sender IN (r.owner,?2)) OR (sender=u.id AND person IN (r.owner,?2)))
    AND NOT EXISTS (SELECT 1 FROM inbox_group_bans WHERE room=r.id AND person=u.id)
    AND (SELECT count(*) FROM inbox_members WHERE room=r.id)+(SELECT count(*) FROM inbox_guest_invites WHERE room=r.id AND created>=?)<20
    ) eligible WHERE state='active' OR (SELECT count(*) FROM inbox_members WHERE person=eligible.person AND state='pending')<50`,
    )
    .bind(room, owner, address, Number(instant && !address.startsWith("@")), Date.now() - 7 * 86400_000);
}

async function inviteToGroup(env: InboxEnv, ctx: ExecutionContext, user: string, room: string, addresses: string[], instant: (email: string) => boolean, guest?: z.infer<typeof guestOptions>) {
  if (!addresses.length) return;
  const invites = addresses.map(address => inviteGroupMember(env.DB, room, user, address, instant(address)));
  if (addresses.some(address => address.startsWith("@"))) {
    invites.unshift(env.DB.prepare(`UPDATE inbox_rooms SET handles_only=1,revision=revision+1
      WHERE id=?1 AND encrypted=1 AND handles_only=0 AND EXISTS (${groupManager})`).bind(room,user));
  }
  await env.DB.batch(invites);
  if (guest) {
    for (const address of addresses) if (!address.startsWith("@")) await inviteAddress(env, ctx, user, room, address, guest.locale);
  }
}

function changed(result: D1Result) {
  if (!result.meta.changes) throw new HTTPError(404, "unavailable");
  return json({ ok: true });
}

async function roomDetail(db: D1Database, user: string, room: string, before: number, now: number, exact: boolean) {
  const [access, members, posts, requests, bans] = await db.batch<Row>([
    db.prepare(`SELECT h.person AS hostPerson,h.bot AS hostBot,v.person AS votePerson,v.bot AS voteBot,r.owner,r.approval,r.public_key IS NOT NULL AS isPublic,r.announcements,r.ttl_days AS ttlDays,
      (SELECT json_group_array(json_object('id',b.id,'ownerId',b.owner,'name',b.name,'username',b.username,'owner',CASE WHEN r.handles_only=1 AND u.id!=?2 THEN '@'||(SELECT handle FROM inbox_twin_handles WHERE owner=u.id) ELSE u.email END,'muted',coalesce(1-s.banned,0)))
        FROM inbox_room_bots rb JOIN inbox_bots b ON b.id=rb.bot JOIN "user" u ON u.id=rb.owner
        LEFT JOIN inbox_bot_restrictions s ON s.room=rb.room AND s.bot=rb.bot WHERE rb.room=r.id) AS roomBots,
      (SELECT json_group_array(q.id) FROM inbox_routine_questions q JOIN inbox_group_twins seat
        ON seat.room=q.room AND seat.owner=q.owner AND seat.stamp=q.stamp
        WHERE q.room=r.id AND q.peer=m.person AND q.post>m.after_seq AND q.picked IS NULL AND q.expires>?3
        AND r.announcements=0 AND m.muted=0) AS liveRoutineQuestions,coalesce(r.public_key,CASE WHEN r.invite_until>?3 THEN r.invite_key END) AS link
      FROM inbox_rooms r JOIN inbox_members m ON m.room=r.id
      LEFT JOIN inbox_hosts h ON h.room=r.id LEFT JOIN inbox_host_votes v ON v.room=r.id AND v.voter=m.person
      WHERE r.id=?1 AND m.person=?2 AND m.state='active'`).bind(room,user,now),
    db
      .prepare(
        `SELECT u.id,m.join_as AS joinAs,h.display_name AS displayName,h.twin_name AS twinName,CASE WHEN m.join_as='twin' THEN '@AITwin.'||h.handle
        WHEN (r.contact_peer IS NOT NULL OR r.handles_only=1) AND u.id!=? THEN '@'||h.handle ELSE u.email END AS email,m.admin,m.moderator,m.muted,
        CASE WHEN r.kind='group' THEN h.handle END AS username,
        CASE WHEN r.kind='group' AND seat.named=1 THEN h.handle END AS twinHandle,
        CASE WHEN r.kind='group' AND seat.owner IS NOT NULL THEN 1 END AS twinInvited
      FROM inbox_members m JOIN "user" u ON u.id=m.person JOIN inbox_rooms r ON r.id=m.room
      LEFT JOIN inbox_twin_handles h ON h.owner=u.id
      LEFT JOIN inbox_group_twins seat ON seat.room=m.room AND seat.owner=m.person
      WHERE m.room=? AND m.state='active' AND EXISTS (${memberAccess}) ORDER BY u.email`,
      )
      .bind(user, room, room, user),
    db
      .prepare(
        `SELECT p.*, h.display_name AS displayName, h.twin_name AS twinName,h.handle AS currentHandle,
      CASE WHEN p.bot_id IS NOT NULL AND coalesce(trim(p.bot_name),'')='' THEN
        (SELECT coalesce(nullif(trim(b.name),''),'@'||b.username) FROM inbox_bots b WHERE b.id=p.bot_id AND b.owner=p.author)
        ELSE p.bot_name END AS chatBotName,
      CASE WHEN r.kind='direct' AND ((p.bot_name='AI Twin' AND p.twin_handle IS NOT NULL) OR (r.twin_dm=1 AND (p.generated_reply OR p.exact_reply))) THEN h.handle END AS directTwin, (SELECT linked.post FROM inbox_routine_questions linked WHERE linked.reply=p.seq AND linked.post>m.after_seq) AS replyTo,q.id AS questionId,q.owner AS questionOwner,q.choices AS questionChoices,q.expires AS questionExpires,q.picked AS questionPicked,CASE WHEN f.post IS NULL AND upload.post IS NULL THEN p.kind ELSE 'file' END AS shownKind,coalesce(upload.size,length(f.bytes)) AS fileSize,CASE WHEN (r.contact_peer IS NOT NULL OR r.handles_only=1) AND u.id!=m.person THEN '@'||h.handle ELSE u.email END AS authorEmail
      FROM inbox_posts p JOIN inbox_rooms r ON r.id=p.room LEFT JOIN inbox_twin_handles h ON h.owner=p.author LEFT JOIN inbox_routine_questions q ON q.post=p.seq AND q.peer=? AND q.expires>? AND EXISTS(SELECT 1 FROM inbox_group_twins seat WHERE seat.room=q.room AND seat.owner=q.owner AND seat.stamp=q.stamp) LEFT JOIN inbox_files f ON f.post=coalesce(p.file_source,p.seq)
      LEFT JOIN inbox_uploads upload ON upload.post=coalesce(p.file_source,p.seq)
      JOIN inbox_members m ON m.room=p.room AND m.person=? AND m.state='active'
      JOIN "user" u ON u.id=p.author WHERE p.room=? AND ${visiblePost} AND p.seq<? AND p.created>=?
      ORDER BY p.seq DESC LIMIT ?`,
      )
      .bind(user,now,user, room, before, now - inboxRetention, pageSize + 1),
    db.prepare(`SELECT u.id,CASE WHEN r.handles_only=1 THEN '@'||(SELECT handle FROM inbox_twin_handles WHERE owner=u.id) ELSE u.email END AS email FROM inbox_group_requests q JOIN "user" u ON u.id=q.person
      JOIN inbox_rooms r ON r.id=q.room WHERE q.room=?1 AND (r.public_key IS NOT NULL OR r.invite_until>?3) AND EXISTS(${groupManager}) ORDER BY u.email`).bind(room,user,now),
    db.prepare(`SELECT u.id,CASE WHEN room.handles_only=1 THEN '@'||(SELECT handle FROM inbox_twin_handles WHERE owner=u.id) ELSE u.email END AS email FROM inbox_group_bans b JOIN inbox_rooms room ON room.id=b.room JOIN "user" u ON u.id=b.person
      WHERE b.room=?1 AND EXISTS(${groupManager}) ORDER BY u.email`).bind(room,user),
  ]);
  if (!access.results.length) return null;
  const {liveRoutineQuestions,roomBots,...group}=access.results[0];
  return {
    liveRoutineQuestions:JSON.parse(String(liveRoutineQuestions)),
    bots:JSON.parse(String(roomBots)),
    group, requests: requests.results, bans: bans.results,
    members: members.results.map(({username,twinHandle,twinInvited,joinAs,displayName,twinName,...member}) => ({
      ...(joinAs!=="twin" && displayName && {displayName}), ...(twinInvited && twinName && {twinName}),
      ...member, ...(joinAs==="twin" && {twinOnly:true}), ...(username && {username}), ...(twinHandle && {twinHandle}), ...(twinInvited && {twinInvited}),
    })),
    posts: posts.results.slice(0, pageSize).reverse().map(p => ({
      seq: p.seq, kind: p.shownKind, fileSize: p.fileSize, body: p.sealed ? "" : p.body,
      ...(p.sealed && {sealed:p.sealed,authorId:p.author,nonce:p.nonce}), created: p.created,
      ...(p.author === user && z.uuid().safeParse(p.nonce).success && {clientNonce:p.nonce}),
      ...(p.replyTo && {replyTo:p.replyTo}),
      ...(p.questionId && {routineQuestion: {id:p.questionId,owner:p.questionOwner,choices:JSON.parse(String(p.questionChoices)),expires:p.questionExpires,picked:p.questionPicked}}),
      ...(p.expires_at && {expiresAt:p.expires_at}),
      ...(p.bot_id && {botId:p.bot_id}), botName: p.chatBotName, author: p.authorEmail,
      ...(p.author_username && { authorUsername:p.author_username }),
      ...(p.displayName && !p.bot_id && {displayName:p.displayName}),
      ...(p.twinName && (p.directTwin || p.generated_reply || p.exact_reply || p.twin_handle) && {twinName:p.twinName}),
      ...(p.currentHandle && !p.author_username && !p.authorEmail?.toString().startsWith("@") && {chatHandle:p.currentHandle}),
      ...(p.directTwin ? {directTwin:p.directTwin} : p.twin_handle && { twinHandle:p.twin_handle }),
      ...(exact && { exactReply: p.exact_reply }),
      ...(p.generated_reply && { generatedReply: p.generated_reply }),
    })),
    more: posts.results.length > pageSize,
  };
}

export async function inboxRoutes(req: Request, env: InboxEnv, user: string, ctx: ExecutionContext, senderEmail: string) {
  const roster = new Set(env.INBOX_TRUSTED_ROSTER?.split(",").map(value => value.trim().toLowerCase()));
  const trusted = (email: string) => roster.has(senderEmail) && roster.has(email);
  const reserveRecipients = async (cost: number) => {
    await checkOutreach(env.DB, user);
    await limit(env.DB, user, "inbox_recipient_window", 12, 600_000, cost);
    await limit(env.DB, user, "inbox_recipient_day", 24, day, cost);
  };
  const beforeOutreach = async (cost = 1) => {
    await reserveRecipients(cost);
    await limit(env.DB,user,"inbox_new_contact",4,60_000);
    await limit(env.DB,user,"inbox_new_contact_day",12,day);
  };
  const db = env.DB;
  const url = new URL(req.url);
  if (url.pathname === "/api/twin-mission" && req.method === "POST") {
    await limit(db,user,"inbox_twin_mission",12,60_000);
    await limit(db,user,"inbox_post",60,60_000);
    return twinMission(req,db,user,beforeOutreach);
  }
  if (url.pathname === "/api/twin-direct") return twinSettings(req,env,user,beforeOutreach);
  if (url.pathname === "/api/rooms/contacts" && req.method === "GET") {
    await limit(db, user, "inbox_contacts", 30, 60_000);
    return groupContacts(db, user);
  }
  if (url.pathname === "/api/rooms/search" && req.method === "POST") {
    const input = await body(req, z.strictObject({
      query: z.string().trim().min(1).max(128),
      before: z.int().positive().optional(),
    }));
    await limit(db, user, "inbox_search", 90, 60_000);
    return searchHistory(db, user, input.query, input.before, inboxRetention, req.headers.get("x-inbox-language"));
  }
  const skillDownload = /^\/api\/saved\/([0-9]{1,16})\/download$/.exec(url.pathname);
  if (skillDownload && req.method === "GET") {
    const seq = Number(skillDownload[1]);
    if (!Number.isSafeInteger(seq)) throw new HTTPError(404, "unavailable");
    const skill = await db.prepare("SELECT body FROM inbox_saved WHERE person=? AND source_seq=? AND kind='skill'")
      .bind(user, seq).first<string>("body");
    if (skill === null) throw new HTTPError(404, "unavailable");
    await limit(db, user, "inbox_saved_skill", 30, 60_000);
    await inspectSkill(env, skill);
    return new Response(skill, { headers: {
      "content-type": "text/markdown; charset=utf-8",
      "content-disposition": 'attachment; filename="SKILL.md"',
    } });
  }
  if (url.pathname === "/api/bot-turns" && req.method === "GET") return pendingBotTurns(db,user);
  if (url.pathname === "/api/bot-identities") {
    await limit(db, user, "inbox_bot_claim", 30, 60_000);
    return botIdentities(req, db, user);
  }
  const questionRoom = /^\/api\/rooms\/([a-f0-9-]{36})\/routine-questions$/.exec(url.pathname);
  if (questionRoom) {
    if (env.INBOX_GENERATED_ANSWER !== "1") throw new HTTPError(404,"unavailable");
    await limit(db,user,"inbox_routine_question",120,60_000);
    return routineQuestion(req,db,questionRoom[1],user);
  }
  const botRoom = /^\/api\/rooms\/([a-f0-9-]{36})\/bots$/.exec(url.pathname);
  if (botRoom) {
    if (req.method === "POST") {
      const input = await req.clone().json<{action?:string; username?:unknown}>().catch(() => ({} as {action?:string; username?:unknown}));
      if (input?.action === "start" || input?.action === "create") await limit(db,user,"inbox_bot_discussions",8,86400_000);
      if (input?.action === "challenge" || (input?.action === "invite" && typeof input.username === "string")) await limit(db,user,"inbox_bot_claim",30,60_000);
    }
    return roomBots(req,db,botRoom[1],user,env);
  }
  if (url.pathname === "/api/groups" && (req.method === "GET" || req.method === "POST")) {
    await limit(db,user,"inbox_directory",60,60000);
    const term = req.method === "POST"
      ? (await body(req, z.strictObject({ search: z.string().max(80) }), 1024)).search
      : url.searchParams.get("search") ?? "";
    return publicGroups(db, user, term);
  }
  if (url.pathname === "/api/join" && req.method === "POST") {
    await limit(db, user, "inbox_join", 60, 86400_000);
    return joinGroup(req,db,user);
  }
  if (url.pathname === "/api/blocks") {
    if (req.method === "GET") {
      const rows = await db
        .prepare(
          `SELECT u.id,CASE WHEN b.private_contact THEN '@'||h.handle ELSE u.email END AS email FROM inbox_blocks b
            JOIN "user" u ON u.id=b.sender LEFT JOIN inbox_twin_handles h ON h.owner=u.id WHERE b.person=? ORDER BY email`,
        )
        .bind(user)
        .all<Row>();
      return json({ people: rows.results });
    }
    if (req.method !== "POST") throw new HTTPError(405, "method_not_allowed");
    const input = await body(req, remove);
    return changed(
      await db.prepare("DELETE FROM inbox_blocks WHERE person=? AND sender=?").bind(user, input.person).run(),
    );
  }
  if (url.pathname === "/api/saved") {
    if (req.method === "GET") {
      const skillsOnly = url.searchParams.get("kind") === "skill";
      const preview = url.searchParams.get("summary") === "1";
      const seq = url.searchParams.has("seq") ? Number(url.searchParams.get("seq")) : null;
      if (seq !== null && (!Number.isSafeInteger(seq) || seq <= 0)) throw new HTTPError(400,"invalid_request");
      const saved = await db
        .prepare(
          `SELECT source_seq AS seq,kind,${preview
            ? "CASE WHEN kind='skill' AND length(body)>240 THEN substr(body,1,240)||'…' ELSE body END AS body, (kind='skill' AND length(body)>240) AS truncated"
            : "body"},done
           FROM inbox_saved WHERE person=?1 AND (?2=0 OR kind='skill') AND (?3 IS NULL OR source_seq=?3) ORDER BY source_seq DESC`,
        )
        .bind(user, skillsOnly ? 1 : 0, seq)
        .all<Row>();
      return json({ ...(skillsOnly ? { owner: user } : {}), saved: saved.results });
    }
    if (req.method !== "POST") throw new HTTPError(405, "method_not_allowed");
    const input = await body(
      req,
      z.union([skillAction, z.strictObject({ seq: z.number().int().positive(), action: z.enum(["save", "done", "delete"]) })]),
    );
    if ("room" in input) {
      if (req.headers.get("x-inbox-sender") !== user) throw new HTTPError(403, "account_changed");
      if (input.agent?.kind === "twin" && env.INBOX_GENERATED_ANSWER !== "1") throw new HTTPError(404, "unavailable");
      if (input.action === "download") {
        if (!input.agent) throw new HTTPError(400, "invalid_request");
        const read = new Request(new URL("/api/rooms/" + input.room + "/files/" + input.seq, req.url));
        return inboxFile(read, db, user, input.room, String(input.seq), inboxRetention, false, env, input.agent);
      }
      await limit(db, user, "inbox_saved_skill", 30, 60_000);
      return actOnSkill(db, user, input, inboxRetention, env);
    }
    if (input.action === "delete")
      return changed(
        await db
          .prepare("DELETE FROM inbox_saved WHERE person=? AND source_seq=?")
          .bind(user, input.seq)
          .run(),
      );
    if (input.action === "done")
      return changed(
        await db
          .prepare("UPDATE inbox_saved SET done=1 WHERE person=? AND source_seq=? AND kind='task'")
          .bind(user, input.seq)
          .run(),
      );
    const source = `FROM inbox_posts p JOIN inbox_members m ON m.room=p.room
      WHERE p.seq=?2 AND p.kind IN ('skill','task') AND m.person=?1 AND m.state='active'
      AND ${visiblePost} AND p.created>=?3`;
    const item = await db.prepare(`SELECT p.kind,p.body ${source}`)
      .bind(user, input.seq, Date.now() - inboxRetention).first<{ kind: string; body: string }>();
    if (!item) throw new HTTPError(404, "unavailable");
    if (item.kind === "skill") {
      await limit(db, user, "inbox_saved_skill", 30, 60_000);
      await inspectSkill(env, item.body);
    }
    return changed(await db.prepare(`INSERT INTO inbox_saved(person,source_seq,kind,body)
      SELECT ?1,p.seq,p.kind,p.body ${source} AND p.kind=?4 AND p.body=?5
      AND ((SELECT count(*) FROM inbox_saved WHERE person=?1)<200 OR EXISTS
        (SELECT 1 FROM inbox_saved WHERE person=?1 AND source_seq=p.seq))
      ON CONFLICT(person,source_seq) DO UPDATE SET source_seq=excluded.source_seq`)
      .bind(user, input.seq, Date.now() - inboxRetention, item.kind, item.body).run());
  }
  if (url.pathname === "/api/rooms") {
    if (req.method === "GET") {
      const reads = url.searchParams.get("alerts") !== "1" && req.headers.get("x-inbox-sender") === user
        ? req.headers.get("x-inbox-read") : null;
      if (reads !== null) {
        if (reads.length > 16384) throw new HTTPError(400, "invalid_request");
        try {
          z.record(z.string().regex(/^[a-zA-Z0-9_-]{1,64}:\d{1,16}$/), z.int().nonnegative()).parse(JSON.parse(reads));
        } catch { throw new HTTPError(400, "invalid_request"); }
      }
      const rooms = await db
        .prepare(
          `SELECT r.id,r.kind,r.title,r.encrypted,${missionSummary} AS mission,
        CASE WHEN r.twin_dm=1 THEN CASE WHEN coalesce(t.enabled,0)=0 THEN 'off' WHEN NOT ${twinCanReceive} THEN 'budget' ELSE t.mode END END AS twinState,m.join_as AS joinAs,m.state,m.after_seq AS afterSeq,CASE WHEN m.state='active' THEN r.revision ELSE 0 END AS revision,m.admin,m.muted,m.silenced,r.announcements,r.owner=?1 AS isOwner,
        CASE WHEN r.kind='direct' AND m.state='active' THEN (
          SELECT CASE WHEN r.twin_dm=1 AND peer.person=r.contact_peer THEN json_array(n.twin_name,'@AITwin.'||n.handle)
            ELSE json_array(n.display_name,'@'||n.handle) END
          FROM inbox_members peer JOIN inbox_twin_handles n ON n.owner=peer.person
          WHERE peer.room=r.id AND peer.person!=m.person AND peer.state='active' LIMIT 1
        ) END AS chatName,
        CASE WHEN m.state='active' THEN r.history_revision + m.private_revision + m.cleared_through ELSE 0 END AS historyRevision,
        ${requestBanner} AS requestBanner,
        ${env.INBOX_GENERATED_ANSWER === "1" ? "(SELECT stamp FROM inbox_group_twins seat WHERE seat.room=r.id AND seat.owner=m.person AND m.state='active') AS routineSeat," : ""}
        last.seq AS lastSeq,last.author=m.person AS lastMine,CASE WHEN last.sealed IS NULL THEN substr(last.body,1,100) END AS snippet,
        CASE WHEN last.sealed IS NULL THEN last.kind END AS snippetKind,last.created AS lastAt,
        ${reads === null ? "" : roomUnreadCount + " AS unreadCount,"}
        CASE WHEN r.contact_peer IS NOT NULL OR r.handles_only=1 OR m.join_as!='person' THEN '@'||h.handle ELSE u.email END AS inviter,
        CASE WHEN r.contact_peer IS NOT NULL AND EXISTS(SELECT 1 FROM inbox_members waiting WHERE waiting.room=r.id AND waiting.person=r.contact_peer AND waiting.state='pending')
          THEN CASE WHEN r.intro_nonce IS NULL THEN 'open' ELSE 'sent' END END AS introduction,
        CASE WHEN m.state='pending' AND r.contact_peer=m.person THEN (SELECT iif(bot_name='AI Twin','@AITwin.'||twin_handle||' · ','')||body FROM inbox_posts WHERE room=r.id AND author=r.owner AND nonce=r.intro_nonce AND created>=?2) END AS firstText
        FROM inbox_members m JOIN inbox_rooms r ON r.id=m.room LEFT JOIN inbox_twin_handles h ON h.owner=r.owner
        JOIN "user" u ON u.id=r.owner
        LEFT JOIN inbox_twin_direct t ON t.owner=r.contact_peer AND r.twin_dm=1
        LEFT JOIN inbox_posts last ON last.seq=(SELECT p.seq FROM inbox_posts p
          WHERE m.state='active' AND p.room=r.id AND ${visiblePost} AND p.created>=?2
          ORDER BY p.seq DESC LIMIT 1)
        WHERE m.person=?1 AND (r.twin_dm=0 OR m.person=r.owner OR last.seq IS NOT NULL)
        AND (m.state='active' OR r.contact_peer IS NULL OR r.intro_nonce IS NOT NULL OR r.contact_requested=1)
        ORDER BY coalesce(last.created,r.created) DESC,r.id`,
        )
        .bind(user, Date.now() - inboxRetention, Date.now(), ...(reads === null ? [] : [reads]))
        .all<Row>();
      if (url.searchParams.get("alerts") === "1") return json({ alerts: rooms.results.map(room => ({
        id:room.id, seq:room.lastSeq, mine:!!room.lastMine, pending:room.state==="pending",
        intro:!!room.firstText, silent:!!room.silenced,
      })) });
      for (const room of rooms.results) {
        if (room.chatName) {
          const [name, address] = JSON.parse(String(room.chatName));
          room.chatName = name || address;
          if (name) room.chatHandle = address;
        } else delete room.chatName;
        if (!room.encrypted) delete room.encrypted;
        if (room.joinAs === "person") delete room.joinAs;
        if (room.twinState === null) delete room.twinState;
        if (room.mission) room.mission=JSON.parse(String(room.mission));
        else delete room.mission;
      }
      const open = url.searchParams.get("open");
      if (!open) return json({ rooms: rooms.results });
      const selected = rooms.results.find((r) => r.id === open && r.state === "active");
      if (!selected) return json({ rooms: rooms.results, detail: null });
      if (url.searchParams.get("latest") === String(selected.lastSeq ?? 0) && url.searchParams.get("revision") === String(selected.revision))
        return json({ rooms: rooms.results, unchanged: true });
      const detail = await roomDetail(db, user, open, Number.MAX_SAFE_INTEGER, Date.now(),env.INBOX_EXACT_ANSWER === "1");
      return json({ rooms: rooms.results, detail });
    }
    if (req.method !== "POST") throw new HTTPError(405, "method_not_allowed");
    const input = await body(req, create);
    await limit(db, user, "inbox_create", 20, 86400_000);
    if (input.kind === "twin") return openTwin(db,user,input,beforeOutreach);
    if (input.kind === "contact") return openContact(db, user, input, beforeOutreach,
      room => inviteMember(env, ctx, room, user, input.target));
    if (input.kind === "group" && input.invitees.length) await beforeOutreach(new Set(input.invitees).size);
    if (input.kind === "group" && input.encrypted && input.invitees.some(v => v.startsWith("@aitwin.")))
      throw new HTTPError(409,"cloud_twin_only");
    if (input.kind === "group" && !input.encrypted && input.invitees.some(v => v.startsWith("@")) && env.INBOX_GENERATED_ANSWER !== "1")
      throw new HTTPError(409,"twin_seat_unavailable");
    if (input.kind === "group" && input.accountsOnly) {
      if (input.guest) throw new HTTPError(400,"invalid_request");
      await requireAccounts(db,input.invitees);
    }
    if (
      input.kind === "direct" &&
      (await db.prepare('SELECT 1 FROM "user" WHERE id=? AND email=?').bind(user, input.email).first())
    )
      throw new HTTPError(400, "invalid_request");
    const title = input.kind === "group" ? input.title : input.email;
    const direct = `SELECT r.id FROM inbox_rooms r JOIN inbox_members m ON m.room=r.id
      JOIN "user" owner ON owner.id=r.owner
      WHERE r.kind='direct' AND r.twin_dm=0 AND m.person=?1 AND
      ((r.owner=?1 AND (r.title=?2 OR r.contact_peer=(SELECT id FROM "user" WHERE email=?2)))
        OR (r.owner!=?1 AND owner.email=?2))
      ORDER BY (SELECT count(*) FROM inbox_members WHERE room=r.id AND state='active') DESC,r.created,r.id LIMIT 1`;
    if (input.kind === "direct") {
      if (!input.guest) {
        const known = await db.prepare(direct).bind(user, title).first<string>("id");
        if (known) return json({ id: known });
      }
      await beforeOutreach();
    }
    const insertRoom = db.prepare(`INSERT INTO inbox_rooms(id,kind,title,owner,created,membership_history_complete,encrypted,approval)
        SELECT ?3,?4,?2,?1,?5,?4='group',?6,?4!='group' WHERE (SELECT count(*) FROM inbox_rooms WHERE owner=?1)<100
        AND (?4!='direct' OR NOT EXISTS (${direct})) ON CONFLICT DO NOTHING`)
      .bind(user, title, input.id, input.kind, Date.now(),Number(!!input.encrypted));
    const findRoom = input.kind === "direct"
      ? db.prepare(direct).bind(user, title)
      : db.prepare("SELECT id FROM inbox_rooms WHERE id=? AND owner=? AND kind='group' AND title=?")
          .bind(input.id, user, title);
    const statements = [insertRoom, findRoom];
    if (input.kind === "direct" && input.instant && trusted(input.email)) {
      statements.splice(1, 0, db.prepare(`UPDATE inbox_members AS m SET state='active'
        WHERE changes()=1 AND m.room=?1 AND m.state='pending' AND m.person=(SELECT id FROM "user" WHERE email=?2 AND emailVerified=1)
        AND (SELECT count(*) FROM inbox_members WHERE person=m.person AND state='active')<200
        AND NOT EXISTS(SELECT 1 FROM inbox_blocks WHERE (person=?3 AND sender=m.person) OR (person=m.person AND sender=?3))
        AND EXISTS(SELECT 1 FROM inbox_rooms WHERE id=?1 AND owner=?3 AND kind='direct' AND title=?2)`)
        .bind(input.id, input.email, user));
    }
    const results = await db.batch<{ id: string }>(statements);
    const created = results[0], existing = results.at(-1)!;
    const id = created.meta.changes ? input.id : existing.results[0]?.id;
    if (!id) throw new HTTPError(409, "room_limit_or_conflict");
    if (input.kind === "group") {
      await inviteToGroup(env, ctx, user, id, [...new Set(input.invitees)], trusted, input.guest);
    }
    if (input.kind === "direct" && input.guest) {
      await inviteAddress(env, ctx, user, id, input.email, input.guest.locale);
    }
    return json({ id });
  }
  const match = /^\/api\/rooms\/([0-9a-f-]{36})(?:\/(invite|accept|leave|close|remove|block|report|hide-banner|posts|moderate|export))?$/.exec(
    url.pathname,
  );
  if (!match) throw new HTTPError(404, "unavailable");
  const [, room, action] = match;
  if (action === "export" && req.method === "GET") {
    await limit(db,user,"inbox_export",10,60000);
    return exportHistory(db,room,user,inboxRetention);
  }
  const now = Date.now();
  if (req.method === "GET" && !action) {
    const before = z.coerce
      .number()
      .int()
      .min(1)
      .max(Number.MAX_SAFE_INTEGER)
      .safeParse(url.searchParams.get("before") ?? Number.MAX_SAFE_INTEGER);
    if (!before.success) throw new HTTPError(400, "invalid_request");
    const detail = await roomDetail(db, user, room, before.data, now,env.INBOX_EXACT_ANSWER === "1");
    if (!detail) throw new HTTPError(404, "unavailable");
    return json(detail);
  }
  if (req.method !== "POST") throw new HTTPError(405, "method_not_allowed");
  if (action === "moderate") {
    await limit(db,user,"inbox_moderate",60,60000);
    return moderate(req,db,room,user);
  }
  if (action === "invite") {
    const input = await body(req, invite);
    await limit(db, user, "inbox_invite", 40, 86400_000);
    if (
      !(await db
        .prepare(groupManager)
        .bind(room, user)
        .first())
    )
      throw new HTTPError(404, "unavailable");
    if (input.email.startsWith("@")) {
      const encrypted = await db.prepare("SELECT encrypted FROM inbox_rooms WHERE id=?").bind(room).first<number>("encrypted");
      if (encrypted && input.email.startsWith("@aitwin.")) throw new HTTPError(409,"cloud_twin_only");
      if (!encrypted && env.INBOX_GENERATED_ANSWER !== "1") throw new HTTPError(409,"twin_seat_unavailable");
    }
    if (input.accountsOnly) {
      if (input.guest) throw new HTTPError(400,"invalid_request");
      await requireAccounts(db,[input.email]);
    }
    await reserveRecipients(1);
    await inviteToGroup(env, ctx, user, room, [input.email], email => input.instant && trusted(email), input.guest);
    return json({ ok: true });
  }
  if (action === "hide-banner") {
    const result = await db.prepare(`INSERT INTO inbox_hidden_request_banners(room,person)
      SELECT m.room,m.person FROM inbox_members m JOIN inbox_rooms r ON r.id=m.room
      WHERE m.room=? AND m.person=? AND m.state='pending' AND r.kind='direct' AND r.owner!=m.person
      ON CONFLICT(room,person) DO NOTHING`).bind(room,user).run();
    if (result.meta.changes) return json({ok:true});
    const hidden = await db.prepare(`SELECT 1 FROM inbox_hidden_request_banners b
      JOIN inbox_members m USING(room,person) WHERE b.room=? AND b.person=? AND m.state='pending'`)
      .bind(room,user).first();
    if (!hidden) throw new HTTPError(404,"unavailable");
    const response = json({ok:true});
    response.headers.set("x-inbox-internal-silent","1");
    return response;
  }
  if (action === "accept")
    return changed(
      await db
        .prepare(
          `UPDATE inbox_members SET state='active',
    after_seq=CASE WHEN EXISTS(SELECT 1 FROM inbox_rooms r WHERE r.id=inbox_members.room AND r.contact_peer=inbox_members.person)
      THEN 0 ELSE COALESCE((SELECT MAX(seq) FROM inbox_posts WHERE room=?),0) END
    WHERE room=? AND person=? AND state='pending' AND (SELECT count(*) FROM inbox_members WHERE person=? AND state='active')<200`,
        )
        .bind(room, room, user, user)
        .run(),
    );
  if (action === "close")
    return changed(await db.prepare("DELETE FROM inbox_rooms WHERE id=? AND owner=?").bind(room, user).run());
  if (action === "block" || action === "report") {
    const report = action === "report";
    if (report) await limit(db,user,"inbox_report",30,day);
    const changes = await db.batch([
      ...(report ? [spamReport(db,user,room)] : []),
      db
        .prepare(
          `INSERT INTO inbox_blocks(person,sender,private_contact)
        SELECT ?,CASE WHEN r.owner=? THEN peer.person ELSE r.owner END,r.contact_peer IS NOT NULL
        FROM inbox_rooms r JOIN inbox_members self ON self.room=r.id AND self.person=?
        LEFT JOIN inbox_members peer ON peer.room=r.id AND peer.person!=? AND peer.state='active'
        WHERE r.id=? ${report ? "AND r.kind='direct'" : ""} AND (r.owner!=? OR (r.kind='direct' AND peer.person IS NOT NULL))
        LIMIT 1 ON CONFLICT(person,sender) DO UPDATE SET sender=excluded.sender`,
        )
        .bind(user, user, user, user, room, user),
      db
        .prepare(
          `DELETE FROM inbox_members WHERE room=? AND person=? AND EXISTS (
        SELECT 1 FROM inbox_rooms r JOIN inbox_blocks b ON b.sender=r.owner
        WHERE r.id=? AND b.person=?)`,
        )
        .bind(room, user, room, user),
    ]);
    return changed(changes[report ? 1 : 0]);
  }
  if (action === "leave")
    return changed(
      await db
        .prepare(`DELETE FROM inbox_members WHERE room=? AND person=? AND NOT EXISTS (${ownerAccess})`)
        .bind(room, user, room, user)
        .run(),
    );
  if (action === "remove") {
    const input = await body(req, remove);
    return changed(
      await db
        .prepare(
          `DELETE FROM inbox_members WHERE room=? AND person=? AND person!=?
      AND EXISTS (SELECT 1 FROM inbox_rooms WHERE id=? AND owner=? AND kind='group')`,
        )
        .bind(room, input.person, user, room, user)
        .run(),
    );
  }
  if (action === "posts") {
    const input = await body(req, post, maxPostBytes);
    if (redactSecretsInText(input.body) !== input.body) throw new HTTPError(400, "contains_secret");
    await limit(db, user, "inbox_post", 60, 60000);
    if (input.kind === "skill") {
      if (!(await db.prepare(canPost).bind(room, user).first())) throw new HTTPError(404, "unavailable");
      await inspectSkill(env, input.body);
    }
    if (input.bot) {
      if (input.afterSeq === undefined || input.generatedNotice) throw new HTTPError(400,"invalid_request");
      return changed(await db.prepare(`INSERT INTO inbox_posts(room,author,nonce,kind,body,created,bot_name,bot_id)
        SELECT room,owner,?3,?4,?5,?6,name,bot FROM inbox_writable_bots
        WHERE room=?1 AND owner=?2 AND bot=?7 AND after_seq=?8
        ON CONFLICT(room,author,nonce) DO UPDATE SET nonce=excluded.nonce
        WHERE kind=excluded.kind AND body=excluded.body AND bot_id=excluded.bot_id`)
        .bind(room,user,input.nonce,input.kind,input.body,now,input.bot,input.afterSeq).run());
    }
    const km = input.kind==="text" ? taxiDistance(input.body) : null;
    const safeIntro = input.kind === "text" && input.body.length <= 500 && !unsafeIntroduction(input.body);
    const generated = env.INBOX_GENERATED_ANSWER === "1";
    const result = await db
      .prepare(
        `INSERT INTO inbox_posts(room,author,nonce,kind,body,created,twin_prompt,twin_km,author_username,conversation_steps${generated?",generated_notice":""})
      SELECT ?1,?2,?3,?4,?5,?6,CASE WHEN (SELECT twin_dm FROM inbox_rooms WHERE id=?1)=1 THEN 1
        WHEN EXISTS(SELECT 1 FROM inbox_twin_missions x WHERE x.room=?1 AND x.peer=?2 AND x.expires>?6 AND x.phase IN ('waiting','review'))
        THEN ${generated?"?9":"?7"} ELSE 0 END,${generated?"?10":"?8"},${groupAuthorUsername("?1","?2")},${generated && input.kind==="text" && !input.generatedNotice ? conversationSteps(input.body) : 0}${generated ? ","+grantedNoticeAtPost : ""} WHERE EXISTS (${canPost}) ${safeIntro ? `OR EXISTS (${introduction})` : ""}
      ON CONFLICT(room,author,nonce) DO UPDATE SET nonce=excluded.nonce
      WHERE kind=excluded.kind AND body=excluded.body AND bot_id IS NULL`,
      )
      .bind(room, user, input.nonce, input.kind, input.body, now, ...(generated ? [input.generatedNotice ?? null,new URL(req.url).origin] : []), input.kind==="text" ? missionSignal(input.body,km) : 4, km)
      .run();
    // An acknowledged Twin post may have consumed the final unit before the client saw the response.
    if (!result.meta.changes && await db.prepare(`SELECT 1 FROM inbox_posts p JOIN inbox_rooms r ON r.id=p.room
      JOIN inbox_members m ON m.room=r.id AND m.person=p.author AND m.state='active'
      WHERE r.twin_dm=1 AND p.room=? AND p.author=? AND p.nonce=? AND p.kind=? AND p.body=? AND p.bot_name IS NULL AND ${visiblePost}`)
      .bind(room,user,input.nonce,input.kind,input.body).first()) return json({ok:true});
    if (!result.meta.changes && await db.prepare(
      "SELECT 1 FROM inbox_rooms WHERE id=? AND owner=? AND contact_peer IS NOT NULL AND twin_dm=0 AND intro_nonce IS NULL",
    ).bind(room,user).first()) {
      await checkOutreach(db,user);
      if (!safeIntro) throw new HTTPError(400,"intro_restricted");
    }
    return changed(result);
  }
  throw new HTTPError(404, "unavailable");
}
