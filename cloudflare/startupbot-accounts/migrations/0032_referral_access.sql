ALTER TABLE sb_friend_joins ADD COLUMN country TEXT CHECK(country GLOB '[A-Z][A-Z]');
CREATE INDEX sb_friend_countries ON sb_friend_joins(country,code);

CREATE TABLE sb_referral_staff (
  principal TEXT NOT NULL REFERENCES sb_require_mfa(userId) ON DELETE CASCADE,
  member TEXT NOT NULL REFERENCES sb_require_mfa(userId) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('admin','mod')),
  permissions TEXT NOT NULL CHECK(json_valid(permissions) AND json_type(permissions)='array'),
  granted INTEGER NOT NULL,
  grantId TEXT NOT NULL UNIQUE,
  CHECK (member <> principal),
  PRIMARY KEY (principal, member)
);

CREATE TABLE sb_referral_keys (
  principal TEXT PRIMARY KEY NOT NULL REFERENCES sb_require_mfa(userId) ON DELETE CASCADE,
  keyId TEXT NOT NULL UNIQUE,
  issuedByGrant TEXT REFERENCES sb_referral_staff(grantId) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL UNIQUE,
  created INTEGER NOT NULL,
  expires INTEGER CHECK(expires IS NULL OR expires > created)
);

CREATE TRIGGER sb_referral_identity_change AFTER UPDATE OF email,emailVerified ON "user"
WHEN NEW.email IS NOT OLD.email OR NEW.emailVerified=0 BEGIN
  DELETE FROM sb_referral_keys WHERE principal=NEW.id;
  DELETE FROM sb_referral_staff WHERE member=NEW.id OR principal=NEW.id;
END;

CREATE TABLE sb_referral_sessions (
  sessionId TEXT PRIMARY KEY REFERENCES session(id) ON DELETE CASCADE,
  principal TEXT NOT NULL REFERENCES sb_require_mfa(userId) ON DELETE CASCADE,
  member TEXT NOT NULL REFERENCES sb_require_mfa(userId) ON DELETE CASCADE,
  delegated TEXT REFERENCES sb_referral_staff(grantId) ON DELETE CASCADE,
  revision TEXT NOT NULL,
  proof TEXT NOT NULL UNIQUE,
  issued INTEGER NOT NULL,
  active INTEGER NOT NULL
);
