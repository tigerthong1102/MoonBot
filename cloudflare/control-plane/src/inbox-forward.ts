import { z } from "zod";
import { HTTPError, json } from "./http";
import { canPost, shareAccess } from "./inbox-files";
import { visiblePost } from "./inbox-history";
import { inspectSkill, type ScanConfig } from "./inbox-scanner";
import { groupAuthorUsername } from "./inbox-twin-username";

export const reference = z.strictObject({
  nonce: z.uuid(),
  afterSeq: z.number().int().nonnegative(),
  bot: z.uuid().optional(),
  source: z.union([
    z.strictObject({ room: z.uuid(), seq: z.number().int().positive() }),
    z.strictObject({ saved: z.number().int().positive() }),
  ]),
});

// Resolve both permissions again in INSERT ... SELECT. Never take a file id,
// filename, sender label or a description of the original message from a client.
// Small messages are snapshots, like a normal send. No attachment bytes pass
// through the sender, or through the Worker, when a reference is created.
export async function forwardPost(
  db: D1Database, room: string, user: string, input: z.infer<typeof reference>, retention: number, config: ScanConfig,
) {
  const { source, nonce, bot, afterSeq } = input;
  const now = Date.now();
  const args = [room, user, nonce, now, bot ?? null, afterSeq];
  let from: string;
  if ("saved" in source) {
    args.push(source.saved);
    from = `SELECT kind,body,NULL AS attachment FROM inbox_saved
      WHERE person=?2 AND source_seq=?7 AND kind IN ('skill','task')`;
  } else {
    if (room === source.room) throw new HTTPError(400, "invalid_request");
    args.push(source.room, source.seq, now - retention);
    from = `SELECT p.kind,p.body,coalesce(u.post,f.post) AS attachment
      FROM inbox_posts p JOIN inbox_members m ON m.room=p.room AND m.person=?2 AND m.state='active'
      JOIN inbox_rooms src ON src.id=p.room AND src.encrypted=0
      LEFT JOIN inbox_uploads u ON u.post=coalesce(p.file_source,p.seq)
      LEFT JOIN inbox_files f ON f.post=coalesce(p.file_source,p.seq)
      WHERE p.room=?7 AND p.seq=?8 AND p.sealed IS NULL AND p.created>=?9 AND ${visiblePost}
        AND (p.file_source IS NULL OR coalesce(u.post,f.post) IS NOT NULL)
        AND coalesce(u.created,f.created,p.created)>=?9 AND coalesce(u.quarantined,f.quarantined,0)=0
        AND (?5 IS NULL OR EXISTS(SELECT 1 FROM inbox_room_bots b JOIN inbox_bots owned
          ON owned.id=b.bot AND owned.owner=b.owner WHERE b.room=p.room AND b.owner=?2 AND b.bot=?5
          AND owned.prepared_only=0 AND NOT EXISTS(SELECT 1 FROM inbox_bot_restrictions x
            WHERE x.room=b.room AND x.bot=b.bot AND x.banned=1)))`;
  }
  const access = `FROM (${from}) src WHERE EXISTS (${canPost}) AND ${shareAccess("?5","?6")}`;
  const original = await db.prepare(`SELECT src.kind,CASE WHEN src.kind='skill' THEN src.body END AS skill ${access}`)
    .bind(...args).first<{kind: string; skill: string | null}>();
  if (!original) throw new HTTPError(404, "unavailable");
  if (original.skill !== null) await inspectSkill(config, original.skill);
  const result = await db.prepare(`INSERT INTO inbox_posts
    (room,author,nonce,kind,body,created,author_username,bot_name,bot_id,file_source)
    SELECT ?1,?2,?3,src.kind,src.body,?4,${groupAuthorUsername("?1","?2")},
      (SELECT name FROM inbox_bots WHERE id=?5 AND owner=?2),?5,src.attachment ${access}
    ON CONFLICT(room,author,nonce) DO UPDATE SET nonce=excluded.nonce
      WHERE kind=excluded.kind AND body=excluded.body AND bot_id IS excluded.bot_id
        AND file_source IS excluded.file_source`).bind(...args).run();
  if (!result.meta.changes) throw new HTTPError(409, "unavailable");
  return json({ ok: true });
}
