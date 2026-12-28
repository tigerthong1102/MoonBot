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
  return proof(key, body ? "POST" : "GET", path, body);
}

// Called only for the app's own local main frame. Bind the owner's form
// submission to its exact JSON. Leave other operations to their own review.
export function twinSettingsProof(proc, path, method, upload) {
  const key = sessions.get(proc);
  if (!key) return {};
  if (method === "GET" && (path === "/api/ai-twin" || path === "/api/ai-twin/learning"))
    return proof(key, method, path, null);
  if (!(path === "/api/ai-twin" && (method === "PATCH" || method === "POST")) &&
      !(method === "POST" && (path === "/api/ai-twin/lessons" || path === "/api/ai-twin/lookup"))) return {};
  if (upload?.length !== 1 || !Buffer.isBuffer(upload[0].bytes) || upload[0].bytes.length > 24576) return {};
  try {
    const body = JSON.parse(upload[0].bytes.toString("utf8"));
    if (!body || typeof body !== "object" || Array.isArray(body) || body.useProvider || body.key || body.example || body.allowProvider) return {};
    return proof(key, method, path, body);
  } catch { return {}; }
}

function proof(key, method, path, body) {
  const expires = Date.now() + 15000, nonce = randomUUID();
  const message = JSON.stringify(["inbox-v1", method, path, body ?? null, expires, nonce]);
  const mac = createHmac("sha256", key).update(message).digest("hex");
  return { "x-twin-inbox-proof": [expires, nonce, mac].join(".") };
}
