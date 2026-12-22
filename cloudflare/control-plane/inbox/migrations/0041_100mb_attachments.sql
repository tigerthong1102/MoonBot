-- Preserve pending and published uploads, including bot identity and scan receipts.
DROP TRIGGER inbox_bot_restricted;
DROP TRIGGER inbox_bot_pending_removed;
DROP TRIGGER inbox_check_upload_bot;
DROP TRIGGER inbox_publish_upload;
DROP TRIGGER inbox_flood_guard;
ALTER TABLE inbox_uploads RENAME TO inbox_uploads_50mb;
CREATE TABLE inbox_uploads (
  id TEXT PRIMARY KEY,
  room TEXT NOT NULL REFERENCES inbox_rooms(id) ON DELETE CASCADE,
  author TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  nonce TEXT NOT NULL,
  name TEXT NOT NULL,
  digest TEXT NOT NULL,
  size INTEGER NOT NULL CHECK(size BETWEEN 1 AND 100000000),
  created INTEGER NOT NULL,
  ready INTEGER NOT NULL DEFAULT 0,
  post INTEGER UNIQUE REFERENCES inbox_posts(seq) ON DELETE CASCADE,
  bot_id TEXT,
  bot_after INTEGER,
  scanned_at INTEGER NOT NULL DEFAULT 0,
  quarantined INTEGER NOT NULL DEFAULT 0 CHECK (quarantined IN (0,1)),
  UNIQUE(room,author,nonce)
);
INSERT INTO inbox_uploads (id, room, author, nonce, name, digest, size, created, ready, post, bot_id, bot_after, scanned_at, quarantined)
  SELECT id, room, author, nonce, name, digest, size, created, ready, post, bot_id, bot_after, scanned_at, quarantined FROM inbox_uploads_50mb;
ALTER TABLE inbox_upload_parts RENAME TO inbox_upload_parts_50mb;
CREATE TABLE inbox_upload_parts (
  upload TEXT NOT NULL REFERENCES inbox_uploads(id) ON DELETE CASCADE,
  part INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY(upload,part)
) WITHOUT ROWID;
INSERT INTO inbox_upload_parts (upload, part, data)
  SELECT upload, part, data FROM inbox_upload_parts_50mb;
DROP TABLE inbox_upload_parts_50mb;
DROP TABLE inbox_uploads_50mb;
CREATE INDEX inbox_upload_recent ON inbox_uploads(author,created);
CREATE INDEX inbox_upload_pending ON inbox_uploads(created) WHERE ready=0;
CREATE TRIGGER inbox_bot_restricted AFTER INSERT ON inbox_bot_restrictions BEGIN
  DELETE FROM inbox_bot_rounds WHERE room=NEW.room AND NEW.bot IN(first_bot,second_bot);
  DELETE FROM inbox_uploads WHERE room=NEW.room AND bot_id=NEW.bot AND ready=0;
  DELETE FROM inbox_room_bots WHERE room=NEW.room AND bot=NEW.bot AND NEW.banned=1;
  UPDATE inbox_rooms SET revision=revision+1 WHERE id=NEW.room;
END;
CREATE TRIGGER inbox_bot_pending_removed AFTER DELETE ON inbox_room_bots BEGIN
  DELETE FROM inbox_uploads WHERE room=OLD.room AND bot_id=OLD.bot AND ready=0;
END;
CREATE TRIGGER inbox_check_upload_bot BEFORE UPDATE OF ready ON inbox_uploads
WHEN NEW.ready=1 AND NEW.bot_id IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM inbox_writable_bots WHERE room=NEW.room AND bot=NEW.bot_id AND owner=NEW.author AND after_seq=NEW.bot_after
) BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER inbox_publish_upload AFTER UPDATE OF ready ON inbox_uploads
WHEN OLD.ready=0 AND NEW.ready=1 BEGIN
  INSERT INTO inbox_posts(room,author,nonce,kind,body,created,author_username,bot_id,bot_name)
    VALUES(NEW.room,NEW.author,NEW.nonce,'text',NEW.name,NEW.created,(
      SELECT h.handle FROM inbox_twin_handles h JOIN inbox_rooms r ON r.id=NEW.room AND r.kind='group' WHERE h.owner=NEW.author
    ),NEW.bot_id,(SELECT name FROM inbox_bots WHERE id=NEW.bot_id AND owner=NEW.author));
  UPDATE inbox_uploads SET post=last_insert_rowid() WHERE id=NEW.id;
END;
CREATE TRIGGER inbox_flood_guard BEFORE INSERT ON inbox_posts
WHEN NEW.kind IN ('text','skill','task')
  AND NOT EXISTS (SELECT 1 FROM inbox_posts WHERE room=NEW.room AND author=NEW.author AND nonce=NEW.nonce)
  AND NOT EXISTS (SELECT 1 FROM inbox_uploads WHERE room=NEW.room AND author=NEW.author AND nonce=NEW.nonce
    AND ready=1 AND post IS NULL AND name=NEW.body)
BEGIN
  SELECT RAISE(ABORT,'inbox_flood_limit') WHERE
    EXISTS (SELECT 1 FROM inbox_posts WHERE author=NEW.author AND room=NEW.room
      AND created>=NEW.created-30000 AND kind=NEW.kind AND lower(trim(body))=lower(trim(NEW.body))
      LIMIT 1 OFFSET 4)
    OR ((length(trim(NEW.body))>=32 OR instr(NEW.body,'://') OR instr(lower(NEW.body),'www.')
          OR lower(NEW.body) GLOB '*[a-z0-9].[a-z][a-z]*') AND
      (SELECT count(DISTINCT room) FROM inbox_posts WHERE author=NEW.author
        AND created>=NEW.created-600000 AND room!=NEW.room AND kind=NEW.kind
        AND lower(trim(body))=lower(trim(NEW.body)))>=3);
END;
