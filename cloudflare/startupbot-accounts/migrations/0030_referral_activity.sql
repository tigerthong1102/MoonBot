-- Landing counts never grant attribution or commission eligibility.
CREATE TABLE sb_friend_activity (
  code TEXT PRIMARY KEY NOT NULL REFERENCES sb_friend_codes(code),
  visits INTEGER NOT NULL DEFAULT 0,
  notices INTEGER NOT NULL DEFAULT 1 CHECK(notices IN (0,1)),
  language TEXT
);
CREATE TRIGGER sb_friend_forget_activity AFTER UPDATE OF owner ON sb_friend_codes WHEN NEW.owner IS NULL BEGIN
  DELETE FROM sb_friend_activity WHERE code=NEW.code;
END;
ALTER TABLE sb_friend_joins ADD COLUMN masked TEXT;
ALTER TABLE sb_friend_joins ADD COLUMN notice TEXT CHECK(notice IN ('claimed','accepted','unconfirmed','off'));
UPDATE sb_friend_joins SET notice='off';
CREATE INDEX sb_friend_notice ON sb_friend_joins(joined) WHERE notice IS NULL;
