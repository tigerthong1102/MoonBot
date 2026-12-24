import { z } from "zod";
import { HTTPError, json } from "./http";
import { currentMandate } from "./inbox-group-mandate";
import { dbNow } from "./inbox-generated-authority";

const participants = z.array(z.uuid()).length(3).refine(ids => new Set(ids).size === 3);
export const discussionCommands = [
  z.strictObject({ action:z.literal("ready"), actor:z.uuid(), participants, enabled:z.boolean() }),
  z.strictObject({ action:z.literal("stopDiscussion"), actor:z.uuid() }),
] as const;

export const discussionHost = `CASE WHEN d.room IS NOT NULL THEN g.owner=(
  SELECT CASE WHEN h.bot IS NULL THEN COALESCE(
    MAX(CASE WHEN candidate.owner=h.person THEN candidate.owner END),
    CASE WHEN explicit.room IS NULL THEN COALESCE(
      MIN(CASE WHEN participant.admin=1 THEN candidate.owner END),
      MIN(CASE WHEN participant.moderator=1 THEN candidate.owner END)) END)
    END
  FROM inbox_hosts h JOIN inbox_members participant ON participant.room=h.room
  JOIN inbox_generated_grants candidate ON candidate.owner=participant.person
  LEFT JOIN inbox_assigned_hosts explicit ON explicit.room=h.room
  WHERE h.room=d.room AND candidate.id IN (d.first_id,d.second_id,d.third_id)
    AND participant.state='active' AND participant.muted=0
    AND (participant.host_retired=0 OR explicit.person=participant.person)
  GROUP BY h.room,h.bot,explicit.room
) ELSE 0 END`;

const roster = `SELECT g.id,g.owner,member.join_as ${currentMandate}
  AND room.announcements=0 AND member.muted=0 AND twin.named=1
  AND g.id IN (SELECT value FROM json_each(?3))`;
const eligible = `(SELECT count(*) FROM roster)=3 AND EXISTS(SELECT 1 FROM roster WHERE owner=?2)
  AND NOT EXISTS(SELECT 1 FROM inbox_blocks WHERE person IN (SELECT owner FROM roster)
    AND sender IN (SELECT owner FROM roster))`;
const ready = `SELECT grant_id FROM inbox_twin_ready WHERE room=?1 AND participants=?3 AND expires>${dbNow}`;

export async function discussionView(db:D1Database,room:string,user:string,ids:string[]): Promise<{active:boolean;step:number;turns:number} | {active:boolean;participants:string[];total:number;mine:boolean} | null> {
  const active = await db.prepare(`SELECT step,turn_limit AS turns FROM inbox_twin_discussions WHERE room=?1 AND expires>${dbNow}
    AND EXISTS(SELECT 1 FROM inbox_members WHERE room=?1 AND person=?2 AND state='active')`)
    .bind(room,user).first<{step:number;turns:number}>();
  if (active) return { active:true, step:active.step, turns:active.turns };
  if (ids.length !== 3) return null;
  const sorted = ids.slice().sort();
  const row = await db.prepare(`WITH roster AS (${roster})
    SELECT (SELECT count(*) FROM (${ready})) AS total,
      EXISTS(SELECT 1 FROM roster WHERE owner=?2 AND id IN (${ready})) AS mine
    WHERE ${eligible}`).bind(room,user,JSON.stringify(sorted)).first<{total:number;mine:number}>();
  return row ? { active:false,participants:sorted,total:row.total,mine:Boolean(row.mine) } : null;
}

export async function discussionAction(db:D1Database,room:string,user:string,cmd:z.infer<(typeof discussionCommands)[number]>) {
  if (cmd.action === "stopDiscussion") {
    await db.prepare(`DELETE FROM inbox_twin_ready WHERE room=?1 AND EXISTS(
      SELECT 1 FROM inbox_members WHERE room=?1 AND person=?2 AND state='active')`).bind(room,user).run();
    return json({ok:true});
  }
  const ids = cmd.participants.slice().sort();
  const args = [room,user,JSON.stringify(ids)];
  const expires = Date.now()+600_000;
  const idle = `NOT EXISTS(SELECT 1 FROM inbox_twin_discussions WHERE room=?1 AND expires>${dbNow})`;
  const unavailable = () => new HTTPError(409,"discussion_unavailable");
  const result = cmd.enabled ? await db.prepare(`WITH roster AS (${roster})
      INSERT OR REPLACE INTO inbox_twin_ready(room,grant_id,participants,expires)
      SELECT ?1,id,?3,?4 FROM roster WHERE owner=?2 AND ${eligible} AND ${idle}`).bind(...args,expires).run()
      : await db.prepare(`DELETE FROM inbox_twin_ready WHERE room=?1 AND grant_id IN
        (SELECT id FROM inbox_generated_grants WHERE owner=?2)`).bind(room,user).run();
  if (!result.meta.changes) throw unavailable();
  return json({ok:true});
}

export function conversationSteps(text:string) {
  const message = text.trim();
  if (!message || message.length>700 || message.startsWith("@") || message.startsWith("/")) return 0;
  const normalized = message.toLowerCase().normalize("NFKD").replace(/\p{M}/gu,"").replaceAll("đ","d");
  if (/\b(?:your names?|introduce yourselves|who are you|ten (?:ban|gi)|gioi thieu ban than)\b/.test(normalized)) return 3;
  const openTopic = /\b(?:discuss|debate|talk about|talk freely|let['’]s talk|thoughts on|ban ve|thao luan|noi ve|tro chuyen)\b/.test(normalized);
  return openTopic || message.length>50 ? 6 : 3;
}
