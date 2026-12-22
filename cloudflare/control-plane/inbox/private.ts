import { policy, checkAttachmentName } from "../src/inbox-attachment-policy";
import {
  CompactEncrypt,
  CompactSign,
  GeneralEncrypt,
  base64url,
  compactDecrypt,
  decodeProtectedHeader,
  flattenedDecrypt,
  importJWK,
} from "../../../shared/inbox-jose";
import {
  authenticate,
  check,
  code,
  enc,
  encode,
  fingerprint,
  parse,
  wrap,
  objectFileBytes,
  objectPartBytes,
  privateFileBytes,
  privatePartBytes as chunk,
  type Delivery,
  type Device,
  type Point,
} from "../src/inbox-envelope";

export async function generateDevice() {
  const create = async (name: string, uses: KeyUsage[]) => {
    const pair = (await crypto.subtle.generateKey({ name, namedCurve: "P-256" }, false, uses)) as CryptoKeyPair;
    const { x, y } = await crypto.subtle.exportKey("jwk", pair.publicKey);
    check(x && y);
    const point: Point = { kty: "EC", crv: "P-256", x, y };
    return { secret: pair.privateKey, point };
  };
  const e = await create("ECDH", ["deriveBits"]);
  const s = await create("ECDSA", ["sign", "verify"]);
  return { decrypt: e.secret, sign: s.secret, public: { encryption: e.point, signing: s.point } };
}
type Local = Awaited<ReturnType<typeof generateDevice>>;
export async function device(owner: string): Promise<Local> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("startupbot-inbox-keys", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("devices");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    // Compare and insert in one transaction if another tab was generating the same account's keys.
    const take = (fresh?: Local) =>
      new Promise<Local | undefined>((resolve, reject) => {
        const tx = db.transaction("devices", fresh ? "readwrite" : "readonly");
        const store = tx.objectStore("devices"),
          get = store.get(owner);
        get.onsuccess = () => {
          if (!get.result && fresh) store.add(fresh, owner);
        };
        tx.oncomplete = () => resolve(get.result || fresh);
        tx.onabort = () => reject(tx.error);
      });
    const local = (await take()) || (await take(await generateDevice()));
    check(local && !local.sign.extractable && !local.decrypt.extractable);
    return local;
  } finally {
    db.close();
  }
}
export function validateAttachment(name: string) {
  checkAttachmentName(name);
  return policy(name);
}
const allowed = /^[^/\\\p{Cc}\p{Cf}]{1,200}\.[a-z0-9]{1,10}$/iu;
export function validFile(name: string, size: number) {
  return Number.isSafeInteger(size) && size > 0 && size <= objectFileBytes && typeof name === "string" && allowed.test(name);
}
export async function verifyRoster(room: string, keys: Device[]) {
  check(keys.length && keys.length <= 120);
  await Promise.all(
    keys.map(async (key, i) => {
      check(
        (!i || keys[i - 1].kid < key.kid) && key.kid === (await fingerprint(key.owner, key.encryption, key.signing)),
      );
    }),
  );
  return code(room, keys);
}
type ExistingAttachment = { name: string; size: number; key: string; delivery: Delivery };
export async function seal<T = never>(
  local: Local, keys: Device[], target: Delivery, body: string, file?: File, snapshot?: (packet: string) => T,
  existing?: ExistingAttachment,
) {
  const mark = await verifyRoster(target.room, keys);
  const { encryption, signing } = local.public;
  const kid = await fingerprint(target.author, encryption, signing);
  check(keys.some((k) => k.kid === kid) && typeof body === "string" && body.length <= 8000 && (body || file || existing));
  const parts: (string | T | Blob)[] = [];
  let attachment;
  let count = 0;
  if (existing) {
    const { name, size, key, delivery } = existing;
    check(!file && validFile(name, size) && base64url.decode(key).length === 32);
    attachment = { name, size, key, delivery: { room:delivery.room, author:delivery.author, nonce:delivery.nonce } };
    count = Math.ceil(size / (size > privateFileBytes ? objectPartBytes : chunk));
  }
  if (file) {
    check(validFile(file.name, file.size));
    const inspect = validateAttachment(file.name);
    const width = file.size > privateFileBytes ? objectPartBytes : chunk;
    const key = crypto.getRandomValues(new Uint8Array(32));
    for (let offset = 0; offset < file.size; offset += width) {
      const data = new Uint8Array(await file.slice(offset, offset + width).arrayBuffer());
      inspect.push(data);
      const packet = await new CompactEncrypt(data)
        .setProtectedHeader({ alg: "dir", enc, ...target, index: parts.length })
        .encrypt(key);
      if (width === objectPartBytes) {
        const [header, , iv, ciphertext, tag] = packet.split(".");
        parts.push(new Blob([header + ".." + iv + "." + tag + ".", base64url.decode(ciphertext).slice()], { type: "application/octet-stream" }));
      } else parts.push(snapshot ? snapshot(packet) : packet);
    }
    inspect.finish();
    attachment = { name: file.name, size: file.size, key: base64url.encode(key) };
  }
  const message = new GeneralEncrypt(encode({ body, attachment })).setProtectedHeader({ enc });
  const recipients = await Promise.all(keys.map((k) => importJWK(k.encryption, wrap)));
  recipients.forEach((publicKey, i) =>
    message.addRecipient(publicKey).setUnprotectedHeader({ alg: wrap, kid: keys[i].kid }),
  );
  const packet = await new CompactSign(encode(await message.encrypt()))
    .setProtectedHeader({ alg: "ES256", typ: "startupbot+jwe", ...target, code: mark, kid, parts: count || parts.length })
    .sign(local.sign);
  return { packet, parts };
}
const algorithms = { keyManagementAlgorithms: [wrap], contentEncryptionAlgorithms: [enc] };
export async function unseal(local: Local, owner: string, verified: Device[], target: Delivery, packet: string) {
  const { encryption, signing } = local.public;
  const kid = await fingerprint(owner, encryption, signing);
  const { jwe, parts } = await authenticate(packet, target, verified);
  const recipient = jwe.recipients[verified.findIndex((k) => k.kid === kid)];
  check(recipient);
  const { plaintext } = await flattenedDecrypt(
    {
      protected: jwe.protected,
      ciphertext: jwe.ciphertext,
      iv: jwe.iv,
      tag: jwe.tag,
      header: recipient.header,
      encrypted_key: recipient.encrypted_key,
    },
    local.decrypt,
    algorithms,
  );
  const { body, attachment } = parse(plaintext);
  check(typeof body === "string" && body.length <= 8000 && !!parts === !!attachment);
  if (parts) checkAttachmentName(attachment.name);
  if (attachment?.delivery !== undefined) {
    const { room, author, nonce } = attachment.delivery;
    check([room, author, nonce].every(value => typeof value === "string" && value.length > 0 && value.length <= 128));
  }
  if (parts) check(validFile(attachment.name, attachment.size) && Math.ceil(attachment.size / (attachment.size > privateFileBytes ? objectPartBytes : chunk)) === parts);
  return { body, attachment, parts };
}
export async function openPart(packet: string | ArrayBuffer, target: Delivery, index: number, key: string) {
  const limit = typeof packet === "string" ? chunk : objectPartBytes;
  if (typeof packet !== "string") {
    const bytes = new Uint8Array(packet);
    const boundary = bytes.indexOf(46);
    check(boundary > 0 && boundary <= 512 && bytes.length <= boundary + 42 + objectPartBytes);
    const prefix = new TextDecoder().decode(bytes.subarray(0, boundary + 42));
    packet = prefix.slice(0, -23) + base64url.encode(bytes.subarray(boundary + 42)) + "." + prefix.slice(-23, -1);
  }
  const { plaintext, protectedHeader: h } = await compactDecrypt(packet, base64url.decode(key), {
    keyManagementAlgorithms: ["dir"],
    contentEncryptionAlgorithms: [enc],
  });
  check(
    h.room === target.room &&
      h.author === target.author &&
      h.nonce === target.nonce &&
      h.index === index &&
      plaintext.length <= limit,
  );
  return plaintext;
}
export function packetCode(packet: string) {
  return decodeProtectedHeader(packet).code;
}
export { fingerprint, check };
