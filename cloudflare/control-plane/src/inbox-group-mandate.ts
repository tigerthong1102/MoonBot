import { livePost } from "./inbox-history";
import { z } from "zod";
import { holdsCredential, redactSecretsInText } from "../../../shared/redact";
import { HTTPError, json } from "./http";
import { dbNow, live, pairing } from "./inbox-generated-authority";

const safeText = (max: number) => z.string().trim().min(1).max(max)
  .refine(value => !holdsCredential(value) && redactSecretsInText(value) === value &&
    // oxlint-disable-next-line no-control-regex -- reject non-printable characters in the signed mission
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value));
export const groupMandate = z.strictObject({
  name: safeText(80).refine(value => !/[\r\n\t]/u.test(value)),
  instructions: safeText(1200),
  context: z.enum(["none", "recent", "summary"]),
  approval: z.enum(["automatic", "each-step"]),
});
export type GroupMandate = z.infer<typeof groupMandate>;

// Bind the viewer, Twin's invitation, manager membership, sign-in pairing, and expiry
// again in each mutation. Post bodies and provider keys are never part of the seat view.
export const currentMandate = `FROM inbox_generated_grants g ${pairing}
  JOIN inbox_generated_rooms chosen ON chosen.grant_id=g.id
  JOIN inbox_group_twins twin ON twin.room=chosen.room AND twin.owner=g.owner
  JOIN inbox_members member ON member.room=twin.room AND member.person=?2 AND member.state='active'
  JOIN inbox_members manager ON manager.room=twin.room AND manager.person=twin.owner AND manager.state='active' AND manager.muted=0
  JOIN inbox_rooms room ON room.id=twin.room AND room.kind='group'
  WHERE room.id=?1 AND (manager.admin=1 OR room.owner=manager.person OR (twin.named=1 AND room.announcements=0))
  AND json_extract(g.rooms,'$[0]')=twin.room||'.'||twin.stamp AND g.after_seq IS NOT NULL
  AND json_type(g.provider,'$.mandate')='object' AND g.mandate_approved=1 AND ${live}
  AND NOT EXISTS(SELECT 1 FROM inbox_blocks b WHERE (b.person=?2 AND b.sender=g.owner) OR (b.person=g.owner AND b.sender=?2))`;

export async function groupMandateViews(db: D1Database, room: string, viewer: string) {
  const { results } = await db.prepare(`SELECT g.id,g.owner,g.provider,
    EXISTS(SELECT 1 FROM inbox_mandate_history h WHERE h.grant_id=g.id AND h.person=?2) AS historyAllowed
    ${currentMandate}`).bind(room,viewer).all<{id:string;owner:string;provider:string;historyAllowed:number}>();
  return new Map(results.map(row => {
    const {name,model,destination,mandate} = JSON.parse(row.provider);
    return [row.owner, {id:row.id,...groupMandate.parse(mandate),provider:{name,model,destination},historyAllowed:Boolean(row.historyAllowed)}];
  }));
}

export async function setHistoryConsent(
  db: D1Database, room: string, viewer: string, action: {grant:string;enabled:boolean},
) {
  if (!action.enabled) {
    await db.prepare("DELETE FROM inbox_mandate_history WHERE room=?1 AND person=?2 AND grant_id=?3")
      .bind(room,viewer,action.grant).run();
    return json({ok:true});
  }
  const result = await db.prepare(`INSERT INTO inbox_mandate_history(grant_id,room,person)
    SELECT g.id,room.id,?2 ${currentMandate} AND member.muted=0 AND g.id=?3 AND json_extract(g.provider,'$.mandate.context') IN ('recent','summary')
    ON CONFLICT(grant_id,person) DO UPDATE SET room=excluded.room`).bind(room,viewer,action.grant).run();
  if (!result.meta.changes) throw new HTTPError(409,"mandate_unavailable");
  return json({ok:true});
}

// Keep bounds and order deterministic for desktop signatures and recheck the same
// snapshot atomically on dispatch/publication. Exclude files, bots, blocked authors,
// departed people, and anything current members cannot read in the room.
// A separate history opt-in also covers that author's signed replies within
// this round. Never include other Twin posts, the topic twice, or interruptions.
export const historySnapshot = `SELECT json_group_array(json_object('seq',seq,'text',body)) FROM (
 SELECT seq,body FROM (
  SELECT seq,body,sum(length(body)) OVER (ORDER BY seq DESC) AS total FROM (
   SELECT p.seq,CASE WHEN p.generated_reply=1 THEN '@AITwin.'||p.twin_handle||': '||p.body ELSE p.body END AS body
   FROM inbox_posts source JOIN inbox_posts p ON p.room=source.room AND p.seq<source.seq
   LEFT JOIN inbox_twin_discussions d ON d.room=source.room AND d.source=source.seq
   JOIN inbox_mandate_history consent ON consent.grant_id=?2 AND consent.room=p.room AND consent.person=p.author
   JOIN inbox_members author ON author.room=p.room AND author.person=p.author AND author.state='active' AND author.muted=0
   WHERE source.seq=?5 AND p.kind='text' AND ${livePost} AND p.exact_reply=0
   AND ((p.bot_name IS NULL AND p.generated_reply=0 AND (d.topic IS NULL OR p.seq<d.topic))
     OR (p.generated_reply=1 AND p.twin_handle IS NOT NULL AND p.seq IN (SELECT value FROM json_each(d.replies))))
   AND length(p.body) BETWEEN 1 AND 4800 AND p.created>=${dbNow}-2592000000
   AND NOT EXISTS(SELECT 1 FROM inbox_hidden_posts hidden JOIN inbox_members viewer ON viewer.person=hidden.person AND viewer.room=p.room
      WHERE hidden.post=p.seq AND viewer.state='active')
   AND p.seq>(SELECT COALESCE(MAX(max(after_seq,cleared_through)),0) FROM inbox_members WHERE room=p.room AND state='active')
   AND NOT EXISTS(SELECT 1 FROM inbox_blocks b JOIN inbox_members m ON m.room=p.room AND m.state='active'
     WHERE (b.person=p.author AND b.sender=m.person) OR (b.sender=p.author AND b.person=m.person))
   AND p.file_source IS NULL AND NOT EXISTS(SELECT 1 FROM inbox_files f WHERE f.post=p.seq)
   AND NOT EXISTS(SELECT 1 FROM inbox_uploads u WHERE u.post=p.seq)
   ORDER BY p.seq DESC LIMIT 12
  )
 ) WHERE total<=4800 ORDER BY seq
)`;

export function safeHistory(raw: string): {seq:number;text:string}[] {
  const entries: {seq:number;text:string}[] = JSON.parse(raw);
  let length = 0;
  return entries.reverse().filter(entry => {
    if (!entry.text.trim() || holdsCredential(entry.text) || redactSecretsInText(entry.text) !== entry.text || length + entry.text.length > 4800) return false;
    length += entry.text.length;
    return true;
  }).reverse();
}
