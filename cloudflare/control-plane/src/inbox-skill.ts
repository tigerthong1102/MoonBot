import { z } from "zod";
import { maxShareBytes, shareContent } from "../../../shared/inbox-share";
import { HTTPError, json } from "./http";
import { visiblePost } from "./inbox-history";
import { decodePart } from "./inbox-files";
import { inspectSkill, type ScanConfig } from "./inbox-scanner";
import { agentSeat, memberAccess } from "./inbox-member-access";

export const skillAction = z.strictObject({
  action: z.enum(["use", "download"]),
  room: z.uuid(),
  seq: z.number().int().positive(),
  agent: agentSeat.optional(),
});

// The signed-in owner's explicit request grants just this post and action. A seat
// limits that request further. It never grants access to the owner's library.
export async function actOnSkill(
  db: D1Database, user: string, input: z.infer<typeof skillAction>, retention: number, config: ScanConfig,
) {
  const { room, seq, agent } = input;
  const { seat, params } = memberAccess(user, room, seq, retention, agent);
  // Shares over 8,000 characters are single-part SKILL.md attachments.
  const source = `FROM inbox_posts p JOIN inbox_members m ON m.room=p.room
    LEFT JOIN inbox_uploads u ON u.post=coalesce(p.file_source,p.seq)
    LEFT JOIN inbox_files f ON f.post=coalesce(p.file_source,p.seq)
    WHERE m.person=?1 AND m.state='active' AND p.room=?2 AND p.seq=?3 AND p.created>=?4
      AND coalesce(u.created,f.created,p.created)>=?4 AND ${visiblePost} ${seat} AND coalesce(u.quarantined,f.quarantined,0)=0 AND (p.kind='skill' OR
        (lower(coalesce(u.name,f.name))='skill.md' AND coalesce(u.size,length(f.bytes)) BETWEEN 1 AND ${maxShareBytes}))`;
  const row = await db.prepare(`SELECT p.kind,p.body,f.bytes,
    (SELECT data FROM inbox_upload_parts WHERE upload=u.id AND part=0) AS data ${source}`)
    .bind(...params).first<{kind: string; body: string; bytes: number[] | null; data: string | null}>();
  if (!row) throw new HTTPError(404, "unavailable");
  let text = row.body;
  if (row.kind !== "skill") {
    try {
      const bytes = row.data ? decodePart(row.data) : new Uint8Array(row.bytes ?? []);
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      shareContent("skill", text);
    } catch {
      throw new HTTPError(400, "invalid_request");
    }
  }
  await inspectSkill(config, text);
  // Recheck the immutable source, current membership and seat on the write.
  const saved = await db.prepare(`INSERT INTO inbox_saved(person,source_seq,kind,body)
    SELECT ?1,p.seq,'skill',?${params.length + 1} ${source}
      AND ((SELECT count(*) FROM inbox_saved WHERE person=?1)<200
        OR EXISTS(SELECT 1 FROM inbox_saved WHERE person=?1 AND source_seq=p.seq))
    ON CONFLICT(person,source_seq) DO UPDATE SET source_seq=excluded.source_seq`)
    .bind(...params, text).run();
  if (!saved.meta.changes) throw new HTTPError(404, "unavailable");
  return json({ ok: true });
}
