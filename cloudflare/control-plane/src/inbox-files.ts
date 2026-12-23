import { inspectAttachment, inspectSkill, requiresScan, type ScanConfig } from "./inbox-scanner";
import { memberAccess, type AgentSeat } from "./inbox-member-access";
import { twinCanReceive } from "./inbox-twin-direct";
import { visiblePost } from "./inbox-history";
import { pluginFile } from "../../../shared/inbox-share";
import { checkAttachmentBytes, checkAttachmentName, limit } from "./inbox-safety";
import { Buffer } from "node:buffer";
import { brotliDecompressSync, gzipSync, gunzipSync } from "node:zlib";
import { z } from "zod";
import { parseAudioRange } from "../../../shared/audio-range";
import { HTTPError, json, readBoundedBody, readBoundedJSON } from "./http";

export const maxFileBytes = 100_000_000;
const singleRequestBytes = 20_000_000;
export const voiceFileBytes = 1_500_000;
export const maxBatchParts = 8;
export const maxRawBatchParts = 4;
const dailyBytes = 200_000_000;
const retainedBytes = 300_000_000;
// Base64 keeps each D1 binding below the row limit without expanding a binary binding to a JSON array.
export const partBytes = 750_000;
export const canPost = `SELECT 1 FROM inbox_rooms r JOIN inbox_members m ON m.room=r.id
  WHERE r.id=?1 AND m.person=?2 AND m.state='active' AND m.join_as!='twin' AND ${twinCanReceive} AND
  ( (r.kind='group' AND m.muted=0 AND (r.announcements=0 OR r.owner=m.person OR m.admin=1)) OR
   (r.kind='direct' AND (SELECT count(*) FROM inbox_members WHERE room=r.id AND state='active')=2))`;

function rasterType(bytes: Uint8Array) {
  const magic = Array.from(bytes.subarray(0, 12), (b) => b.toString(16).padStart(2, "0")).join("");
  if (magic.startsWith("89504e470d0a1a0a")) return "image/png";
  if (magic.startsWith("ffd8ff")) return "image/jpeg";
  if (magic.startsWith("474946383761") || magic.startsWith("474946383961")) return "image/gif";
  if (/^52494646.{8}57454250$/.test(magic)) return "image/webp";
  return null;
}

function isSticker(name: string, bytes: Uint8Array) {
  if (!/^sticker-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.png$/i.test(name) ||
      bytes.length < 45 || bytes.length > 131072 || rasterType(bytes) !== "image/png") return false;
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunk = (offset: number) => String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
  if (data.getUint32(8) !== 13 || chunk(8) !== "IHDR") return false;
  const width = data.getUint32(16), height = data.getUint32(20);
  if (!width || !height || width > 160 || height > 160) return false;
  let image = false;
  for (let offset = 33; offset + 12 <= bytes.length;) {
    const size = data.getUint32(offset), tag = chunk(offset);
    if (tag === "acTL" || tag === "IHDR") return false;
    if (tag === "IDAT") image = true;
    offset += 12 + size;
    if (tag === "IEND") return image && size === 0 && offset === bytes.length;
  }
  return false;
}

