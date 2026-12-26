-- Match verified pre-existing mailboxes without scanning the user table on signup.
CREATE INDEX sb_friend_verified_mail ON "user"(
  CASE WHEN lower(substr(email,instr(email,'@')+1)) IN ('gmail.com','googlemail.com')
    THEN replace(lower(substr(email,1,min(instr(email||'+','+'),instr(email,'@'))-1)),'.','')||'@gmail.com'
    ELSE lower(email) END
) WHERE emailVerified=1;

-- A retired public code must never identify a different person.
CREATE TABLE sb_friend_codes (
  code TEXT PRIMARY KEY NOT NULL CHECK(length(code)=24 AND code NOT GLOB '*[^0-9a-f]*'),
  owner TEXT UNIQUE REFERENCES "user"(id) ON DELETE SET NULL
);
INSERT INTO sb_friend_codes(code,owner) SELECT lower(hex(randomblob(12))),id FROM "user";
CREATE TRIGGER sb_friend_new_account AFTER INSERT ON "user" BEGIN
  INSERT INTO sb_friend_codes(code,owner) VALUES(lower(hex(randomblob(12))),NEW.id);
  SELECT RAISE(ABORT,'referral_code_collision') WHERE NOT EXISTS (
    SELECT 1 FROM sb_friend_codes WHERE owner=NEW.id
  );
END;

-- A provider acceptance is distinct from a verified join. No raw recipient or IP here.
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
-- Keep active claims unique. Deletion removes the account ID and starts a bounded cooling period.
CREATE TABLE sb_friend_claims (
  mailbox TEXT PRIMARY KEY NOT NULL, buyer TEXT UNIQUE REFERENCES "user"(id) ON DELETE SET NULL,
  expires INTEGER
);
CREATE TRIGGER sb_friend_claim_retired AFTER UPDATE OF buyer ON sb_friend_claims WHEN NEW.buyer IS NULL BEGIN
  UPDATE sb_friend_claims SET expires=unixepoch()*1000 + 15552000000 WHERE mailbox=NEW.mailbox;
END;
CREATE INDEX sb_friend_claim_expiry ON sb_friend_claims(expires);
