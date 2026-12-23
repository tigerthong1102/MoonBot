import { json } from "./http";

// Limit suggestions to participants visible in the caller's own active groups.
// No email addresses, private profile data, or account IDs leave this query.
export async function groupContacts(db: D1Database, user: string) {
  const { results } = await db.prepare(`
    WITH mine AS (
      SELECT m.room FROM inbox_members m JOIN inbox_rooms r ON r.id=m.room
      WHERE m.person=?1 AND m.state='active' AND r.kind='group'
    ), peers AS (
      SELECT p.room,p.join_as,h.handle,h.display_name,h.twin_name,t.named
      FROM mine JOIN inbox_members p USING(room)
      JOIN inbox_twin_handles h ON h.owner=p.person
      LEFT JOIN inbox_group_twins t ON t.room=p.room AND t.owner=p.person
      WHERE p.state='active' AND p.person!=?1
        AND NOT EXISTS (SELECT 1 FROM inbox_blocks WHERE
          (person=?1 AND sender=p.person) OR (person=p.person AND sender=?1))
    )
    SELECT room,'person' AS kind,display_name AS name,'@'||handle AS address
      FROM peers WHERE join_as!='twin'
    UNION ALL
    SELECT room,'twin',twin_name,'@AITwin.'||handle FROM peers WHERE named=1
    UNION ALL
    SELECT rb.room,'bot',b.name,'@'||b.username
      FROM mine JOIN inbox_room_bots rb USING(room)
      JOIN inbox_bots b ON b.id=rb.bot AND b.owner=rb.owner
      JOIN inbox_members owner ON owner.room=rb.room AND owner.person=b.owner AND owner.state='active'
      WHERE NOT EXISTS (SELECT 1 FROM inbox_blocks WHERE
        (person=?1 AND sender=b.owner) OR (person=b.owner AND sender=?1))
        AND NOT EXISTS (SELECT 1 FROM inbox_bot_restrictions x
        WHERE x.room=rb.room AND x.bot=rb.bot AND x.banned=1)
    `).bind(user).all<{room:string; kind:string; name:string|null; address:string|null}>();
  return json({ contacts: results });
}