function voiceType(name: string, bytes: Uint8Array) {
  if (name === "startupbot-voice.webm" && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return "audio/webm";
  if (name === "startupbot-voice.m4a" && Buffer.from(bytes.subarray(4, 8)).toString("ascii") === "ftyp") return "audio/mp4";
  return null;
}

function playVoice(request: Request, headers: Headers, type: string, bytes: Uint8Array<ArrayBuffer>) {
  headers.set("content-type", type);
  headers.set("accept-ranges", "bytes");
  const size = bytes.length;
  const range = parseAudioRange(request.headers.get("range") ?? undefined, size);
  if (range.kind === "none") return new Response(bytes, { headers });
  if (range.kind === "unsatisfiable") {
    headers.set("content-range", "bytes */" + size);
    return new Response(null, { headers, status: 416 });
  }
  headers.set("content-range", `bytes ${range.start}-${range.end}/${size}`);
  return new Response(bytes.subarray(range.start, range.end + 1), { headers, status: 206 });
}

// A 100 MB cache miss reads 134 parts twice within D1's 50-query free-tier limit.
const downloadPage = 8;
const inspectionPage = 8;

export function decodePart(data: string) {
  if (!data.startsWith("gz:")) return Buffer.from(data, "base64");
  return gunzipSync(Buffer.from(data.slice(3), "base64"), { maxOutputLength: partBytes });
}

type ReadAccess = { sql: string; params: (string | number)[] };

async function readParts(db: D1Database, upload: string, start: number, count: number, access?: ReadAccess) {
  const { results } = await db.prepare(
    `SELECT part,data FROM inbox_upload_parts WHERE
     ${access ? "EXISTS (" + access.sql + ") AND " : ""}upload=? AND part>=? ORDER BY part LIMIT ?`,
  ).bind(...(access?.params ?? []), upload, start, count).all<{ part: number; data: string }>();
  if (access && !results.length) throw new HTTPError(404, "unavailable");
  if (results.length !== count || results.some((r, i) => r.part !== start + i))
    throw new HTTPError(500, "incomplete_file");
  return results;
}

async function* storedBytes(db: D1Database, upload: string, count: number, access?: ReadAccess) {
  for (let start = 0; start < count; start += inspectionPage) {
    const page = await readParts(db, upload, start, Math.min(count - start, inspectionPage), access);
    for (const { data } of page) yield decodePart(data);
  }
}

// A denial is sticky for this immutable object, even if the scanner later goes offline.
// A timeout is retryable. Never mark it as either clean or infected.
async function inspectStored(
  db: D1Database, config: ScanConfig, object: string | number, name: string, size: number,
  source: AsyncIterable<Uint8Array> | Uint8Array,
) {
  try {
    return await inspectAttachment(config, name, size, source);
  } catch (error) {
    if (error instanceof HTTPError && error.code === "attachment_blocked") {
      const query = typeof object === "string"
        ? "UPDATE inbox_uploads SET quarantined=1 WHERE id=?"
        : "UPDATE inbox_files SET quarantined=1 WHERE post=?";
      await db.prepare(query).bind(object).run();
    }
    throw error;
  }
}

function unpackUpload(wire: Uint8Array<ArrayBuffer>, limit = singleRequestBytes, brotli = false) {
  let bytes;
  try {
    // workerd can require a complete output buffer at the end of a valid compressed stream.
    const maxOutputLength = Math.ceil((limit + 1) / 65536) * 65536;
    bytes = (brotli ? brotliDecompressSync : gunzipSync)(wire, { maxOutputLength });
  } catch (error) {
    if (error instanceof RangeError || (error instanceof Error && "code" in error && error.code === "ERR_BUFFER_TOO_LARGE"))
      throw new HTTPError(413, "request_too_large");
    throw new HTTPError(400, "invalid_file_encoding");
  }
  if (bytes.length > limit) throw new HTTPError(413, "request_too_large");
  return bytes;
}

function fileName(req: Request) {
  let name: string;
  try {
    name = decodeURIComponent(req.headers.get("x-inbox-name") ?? "")
      .normalize("NFC")
      .trim();
  } catch {
    throw new HTTPError(400, "invalid_filename");
  }
  if (
    !name ||
    name.length > 180 ||
    /[\\/<>:"|?*\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(name) ||
    /^[. ]|[. ]$/.test(name)
  )
    throw new HTTPError(400, "invalid_filename");
  checkAttachmentName(name);
  return name;
}

interface Share { bot: string | null; afterSeq: number; round?: string }
function uploadSender(req: Request, user: string): Share | undefined {
  const bot = req.headers.get("x-inbox-bot");
  if (bot === null) return;
  const after = req.headers.get("x-inbox-after");
  if (req.headers.get("x-inbox-sender") !== user || !z.uuid().safeParse(bot).success ||
      !after || !/^\d+$/.test(after) || !Number.isSafeInteger(Number(after))) throw new HTTPError(400,"invalid_request");
  return {bot,afterSeq:Number(after)};
}
export function shareAccess(bot: string, after: string) {
  return `EXISTS (SELECT 1 FROM inbox_members WHERE room=?1 AND person=?2 AND after_seq=${after})
    AND (${bot} IS NULL OR EXISTS (SELECT 1 FROM inbox_writable_bots
      WHERE room=?1 AND owner=?2 AND bot=${bot} AND after_seq=${after}))`;
}

function reserveUploadInsert(db: D1Database, room: string, user: string, key: string, name: string, digest: string, size: number, share?: Share, upload = crypto.randomUUID()) {
  const now = Date.now();
  const since = now - 86400_000;
  return db.prepare(`INSERT INTO inbox_uploads(id,room,author,nonce,name,digest,size,created,bot_id,bot_after)
      SELECT ?8,?1,?2,?3,?4,?5,?6,?7,${share ? "?12,?13" : "NULL,NULL"}
      FROM (SELECT max(?9, coalesce((SELECT reset_at FROM inbox_upload_allowance WHERE person=?2), 0)) AS since)
      WHERE EXISTS (${canPost}) ${share ? "AND " + shareAccess("?12", "?13") : ""}
      ${share?.round ? `AND EXISTS(SELECT 1 FROM inbox_bot_rounds q JOIN inbox_members starter ON starter.room=q.room AND starter.person=q.starter
        WHERE q.room=?1 AND q.id=?14 AND q.claim=?3 AND q.first_bot=?12 AND q.step=0 AND q.expires>?7
        AND q.artifact IS NOT NULL AND starter.state='active' AND starter.muted=0)` : ""}
      AND NOT EXISTS (SELECT 1 FROM inbox_posts WHERE room=?1 AND author=?2 AND nonce=?3)
      AND (SELECT count(*) FROM inbox_files WHERE author=?2 AND created>since) +
          (SELECT count(*) FROM inbox_uploads WHERE author=?2 AND created>since) < 20
      AND (SELECT coalesce(sum(length(bytes)),0) FROM inbox_files WHERE author=?2 AND created>since) +
          (SELECT coalesce(sum(size),0) FROM inbox_uploads WHERE author=?2 AND created>since) + ?6 <= ?10
      AND (SELECT coalesce(sum(length(bytes)),0) FROM inbox_files) +
          (SELECT coalesce(sum(size),0) FROM inbox_uploads) + ?6 <= ?11
      ON CONFLICT(room,author,nonce) DO NOTHING`)
      .bind(room, user, key, name, digest, size, now, upload, since, dailyBytes, retainedBytes, ...(share ? [share.bot, share.afterSeq] : []), ...(share?.round ? [share.round] : []));
}

async function reserveUpload(db: D1Database, room: string, user: string, key: string, name: string, digest: string, size: number, share?: Share) {
  const [insert, result] = await db.batch<{id: string; post: number | null; quarantined: number}>([
    reserveUploadInsert(db, room, user, key, name, digest, size, share),
    db.prepare(`SELECT id,post,quarantined FROM inbox_uploads WHERE room=?1 AND author=?2 AND nonce=?3 AND name=?4 AND digest=?5 AND size=?6
      AND bot_id IS ?7 AND EXISTS (${canPost}) ${share ? "AND "+shareAccess("?7","?8") : ""}`).bind(room, user, key, name, digest, size, share?.bot ?? null, ...share ? [share.afterSeq] : []),
  ]);
  const entry = result.results[0];
  if (!entry) throw new HTTPError(409, "upload_unavailable");
  if (entry.quarantined) throw new HTTPError(415, "attachment_blocked");
  return { id: entry.id, published: Boolean(entry.post), created: Boolean(insert.meta.changes) };
}

async function publishSmallUpload(
  db: D1Database, room: string, user: string, key: string, name: string, digest: string, size: number, parts: string[], scanned: number,
) {
  const match = "room=?1 AND author=?2 AND nonce=?3 AND name=?4 AND digest=?5";
  const inputs = [room, user, key, name, digest, size] as const;
  const [reserve, ...stored] = await db.batch([
    reserveUploadInsert(db, ...inputs),
    ...parts.map((data, part) => db.prepare(`INSERT INTO inbox_upload_parts(upload,part,data) SELECT id,?7,?8 FROM inbox_uploads
      WHERE ${match} AND size=?6 AND bot_id IS NULL AND ready=0 AND EXISTS (${canPost})
      ON CONFLICT(upload,part) DO NOTHING`).bind(...inputs, part, data)),
    db.prepare(`UPDATE inbox_uploads SET ready=1,scanned_at=?8 WHERE ${match} AND size=?6 AND bot_id IS NULL AND ready=0
      AND EXISTS (${canPost}) AND (SELECT count(*) FROM inbox_upload_parts WHERE upload=inbox_uploads.id)=?7`).bind(...inputs, parts.length, scanned),
    db.prepare(`SELECT 1 FROM inbox_uploads WHERE ${match} AND size=?6 AND bot_id IS NULL AND post IS NOT NULL AND EXISTS (${canPost})
      UNION ALL SELECT 1 FROM inbox_files WHERE ${match} AND length(bytes)=?6 AND EXISTS (${canPost})`).bind(...inputs),
  ]);
  if (!stored.at(-1)?.results.length) throw new HTTPError(409, "upload_unavailable");
  return reserve.meta.changes ? 201 : 200;
}

export async function publishSharedFile(
  db: D1Database, room: string, user: string, nonce: string, name: string, body: string, share: Share, config: ScanConfig,
) {
  const bytes = new TextEncoder().encode(body);
  const scanned = await inspectAttachment(config, name, bytes.length, bytes);
  const upload = crypto.randomUUID();
  const digest = await sha256(bytes);
  const inputs = [room, user, nonce, name, digest, bytes.length] as const;
  // Only a fresh reservation can publish bytes or assign a bot. Retries may only read the existing receipt.
  const [created, , , receipt] = await db.batch([
    reserveUploadInsert(db, ...inputs, share, upload),
    db.prepare("INSERT INTO inbox_upload_parts(upload,part,data) SELECT id,0,? FROM inbox_uploads WHERE id=?")
      .bind(Buffer.from(bytes).toString("base64"), upload),
    db.prepare("UPDATE inbox_uploads SET ready=1,scanned_at=? WHERE id=?").bind(scanned, upload),
    db.prepare(`SELECT 1 FROM inbox_uploads u JOIN inbox_posts p ON p.seq=u.post
      WHERE u.room=?1 AND u.author=?2 AND u.nonce=?3 AND u.name=?4 AND u.digest=?5 AND u.size=?6
      AND p.bot_id IS ?7
      AND EXISTS (${canPost}) AND ${shareAccess("?7", "?8")}`).bind(...inputs, share.bot, share.afterSeq),
    ...share.round ? [db.prepare(`DELETE FROM inbox_bot_rounds WHERE room=? AND id=? AND claim=?
      AND EXISTS(SELECT 1 FROM inbox_uploads WHERE id=? AND post IS NOT NULL)`).bind(room,share.round,nonce,upload)] : [],
  ]);
  if (!receipt.results.length || (share.round && !created.meta.changes)) throw new HTTPError(409, "upload_unavailable");
  return json({ ok: true }, created.meta.changes ? 201 : 200);
}

async function publishUpload(db: D1Database, room: string, user: string, key: string, upload: string, count: number, scanned: number) {
  const [, published] = await db.batch([
    db.prepare(`UPDATE inbox_uploads SET ready=1,scanned_at=?6 WHERE id=?3 AND ready=0 AND quarantined=0 AND EXISTS (${canPost})
      AND (SELECT count(*) FROM inbox_upload_parts WHERE upload=?3)=?4
      AND NOT EXISTS (SELECT 1 FROM inbox_posts WHERE room=?1 AND author=?2 AND nonce=?5)`)
      .bind(room, user, upload, count, key, scanned),
    db.prepare(`SELECT post FROM inbox_uploads WHERE id=?3 AND post IS NOT NULL AND quarantined=0 AND EXISTS (${canPost})`)
      .bind(room, user, upload),
  ]);
  if (!published.results.length) throw new HTTPError(409, "upload_unavailable");
}

const manifestSchema = z.object({
  size: z.number().int().positive().max(maxFileBytes),
  hashes: z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1).max(Math.ceil(maxFileBytes / partBytes)),
});

export async function inboxFilePart(req: Request, db: D1Database, user: string, room: string, nonce: string, action: string, config: ScanConfig) {
  if (req.method !== "POST" || !z.uuid().safeParse(nonce).success) throw new HTTPError(405, "method_not_allowed");
  const share = uploadSender(req,user);
  if (action === "start") {
    const manifest = manifestSchema.safeParse(await readBoundedJSON(req));
    if (!manifest.success || manifest.data.hashes.length !== Math.ceil(manifest.data.size / partBytes))
      throw new HTTPError(400, "invalid_request");
    const { size, hashes } = manifest.data;
    const entry = await reserveUpload(db, room, user, nonce, fileName(req), "parts:" + hashes.join(","), size, share);
    if (entry.created) return json({ published: false, received: [] });
    const stored = await db.prepare("SELECT part FROM inbox_upload_parts WHERE upload=? ORDER BY part")
      .bind(entry.id).all<{part: number}>();
    return json({ published: entry.published, received: stored.results.map((r) => r.part) });
  }
  const entry = await db.prepare(`SELECT id,digest,size,post,name,quarantined FROM inbox_uploads
    WHERE room=?1 AND author=?2 AND nonce=?3 AND bot_id IS ?4 AND EXISTS (${canPost}) ${share ? "AND "+shareAccess("?4","?5") : ""}`)
    .bind(room, user, nonce, share?.bot ?? null, ...share ? [share.afterSeq] : []).first<{id: string; name: string; digest: string; size: number; post: number | null; quarantined: number}>();
  if (!entry || !entry.digest.startsWith("parts:")) throw new HTTPError(404, "unavailable");
  if (entry.quarantined) throw new HTTPError(415, "attachment_blocked");
  checkAttachmentName(entry.name);
  const hashes = entry.digest.slice(6).split(",");
  const finish = async () => {
    await limit(db, user, "inbox_file_publish", 30, 60_000);
    const source = storedBytes(db, entry.id, hashes.length);
    await limit(db, user, "inbox_file_scan_bytes", 150_000_000, 60_000, entry.size);
    const scanned = await inspectStored(db, config, entry.id, entry.name, entry.size, source);
    await publishUpload(db, room, user, nonce, entry.id, hashes.length, scanned);
  };
  if (action === "complete") {
    const started = Date.now();
    if (!entry.post) {
      const received = await db.prepare("SELECT count(*) AS n FROM inbox_upload_parts WHERE upload=?")
        .bind(entry.id).first<number>("n");
      if (received !== hashes.length) throw new HTTPError(409, "upload_unavailable");
      await finish();
    }
    const result = json({ ok: true });
    result.headers.set("server-timing", "store;dur=" + (Date.now() - started));
    return result;
  }
  const part = Number(action);
  if (!Number.isInteger(part) || part < 0 || part >= hashes.length) throw new HTTPError(400, "invalid_request");
  const count = Number(req.headers.get("x-inbox-parts") ?? 1);
  const encoding = req.headers.get("x-inbox-encoding") ?? "identity";
  if (!["gzip", "br", "identity"].includes(encoding)) throw new HTTPError(400, "invalid_file_encoding");
  const packed = encoding !== "identity";
  if (!Number.isInteger(count) || count < 1 || count > (packed ? maxBatchParts : maxRawBatchParts) || part + count > hashes.length)
    throw new HTTPError(400, "invalid_request");
  const length = Math.min(count * partBytes, entry.size - part * partBytes);
  const wire = await readBoundedBody(req, packed && count > maxRawBatchParts ? partBytes : length);
  const bytes = packed ? unpackUpload(wire, length, encoding === "br") : wire;
  if (bytes.length !== length) throw new HTTPError(400, "invalid_part");
  if (part === 0) checkAttachmentBytes(bytes);
  const inserts = [];
  for (let i = 0; i < count; i++) {
    const raw = bytes.subarray(i * partBytes, (i + 1) * partBytes);
    if (await sha256(raw) !== hashes[part + i]) throw new HTTPError(400, "invalid_part");
    if (entry.post) continue;
    const compressed = packed ? (count === 1 && encoding === "gzip" ? wire : gzipSync(raw, { level: 1 })) : null;
    const data = compressed && compressed.length < raw.length
      ? "gz:" + Buffer.from(compressed).toString("base64") : Buffer.from(raw).toString("base64");
    inserts.push(db.prepare(`INSERT INTO inbox_upload_parts(upload,part,data)
      SELECT id,?4,?5 FROM inbox_uploads WHERE id=?3 AND ready=0 AND EXISTS (${canPost})
      ON CONFLICT(upload,part) DO NOTHING`).bind(room, user, entry.id, part + i, data));
  }
  if (req.headers.get("x-inbox-publish") === "1") {
    if (!entry.post) {
      const stored = await db.batch<{ n: number }>([
        ...inserts,
        db.prepare("SELECT count(*) AS n FROM inbox_upload_parts WHERE upload=?").bind(entry.id),
      ]);
      if (stored.at(-1)?.results[0]?.n !== hashes.length) return json({ ok: true });
      await finish();
    }
    const result = json({ ok: true });
    result.headers.set("x-inbox-published", "1");
    return result;
  }
  if (inserts.length) await db.batch(inserts);
  return json({ ok: true });
}

async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  return Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex");
}

