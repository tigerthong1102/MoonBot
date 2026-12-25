import { binaryLimit, binaryPart, readPart, reservePart, unpackPart } from "./inbox-secure-media";
import { z } from "zod";
import { importJWK } from "../../../shared/inbox-jose";
import { authenticate, fingerprint, objectFileBytes, objectParts, privateParts, wrap, type Device } from "./inbox-envelope";
import { dbNow, sessionExpiry } from "./inbox-generated-authority";
import { canPost } from "./inbox-files";
import { visiblePost } from "./inbox-history";
import { day, limit } from "./inbox-safety";
import { HTTPError, json, readBoundedBody, readBoundedJSON } from "./http";
import type { InboxEnv } from "./personal-inbox-worker";

const coordinate = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const point = z.strictObject({ kty: z.literal("EC"), crv: z.literal("P-256"), x: coordinate, y: coordinate });
const register = z.strictObject({ encryption: point, signing: point });
const message = z.strictObject({ nonce: z.uuid(), packet: z.string().max(180000), source: z.int().positive().optional() });
const index = z.int().min(0).max(privateParts - 1);
const part = z.strictObject({ nonce: z.uuid(), index, packet: z.string().min(50).max(700000) });
export const securePath = /^\/api\/rooms\/([0-9a-f-]{36})\/secure(?:\/(keys|enable|part|progress))?$/;
export const secureBytes = 181000;
const unavailable = () => new HTTPError(404, "unavailable");
const changed = () => new HTTPError(409, "devices_changed");
const invalid = () => new HTTPError(400, "invalid_request");
const active = `SELECT 1 FROM inbox_members m JOIN inbox_rooms r ON r.id=m.room
 WHERE m.room=?1 AND m.person=?2 AND m.state='active' AND r.encrypted=1`;
const devices = `SELECT DISTINCT m.person AS owner,d.kid,d.encryption,d.signing
 FROM inbox_members m LEFT JOIN inbox_device_keys d ON d.owner=m.person
 AND EXISTS(SELECT 1 FROM session s WHERE s.id=d.session AND s.userId=d.owner AND ${sessionExpiry("s")}>${dbNow})
 WHERE m.room=?1 AND m.state='active' ORDER BY d.kid,m.person`;
const rosterSQL = `SELECT group_concat(coalesce(kid,'-'),',') FROM (${devices})`;
async function roster(db: D1Database, room: string, user: string) {
  const [access, rows] = await db.batch<{ owner: string; kid: string; encryption: string; signing: string }>([
    db.prepare(active).bind(room, user),
    db.prepare(devices).bind(room),
  ]);
  if (!access.results.length) throw unavailable();
  const keys: Device[] = [],
    missing: string[] = [];
  for (const { owner, kid, encryption, signing } of rows.results) {
    if (!kid) missing.push(owner);
    else keys.push({ owner, kid, encryption: JSON.parse(encryption), signing: JSON.parse(signing) });
  }
  return { keys, missing };
}
const allowFiles = (env: InboxEnv) =>
  [env.INBOX_SCAN_MODE, env.INBOX_SCAN_URL, env.INBOX_SCAN_TOKEN].every((v) => v === undefined);

