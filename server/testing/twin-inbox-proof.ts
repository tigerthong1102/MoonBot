import { createHmac, randomUUID } from "node:crypto";
export function fixtureProof(key: string, method: string, path: string, body: unknown, expires = Date.now() + 15000) {
  const nonce = randomUUID();
  const mac = createHmac("sha256", key).update(JSON.stringify(["inbox-v1", method, path, body, expires, nonce])).digest("hex");
  return [expires, nonce, mac].join(".");
}
