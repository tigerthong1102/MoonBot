import { outreachPaused } from "./inbox-safety";
import { z } from "zod";
import { HTTPError, json } from "./http";

export const contact = z.strictObject({
  kind: z.literal("contact"),
  invite: z.literal(true).optional(), encrypted:z.boolean().optional(),
  id: z.uuid(),
  target: z.union([z.email().max(254), z.string().regex(/^@[a-z][a-z0-9_-]{2,29}$/i)]).transform(s => s.toLowerCase()),
});

const existing = `SELECT r.id FROM inbox_rooms r JOIN inbox_members me ON me.room=r.id AND me.person=?1
  JOIN inbox_members peer ON peer.room=r.id AND peer.person=?2
  WHERE r.kind='direct' AND r.twin_dm=0 ORDER BY (me.state='active' AND peer.state='active') DESC,r.created,r.id LIMIT 1`;

export async function openContact(db: D1Database, actor: string, input: z.infer<typeof contact>, beforeCreate: () => Promise<void>, notify?: (room: string) => Promise<void>) {
  const byName = input.target.startsWith("@");
  const match = byName ? "h.handle=?3" : "u.email=?3";
  const address = byName ? input.target.slice(1) : input.target;
  const target = await db.prepare(`SELECT h.owner FROM inbox_twin_handles h JOIN "user" u ON u.id=h.owner
    WHERE u.emailVerified=1 AND ${byName ? "h.handle=?" : "u.email=?"}`).bind(address).first<string>("owner");
  if (!target || target === actor) throw new HTTPError(404,"contact_unavailable");

  const known = await db.prepare(existing).bind(actor,target).first<string>("id");
  if (!known || input.invite) await beforeCreate();
  const [, , room] = await db.batch<{id:string}>([
    db.prepare(`INSERT OR IGNORE INTO inbox_rooms(id,kind,title,owner,contact_peer,created,encrypted,contact_requested)
      SELECT ?4,'direct','@'||h.handle,?1,?2,?5,?6,?6 FROM inbox_twin_handles h JOIN "user" u ON u.id=h.owner
      WHERE h.owner=?2 AND u.emailVerified=1 AND ${match}
      AND NOT EXISTS (${existing})
      AND NOT EXISTS (SELECT 1 FROM inbox_rooms prior WHERE prior.kind='direct' AND prior.contact_peer IS NULL
        AND ((prior.owner=?1 AND prior.title=u.email)
          OR (prior.owner=?2 AND prior.title=(SELECT email FROM "user" WHERE id=?1))))
      AND NOT EXISTS (SELECT 1 FROM inbox_blocks WHERE (person=?1 AND sender=?2) OR (person=?2 AND sender=?1))
      AND (SELECT count(*) FROM inbox_rooms WHERE owner=?1)<100
      AND (SELECT count(*) FROM inbox_members WHERE person=?2 AND state='pending')<50`)
      .bind(actor,target,address,input.id,Date.now(),Number(!!input.encrypted)),
    db.prepare(`UPDATE inbox_rooms SET contact_requested=1
      WHERE owner=?2 AND twin_dm=0 AND contact_peer=?1 AND intro_nonce IS NULL AND contact_requested=0
      AND EXISTS (SELECT 1 FROM inbox_members WHERE person=?1 AND room=inbox_rooms.id AND state='pending')`)
      .bind(actor,target),
    db.prepare(existing).bind(actor,target),
  ]);
  const id = room.results[0]?.id;
  if (!id) throw new HTTPError(404,"contact_unavailable");
  if (input.invite && notify) await notify(id);
  return json({id});
}

// A first contact may send one short text until the recipient accepts. All other content still requires active membership.
export const introduction = `SELECT 1 FROM inbox_rooms r JOIN inbox_members m ON m.room=r.id AND m.person=r.contact_peer
  WHERE r.id=?1 AND r.twin_dm=0 AND r.owner=?2 AND m.state='pending' AND ?4='text' AND length(?5)<=500
  AND (r.intro_nonce=?3 OR (r.intro_nonce IS NULL AND NOT ${outreachPaused("?2","?6")}))`;

export const contactTitle = `SELECT CASE WHEN r.contact_peer IS NULL THEN u.email WHEN r.twin_dm=1 THEN '@'||h.handle||' · '||r.title ELSE '@'||h.handle END
  FROM inbox_members peer JOIN "user" u ON u.id=peer.person LEFT JOIN inbox_twin_handles h ON h.owner=u.id
  WHERE peer.room=r.id AND peer.person!=m.person AND peer.state='active' LIMIT 1`;

export async function requireAccounts(db:D1Database, addresses:string[]) {
  const handles = [...new Set(addresses.filter(s => s.startsWith("@")).map(s => s.replace(/^@(?:aitwin\.)?/,"")))];
  if (handles.length) {
    const count = await db.prepare(`SELECT count(*) AS total FROM inbox_twin_handles h
      JOIN "user" u ON u.id=h.owner AND u.emailVerified=1 WHERE handle IN (${handles.map(() => "?").join(",")})`)
      .bind(...handles).first<number>("total");
    if (count !== handles.length) throw new HTTPError(404,"contact_unavailable");
  }
  const unique = [...new Set(addresses.filter(s => !s.startsWith("@")))];
  if (!unique.length) return;
  const count = await db.prepare(`SELECT count(*) AS total FROM "user" WHERE emailVerified=1 AND email IN (
    ${unique.map(() => "?").join(",")})`).bind(...unique).first<number>("total");
  if (count !== unique.length) throw new HTTPError(404, "contact_unavailable");
}
