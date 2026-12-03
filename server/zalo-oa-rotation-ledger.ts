import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

/** The caller must provide durable SQLite storage and protect this database and its backups. */
export function createZaloOaRotationLedger(db: DatabaseSync) {
  if (db.isTransaction) throw new Error("transaction-active");
  db.exec(`CREATE TABLE IF NOT EXISTS zalo_oa_rotation_key (id INTEGER PRIMARY KEY CHECK(id=1), secret BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS zalo_oa_rotation_attempt (scope TEXT NOT NULL, fingerprint TEXT NOT NULL UNIQUE,
      nonce TEXT PRIMARY KEY, status TEXT NOT NULL CHECK(status IN ('unknown','committed')));
    CREATE TABLE IF NOT EXISTS zalo_oa_rotation_recovery (fingerprint TEXT PRIMARY KEY);
    CREATE UNIQUE INDEX IF NOT EXISTS zalo_oa_rotation_pending ON zalo_oa_rotation_attempt(scope) WHERE status='unknown';`);
  let key: Uint8Array;
  db.exec("BEGIN IMMEDIATE");
  try {
    let row = db.prepare("SELECT secret FROM zalo_oa_rotation_key WHERE id=1").get() as { secret: Uint8Array } | undefined;
    if (!row) {
      if (db.prepare("SELECT 1 FROM zalo_oa_rotation_attempt LIMIT 1").get() ||
          db.prepare("SELECT 1 FROM zalo_oa_rotation_recovery LIMIT 1").get()) throw new Error("missing-key");
      db.prepare("INSERT INTO zalo_oa_rotation_key VALUES (1, ?)").run(randomBytes(32));
      row = db.prepare("SELECT secret FROM zalo_oa_rotation_key WHERE id=1").get() as { secret: Uint8Array };
    }
    if (!(row.secret instanceof Uint8Array) || row.secret.byteLength !== 32) throw new Error("invalid-key");
    key = row.secret;
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  const digest = (...parts: string[]) => createHmac("sha256", key).update(JSON.stringify(parts)).digest("hex");
  function valid(appId: string, accountId: string, token: string) {
    return /^[0-9]{1,32}$/.test(appId) && /^[0-9]{1,32}$/.test(accountId) &&
      /^[^\p{Cc}\p{Cf}\p{Cs}\s]{1,4096}$/u.test(token);
  }
  return {
    reserve(appId: string, accountId: string, refreshToken: string) {
      if (db.isTransaction) throw new Error("transaction-active");
      if (!valid(appId, accountId, refreshToken)) throw new Error("invalid-input");
      const scope = digest("scope", appId, accountId);
      const fingerprint = digest("refresh", refreshToken);
      const nonce = randomUUID();
      const inserted = Number(db.prepare("INSERT OR IGNORE INTO zalo_oa_rotation_attempt VALUES (?,?,?,'unknown')")
        .run(scope, fingerprint, nonce).changes) === 1;
      return inserted ? nonce : undefined;
    },
    /** Call only after the replacement credentials have been durably saved. */
    committed(nonce: string) {
      if (db.isTransaction) throw new Error("transaction-active");
      return Number(db.prepare("UPDATE zalo_oa_rotation_attempt SET status='committed' WHERE nonce=? AND status='unknown'")
        .run(nonce).changes) === 1;
    },
    pending(appId: string, accountId: string) {
      if (!/^[0-9]{1,32}$/.test(appId) || !/^[0-9]{1,32}$/.test(accountId)) throw new Error("invalid-input");
      const row = db.prepare("SELECT nonce FROM zalo_oa_rotation_attempt WHERE scope=? AND status='unknown'")
        .get(digest("scope", appId, accountId)) as { nonce: string } | undefined;
      return row?.nonce;
    },
    /** Call only after new authorization was verified and its replacement credentials durably saved. */
    recoverAfterReauthorization(appId: string, accountId: string, expectedNonce: string, replacementRefreshToken: string) {
      if (db.isTransaction) throw new Error("transaction-active");
      if (!valid(appId, accountId, replacementRefreshToken) || !/^[a-f0-9-]{36}$/.test(expectedNonce)) throw new Error("invalid-input");
      const scope = digest("scope", appId, accountId);
      const fingerprint = digest("refresh", replacementRefreshToken);
      db.exec("BEGIN IMMEDIATE");
      try {
        if (!db.prepare("SELECT 1 FROM zalo_oa_rotation_attempt WHERE scope=? AND nonce=? AND status='unknown'").get(scope, expectedNonce) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_attempt WHERE fingerprint=?").get(fingerprint)) {
          db.exec("ROLLBACK");
          return false;
        }
        if (Number(db.prepare("INSERT OR IGNORE INTO zalo_oa_rotation_recovery VALUES (?)").run(fingerprint).changes) !== 1) {
          db.exec("ROLLBACK");
          return false;
        }
        db.prepare("UPDATE zalo_oa_rotation_attempt SET status='committed' WHERE scope=? AND nonce=? AND status='unknown'").run(scope, expectedNonce);
        db.exec("COMMIT");
        return true;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
