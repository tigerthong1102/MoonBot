import { HTTPError, json } from "./http";

export const livePost = "(p.expires_at IS NULL OR p.expires_at>CAST((julianday('now')-2440587.5)*86400000 AS INTEGER))";
export function visibleTo(member: "m" | "mine") {
  return `p.seq>${member}.after_seq AND p.seq>${member}.cleared_through AND ${livePost}
    AND NOT EXISTS(SELECT 1 FROM inbox_hidden_posts hidden WHERE hidden.person=${member}.person AND hidden.post=p.seq)`;
}
export const visiblePost = visibleTo("m");

export async function searchHistory(db: D1Database, user: string, query: string, before: number | undefined, retention: number) {
  const limit = 25;
  const { results } = await db.prepare(`SELECT p.room,p.seq,p.created,p.expires_at AS expiresAt,
      substr(p.body,max(1,instr(lower(p.body),lower(?2))-35),180) AS snippet
    FROM inbox_members m JOIN inbox_posts p ON p.room=m.room
    WHERE m.person=?1 AND m.state='active' AND p.created>=?3 AND p.seq<?4
      AND ${visiblePost} AND instr(lower(p.body),lower(?2))>0
    ORDER BY p.seq DESC LIMIT ?5`)
    .bind(user, query, Date.now() - retention, before ?? Number.MAX_SAFE_INTEGER, limit + 1)
    .all<{room: string; seq: number; created: number; expiresAt: number | null; snippet: string}>();
  return json({ hits: results.slice(0, limit), more: results.length > limit });
}

// The same predicate governs the entire selection. Never silently perform a partial deletion.
export async function deletePosts(db: D1Database, room: string, user: string, selection: number[], everyone: boolean) {
  const ids = [...new Set(selection)];
  const permission = `p.author=?2 OR (r.kind='group' AND (r.owner=?2 OR (m.admin=1 AND
    (p.bot_id IS NOT NULL OR (p.author!=r.owner AND NOT EXISTS(
      SELECT 1 FROM inbox_members peer WHERE peer.room=r.id AND peer.person=p.author AND peer.admin=1))))))`;
  const selected = `WITH selected AS MATERIALIZED (
    SELECT p.seq FROM inbox_posts p JOIN inbox_members m ON m.room=p.room JOIN inbox_rooms r ON r.id=m.room
    WHERE p.room=?1 AND m.person=?2 AND m.state='active' AND ${visiblePost}
    AND p.seq IN (SELECT value FROM json_each(?3)) ${everyone ? "AND (" + permission + ")" : ""}
  )`;
  const enough = "(SELECT count(*) FROM selected)=?4";
  const query = everyone
    ? `DELETE FROM inbox_posts WHERE seq IN (SELECT seq FROM selected) AND ${enough}`
    : `INSERT INTO inbox_hidden_posts(person,post) SELECT ?2,seq FROM selected WHERE ${enough}`;
  const [result] = await db.batch([
    db.prepare(selected + query).bind(room,user,JSON.stringify(ids),ids.length),
    ...everyone ? [] : [db.prepare("UPDATE inbox_members SET private_revision=private_revision+1 WHERE room=? AND person=? AND changes()>0").bind(room,user)],
  ]);
  if (!result.meta.changes) throw new HTTPError(404, "unavailable");
  return json({ ok: true });
}

// The export contains message text and attachment names. Never include private storage keys or account IDs.
export async function exportHistory(db:D1Database,room:string,user:string,retention:number) {
  const since = Date.now()-retention;
  const newest = await db.prepare(`SELECT coalesce(max(p.seq),0) AS last FROM inbox_members m
    LEFT JOIN inbox_posts p ON p.room=m.room WHERE m.person=? AND m.room=? AND m.state='active' GROUP BY m.room`)
    .bind(user,room).first<{last:number}>();
  if (!newest) throw new HTTPError(404,"unavailable");
  let last = 0;
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const {results} = await db.prepare(`SELECT p.seq,p.created,p.body,p.bot_name,
        CASE WHEN r.contact_peer IS NOT NULL AND p.author!=m.person THEN '@'||h.handle ELSE u.email END AS sender
        FROM inbox_members m JOIN inbox_posts p ON p.room=m.room JOIN inbox_rooms r ON r.id=m.room
        JOIN "user" u ON u.id=p.author LEFT JOIN inbox_twin_handles h ON h.owner=p.author
        WHERE m.person=? AND m.room=? AND m.state='active' AND ${visiblePost} AND p.created>=? AND p.seq>? AND p.seq<=?
        ORDER BY p.seq LIMIT 40`).bind(user,room,since,last,newest.last)
        .all<{seq:number;created:number;body:string;bot_name:string|null;sender:string}>();
      for (const p of results) {
        controller.enqueue(encoder.encode(JSON.stringify({time:new Date(p.created),sender:p.sender,bot:p.bot_name ?? undefined,message:p.body})+"\n"));
        last = p.seq;
      }
      if (results.length < 40 || last >= newest.last) controller.close();
    },
  });
  return new Response(stream,{headers:{"content-type":"text/plain; charset=utf-8","content-disposition":'attachment; filename="Chat.txt"', "cache-control":"no-store"}});
}
