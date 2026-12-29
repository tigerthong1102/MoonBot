import { HTTPError, json } from "./http";

export const livePost = "(p.expires_at IS NULL OR p.expires_at>CAST((julianday('now')-2440587.5)*86400000 AS INTEGER))";
export function visibleTo(member: "m" | "mine") {
  return `p.seq>${member}.after_seq AND p.seq>${member}.cleared_through AND ${livePost}
    AND (p.file_source IS NULL OR EXISTS (SELECT 1 FROM inbox_posts origin WHERE origin.seq=p.file_source
      AND (origin.expires_at IS NULL OR origin.expires_at>CAST((julianday('now')-2440587.5)*86400000 AS INTEGER))))
    AND NOT EXISTS(SELECT 1 FROM inbox_hidden_posts hidden WHERE hidden.person=${member}.person AND hidden.post=p.seq)`;
}
export const visiblePost = visibleTo("m");

const readThrough = `coalesce(json_extract(?4,'$."'||r.id||':'||m.after_seq||'"'),0)`;
export const roomUnreadCount = `CASE WHEN m.state='active' AND last.seq>${readThrough} THEN (
  SELECT count(*) FROM inbox_posts p
  WHERE p.room=r.id AND p.author<>m.person AND p.created>=?2 AND ${visiblePost}
    AND p.seq>${readThrough}
) ELSE 0 END`;

export async function searchHistory(db: D1Database, user: string, query: string, before: number | undefined, retention: number, language: string | null) {
  const limit = 25;
  const locale = language && ["tr", "az", "lt"].includes(language) ? language : "en";
  const term = query.normalize().toLocaleLowerCase(locale);
  const hits = [];
  const batch = 80;
  const since = Date.now() - retention;
  let cursor = before ?? Number.MAX_SAFE_INTEGER;
  // SQLite lower() handles ASCII only. Keep non-ASCII candidates and bound the work for sparse matches.
  const statement = db.prepare(`SELECT p.room,p.seq,p.created,p.expires_at AS expiresAt,p.body
    FROM inbox_members m JOIN inbox_posts p ON p.room=m.room
    WHERE p.sealed IS NULL AND m.person=?1 AND m.state='active' AND p.created>=?2 AND p.seq<?3 AND ${visiblePost}
      AND (instr(lower(p.body),?4)>0 OR length(CAST(p.body AS BLOB))!=length(p.body))
    ORDER BY p.seq DESC LIMIT ?5`);
  for (let page = 0; page < 4; page++) {
    const { results } = await statement.bind(user, since, cursor, locale === "en" ? term : "", batch + 1)
      .all<{room: string; seq: number; created: number; expiresAt: number | null; body: string}>();
    for (const { body, ...post } of results.slice(0, batch)) {
      cursor = post.seq;
      const text = body.normalize();
      const index = text.toLocaleLowerCase(locale).indexOf(term);
      if (index < 0) continue;
      if (hits.length === limit) return json({ hits, more: true, nextBefore: hits.at(-1)!.seq });
      const start = Math.max(0, index - 35);
      const snippet = text.slice(start, start + 180).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "");
      hits.push({ ...post, snippet });
    }
    if (results.length <= batch) return json({ hits, more: false });
  }
  return json({ hits, more: true, nextBefore: cursor });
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
        WHERE p.sealed IS NULL AND m.person=? AND m.room=? AND m.state='active' AND ${visiblePost} AND p.created>=? AND p.seq>? AND p.seq<=?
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
