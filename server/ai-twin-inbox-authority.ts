import { createHmac, timingSafeEqual } from "node:crypto";

export function createInboxAuthority() {
  let key: string | undefined;
  let highWater = 0;
  const used = new Map<string, number>();
  return {
    receive(message: unknown) {
      const data = message as { type?: unknown; key?: unknown } | null;
      if (data?.type !== "openmausbot:twin-inbox-key") return false;
      if (!key && typeof data.key === "string" && /^[A-Za-z0-9_-]{43}$/.test(data.key)) key = data.key;
      return true;
    },
    consume(header: unknown, method: string, path: string, body: unknown) {
      if (!key || typeof header !== "string" || header.length > 128) return false;
      const match = /^(\d{13})\.([a-f0-9-]{36})\.([a-f0-9]{64})$/.exec(header);
      if (!match) return false;
      const expires = Number(match[1]), nonce = match[2]!, now = Date.now();
      if (now < highWater || expires <= now || expires > now + 15000 || used.has(nonce)) return false;
      const message = JSON.stringify(["inbox-v1", method, path, body, expires, nonce]);
      const expected = createHmac("sha256", key).update(message).digest();
      if (!timingSafeEqual(expected, Buffer.from(match[3]!, "hex"))) return false;
      highWater = now;
      for (const [id, expiry] of used) if (expiry <= now) used.delete(id);
      if (used.size >= 1024) return false;
      used.set(nonce, expires);
      return true;
    },
  };
}
export const desktopInboxAuthority = createInboxAuthority();