export async function inboxFile(
  req: Request,
  db: D1Database,
  user: string,
  room: string,
  key: string,
  retention: number,
  compressed: boolean,
  config: ScanConfig,
  agent?: AgentSeat,
) {
  if (req.method === "GET" && /^[1-9]\d{0,15}$/.test(key)) {
    const { seat, params } = memberAccess(user, room, Number(key), retention, agent);
    const access = `JOIN inbox_posts p ON coalesce(p.file_source,p.seq)=f.post JOIN inbox_members m ON m.room=p.room AND m.person=?1 AND m.state='active'
      WHERE p.room=?2 AND p.seq=?3 AND ${visiblePost} AND f.created>=?4 ${seat}`;
    if (agent || new URL(req.url).searchParams.get("skill") === "1") {
      const skill = await db.prepare(
        `SELECT p.body FROM inbox_posts p JOIN inbox_members m ON m.room=p.room AND m.person=?1 AND m.state='active'
         WHERE p.room=?2 AND p.seq=?3 AND p.kind='skill' AND ${visiblePost} AND p.created>=?4 ${seat}`,
      ).bind(...params).first<string>("body");
      if (skill !== null) {
        await inspectSkill(config, skill);
        if (!(await db.prepare(`SELECT 1 FROM inbox_posts p JOIN inbox_members m ON m.room=p.room AND m.person=?1 AND m.state='active'
          WHERE p.room=?2 AND p.seq=?3 AND p.kind='skill' AND ${visiblePost} AND p.created>=?4 ${seat}`).bind(...params).first()))
          throw new HTTPError(404, "unavailable");
        return new Response(skill, { headers: {
          "content-type": "text/markdown; charset=utf-8",
          "content-disposition": 'attachment; filename="SKILL.md"',
        } });
      }
      if (!agent) throw new HTTPError(404, "unavailable");
    }
    const row = await db.prepare(
      `SELECT f.post AS source,f.id,f.size,f.name,f.scanned_at AS scanned,f.quarantined,NULL AS bytes FROM inbox_uploads f ${access}
       UNION ALL SELECT f.post,NULL,length(f.bytes),f.name,f.scanned_at,f.quarantined,f.bytes FROM inbox_files f ${access}`,
    ).bind(...params).first<{source: number; id: string | null; size: number; name: string; scanned: number; quarantined: number; bytes: number[]}>();
    if (!row) throw new HTTPError(404, "unavailable");
    if (row.quarantined) throw new HTTPError(415, "attachment_blocked");
    if (!pluginFile.test(row.name)) checkAttachmentName(row.name);
    const query = new URL(req.url).searchParams;
    const sticker = query.get("sticker") === "1";
    if (sticker && row.size > 131072) throw new HTTPError(415, "unavailable");
    const isVoice = query.get("play") === "1";
    if (isVoice && row.size > voiceFileBytes) throw new HTTPError(415, "unavailable");
    const upload = row.id;
    const count = Math.ceil(row.size / partBytes);
    const guard = { sql: `SELECT 1 FROM ${upload ? "inbox_uploads" : "inbox_files"} f ${access} AND f.quarantined=0${upload ? " AND f.id=inbox_upload_parts.upload" : ""}`, params };
    if (requiresScan(config, row.scanned)) {
      const source = upload ? storedBytes(db, upload, count, guard) : new Uint8Array(row.bytes);
      const object = upload ?? row.source;
      const scanned = await inspectStored(db, config, object, row.name, row.size, source);
      const update = upload
        ? "UPDATE inbox_uploads SET scanned_at=? WHERE id=? AND scanned_at=? AND quarantined=0"
        : "UPDATE inbox_files SET scanned_at=? WHERE post=? AND scanned_at=? AND quarantined=0";
      await db.prepare(update).bind(scanned, object, row.scanned).run();
      if (!upload && !(await db.prepare(guard.sql).bind(...params).first())) {
        throw new HTTPError(404, "unavailable");
      }
    }
    const firstPage = upload ? await readParts(db, upload, 0, Math.min(count, downloadPage), guard) : [];
    const first = upload ? decodePart(firstPage[0]!.data) : new Uint8Array(row.bytes);
    checkAttachmentBytes(first);
    const headers = new Headers({ "content-type": "application/octet-stream", "x-content-type-options": "nosniff" });
    if (sticker) {
      if (!isSticker(row.name, first)) throw new HTTPError(415, "unavailable");
      headers.set("content-type", "image/png");
      return new Response(first, { headers });
    }
    if (isVoice) {
      const type = voiceType(row.name, first);
      if (!type) throw new HTTPError(415, "unavailable");
      const bytes = firstPage.length <= 1 ? first : Buffer.concat([first, ...firstPage.slice(1).map(part => decodePart(part.data))]);
      return playVoice(req, headers, type, bytes);
    }
    if (query.get("preview") === "1") {
      const type = rasterType(first);
      if (!type) throw new HTTPError(415, "unavailable");
      headers.set("content-type", type);
    } else {
      headers.set("content-disposition", "attachment; filename*=UTF-8''" +
        encodeURIComponent(row.name).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16)));
    }
    const acceptsGzip = /(?:^|,)\s*gzip\s*(?:,|$)/i.test(req.headers.get("accept-encoding") ?? "");
    const compressedDownload = firstPage[0]?.data.startsWith("gz:") && acceptsGzip;
    if (!upload || (count === 1 && !compressedDownload)) return new Response(first, { headers });
    let next = firstPage.length;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(first);
        for (const r of firstPage.slice(1)) controller.enqueue(decodePart(r.data));
        if (next === count) controller.close();
      },
      async pull(controller) {
        const page = await readParts(db, upload, next, Math.min(downloadPage, count - next), guard);
        for (const r of page) controller.enqueue(decodePart(r.data));
        next += page.length;
        if (next === count) controller.close();
      },
    });
    if (compressedDownload) {
      // Workers compress the decoded stream on HTTP transmission with encodeBody set to automatic.
      headers.set("content-encoding", "gzip");
      headers.set("vary", "Accept-Encoding");
    }
    return new Response(stream, { headers });
  }
  if (req.method !== "POST" || !z.uuid().safeParse(key).success) throw new HTTPError(404, "unavailable");
  if (!(await db.prepare(canPost).bind(room, user).first())) throw new HTTPError(404, "unavailable");
  await limit(db, user, "inbox_file_publish", 30, 60_000);
  const name = fileName(req);
  const wire = await readBoundedBody(req, singleRequestBytes);
  const receivedAt = Date.now();
  const bytes = compressed ? unpackUpload(wire) : wire;
  if (!bytes.length) throw new HTTPError(400, "empty_file");
  await limit(db, user, "inbox_file_scan_bytes", 150_000_000, 60_000, bytes.length);
  const scanned = await inspectAttachment(config, name, bytes.length, bytes);
  const digest = await sha256(bytes);
  const share = uploadSender(req,user);
  if (!share && bytes.length <= partBytes * maxRawBatchParts) {
    const parts = [];
    for (let offset = 0; offset < bytes.length; offset += partBytes) {
      const raw = bytes.subarray(offset, offset + partBytes);
      const packed = compressed ? (bytes.length <= partBytes ? wire : gzipSync(raw, { level: 1 })) : null;
      parts.push(packed && packed.length < raw.length * 0.95
        ? "gz:" + Buffer.from(packed).toString("base64") : Buffer.from(raw).toString("base64"));
    }
    const status = await publishSmallUpload(db, room, user, key, name, digest, bytes.length, parts, scanned);
    const response = json({ ok: true }, status);
    response.headers.set("server-timing", "store;dur=" + (Date.now() - receivedAt));
    return response;
  }
  const old = await db.prepare("SELECT digest,name FROM inbox_files WHERE room=? AND author=? AND nonce=?")
    .bind(room, user, key).first<{digest: string; name: string}>();
  if (old) {
    if (!share && old.digest === digest && old.name === name) return json({ ok: true });
    throw new HTTPError(409, "upload_unavailable");
  }
  const entry = await reserveUpload(db, room, user, key, name, digest, bytes.length, share);
  if (entry.published) return json({ ok: true });
  const count = Math.ceil(bytes.length / partBytes);
  let batch: D1PreparedStatement[] = [];
  let batchChars = 0;
  for (let part = 0; part < count; part++) {
    const offset = part * partBytes;
    const raw = Buffer.from(bytes.buffer, bytes.byteOffset + offset, Math.min(partBytes, bytes.length - offset));
    const packed = compressed ? gzipSync(raw, { level: 1 }) : null;
    const data = packed && packed.length < raw.length * 0.95
      ? "gz:" + packed.toString("base64")
      : raw.toString("base64");
    batch.push(db.prepare(`INSERT INTO inbox_upload_parts(upload,part,data)
      SELECT id,?,? FROM inbox_uploads WHERE id=? AND ready=0
      ON CONFLICT(upload,part) DO NOTHING`).bind(part, data, entry.id));
    batchChars += data.length;
    if (batchChars >= 2_000_000 || part + 1 === count) {
      await db.batch(batch);
      batch = [];
      batchChars = 0;
    }
  }
  await publishUpload(db, room, user, key, entry.id, count, scanned);
  const response = json({ ok: true }, entry.created ? 201 : 200);
  response.headers.set("server-timing", "store;dur=" + (Date.now() - receivedAt));
  return response;
}
