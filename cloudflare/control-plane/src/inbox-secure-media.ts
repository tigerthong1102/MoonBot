import { objectFileBytes, objectPartBytes } from "./inbox-envelope";
import { Buffer } from "node:buffer";
import { base64url } from "../../../shared/inbox-jose";
import { HTTPError } from "./http";
import type { InboxEnv } from "./personal-inbox-worker";

// Compact JWE has five segments. Persist the large ciphertext in binary form,
// preserving the original protected header, IV and tag byte for byte.
export function packPart(packet: string) {
  const [header, key, iv, body, tag, ...rest] = packet.split(".");
  if (
    rest.length ||
    !header ||
    header.length > 512 ||
    key !== "" ||
    iv?.length !== 16 ||
    tag?.length !== 22 ||
    !body ||
    body.length > 699051 ||
    !/^[A-Za-z0-9_-]+$/.test(body)
  )
    throw new HTTPError(400, "invalid_request");
  const bytes = Buffer.from(body, "base64url");
  if (bytes.toString("base64url") !== body) throw new HTTPError(400, "invalid_request");
  return Buffer.concat([Buffer.from(header + ".." + iv + "." + tag + "."), bytes]);
}
export function unpackPart(data: ArrayBuffer) {
  const buf = Buffer.from(data);
  const boundary = buf.indexOf("..");
  const start = boundary + 2 + 16 + 1;
  return (
    buf.toString("utf8", 0, start) +
    buf.toString("base64url", start + 23) +
    "." +
    buf.toString("utf8", start, start + 22)
  );
}
const name = (id: string) => "messages/v1/" + id;
export const binaryLimit = objectPartBytes + 554;

export function binaryPart(data: Uint8Array<ArrayBuffer>, index: number) {
  const boundary = data.indexOf(46);
  const end = boundary + 42;
  const max = Math.min(objectPartBytes, objectFileBytes - index * objectPartBytes);
  if (boundary < 1 || boundary > 512 || data.length <= end || data.length > end + max ||
      !/^[\w-]+\.\.[\w-]{16}\.[\w-]{22}\.$/.test(new TextDecoder().decode(data.subarray(0, end))))
    throw new HTTPError(400, "invalid_request");
  return data;
}

export async function reservePart(env: InboxEnv, packet: string | Uint8Array<ArrayBuffer>) {
  const data = typeof packet === "string" ? packPart(packet) : packet;
  const digest = base64url.encode(new Uint8Array(await crypto.subtle.digest("SHA-256", data)));
  const id = env.INBOX_MEDIA && (typeof packet !== "string" || data.length >= 65536) ? crypto.randomUUID() : null;
  if (id && env.INBOX_MEDIA) {
    await env.DB.prepare("INSERT INTO inbox_sealed_cleanup VALUES(?,?)")
      .bind(id, Date.now() + 7200000)
      .run();
    if (!(await env.INBOX_MEDIA.put(name(id), data))) throw new HTTPError(503, "upload_unavailable");
  }
  return { id, digest, data: id ? null : data };
}
export async function readPart(env: InboxEnv, record: { packet: ArrayBuffer | null; object_id: string | null }) {
  const bytes =
    record.packet ?? (record.object_id && (await (await env.INBOX_MEDIA?.get(name(record.object_id)))?.arrayBuffer()));
  if (!bytes) throw new HTTPError(503, "upload_unavailable");
  return bytes;
}
export async function sweepParts(env: InboxEnv) {
  if (!env.INBOX_MEDIA) return;
  for (let i = 0; i < 20; i++) {
    const { results } = await env.DB.prepare("SELECT id FROM inbox_sealed_cleanup WHERE due<=? ORDER BY due LIMIT 500")
      .bind(Date.now())
      .all<{ id: string }>();
    if (!results.length) return;
    const ids = results.map((r) => r.id);
    await env.INBOX_MEDIA.delete(ids.map(name));
    await env.DB.prepare("DELETE FROM inbox_sealed_cleanup WHERE id IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(ids))
      .run();
    if (ids.length < 500) return;
  }
}
