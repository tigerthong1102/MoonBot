import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { digest, Fault } from "./ledger.mjs";

const name = "__Host-startupbot-mobile";
const flags = "; Path=/; HttpOnly; SameSite=Strict; Secure";
const lifetime = 8 * 3600;

export function seal(secret, scope, value) {
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", secret, iv);
  cipher.setAAD(Buffer.from(scope));
  return Buffer.concat([iv, cipher.update(value, "utf8"), cipher.final(), cipher.getAuthTag()]);
}
export function open(secret, scope, sealed) {
  const data = Buffer.from(sealed);
  const decipher = createDecipheriv("aes-256-gcm", secret, data.subarray(0, 12));
  decipher.setAAD(Buffer.from(scope));
  decipher.setAuthTag(data.subarray(-16));
  return Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]).toString("utf8");
}

export function mobileSessions(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS mobile_sessions(handle TEXT PRIMARY KEY,owner TEXT NOT NULL,sealed BLOB NOT NULL,expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS mobile_session_expiry ON mobile_sessions(expires);
    CREATE TABLE IF NOT EXISTS mobile_native_draft_grants(session TEXT PRIMARY KEY REFERENCES mobile_sessions(handle) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS mobile_native_draft_prompts(session TEXT PRIMARY KEY REFERENCES mobile_sessions(handle) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS mobile_native_draft_optouts(owner TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS mobile_pending_logout(session TEXT PRIMARY KEY REFERENCES mobile_sessions(handle) ON DELETE CASCADE)`);
  // The issuer must return the live bearer again. The in-memory receipt alone
  // cannot recover a handle, change client type, or renew a revoked session.
  const deliveries = new WeakMap();
  function issue(res, owner, bearer, native = false, allowDrafts = false, receipt) {
    const previous = receipt && deliveries.get(receipt);
    const salt = previous?.salt ?? randomBytes(32);
    const secret = receipt ? createHmac("sha256", salt).update(bearer).digest() : salt;
    const handle = secret.toString("base64url");
    const hash = digest(native ? "native:" + handle : handle);
    const now = Date.now();
    const expires = previous?.expires ?? now + lifetime * 1000;
    if (previous) {
      if (previous.hash !== hash || previous.allowDrafts !== allowDrafts ||
          !db.prepare(`SELECT 1 FROM mobile_sessions WHERE handle=? AND owner=? AND expires>?
            AND NOT EXISTS (SELECT 1 FROM mobile_pending_logout WHERE session=?)`).get(hash, owner, now, hash))
        throw new Fault(410, "expired");
    } else {
      const sealed = seal(secret, owner, bearer);
      db.prepare("DELETE FROM mobile_sessions WHERE expires<=?").run(now);
      db.prepare("INSERT INTO mobile_sessions VALUES (?,?,?,?)").run(hash, owner, sealed, expires);
      // Permission to offer a choice is never a direct desktop grant, even after a server mode change.
      if (native && allowDrafts === "confirm") db.prepare("INSERT INTO mobile_native_draft_prompts VALUES (?)").run(hash);
      if (native && allowDrafts === true) db.prepare("INSERT INTO mobile_native_draft_grants VALUES (?)").run(hash);
      if (receipt) deliveries.set(receipt, { salt, hash, expires, allowDrafts });
    }
    if (native) return "sb_mobile_" + handle;
    res.setHeader("Set-Cookie", name + "=" + handle + flags + "; Max-Age=" + Math.floor((expires - now) / 1000));
  }
  function read(req, native = false, allowPendingLogout = false) {
    const handle = native ? /^Bearer sb_mobile_([\w-]{43})$/.exec(req.headers.authorization)?.[1] : req.headers.cookie?.split(/;\s*/).find(value => value.startsWith(name + "="))?.slice(name.length + 1);
    if (!handle || !/^[\w-]{43}$/.test(handle)) throw new Fault(401, "signed_out");
    const hash = digest(native ? "native:" + handle : handle);
    const row = db.prepare("SELECT owner,sealed FROM mobile_sessions WHERE handle=? AND expires>?").get(hash, Date.now());
    if (!row) throw new Fault(401, "signed_out");
    if (!allowPendingLogout && db.prepare("SELECT 1 FROM mobile_pending_logout WHERE session=?").get(hash))
      throw new Fault(401, "signed_out");
    const secret = Buffer.from(handle, "base64url"), owner = row.owner;
    return {
      hash, owner, token: open(secret, owner, row.sealed),
      draftFingerprint: (id, prompt) => createHmac("sha256",secret).update(JSON.stringify(["desktop-draft",owner,id,prompt])).digest("hex"),
      seal: (purpose, value) => seal(secret, JSON.stringify([owner, purpose]), value),
      open: (purpose, value) => open(secret, JSON.stringify([owner, purpose]), value),
    };
  }
  function revoke(res, hash) {
    db.prepare("DELETE FROM mobile_sessions WHERE handle=?").run(hash);
    res.setHeader("Set-Cookie", name + "=" + flags + "; Max-Age=0");
  }
  function beginLogout(hash) {
    return db.prepare("INSERT OR IGNORE INTO mobile_pending_logout(session) VALUES (?)").run(hash).changes;
  }
  return { issue, read, revoke, beginLogout };
}
