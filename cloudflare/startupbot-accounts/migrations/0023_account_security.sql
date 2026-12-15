CREATE TABLE sb_security (
  userId TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  password TEXT NOT NULL,
  revision TEXT NOT NULL,
  totp TEXT,
  lastCounter INTEGER NOT NULL DEFAULT -1,
  backups TEXT,
  pendingTotp TEXT,
  pendingBackups TEXT,
  pendingSession TEXT,
  pendingExpiry INTEGER
);

CREATE TABLE sb_challenge (
  subject TEXT PRIMARY KEY,
  challengeId TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL,
  email TEXT NOT NULL,
  revision TEXT,
  digest TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires INTEGER NOT NULL
);
CREATE INDEX sb_challenge_expiry ON sb_challenge(expires);

CREATE TABLE sb_auth_limit (
  bucket TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX sb_auth_limit_expiry ON sb_auth_limit(expires);

CREATE TABLE sb_trusted_device (
  id TEXT PRIMARY KEY,
  userId TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  digest TEXT NOT NULL UNIQUE,
  userAgent TEXT NOT NULL,
  expiresAt INTEGER NOT NULL
);
CREATE INDEX sb_trusted_owner ON sb_trusted_device(userId);
CREATE INDEX sb_trusted_expiry ON sb_trusted_device(expiresAt);

CREATE TABLE sb_password_failure (
  userId TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL
);
CREATE INDEX sb_failure_expiry ON sb_password_failure(expires);
CREATE INDEX sb_failure_owner ON sb_password_failure(userId, expires);

CREATE TABLE sb_require_mfa (
  userId TEXT PRIMARY KEY REFERENCES sb_security(userId) ON DELETE CASCADE
);
CREATE TRIGGER sb_mfa_enrolled BEFORE INSERT ON sb_require_mfa
WHEN NOT EXISTS (SELECT 1 FROM sb_security WHERE userId=NEW.userId AND totp IS NOT NULL) BEGIN
  SELECT RAISE(ABORT, 'totp_enrollment_required');
END;
CREATE TRIGGER sb_mfa_immutable BEFORE UPDATE ON sb_require_mfa BEGIN
  SELECT RAISE(ABORT, 'mfa_assignment_immutable');
END;
CREATE TRIGGER sb_mfa_protected BEFORE UPDATE OF totp ON sb_security
WHEN NEW.totp IS NULL AND EXISTS (SELECT 1 FROM sb_require_mfa WHERE userId=NEW.userId) BEGIN
  SELECT RAISE(ABORT, 'mfa_required');
END;
CREATE TRIGGER sb_mfa_reauthenticate AFTER INSERT ON sb_require_mfa BEGIN
  UPDATE sb_security SET revision=hex(randomblob(32)) WHERE userId=NEW.userId;
  DELETE FROM session WHERE userId=NEW.userId;
  DELETE FROM sb_trusted_device WHERE userId=NEW.userId;
  DELETE FROM mobile_schedule_sessions WHERE owner=NEW.userId;
END;

-- A failed compare-and-swap must abort the entire D1 batch, including any code consumption.
CREATE TABLE sb_auth_guard (
  affected INTEGER NOT NULL CONSTRAINT sb_expected_single_write CHECK (affected = 1)
);
