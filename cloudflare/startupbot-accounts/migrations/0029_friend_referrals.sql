CREATE INDEX sb_friend_verified_mail ON "user"(
  CASE WHEN lower(substr(email,instr(email,'@')+1)) IN ('gmail.com','googlemail.com')
    THEN replace(lower(substr(email,1,min(instr(email||'+','+'),instr(email,'@'))-1)),'.','')||'@gmail.com'
    ELSE lower(email) END
) WHERE emailVerified=1;

-- A retired public code must never identify a different person.
CREATE TABLE sb_friend_codes (
  code TEXT UNIQUE CHECK(
    (length(code)=10 AND code NOT GLOB '*[^A-Z0-9]*' AND code GLOB '*[A-Z]*' AND code GLOB '*[0-9]*') OR
    (length(code)=24 AND code NOT GLOB '*[^0-9a-f]*')
  ),
  owner TEXT UNIQUE REFERENCES "user"(id) ON DELETE SET NULL
);
CREATE TRIGGER sb_friend_issue AFTER INSERT ON sb_friend_codes WHEN NEW.code IS NULL BEGIN
  UPDATE sb_friend_codes SET code=(
    WITH RECURSIVE draws(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM draws WHERE n<8),
    candidates AS MATERIALIZED (
      SELECT substr('ABCDEFGHJKLMNPQRSTUVWXYZ',1+abs(random()%24),1) ||
        substr('23456789ABCDEFGHJKLMNPQRSTUVWXYZ',1+(random() & 31),1) ||
        substr('23456789ABCDEFGHJKLMNPQRSTUVWXYZ',1+(random() & 31),1) ||
        substr('23456789ABCDEFGHJKLMNPQRSTUVWXYZ',1+(random() & 31),1) ||
        substr('23456789ABCDEFGHJKLMNPQRSTUVWXYZ',1+(random() & 31),1) ||
        substr('23456789ABCDEFGHJKLMNPQRSTUVWXYZ',1+(random() & 31),1) ||
        substr('23456789ABCDEFGHJKLMNPQRSTUVWXYZ',1+(random() & 31),1) ||
        substr('23456789ABCDEFGHJKLMNPQRSTUVWXYZ',1+(random() & 31),1) ||
        substr('23456789ABCDEFGHJKLMNPQRSTUVWXYZ',1+(random() & 31),1) ||
        substr('23456789',1+(random() & 7),1) AS candidate FROM draws
    )
    SELECT candidate FROM candidates
    WHERE NOT EXISTS (SELECT 1 FROM sb_friend_codes WHERE code=candidate)
    LIMIT 1
  ) WHERE rowid=NEW.rowid;
  SELECT RAISE(ABORT,'referral_code_collision') WHERE NOT EXISTS (
    SELECT 1 FROM sb_friend_codes WHERE rowid=NEW.rowid AND code IS NOT NULL
  );
END;
CREATE TRIGGER sb_friend_immutable BEFORE UPDATE OF code,owner ON sb_friend_codes
WHEN OLD.code IS NOT NULL AND (NEW.code IS NOT OLD.code OR (NEW.owner IS NOT NULL AND NEW.owner IS NOT OLD.owner))
BEGIN
  SELECT RAISE(ABORT,'immutable_referral_code');
END;
INSERT INTO sb_friend_codes(owner) SELECT id FROM "user";
CREATE TRIGGER sb_friend_new_account AFTER INSERT ON "user" BEGIN
  INSERT INTO sb_friend_codes(owner) VALUES(NEW.id);
  SELECT RAISE(ABORT,'referral_code_collision') WHERE NOT EXISTS (
    SELECT 1 FROM sb_friend_codes WHERE owner=NEW.id AND code IS NOT NULL
  );
END;

CREATE TABLE sb_friend_mail (
  id INTEGER PRIMARY KEY, code TEXT NOT NULL REFERENCES sb_friend_codes(code),
  recipient TEXT, accepted INTEGER NOT NULL
);
CREATE INDEX sb_friend_mail_match ON sb_friend_mail(code,recipient,accepted);
CREATE INDEX sb_friend_mail_expiry ON sb_friend_mail(accepted) WHERE recipient IS NOT NULL;
CREATE TABLE sb_friend_joins (
  buyer TEXT PRIMARY KEY NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  code TEXT NOT NULL REFERENCES sb_friend_codes(code),
  joined INTEGER NOT NULL, matchedMail INTEGER NOT NULL, network TEXT, review INTEGER NOT NULL
);
CREATE INDEX sb_friend_joined ON sb_friend_joins(code,joined);
CREATE INDEX sb_friend_network ON sb_friend_joins(network,joined);
CREATE INDEX sb_friend_network_expiry ON sb_friend_joins(joined) WHERE network IS NOT NULL;
CREATE TABLE sb_friend_claims (
  mailbox TEXT PRIMARY KEY NOT NULL, buyer TEXT UNIQUE REFERENCES "user"(id) ON DELETE SET NULL,
  expires INTEGER
);
CREATE TRIGGER sb_friend_claim_retired AFTER UPDATE OF buyer ON sb_friend_claims WHEN NEW.buyer IS NULL BEGIN
  UPDATE sb_friend_claims SET expires=unixepoch()*1000 + 15552000000 WHERE mailbox=NEW.mailbox;
END;
CREATE INDEX sb_friend_claim_expiry ON sb_friend_claims(expires);
