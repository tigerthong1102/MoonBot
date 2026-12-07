import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

/** The caller must provide durable SQLite storage and protect this database and its backups. */
export function createZaloOaRotationLedger(db: DatabaseSync) {
  if (db.isTransaction) throw new Error("transaction-active");
  db.exec(`CREATE TABLE IF NOT EXISTS zalo_oa_rotation_key (id INTEGER PRIMARY KEY CHECK(id=1), secret BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS zalo_oa_code_exchange (fingerprint TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS zalo_oa_rotation_attempt (scope TEXT NOT NULL, fingerprint TEXT NOT NULL UNIQUE,
      nonce TEXT PRIMARY KEY, status TEXT NOT NULL CHECK(status IN ('unknown','committed')));
    CREATE TABLE IF NOT EXISTS zalo_oa_rotation_recovery (fingerprint TEXT PRIMARY KEY, scope TEXT);
    CREATE TABLE IF NOT EXISTS zalo_oa_rotation_replacement (fingerprint TEXT PRIMARY KEY, nonce TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS zalo_oa_rotation_retired (fingerprint TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS zalo_oa_rotation_quarantine (scope TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS zalo_oa_reauthorization (scope TEXT PRIMARY KEY, fingerprint TEXT NOT NULL UNIQUE,
      expected TEXT, nonce TEXT NOT NULL UNIQUE, allow_empty INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS zalo_oa_rotation_recovery_intent (scope TEXT PRIMARY KEY, original_nonce TEXT NOT NULL,
      fingerprint TEXT NOT NULL UNIQUE, nonce TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS zalo_oa_reauth_readback (scope TEXT NOT NULL, fingerprint TEXT NOT NULL, PRIMARY KEY(scope,fingerprint));
    CREATE UNIQUE INDEX IF NOT EXISTS zalo_oa_rotation_pending ON zalo_oa_rotation_attempt(scope) WHERE status='unknown';`);
  let key: Uint8Array;
  db.exec("BEGIN IMMEDIATE");
  try {
    const columns = db.prepare("PRAGMA table_info(zalo_oa_rotation_recovery)").all() as { name: string }[];
    if (!columns.some(column => column.name === "scope")) db.exec("ALTER TABLE zalo_oa_rotation_recovery ADD COLUMN scope TEXT");
    const receiptColumns = db.prepare("PRAGMA table_info(zalo_oa_reauthorization)").all() as { name: string }[];
    if (!receiptColumns.some(column => column.name === "allow_empty")) db.exec("ALTER TABLE zalo_oa_reauthorization ADD COLUMN allow_empty INTEGER NOT NULL DEFAULT 0");
    db.exec(`INSERT OR IGNORE INTO zalo_oa_rotation_quarantine SELECT scope FROM zalo_oa_rotation_recovery
      WHERE scope IS NOT NULL GROUP BY scope HAVING COUNT(*) > 1;
      INSERT OR IGNORE INTO zalo_oa_rotation_quarantine SELECT r.scope FROM zalo_oa_rotation_recovery r
      JOIN zalo_oa_rotation_attempt a ON a.scope=r.scope AND a.status='unknown' WHERE r.scope IS NOT NULL;
      INSERT OR IGNORE INTO zalo_oa_reauth_readback SELECT scope, fingerprint FROM zalo_oa_rotation_recovery
      WHERE scope IN (SELECT scope FROM zalo_oa_rotation_quarantine);
      INSERT OR IGNORE INTO zalo_oa_rotation_retired SELECT fingerprint FROM zalo_oa_rotation_recovery
      WHERE scope IN (SELECT scope FROM zalo_oa_rotation_quarantine);
      DELETE FROM zalo_oa_rotation_recovery WHERE scope IN (SELECT scope FROM zalo_oa_rotation_quarantine);`);
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS zalo_oa_rotation_current_scope ON zalo_oa_rotation_recovery(scope) WHERE scope IS NOT NULL");
    let row = db.prepare("SELECT secret FROM zalo_oa_rotation_key WHERE id=1").get() as { secret: Uint8Array } | undefined;
    if (!row) {
      if (db.prepare("SELECT 1 FROM zalo_oa_code_exchange LIMIT 1").get() ||
          db.prepare("SELECT 1 FROM zalo_oa_rotation_attempt LIMIT 1").get() ||
          db.prepare("SELECT 1 FROM zalo_oa_rotation_recovery LIMIT 1").get() ||
          db.prepare("SELECT 1 FROM zalo_oa_rotation_replacement LIMIT 1").get() ||
          db.prepare("SELECT 1 FROM zalo_oa_rotation_retired LIMIT 1").get() ||
          db.prepare("SELECT 1 FROM zalo_oa_rotation_quarantine LIMIT 1").get() ||
          db.prepare("SELECT 1 FROM zalo_oa_reauthorization LIMIT 1").get() ||
          db.prepare("SELECT 1 FROM zalo_oa_rotation_recovery_intent LIMIT 1").get() ||
          db.prepare("SELECT 1 FROM zalo_oa_reauth_readback LIMIT 1").get()) throw new Error("missing-key");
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
  function makeReadbackRoom(scope: string, fingerprint: string) {
    const count = db.prepare("SELECT COUNT(*) AS count FROM zalo_oa_reauth_readback WHERE scope=?").get(scope) as { count: number | bigint };
    if (Number(count.count) >= 32) db.prepare("DELETE FROM zalo_oa_reauth_readback WHERE scope=? AND fingerprint<>?").run(scope, fingerprint);
  }
  function transaction<T>(operation: () => T): T {
    if (db.isTransaction) throw new Error("transaction-active");
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function startReauthorization(scope: string, expected: string | undefined, fingerprint: string, allowEmpty = false, quarantinedReadback?: string) {
    return transaction(() => {
      const current = db.prepare("SELECT fingerprint FROM zalo_oa_rotation_recovery WHERE scope=?").get(scope) as { fingerprint: string } | undefined;
      if (quarantinedReadback && (!db.prepare("SELECT 1 FROM zalo_oa_rotation_quarantine WHERE scope=?").get(scope) ||
        !db.prepare("SELECT 1 FROM zalo_oa_reauth_readback WHERE scope=? AND fingerprint=?").get(scope, quarantinedReadback))) return;
      if (current?.fingerprint !== expected || db.prepare("SELECT 1 FROM zalo_oa_rotation_attempt WHERE scope=? AND status='unknown'").get(scope) ||
          db.prepare("SELECT 1 FROM zalo_oa_rotation_attempt WHERE fingerprint=?").get(fingerprint) ||
          db.prepare("SELECT 1 FROM zalo_oa_rotation_recovery WHERE fingerprint=?").get(fingerprint) ||
          db.prepare("SELECT 1 FROM zalo_oa_rotation_replacement WHERE fingerprint=?").get(fingerprint) ||
          db.prepare("SELECT 1 FROM zalo_oa_rotation_retired WHERE fingerprint=?").get(fingerprint) ||
          db.prepare("SELECT 1 FROM zalo_oa_rotation_recovery_intent WHERE scope=? OR fingerprint=?").get(scope, fingerprint) ||
          db.prepare("SELECT 1 FROM zalo_oa_reauthorization WHERE scope=? OR fingerprint=?").get(scope, fingerprint)) return;
      const nonce = randomUUID();
      db.prepare("INSERT INTO zalo_oa_reauthorization (scope,fingerprint,expected,nonce,allow_empty) VALUES (?,?,?,?,?)")
        .run(scope, fingerprint, expected ?? null, nonce, allowEmpty ? 1 : 0);
      return nonce;
    });
  }
  return {
    reserveCode(appId: string, code: string) {
      if (!/^[0-9]{1,32}$/.test(appId) || !/^[^\p{Cc}\p{Cf}\p{Cs}\s]{1,4096}$/u.test(code)) throw new Error("invalid-input");
      const fingerprint = digest("authorization-code", appId, code);
      return transaction(() => Number(db.prepare("INSERT OR IGNORE INTO zalo_oa_code_exchange VALUES (?)").run(fingerprint).changes) === 1);
    },
    reserve(appId: string, accountId: string, refreshToken: string) {
      if (db.isTransaction) throw new Error("transaction-active");
      if (!valid(appId, accountId, refreshToken)) throw new Error("invalid-input");
      const scope = digest("scope", appId, accountId);
      const fingerprint = digest("refresh", refreshToken);
      const nonce = randomUUID();
      return transaction(() => {
        if (db.prepare("SELECT 1 FROM zalo_oa_rotation_quarantine WHERE scope=?").get(scope)) return;
        if (db.prepare("SELECT 1 FROM zalo_oa_reauthorization WHERE scope=? OR fingerprint=?").get(scope, fingerprint)) return;
        if (db.prepare("SELECT 1 FROM zalo_oa_rotation_recovery_intent WHERE scope=? OR fingerprint=?").get(scope, fingerprint)) return;
        if (db.prepare("SELECT 1 FROM zalo_oa_rotation_replacement WHERE fingerprint=?").get(fingerprint) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_retired WHERE fingerprint=?").get(fingerprint)) return;
        const recovery = db.prepare("SELECT scope FROM zalo_oa_rotation_recovery WHERE fingerprint=?").get(fingerprint) as { scope: string } | undefined;
        if (recovery && recovery.scope !== scope) return;
        const current = db.prepare("SELECT fingerprint FROM zalo_oa_rotation_recovery WHERE scope=?").get(scope) as { fingerprint: string } | undefined;
        if (current && current.fingerprint !== fingerprint) return;
        const inserted = Number(db.prepare("INSERT OR IGNORE INTO zalo_oa_rotation_attempt VALUES (?,?,?,'unknown')")
          .run(scope, fingerprint, nonce).changes) === 1;
        if (inserted && recovery) db.prepare("DELETE FROM zalo_oa_rotation_recovery WHERE fingerprint=?").run(fingerprint);
        return inserted ? nonce : undefined;
      });
    },
    claimReplacement(nonce: string, replacement: string) {
      if (!/^[^\p{Cc}\p{Cf}\p{Cs}\s]{1,4096}$/u.test(replacement)) throw new Error("invalid-input");
      const fingerprint = digest("refresh", replacement);
      return transaction(() => {
        const attempt = db.prepare("SELECT scope FROM zalo_oa_rotation_attempt WHERE nonce=? AND status='unknown'").get(nonce) as { scope: string } | undefined;
        if (!attempt || db.prepare("SELECT 1 FROM zalo_oa_rotation_quarantine WHERE scope=?").get(attempt.scope) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_recovery_intent WHERE scope=?").get(attempt.scope) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_attempt WHERE fingerprint=?").get(fingerprint) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_recovery WHERE fingerprint=?").get(fingerprint) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_retired WHERE fingerprint=?").get(fingerprint) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_recovery_intent WHERE fingerprint=?").get(fingerprint) ||
            db.prepare("SELECT 1 FROM zalo_oa_reauthorization WHERE fingerprint=?").get(fingerprint)) return false;
        return Number(db.prepare("INSERT OR IGNORE INTO zalo_oa_rotation_replacement VALUES (?,?)").run(fingerprint, nonce).changes) === 1;
      });
    },
    /** Call only after the replacement credentials have been durably saved. */
    committed(nonce: string, storedRefreshToken: string) {
      if (!/^[^\p{Cc}\p{Cf}\p{Cs}\s]{1,4096}$/u.test(storedRefreshToken)) throw new Error("invalid-input");
      const fingerprint = digest("refresh", storedRefreshToken);
      return transaction(() => {
        const replacement = db.prepare(`SELECT r.fingerprint, a.scope FROM zalo_oa_rotation_replacement r
          JOIN zalo_oa_rotation_attempt a ON a.nonce=r.nonce WHERE a.nonce=? AND a.status='unknown'`).get(nonce) as { fingerprint: string; scope: string } | undefined;
        if (!replacement || replacement.fingerprint !== fingerprint ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_recovery_intent WHERE scope=?").get(replacement.scope)) return false;
        if (db.prepare("SELECT 1 FROM zalo_oa_rotation_quarantine WHERE scope=?").get(replacement.scope)) return false;
        db.prepare("INSERT INTO zalo_oa_rotation_recovery VALUES (?,?)").run(replacement.fingerprint, replacement.scope);
        const changed = Number(db.prepare("UPDATE zalo_oa_rotation_attempt SET status='committed' WHERE nonce=? AND status='unknown'")
          .run(nonce).changes) === 1;
        if (changed) db.prepare("DELETE FROM zalo_oa_rotation_replacement WHERE nonce=?").run(nonce);
        return changed;
      });
    },
    pending(appId: string, accountId: string) {
      if (!/^[0-9]{1,32}$/.test(appId) || !/^[0-9]{1,32}$/.test(accountId)) throw new Error("invalid-input");
      const row = db.prepare("SELECT nonce FROM zalo_oa_rotation_attempt WHERE scope=? AND status='unknown'")
        .get(digest("scope", appId, accountId)) as { nonce: string } | undefined;
      return row?.nonce;
    },
    rotationReadbackMatches(appId: string, accountId: string, nonce: string, storedToken: string) {
      if (!valid(appId, accountId, storedToken) || !/^[a-f0-9-]{36}$/.test(nonce)) throw new Error("invalid-input");
      const scope = digest("scope", appId, accountId), fingerprint = digest("refresh", storedToken);
      return !!db.prepare(`SELECT 1 FROM zalo_oa_rotation_attempt a LEFT JOIN zalo_oa_rotation_replacement r ON r.nonce=a.nonce
        WHERE a.scope=? AND a.nonce=? AND a.status='unknown' AND (a.fingerprint=? OR r.fingerprint=? OR EXISTS
          (SELECT 1 FROM zalo_oa_reauth_readback b WHERE b.scope=a.scope AND b.fingerprint=?))`).get(scope, nonce, fingerprint, fingerprint, fingerprint);
    },
    quarantined(appId: string, accountId: string) {
      if (!/^[0-9]{1,32}$/.test(appId) || !/^[0-9]{1,32}$/.test(accountId)) throw new Error("invalid-input");
      return !!db.prepare("SELECT 1 FROM zalo_oa_rotation_quarantine WHERE scope=?").get(digest("scope", appId, accountId));
    },
    /** Call after provider identity verification and before writing replacement credentials. */
    beginReauthorization(appId: string, accountId: string, expectedCurrent: string | undefined, replacementRefreshToken: string) {
      if (!valid(appId, accountId, replacementRefreshToken) ||
          (expectedCurrent !== undefined && !valid(appId, accountId, expectedCurrent))) throw new Error("invalid-input");
      const scope = digest("scope", appId, accountId), fingerprint = digest("refresh", replacementRefreshToken);
      const expected = expectedCurrent === undefined ? undefined : digest("refresh", expectedCurrent);
      return startReauthorization(scope, expected, fingerprint);
    },
    beginQuarantinedReauthorization(appId: string, accountId: string, storedToken: string, replacementRefreshToken: string) {
      if (!valid(appId, accountId, storedToken) || !valid(appId, accountId, replacementRefreshToken)) throw new Error("invalid-input");
      return startReauthorization(digest("scope", appId, accountId), undefined, digest("refresh", replacementRefreshToken), false, digest("refresh", storedToken));
    },
    currentGeneration(appId: string, accountId: string) {
      if (!/^[0-9]{1,32}$/.test(appId) || !/^[0-9]{1,32}$/.test(accountId)) throw new Error("invalid-input");
      const row = db.prepare("SELECT fingerprint FROM zalo_oa_rotation_recovery WHERE scope=?")
        .get(digest("scope", appId, accountId)) as { fingerprint: string } | undefined;
      return row?.fingerprint;
    },
    /** Call only after the credential store is independently verified empty, earlier writers are fenced, and new authorization is verified. */
    beginReauthorizationAfterLoss(appId: string, accountId: string, expectedGeneration: string, replacementRefreshToken: string) {
      if (!valid(appId, accountId, replacementRefreshToken) || !/^[a-f0-9]{64}$/.test(expectedGeneration)) throw new Error("invalid-input");
      return startReauthorization(digest("scope", appId, accountId), expectedGeneration, digest("refresh", replacementRefreshToken), true);
    },
    pendingReauthorization(appId: string, accountId: string) {
      if (!/^[0-9]{1,32}$/.test(appId) || !/^[0-9]{1,32}$/.test(accountId)) throw new Error("invalid-input");
      const row = db.prepare("SELECT nonce FROM zalo_oa_reauthorization WHERE scope=?").get(digest("scope", appId, accountId)) as { nonce: string } | undefined;
      return row?.nonce;
    },
    /** Call only after verifying the legacy credential belongs to this account and fencing earlier writers. */
    attachVerifiedLegacyReadback(appId: string, accountId: string, expectedNonce: string, storedToken: string) {
      if (!valid(appId, accountId, storedToken) || !/^[a-f0-9-]{36}$/.test(expectedNonce)) throw new Error("invalid-input");
      const scope = digest("scope", appId, accountId), fingerprint = digest("refresh", storedToken);
      return transaction(() => {
        if ((!db.prepare("SELECT 1 FROM zalo_oa_reauthorization WHERE scope=? AND nonce=?").get(scope, expectedNonce) &&
             !db.prepare("SELECT 1 FROM zalo_oa_rotation_recovery_intent WHERE scope=? AND nonce=?").get(scope, expectedNonce)) ||
            !db.prepare("SELECT 1 FROM zalo_oa_rotation_recovery WHERE fingerprint=? AND scope IS NULL").get(fingerprint)) return false;
        makeReadbackRoom(scope, fingerprint);
        db.prepare("INSERT OR IGNORE INTO zalo_oa_rotation_retired VALUES (?)").run(fingerprint);
        db.prepare("INSERT OR IGNORE INTO zalo_oa_reauth_readback VALUES (?,?)").run(scope, fingerprint);
        db.prepare("DELETE FROM zalo_oa_rotation_recovery WHERE fingerprint=? AND scope IS NULL").run(fingerprint);
        return true;
      });
    },
    /** Call only after independently verifying the untracked credential and fencing earlier writers. */
    attachVerifiedUntrackedReadback(appId: string, accountId: string, expectedNonce: string, storedToken: string) {
      if (!valid(appId, accountId, storedToken) || !/^[a-f0-9-]{36}$/.test(expectedNonce)) throw new Error("invalid-input");
      const scope = digest("scope", appId, accountId), fingerprint = digest("refresh", storedToken);
      return transaction(() => {
        if ((!db.prepare("SELECT 1 FROM zalo_oa_reauthorization WHERE scope=? AND nonce=? AND expected IS NULL").get(scope, expectedNonce) &&
             !db.prepare("SELECT 1 FROM zalo_oa_rotation_recovery_intent WHERE scope=? AND nonce=?").get(scope, expectedNonce)) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_attempt WHERE fingerprint=?").get(fingerprint) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_recovery WHERE fingerprint=?").get(fingerprint) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_replacement WHERE fingerprint=?").get(fingerprint) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_retired WHERE fingerprint=?").get(fingerprint) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_recovery_intent WHERE fingerprint=?").get(fingerprint) ||
            db.prepare("SELECT 1 FROM zalo_oa_reauthorization WHERE fingerprint=?").get(fingerprint)) return false;
        makeReadbackRoom(scope, fingerprint);
        db.prepare("INSERT INTO zalo_oa_rotation_retired VALUES (?)").run(fingerprint);
        db.prepare("INSERT INTO zalo_oa_reauth_readback VALUES (?,?)").run(scope, fingerprint);
        return true;
      });
    },
    /** Call only after confirming the credential store is empty and fencing earlier writers. */
    noteVerifiedLoss(appId: string, accountId: string, expectedNonce: string, expectedGeneration: string) {
      if (!/^[0-9]{1,32}$/.test(appId) || !/^[0-9]{1,32}$/.test(accountId) ||
          !/^[a-f0-9-]{36}$/.test(expectedNonce) || !/^[a-f0-9]{64}$/.test(expectedGeneration)) throw new Error("invalid-input");
      const scope = digest("scope", appId, accountId);
      return transaction(() => {
        const current = db.prepare("SELECT fingerprint FROM zalo_oa_rotation_recovery WHERE scope=?").get(scope) as { fingerprint: string } | undefined;
        if (current?.fingerprint !== expectedGeneration ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_attempt WHERE scope=? AND status='unknown'").get(scope)) return false;
        return Number(db.prepare("UPDATE zalo_oa_reauthorization SET allow_empty=1 WHERE scope=? AND nonce=? AND expected=?")
          .run(scope, expectedNonce, expectedGeneration).changes) === 1;
      });
    },
    /** Call after fencing earlier writers and independently verifying a fresh authorization and store readback. */
    supersedeReauthorization(appId: string, accountId: string, expectedNonce: string, storedToken: string | undefined, replacementRefreshToken: string) {
      if (!valid(appId, accountId, replacementRefreshToken) || !/^[a-f0-9-]{36}$/.test(expectedNonce) ||
          (storedToken !== undefined && !valid(appId, accountId, storedToken))) throw new Error("invalid-input");
      const scope = digest("scope", appId, accountId), fingerprint = digest("refresh", replacementRefreshToken);
      const stored = storedToken === undefined ? null : digest("refresh", storedToken);
      return transaction(() => {
        const receipt = db.prepare("SELECT fingerprint, expected, allow_empty FROM zalo_oa_reauthorization WHERE scope=? AND nonce=?")
          .get(scope, expectedNonce) as { fingerprint: string; expected: string | null; allow_empty: number | bigint } | undefined;
        if (!receipt || (stored !== receipt.expected && stored !== receipt.fingerprint && !(stored === null && Number(receipt.allow_empty) === 1) &&
            (!stored || !db.prepare("SELECT 1 FROM zalo_oa_reauth_readback WHERE scope=? AND fingerprint=?").get(scope, stored))) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_attempt WHERE scope=? AND status='unknown'").get(scope) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_attempt WHERE fingerprint=?").get(fingerprint) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_recovery WHERE fingerprint=?").get(fingerprint) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_replacement WHERE fingerprint=?").get(fingerprint) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_retired WHERE fingerprint=?").get(fingerprint) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_recovery_intent WHERE scope=? OR fingerprint=?").get(scope, fingerprint) ||
            db.prepare("SELECT 1 FROM zalo_oa_reauthorization WHERE fingerprint=?").get(fingerprint)) return;
        const count = db.prepare("SELECT COUNT(*) AS count FROM zalo_oa_reauth_readback WHERE scope=?").get(scope) as { count: number | bigint };
        if (Number(count.count) >= 32) {
          if (stored === null) db.prepare("DELETE FROM zalo_oa_reauth_readback WHERE scope=?").run(scope);
          else db.prepare("DELETE FROM zalo_oa_reauth_readback WHERE scope=? AND fingerprint<>?").run(scope, stored);
        }
        const nonce = randomUUID();
        db.prepare("INSERT OR IGNORE INTO zalo_oa_rotation_retired VALUES (?)").run(receipt.fingerprint);
        db.prepare("INSERT OR IGNORE INTO zalo_oa_reauth_readback VALUES (?,?)").run(scope, receipt.fingerprint);
        db.prepare("UPDATE zalo_oa_reauthorization SET fingerprint=?, nonce=? WHERE scope=? AND nonce=?")
          .run(fingerprint, nonce, scope, expectedNonce);
        return nonce;
      });
    },
    /** Call only after independently reading back the durably stored replacement. */
    completeReauthorization(appId: string, accountId: string, nonce: string, replacementRefreshToken: string) {
      if (!valid(appId, accountId, replacementRefreshToken) || !/^[a-f0-9-]{36}$/.test(nonce)) throw new Error("invalid-input");
      const scope = digest("scope", appId, accountId), fingerprint = digest("refresh", replacementRefreshToken);
      return transaction(() => {
        const receipt = db.prepare("SELECT expected FROM zalo_oa_reauthorization WHERE scope=? AND nonce=? AND fingerprint=?")
          .get(scope, nonce, fingerprint) as { expected: string | null } | undefined;
        const current = db.prepare("SELECT fingerprint FROM zalo_oa_rotation_recovery WHERE scope=?").get(scope) as { fingerprint: string } | undefined;
        if (!receipt || (current?.fingerprint ?? null) !== receipt.expected ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_attempt WHERE scope=? AND status='unknown'").get(scope)) return false;
        if (current) {
          db.prepare("INSERT OR IGNORE INTO zalo_oa_rotation_retired VALUES (?)").run(current.fingerprint);
          db.prepare("DELETE FROM zalo_oa_rotation_recovery WHERE scope=?").run(scope);
        }
        db.prepare("INSERT INTO zalo_oa_rotation_recovery VALUES (?,?)").run(fingerprint, scope);
        db.prepare("DELETE FROM zalo_oa_reauthorization WHERE scope=? AND nonce=?").run(scope, nonce);
        db.prepare("DELETE FROM zalo_oa_reauth_readback WHERE scope=?").run(scope);
        db.prepare("DELETE FROM zalo_oa_rotation_quarantine WHERE scope=?").run(scope);
        return true;
      });
    },
    /** Call only after verifying new authorization and fencing all earlier credential writers. */
    beginRotationRecovery(appId: string, accountId: string, expectedNonce: string, replacementRefreshToken: string) {
      if (!valid(appId, accountId, replacementRefreshToken) || !/^[a-f0-9-]{36}$/.test(expectedNonce)) throw new Error("invalid-input");
      const scope = digest("scope", appId, accountId);
      const fingerprint = digest("refresh", replacementRefreshToken);
      return transaction(() => {
        if (!db.prepare("SELECT 1 FROM zalo_oa_rotation_attempt WHERE scope=? AND nonce=? AND status='unknown'").get(scope, expectedNonce) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_attempt WHERE fingerprint=?").get(fingerprint) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_recovery WHERE fingerprint=?").get(fingerprint) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_replacement WHERE fingerprint=?").get(fingerprint) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_retired WHERE fingerprint=?").get(fingerprint) ||
            db.prepare("SELECT 1 FROM zalo_oa_reauthorization WHERE scope=? OR fingerprint=?").get(scope, fingerprint) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_recovery_intent WHERE scope=? OR fingerprint=?").get(scope, fingerprint)) return;
        const nonce = randomUUID();
        db.prepare("INSERT INTO zalo_oa_rotation_recovery_intent VALUES (?,?,?,?)").run(scope, expectedNonce, fingerprint, nonce);
        return nonce;
      });
    },
    pendingRotationRecovery(appId: string, accountId: string) {
      if (!/^[0-9]{1,32}$/.test(appId) || !/^[0-9]{1,32}$/.test(accountId)) throw new Error("invalid-input");
      const row = db.prepare("SELECT nonce FROM zalo_oa_rotation_recovery_intent WHERE scope=?")
        .get(digest("scope", appId, accountId)) as { nonce: string } | undefined;
      return row?.nonce;
    },
    /** Call after fencing earlier writers, confirming store readback, and verifying fresh authorization. */
    supersedeRotationRecovery(appId: string, accountId: string, expectedNonce: string,
      readback: { status: "empty" } | { status: "present"; token: string }, replacementRefreshToken: string) {
      if (!valid(appId, accountId, replacementRefreshToken) || !/^[a-f0-9-]{36}$/.test(expectedNonce) || !readback ||
          !["empty", "present"].includes(readback.status) ||
          (readback.status === "present" && !valid(appId, accountId, readback.token))) throw new Error("invalid-input");
      const scope = digest("scope", appId, accountId), fingerprint = digest("refresh", replacementRefreshToken);
      const stored = readback.status === "present" ? digest("refresh", readback.token) : null;
      return transaction(() => {
        const intent = db.prepare(`SELECT i.fingerprint, i.original_nonce, a.fingerprint AS original
          FROM zalo_oa_rotation_recovery_intent i JOIN zalo_oa_rotation_attempt a ON a.nonce=i.original_nonce
          WHERE i.scope=? AND i.nonce=? AND a.status='unknown'`).get(scope, expectedNonce) as
          { fingerprint: string; original_nonce: string; original: string } | undefined;
        if (!intent) return;
        const prior = db.prepare("SELECT fingerprint FROM zalo_oa_rotation_replacement WHERE nonce=?").get(intent.original_nonce) as { fingerprint: string } | undefined;
        if (stored && stored !== intent.original && stored !== intent.fingerprint && stored !== prior?.fingerprint &&
            !db.prepare("SELECT 1 FROM zalo_oa_reauth_readback WHERE scope=? AND fingerprint=?").get(scope, stored)) return;
        if (db.prepare("SELECT 1 FROM zalo_oa_rotation_attempt WHERE fingerprint=?").get(fingerprint) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_recovery WHERE fingerprint=?").get(fingerprint) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_replacement WHERE fingerprint=?").get(fingerprint) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_retired WHERE fingerprint=?").get(fingerprint) ||
            db.prepare("SELECT 1 FROM zalo_oa_reauthorization WHERE fingerprint=?").get(fingerprint) ||
            db.prepare("SELECT 1 FROM zalo_oa_rotation_recovery_intent WHERE fingerprint=?").get(fingerprint)) return;
        makeReadbackRoom(scope, stored ?? intent.fingerprint);
        db.prepare("INSERT OR IGNORE INTO zalo_oa_rotation_retired VALUES (?)").run(intent.fingerprint);
        db.prepare("INSERT OR IGNORE INTO zalo_oa_reauth_readback VALUES (?,?)").run(scope, intent.fingerprint);
        const nonce = randomUUID();
        db.prepare("UPDATE zalo_oa_rotation_recovery_intent SET fingerprint=?, nonce=? WHERE scope=? AND nonce=?")
          .run(fingerprint, nonce, scope, expectedNonce);
        return nonce;
      });
    },
    /** Call only after independently reading the durably saved replacement. */
    completeRotationRecovery(appId: string, accountId: string, nonce: string, replacementRefreshToken: string) {
      if (!valid(appId, accountId, replacementRefreshToken) || !/^[a-f0-9-]{36}$/.test(nonce)) throw new Error("invalid-input");
      const scope = digest("scope", appId, accountId), fingerprint = digest("refresh", replacementRefreshToken);
      return transaction(() => {
        const intent = db.prepare("SELECT original_nonce FROM zalo_oa_rotation_recovery_intent WHERE scope=? AND nonce=? AND fingerprint=?")
          .get(scope, nonce, fingerprint) as { original_nonce: string } | undefined;
        if (!intent || !db.prepare("SELECT 1 FROM zalo_oa_rotation_attempt WHERE scope=? AND nonce=? AND status='unknown'").get(scope, intent.original_nonce)) return false;
        db.prepare("INSERT INTO zalo_oa_rotation_recovery VALUES (?,?)").run(fingerprint, scope);
        db.prepare("UPDATE zalo_oa_rotation_attempt SET status='committed' WHERE scope=? AND nonce=? AND status='unknown'").run(scope, intent.original_nonce);
        db.prepare("INSERT OR IGNORE INTO zalo_oa_rotation_retired SELECT fingerprint FROM zalo_oa_rotation_replacement WHERE nonce=?").run(intent.original_nonce);
        db.prepare("DELETE FROM zalo_oa_rotation_replacement WHERE nonce=?").run(intent.original_nonce);
        db.prepare("DELETE FROM zalo_oa_rotation_quarantine WHERE scope=?").run(scope);
        db.prepare("DELETE FROM zalo_oa_reauth_readback WHERE scope=?").run(scope);
        db.prepare("DELETE FROM zalo_oa_rotation_recovery_intent WHERE scope=? AND nonce=?").run(scope, nonce);
        return true;
      });
    },
  };
}
