import { base64url, compactVerify, decodeProtectedHeader, importJWK } from "../../../shared/inbox-jose";

export const wrap = "ECDH-ES+A256KW";
export const enc = "A256GCM";
export const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
export const parse = (bytes: Uint8Array) => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
export type Point = { kty: "EC"; crv: "P-256"; x: string; y: string };
export type Device = { owner: string; kid: string; encryption: Point; signing: Point };
export const privateFileBytes = 100_000_000;
export const privatePartBytes = 524288;
export const objectFileBytes = 1_000_000_000;
export const objectPartBytes = 4 * 1024 * 1024;
export const objectParts = Math.ceil(objectFileBytes / objectPartBytes);
export const privateParts = Math.ceil(privateFileBytes / privatePartBytes);
export type Delivery = { room: string; author: string; nonce: string };
export async function digest(value: unknown) {
  return base64url.encode(new Uint8Array(await crypto.subtle.digest("SHA-256", encode(value))));
}
export function fingerprint(owner: string, encryption: Point, signing: Point) {
  return digest(["inbox-device-v1", owner, encryption.x, encryption.y, signing.x, signing.y]);
}
export function code(room: string, keys: Device[]) {
  return digest(["inbox-room-v1", room, keys.map((key) => key.kid)]);
}
export function check(value: unknown): asserts value {
  if (!value) throw new Error("Invalid encrypted message");
}

// Both endpoints authenticate the immutable routing data. The Worker has public keys only.
export async function authenticate(packet: string, target: Delivery, keys: Device[]) {
  const header = decodeProtectedHeader(packet);
  const sender = keys.find((key) => key.kid === header.kid && key.owner === target.author);
  check(
    sender &&
      header.alg === "ES256" &&
      header.typ === "startupbot+jwe" &&
      header.room === target.room &&
      header.author === target.author &&
      header.nonce === target.nonce &&
      header.code === (await code(target.room, keys)),
  );
  const { payload } = await compactVerify(packet, await importJWK(sender.signing, "ES256"), { algorithms: ["ES256"] });
  const jwe = parse(payload);
  check(
    jwe.protected === base64url.encode(encode({ enc })) &&
      !jwe.unprotected &&
      !jwe.aad &&
      jwe.iv?.length === 16 &&
      jwe.tag?.length === 22 &&
      typeof jwe.ciphertext === "string" &&
      jwe.ciphertext.length > 0 &&
      jwe.ciphertext.length <= 68000 &&
      Array.isArray(jwe.recipients) &&
      jwe.recipients.length === keys.length &&
      keys.every(({ kid }, i) => {
        const r = jwe.recipients[i];
        return (
          r.header.kid === kid &&
          r.header.alg === wrap &&
          r.header.epk?.crv === "P-256" &&
          r.header.epk.kty === "EC" &&
          !("d" in r.header.epk) &&
          r.encrypted_key?.length === 54
        );
      }),
  );
  const parts = Number(header.parts);
  check(parts === header.parts && Number.isInteger(parts) && parts >= 0 && parts <= Math.max(privateParts, objectParts));
  return { jwe, parts, sender: sender.kid };
}
