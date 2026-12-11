import { createHmac, randomBytes, randomUUID } from "node:crypto";

// Only Electron main holds this key. Each utility process gets a fresh key over its private port.
const sessions = new WeakMap();
export function startInboxAuthority(proc) {
  if (sessions.has(proc)) return;
  const key = randomBytes(32).toString("base64url");
  proc.postMessage({ type: "openmausbot:twin-inbox-key", key });
  sessions.set(proc, key);
}
export function inboxProof(proc, path, body) {
  const key = sessions.get(proc);
  const generated = path === "/api/ai-twin/inbox-generated" || (path === "/api/ai-twin/routines/question" && body !== undefined);
  const readProfile = body === undefined && (path === "/api/ai-twin" || path === "/api/ai-twin/inbox-exact-lessons" ||
    path === "/api/ai-twin/inbox-generated?release=choices");
  if (!key || !(generated || readProfile))
    throw Error("generated_reply_unavailable");
  const expires = Date.now() + 15000, nonce = randomUUID();
  const message = JSON.stringify(["inbox-v1", body ? "POST" : "GET", path, body ?? null, expires, nonce]);
  const mac = createHmac("sha256", key).update(message).digest("hex");
  return { "x-twin-inbox-proof": [expires, nonce, mac].join(".") };
}
