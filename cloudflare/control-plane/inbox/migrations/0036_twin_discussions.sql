CREATE TABLE inbox_twin_ready (
  room TEXT NOT NULL REFERENCES inbox_rooms(id) ON DELETE CASCADE,
  grant_id TEXT NOT NULL REFERENCES inbox_generated_grants(id) ON DELETE CASCADE,
  participants TEXT NOT NULL, expires INTEGER NOT NULL,
  PRIMARY KEY(room,grant_id)
);
CREATE TABLE inbox_twin_discussions (
  room TEXT PRIMARY KEY REFERENCES inbox_rooms(id) ON DELETE CASCADE,
  first_id TEXT NOT NULL REFERENCES inbox_generated_grants(id) ON DELETE CASCADE,
  second_id TEXT NOT NULL REFERENCES inbox_generated_grants(id) ON DELETE CASCADE,
  third_id TEXT NOT NULL REFERENCES inbox_generated_grants(id) ON DELETE CASCADE,
  topic INTEGER NOT NULL REFERENCES inbox_posts(seq) ON DELETE CASCADE,
  source INTEGER NOT NULL REFERENCES inbox_posts(seq) ON DELETE CASCADE,
  -- Only verified posts in this round can be considered for consented history.
  replies TEXT NOT NULL DEFAULT '[]',
  turn_limit INTEGER NOT NULL, step INTEGER NOT NULL DEFAULT 0 CHECK(step BETWEEN 0 AND 6), expires INTEGER NOT NULL
);
-- Only a signed receipt for the current input can nominate the next speaker.
CREATE TRIGGER inbox_discussion_advance AFTER INSERT ON inbox_posts
WHEN NEW.generated_reply=1 AND NEW.twin_handle IS NOT NULL BEGIN
  UPDATE inbox_twin_discussions SET step=step+1,source=NEW.seq,
    replies=json_insert(replies,'$[#]',NEW.seq)
    WHERE room=NEW.room AND step<turn_limit AND expires>NEW.created AND EXISTS(
      SELECT 1 FROM inbox_generated_receipts receipt WHERE receipt.nonce=NEW.nonce
        AND receipt.owner=NEW.author AND receipt.source=inbox_twin_discussions.source
        AND receipt.grant_id=CASE step%3 WHEN 0 THEN first_id WHEN 1 THEN second_id ELSE third_id END);
  UPDATE inbox_posts SET generated_notice=(
    SELECT CASE step%3 WHEN 0 THEN first_id WHEN 1 THEN second_id ELSE third_id END
    FROM inbox_twin_discussions WHERE room=NEW.room AND source=NEW.seq AND step<turn_limit)
    WHERE seq=NEW.seq AND changes()=1;
  DELETE FROM inbox_twin_discussions WHERE room=NEW.room AND step=turn_limit;
END;
CREATE TRIGGER inbox_discussion_closed AFTER DELETE ON inbox_twin_discussions BEGIN
  UPDATE inbox_posts SET generated_notice=NULL WHERE seq=OLD.source;
  UPDATE inbox_rooms SET revision=revision+1 WHERE id=OLD.room;
END;
CREATE TRIGGER inbox_discussion_member_left AFTER DELETE ON inbox_members BEGIN
  DELETE FROM inbox_twin_discussions WHERE room=OLD.room;
  DELETE FROM inbox_twin_ready WHERE room=OLD.room;
END;
CREATE TRIGGER inbox_discussion_member_joined AFTER UPDATE OF state ON inbox_members
WHEN NEW.state='active' AND OLD.state!='active' BEGIN
  DELETE FROM inbox_twin_discussions WHERE room=NEW.room;
  DELETE FROM inbox_twin_ready WHERE room=NEW.room;
END;
CREATE TRIGGER inbox_discussion_member_added AFTER INSERT ON inbox_members
WHEN NEW.state='active' BEGIN
  DELETE FROM inbox_twin_discussions WHERE room=NEW.room;
  DELETE FROM inbox_twin_ready WHERE room=NEW.room;
END;
CREATE TRIGGER inbox_discussion_blocked AFTER INSERT ON inbox_blocks BEGIN
  DELETE FROM inbox_twin_discussions WHERE room IN (
    SELECT a.room FROM inbox_members a JOIN inbox_members b USING(room)
    WHERE a.person=NEW.person AND b.person=NEW.sender);
END;

ALTER TABLE inbox_posts ADD COLUMN conversation_steps INTEGER NOT NULL DEFAULT 0;
-- Only a fresh human post by one of the consenting owners can open a topic.
-- All three approvals name the same signed grants. No replays, bots or uploads.
CREATE TRIGGER inbox_discussion_open AFTER INSERT ON inbox_posts
WHEN NEW.conversation_steps IN (3,6) AND NEW.kind='text' AND NEW.bot_name IS NULL
  AND NEW.generated_notice IS NULL AND EXISTS(
    SELECT 1 FROM inbox_twin_ready WHERE room=NEW.room AND expires>NEW.created)
BEGIN
  DELETE FROM inbox_twin_discussions WHERE room=NEW.room AND expires<=NEW.created;
  INSERT INTO inbox_twin_discussions(room,first_id,second_id,third_id,topic,source,expires,turn_limit)
    SELECT NEW.room,min(peer.id),max(peer.id),mine.id,NEW.seq,NEW.seq,
      min(own.expires,min(other.expires)),NEW.conversation_steps
    FROM inbox_twin_ready own JOIN inbox_generated_grants mine ON mine.id=own.grant_id
    JOIN inbox_twin_ready other ON other.room=own.room AND other.participants=own.participants
    JOIN inbox_generated_grants peer ON peer.id=other.grant_id AND peer.owner!=mine.owner
    WHERE own.room=NEW.room AND mine.owner=NEW.author AND own.expires>NEW.created AND other.expires>NEW.created
      AND NOT EXISTS(SELECT 1 FROM inbox_twin_discussions WHERE room=NEW.room)
      AND NOT EXISTS(SELECT 1 FROM inbox_blocks b WHERE b.person IN (mine.owner,peer.owner)
        AND b.sender IN (mine.owner,peer.owner))
      AND NOT EXISTS(SELECT 1 FROM inbox_rooms WHERE id=NEW.room AND announcements=1)
    GROUP BY mine.id HAVING count(*)=2;
  UPDATE inbox_posts SET generated_notice=(
    SELECT first_id FROM inbox_twin_discussions WHERE room=NEW.room AND source=NEW.seq)
    WHERE seq=NEW.seq AND changes()=1;
END;

CREATE TRIGGER inbox_ready_stop AFTER DELETE ON inbox_twin_ready BEGIN
  DELETE FROM inbox_twin_discussions WHERE room=OLD.room;
  UPDATE inbox_rooms SET revision=revision+1 WHERE id=OLD.room;
END;
CREATE TRIGGER inbox_ready_changed AFTER INSERT ON inbox_twin_ready BEGIN
  UPDATE inbox_rooms SET revision=revision+1 WHERE id=NEW.room;
END;
