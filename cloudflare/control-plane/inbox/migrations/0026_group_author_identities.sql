ALTER TABLE inbox_posts ADD COLUMN author_username TEXT;
ALTER TABLE inbox_posts ADD COLUMN twin_handle TEXT;

-- Name changes refresh the live member roster but never alter published labels.
CREATE TRIGGER inbox_username_roster_changed AFTER UPDATE OF handle ON inbox_twin_handles
  WHEN NEW.handle!=OLD.handle BEGIN
    UPDATE inbox_rooms SET revision=revision+1 WHERE kind='group' AND id IN(
      SELECT room FROM inbox_members WHERE person=NEW.owner AND state='active'
    );
END;

DROP TRIGGER inbox_file_post;
CREATE TRIGGER inbox_file_post AFTER INSERT ON inbox_files BEGIN
  INSERT INTO inbox_posts(room,author,nonce,kind,body,created,author_username)
    VALUES(NEW.room,NEW.author,NEW.nonce,'text',NEW.name,NEW.created,(
      SELECT h.handle FROM inbox_twin_handles h JOIN inbox_rooms r ON r.id=NEW.room AND r.kind='group' WHERE h.owner=NEW.author
    ));
  UPDATE inbox_files SET post=last_insert_rowid()
    WHERE room=NEW.room AND author=NEW.author AND nonce=NEW.nonce;
END;

DROP TRIGGER inbox_publish_upload;
CREATE TRIGGER inbox_publish_upload AFTER UPDATE OF ready ON inbox_uploads
WHEN OLD.ready=0 AND NEW.ready=1 BEGIN
  INSERT INTO inbox_posts(room,author,nonce,kind,body,created,author_username)
    VALUES(NEW.room,NEW.author,NEW.nonce,'text',NEW.name,NEW.created,(
      SELECT h.handle FROM inbox_twin_handles h JOIN inbox_rooms r ON r.id=NEW.room AND r.kind='group' WHERE h.owner=NEW.author
    ));
  UPDATE inbox_uploads SET post=last_insert_rowid() WHERE id=NEW.id;
END;

-- Only a verified generated receipt and its signed, named group seat can
-- publish a qualified Twin address. Legacy exact and generic bot posts keep
-- their original classification.
DROP TRIGGER inbox_generated_publish;
CREATE TRIGGER inbox_generated_publish AFTER INSERT ON inbox_generated_receipts BEGIN
  INSERT INTO inbox_posts(room,author,nonce,kind,body,created,bot_name,generated_reply,twin_handle)
    SELECT source.room,NEW.owner,NEW.nonce,'text',NEW.answer,
      CAST((julianday('now')-2440587.5)*86400000 AS INTEGER),'AI Twin',1,(
        SELECT h.handle FROM inbox_generated_grants g
        JOIN inbox_group_twins seat ON seat.room=source.room AND seat.owner=g.owner AND seat.named=1
        JOIN inbox_twin_handles h ON h.owner=seat.owner
        WHERE g.id=NEW.grant_id AND g.owner=NEW.owner
          AND json_extract(g.provider,'$.delegatedGroup')=1
          AND json_extract(g.rooms,'$[0]')=seat.room||'.'||seat.stamp
      ) FROM inbox_posts source WHERE source.seq=NEW.source;
  UPDATE inbox_generated_receipts SET answer=NULL WHERE owner=NEW.owner AND source=NEW.source;
END;
