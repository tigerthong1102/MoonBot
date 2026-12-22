-- Historical messages retain their original visibility. Upgrades are one way.
ALTER TABLE inbox_rooms ADD COLUMN encrypted INTEGER NOT NULL DEFAULT 0 CHECK(encrypted IN (0,1));
ALTER TABLE inbox_posts ADD COLUMN sealed TEXT;

CREATE TABLE inbox_device_keys (
  session TEXT PRIMARY KEY REFERENCES session(id) ON DELETE CASCADE,
  owner TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  kid TEXT NOT NULL, encryption TEXT NOT NULL, signing TEXT NOT NULL
);
CREATE INDEX inbox_device_owner ON inbox_device_keys(owner,kid);

CREATE TABLE inbox_sealed_parts (
  room TEXT NOT NULL REFERENCES inbox_rooms(id) ON DELETE CASCADE,
  author TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  nonce TEXT NOT NULL, part INTEGER NOT NULL, packet BLOB, object_id TEXT, digest TEXT NOT NULL, created INTEGER NOT NULL,
  post INTEGER REFERENCES inbox_posts(seq) ON DELETE CASCADE,
  CHECK((packet IS NULL)!=(object_id IS NULL)),
  PRIMARY KEY(room,author,nonce,part)
);
CREATE INDEX inbox_sealed_quota ON inbox_sealed_parts(author,created);
CREATE INDEX inbox_sealed_post ON inbox_sealed_parts(post,created);

-- Reserve before the external write. If the Worker exits between R2 and D1,
-- the scheduled sweep can still find the orphan. Object names are never reused.
CREATE TABLE inbox_sealed_cleanup (id TEXT PRIMARY KEY, due INTEGER NOT NULL);
CREATE INDEX inbox_sealed_due ON inbox_sealed_cleanup(due);
CREATE TRIGGER inbox_object_link AFTER INSERT ON inbox_sealed_parts WHEN NEW.object_id IS NOT NULL
BEGIN DELETE FROM inbox_sealed_cleanup WHERE id=NEW.object_id; END;
CREATE TRIGGER inbox_object_retire AFTER DELETE ON inbox_sealed_parts WHEN OLD.object_id IS NOT NULL
BEGIN INSERT OR IGNORE INTO inbox_sealed_cleanup VALUES(OLD.object_id,0); END;

CREATE TRIGGER inbox_secure_lock BEFORE UPDATE OF encrypted ON inbox_rooms
WHEN OLD.encrypted=1 AND NEW.encrypted=0
BEGIN SELECT RAISE(ABORT,'encrypted_room'); END;

CREATE TRIGGER inbox_sealed_only BEFORE INSERT ON inbox_posts
WHEN (SELECT encrypted FROM inbox_rooms WHERE id=NEW.room) IS NOT (NEW.sealed IS NOT NULL)
 OR (NEW.sealed IS NOT NULL AND (NEW.body IS NOT NEW.nonce OR NEW.kind!='text'
    OR NEW.bot_name IS NOT NULL OR NEW.bot_id IS NOT NULL))
BEGIN SELECT RAISE(ABORT,'encrypted_room'); END;

CREATE TRIGGER inbox_link_sealed_parts AFTER INSERT ON inbox_posts WHEN NEW.sealed IS NOT NULL
BEGIN
  UPDATE inbox_sealed_parts SET post=NEW.seq
  WHERE room=NEW.room AND author=NEW.author AND nonce=NEW.nonce AND post IS NULL;
END;

CREATE TRIGGER inbox_secure_no_bot BEFORE INSERT ON inbox_room_bots
WHEN EXISTS (SELECT 1 FROM inbox_rooms WHERE id=NEW.room AND encrypted=1)
BEGIN SELECT RAISE(ABORT,'encrypted_room'); END;
CREATE TRIGGER inbox_secure_no_twin BEFORE INSERT ON inbox_group_twins
WHEN EXISTS (SELECT 1 FROM inbox_rooms WHERE id=NEW.room AND encrypted=1)
BEGIN SELECT RAISE(ABORT,'encrypted_room'); END;

-- Invalidate the lightweight room version on key changes. A normal
-- unchanged poll does not fetch or verify the message page again.
CREATE TRIGGER inbox_keys_join AFTER INSERT ON inbox_device_keys
BEGIN
  UPDATE inbox_rooms SET revision=revision+1 WHERE encrypted=1 AND id IN
    (SELECT room FROM inbox_members WHERE person=NEW.owner AND state='active');
END;
CREATE TRIGGER inbox_keys_change AFTER UPDATE OF kid ON inbox_device_keys WHEN NEW.kid!=OLD.kid
BEGIN
  UPDATE inbox_rooms SET revision=revision+1 WHERE encrypted=1 AND id IN
    (SELECT room FROM inbox_members WHERE person=NEW.owner AND state='active');
END;
CREATE TRIGGER inbox_keys_leave AFTER DELETE ON inbox_device_keys
BEGIN
  UPDATE inbox_rooms SET revision=revision+1 WHERE encrypted=1 AND id IN
    (SELECT room FROM inbox_members WHERE person=OLD.owner AND state='active');
END;
