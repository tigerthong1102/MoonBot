-- Private history changes follow the account across devices.
CREATE TABLE inbox_hidden_posts (
  person TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  post INTEGER NOT NULL REFERENCES inbox_posts(seq) ON DELETE CASCADE,
  PRIMARY KEY(person,post)
);
CREATE INDEX inbox_hidden_by_post ON inbox_hidden_posts(post);
-- Membership and notification updates should not invalidate paged history.
ALTER TABLE inbox_rooms ADD COLUMN history_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE inbox_members ADD COLUMN private_revision INTEGER NOT NULL DEFAULT 0;
DROP TRIGGER inbox_group_post_removed;
CREATE TRIGGER inbox_group_post_removed AFTER DELETE ON inbox_posts BEGIN
  UPDATE inbox_rooms SET revision=revision+1,history_revision=history_revision+1 WHERE id=OLD.room;
END;
ALTER TABLE inbox_members ADD COLUMN cleared_through INTEGER NOT NULL DEFAULT 0;
ALTER TABLE inbox_members ADD COLUMN silenced INTEGER NOT NULL DEFAULT 0 CHECK(silenced IN (0,1));
ALTER TABLE inbox_rooms ADD COLUMN ttl_days INTEGER NOT NULL DEFAULT 30 CHECK(ttl_days IN (1,7,30));
ALTER TABLE inbox_posts ADD COLUMN expires_at INTEGER;
CREATE INDEX inbox_short_lived ON inbox_posts(expires_at) WHERE expires_at IS NOT NULL;
CREATE TRIGGER inbox_short_retention AFTER INSERT ON inbox_posts
WHEN (SELECT ttl_days FROM inbox_rooms WHERE id=NEW.room)<30 BEGIN
  UPDATE inbox_posts SET expires_at=NEW.created+86400000*(SELECT ttl_days FROM inbox_rooms WHERE id=NEW.room)
    WHERE seq=NEW.seq;
END;

-- A room bot is an ordinary participant, even if its operator is an admin.
ALTER TABLE inbox_posts ADD COLUMN bot_id TEXT;
ALTER TABLE inbox_uploads ADD COLUMN bot_id TEXT;
ALTER TABLE inbox_uploads ADD COLUMN bot_after INTEGER;
ALTER TABLE inbox_bot_rounds ADD COLUMN artifact TEXT CHECK(artifact IN ('file','skill','plugin'));
CREATE TABLE inbox_bot_restrictions (
  room TEXT NOT NULL REFERENCES inbox_rooms(id) ON DELETE CASCADE,
  bot TEXT NOT NULL REFERENCES inbox_bots(id) ON DELETE CASCADE,
  banned INTEGER NOT NULL CHECK(banned IN (0,1)),
  PRIMARY KEY(room,bot)
);
CREATE TRIGGER inbox_bot_no_rejoin BEFORE INSERT ON inbox_room_bots WHEN EXISTS(
  SELECT 1 FROM inbox_bot_restrictions WHERE room=NEW.room AND bot=NEW.bot AND banned=1
) BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER inbox_bot_restricted AFTER INSERT ON inbox_bot_restrictions BEGIN
  DELETE FROM inbox_bot_rounds WHERE room=NEW.room AND NEW.bot IN(first_bot,second_bot);
  DELETE FROM inbox_uploads WHERE room=NEW.room AND bot_id=NEW.bot AND ready=0;
  DELETE FROM inbox_room_bots WHERE room=NEW.room AND bot=NEW.bot AND NEW.banned=1;
  UPDATE inbox_rooms SET revision=revision+1 WHERE id=NEW.room;
END;
CREATE TRIGGER inbox_bot_unrestricted AFTER DELETE ON inbox_bot_restrictions BEGIN
  UPDATE inbox_rooms SET revision=revision+1 WHERE id=OLD.room;
END;
CREATE TRIGGER inbox_bot_pending_removed AFTER DELETE ON inbox_room_bots BEGIN
  DELETE FROM inbox_uploads WHERE room=OLD.room AND bot_id=OLD.bot AND ready=0;
END;

CREATE VIEW inbox_writable_bots AS
  SELECT rb.room,rb.bot,rb.owner,b.name,m.after_seq FROM inbox_room_bots rb
    JOIN inbox_bots b ON b.id=rb.bot AND b.owner=rb.owner
    JOIN inbox_rooms r ON r.id=rb.room AND r.kind='group' AND r.announcements=0
    JOIN inbox_members m ON m.room=rb.room AND m.person=rb.owner AND m.state='active' AND m.muted=0
    WHERE NOT EXISTS(SELECT 1 FROM inbox_bot_restrictions s WHERE s.room=rb.room AND s.bot=rb.bot);

CREATE TRIGGER inbox_check_upload_bot BEFORE UPDATE OF ready ON inbox_uploads
WHEN NEW.ready=1 AND NEW.bot_id IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM inbox_writable_bots WHERE room=NEW.room AND bot=NEW.bot_id AND owner=NEW.author AND after_seq=NEW.bot_after
) BEGIN SELECT RAISE(IGNORE); END;

DROP TRIGGER inbox_publish_upload;
CREATE TRIGGER inbox_publish_upload AFTER UPDATE OF ready ON inbox_uploads
WHEN OLD.ready=0 AND NEW.ready=1 BEGIN
  INSERT INTO inbox_posts(room,author,nonce,kind,body,created,author_username,bot_id,bot_name)
    VALUES(NEW.room,NEW.author,NEW.nonce,'text',NEW.name,NEW.created,(
      SELECT h.handle FROM inbox_twin_handles h JOIN inbox_rooms r ON r.id=NEW.room AND r.kind='group' WHERE h.owner=NEW.author
    ),NEW.bot_id,(SELECT name FROM inbox_bots WHERE id=NEW.bot_id AND owner=NEW.author));
  UPDATE inbox_uploads SET post=last_insert_rowid() WHERE id=NEW.id;
END;
