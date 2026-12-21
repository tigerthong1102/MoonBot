ALTER TABLE inbox_rooms ADD COLUMN twin_dm INTEGER NOT NULL DEFAULT 0
  CHECK(twin_dm=0 OR (twin_dm=1 AND kind='direct' AND contact_peer IS NOT NULL AND contact_peer!=owner));
DROP INDEX inbox_contact_pair;
CREATE UNIQUE INDEX inbox_contact_pair ON inbox_rooms(min(owner,contact_peer),max(owner,contact_peer))
  WHERE contact_peer IS NOT NULL AND twin_dm=0;
CREATE UNIQUE INDEX inbox_twin_direct_pair ON inbox_rooms(owner,contact_peer) WHERE twin_dm=1;

CREATE TABLE inbox_twin_direct (
  owner TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  mode TEXT NOT NULL DEFAULT 'paired' CHECK(mode IN ('paired','saved')),
  daily_limit INTEGER NOT NULL DEFAULT 20 CHECK(daily_limit BETWEEN 1 AND 720),
  model TEXT,
  fallback TEXT NOT NULL DEFAULT '',
  answers TEXT NOT NULL DEFAULT '[]',
  used INTEGER NOT NULL DEFAULT 0,
  resets INTEGER NOT NULL DEFAULT 0,
  after_seq INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO inbox_twin_direct(owner)
  SELECT owner FROM inbox_twin_pairings WHERE inbox_session IS NOT NULL AND expires>unixepoch()*1000;
CREATE TRIGGER inbox_twin_direct_paired AFTER UPDATE OF inbox_session ON inbox_twin_pairings
WHEN NEW.inbox_session IS NOT NULL AND NEW.signed=1 BEGIN
  INSERT OR IGNORE INTO inbox_twin_direct(owner) VALUES(NEW.owner);
END;
CREATE TRIGGER inbox_twin_direct_changed AFTER UPDATE OF enabled,mode,model,daily_limit ON inbox_twin_direct BEGIN
  UPDATE inbox_rooms SET revision=revision+1 WHERE contact_peer=NEW.owner AND twin_dm=1;
END;
CREATE TRIGGER inbox_twin_direct_renamed AFTER UPDATE OF handle ON inbox_twin_handles BEGIN
  UPDATE inbox_rooms SET title='@AITwin.'||NEW.handle,revision=revision+1 WHERE contact_peer=NEW.owner AND twin_dm=1;
  UPDATE inbox_rooms SET revision=revision+1 WHERE owner=NEW.owner AND twin_dm=1;
END;

ALTER TABLE inbox_posts ADD COLUMN twin_prompt INTEGER NOT NULL DEFAULT 0;
-- Charge one inbound text once, including concurrent sends from different rooms.
-- The automatic reply is by the other member and cannot trigger another reply.
CREATE TRIGGER inbox_twin_direct_answer AFTER INSERT ON inbox_posts
WHEN NEW.twin_prompt=1 AND NEW.kind='text' AND NEW.bot_name IS NULL AND EXISTS(
  SELECT 1 FROM inbox_rooms WHERE id=NEW.room AND twin_dm=1 AND owner=NEW.author
) BEGIN
  UPDATE inbox_twin_direct SET
    used=iif(resets<=NEW.created,1,used+1),
    resets=iif(resets<=NEW.created,NEW.created+86400000,resets)
    WHERE owner=(SELECT contact_peer FROM inbox_rooms WHERE id=NEW.room) AND enabled=1
      AND (resets<=NEW.created OR used<daily_limit);
  SELECT RAISE(ABORT,'twin_unavailable') WHERE changes()=0;
  INSERT INTO inbox_posts(room,author,nonce,kind,body,created,bot_name,twin_handle)
    SELECT NEW.room,t.owner,'twin-'||NEW.seq,'text',
      coalesce((SELECT json_extract(value,'$.answer') FROM json_each(t.answers)
        WHERE json_extract(value,'$.question')=trim(NEW.body) COLLATE NOCASE LIMIT 1),t.fallback),
      NEW.created,'AI Twin',h.handle
    FROM inbox_twin_direct t JOIN inbox_twin_handles h ON h.owner=t.owner
    JOIN inbox_rooms r ON r.contact_peer=t.owner AND r.id=NEW.room
    WHERE t.mode='saved' AND t.fallback!='';
END;