export async function secureInbox(
  req: Request,
  env: InboxEnv,
  user: string,
  session: string,
  room: string,
  action: string | undefined,
  retention: number,
  notify: () => void,
) {
  const db = env.DB;
  if (action === "progress" && req.method === "GET") {
    const nonce = z.uuid().safeParse(new URL(req.url).searchParams.get("nonce"));
    if (!nonce.success) throw invalid();
    const state = await db
      .prepare(
        `SELECT
      (SELECT json_group_array(part) FROM inbox_sealed_parts WHERE room=?1 AND author=?2 AND nonce=?3) AS received,
      EXISTS(SELECT 1 FROM inbox_posts WHERE room=?1 AND author=?2 AND nonce=?3 AND sealed IS NOT NULL) AS sent
      WHERE EXISTS(${active}) AND EXISTS(${canPost})`,
      )
      .bind(room, user, nonce.data)
      .first<{ received: string; sent: number }>();
    if (!state) throw unavailable();
    const received: number[] = JSON.parse(state.received);
    const uploaded = received.length;
    return json({ sent: state.sent, uploaded, ...(received.some(i => i >= uploaded) && { received }) });
  }
  if (action === "part" && req.method === "GET") {
    if (!allowFiles(env)) throw new HTTPError(415, "attachment_blocked");
    const q = new URL(req.url).searchParams;
    const binary = q.get("format") === "binary";
    const i = (binary ? z.int().min(0).max(objectParts - 1) : index).safeParse(Number(q.get("index")));
    const seq = z
      .int()
      .positive()
      .safeParse(Number(q.get("post")));
    if (!seq.success || !i.success) throw invalid();
    const statement = db
      .prepare(
        `SELECT c.packet,c.object_id FROM inbox_sealed_parts c
      JOIN inbox_posts p ON coalesce(p.file_source,p.seq)=c.post
      JOIN inbox_members m ON m.room=p.room WHERE p.room=? AND m.person=? AND m.state='active'
      AND p.seq=? AND p.sealed IS NOT NULL AND c.part=? AND p.created>=? AND ${visiblePost}`,
      )
      .bind(room, user, seq.data, i.data, Date.now() - retention);
    const record = await statement.first<{ packet: ArrayBuffer | null; object_id: string | null }>();
    if (!record) throw unavailable();
    const packet = await readPart(env, record);
    if (record.object_id && (await statement.first("object_id")) !== record.object_id) throw unavailable();
    if (binary) return new Response(packet, { headers: {
      "Content-Type": "application/octet-stream", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
    } });
    if (packet.byteLength > 524288 + 554) throw invalid();
    return json({ packet: unpackPart(packet) });
  }
  if (req.method !== "POST") throw new HTTPError(405, "method_not_allowed");
  if (action === "enable") {
    await limit(db, user, "inbox_lock", 10, 60000);
    const result = await db
      .prepare(
        `UPDATE inbox_rooms SET encrypted=1, revision=revision+1
      WHERE id=?1 AND owner=?2 AND encrypted=0 AND twin_dm=0
      AND EXISTS(SELECT 1 FROM inbox_members WHERE room=?1 AND person=?2 AND state='active')
      AND NOT EXISTS(SELECT 1 FROM inbox_room_bots WHERE room=?1)
      AND NOT EXISTS(SELECT 1 FROM inbox_group_twins WHERE room=?1)
      AND NOT EXISTS(SELECT 1 FROM inbox_members WHERE room=?1 AND state='pending' AND join_as!='person')
      AND NOT EXISTS(SELECT 1 FROM inbox_twin_missions WHERE room=?1)
      AND NOT EXISTS(SELECT 1 FROM inbox_uploads WHERE room=?1 AND post IS NULL)`,
      )
      .bind(room, user)
      .run();
    if (!result.meta.changes) throw new HTTPError(409, "cannot_encrypt");
    notify();
    return json({ ok: true });
  }
  if (action === "keys") {
    if (!(await db.prepare(active).bind(room, user).first())) throw unavailable();
    const input = register.safeParse(await readBoundedJSON(req, 1024));
    if (!input.success) throw invalid();
    const { encryption, signing } = input.data;
    const kid = await fingerprint(user, encryption, signing);
    const current = await db
      .prepare("SELECT kid FROM inbox_device_keys WHERE session=?")
      .bind(session)
      .first<string>("kid");
    if (current !== kid) {
      await limit(db, user, "inbox_keys", 20, 60000);
      try {
        await Promise.all([importJWK(encryption, wrap), importJWK(signing, "ES256")]);
      } catch {
        throw invalid();
      }
      const result = await db
        .prepare(
          `INSERT INTO inbox_device_keys(session,owner,kid,encryption,signing)
        SELECT ?1,?2,?3,?4,?5 WHERE EXISTS(SELECT 1 FROM session WHERE id=?1 AND userId=?2)
        AND (SELECT count(DISTINCT k.kid) FROM inbox_device_keys k JOIN session s ON s.id=k.session
          WHERE k.owner=?2 AND k.session!=?1 AND k.kid!=?3 AND ${sessionExpiry("s")}>${dbNow})<6
        ON CONFLICT(session) DO UPDATE SET kid=excluded.kid,encryption=excluded.encryption,signing=excluded.signing`,
        )
        .bind(session, user, kid, JSON.stringify(encryption), JSON.stringify(signing))
        .run();
      if (!result.meta.changes) throw changed();
      notify();
    }
    return json({ ...(await roster(db, room, user)), files: allowFiles(env), ...(env.INBOX_MEDIA && { objectFileBytes }) });
  }
  if (action === "part") {
    if (!allowFiles(env)) throw new HTTPError(415, "attachment_blocked");
    await limit(db, user, "inbox_sealed_upload", 300, 60000);
    let nonce: string, i: number, packet: string | Uint8Array<ArrayBuffer>;
    if (req.headers.get("content-type") === "application/octet-stream") {
      if (!env.INBOX_MEDIA) throw unavailable();
      const q = new URL(req.url).searchParams;
      const key = z.uuid().safeParse(q.get("nonce"));
      const position = z.int().min(0).max(objectParts - 1).safeParse(Number(q.get("index") ?? -1));
      if (!key.success || !position.success) throw invalid();
      nonce = key.data;
      i = position.data;
      packet = binaryPart(await readBoundedBody(req, binaryLimit), i);
    } else {
      const input = part.safeParse(await readBoundedJSON(req, 701000));
      if (!input.success) throw invalid();
      ({ nonce, index: i, packet } = input.data);
    }
    if (!(await db.prepare(`SELECT 1 WHERE EXISTS(${canPost}) AND EXISTS(${active})`).bind(room, user).first()))
      throw unavailable();
    await limit(db, user, "inbox_sealed_day", 480, day);
    const { id, data, digest } = await reservePart(env, packet);
    const result = await db
      .prepare(
        `INSERT INTO inbox_sealed_parts(room,author,nonce,part,packet,created,object_id,digest)
      SELECT ?1,?2,?3,?4,?5,?6,?7,?8 WHERE EXISTS(${canPost}) AND EXISTS(${active})
      AND NOT EXISTS(SELECT 1 FROM inbox_posts WHERE room=?1 AND author=?2 AND nonce=?3)
      ON CONFLICT(room,author,nonce,part) DO UPDATE SET part=excluded.part WHERE digest=excluded.digest`,
      )
      .bind(room, user, nonce, i, data, Date.now(), id, digest)
      .run();
    if (!result.meta.changes) throw unavailable();
    return json({ ok: true });
  }
  await limit(db, user, "inbox_post", 60, 60000);
  const input = message.safeParse(await readBoundedJSON(req, secureBytes));
  if (!input.success) throw invalid();
  const { nonce, packet, source } = input.data;
  const { keys, missing } = await roster(db, room, user);
  if (!keys.length || missing.length) throw changed();
  const { parts, sender } = await authenticate(packet, { room, author: user, nonce }, keys).catch(() => {
    throw changed();
  });
  if (parts && !allowFiles(env)) throw new HTTPError(415, "attachment_blocked");
  if (source && !parts) throw invalid();
  // Re-use the original ciphertext only. The forwarding device supplies a
  // newly signed envelope addressed to the verified destination devices.
  const original = `SELECT coalesce(p.file_source,p.seq) FROM inbox_posts p
    JOIN inbox_members m ON m.room=p.room AND m.person=?2 AND m.state='active'
    WHERE p.seq=?10 AND p.room!=?1 AND p.sealed IS NOT NULL AND p.created>=?11 AND ${visiblePost}
      AND EXISTS(SELECT 1 FROM inbox_posts root WHERE root.seq=coalesce(p.file_source,p.seq)
        AND root.sealed IS NOT NULL AND root.created>=?11)`;
  // Compare the exact active key set in the same SQL statement as admission.
  const result = await db
    .prepare(
      `INSERT INTO inbox_posts(room,author,nonce,kind,body,created,sealed,file_source)
    SELECT ?1,?2,?3,'text',?3,?4,?5,${source ? "("+original+")" : "NULL"} WHERE EXISTS(${canPost}) AND EXISTS(${active})
    AND ?6=(${rosterSQL}) AND EXISTS(SELECT 1 FROM inbox_device_keys WHERE session=?7 AND owner=?2 AND kid=?8)
    AND (SELECT count(*)=?9 AND coalesce(max(part),-1)=?9-1 FROM inbox_sealed_parts
      WHERE ${source ? "post=("+original+")" : "room=?1 AND author=?2 AND nonce=?3"})
    ${source ? "AND NOT EXISTS(SELECT 1 FROM inbox_sealed_parts WHERE room=?1 AND author=?2 AND nonce=?3)" : ""}
    ON CONFLICT(room,author,nonce) DO UPDATE SET nonce=excluded.nonce
      WHERE sealed=excluded.sealed AND file_source IS excluded.file_source`,
    )
    .bind(room, user, nonce, Date.now(), packet, keys.map((k) => k.kid).join(","), session, sender, parts, ...source ? [source, Date.now()-retention] : [])
    .run();
  if (!result.meta.changes) throw changed();
  notify();
  return json({ ok: true });
}
