-- A receipt is valid only for the immutable parts of this upload.
-- Zero means unchecked, -1 means policy only, positive values are AV timestamps in ms.
ALTER TABLE inbox_uploads ADD COLUMN scanned_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE inbox_files ADD COLUMN scanned_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE inbox_uploads ADD COLUMN quarantined INTEGER NOT NULL DEFAULT 0 CHECK (quarantined IN (0,1));
ALTER TABLE inbox_files ADD COLUMN quarantined INTEGER NOT NULL DEFAULT 0 CHECK (quarantined IN (0,1));

CREATE INDEX IF NOT EXISTS inbox_sender_window ON inbox_posts(author,created);

-- Use the same sender window for a member and their bots. Replaying an
-- accepted nonce must reach the normal idempotency check, even at the limit.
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
