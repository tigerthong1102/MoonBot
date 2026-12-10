ALTER TABLE inbox_twin_handles ADD COLUMN automatic INTEGER NOT NULL DEFAULT 0 CHECK(automatic IN (0,1));

-- The short namespace is reserved for generated usernames. A collision in the
-- migration falls through to a larger random namespace, with the unique index
-- still protecting existing usernames. Neither form uses account information.
INSERT OR IGNORE INTO inbox_twin_handles(owner,handle,automatic)
  SELECT u.id,'u-'||lower(hex(randomblob(8))),1 FROM "user" u
  WHERE NOT EXISTS(SELECT 1 FROM inbox_twin_handles h WHERE h.owner=u.id);
INSERT INTO inbox_twin_handles(owner,handle,automatic)
  SELECT u.id,'u-'||lower(hex(randomblob(14))),1 FROM "user" u
  WHERE NOT EXISTS(SELECT 1 FROM inbox_twin_handles h WHERE h.owner=u.id);

-- This is part of the same write as user creation. Retry random collisions
-- without committing a user to whom no username was assigned.
CREATE TRIGGER inbox_twin_username_on_account AFTER INSERT ON "user" BEGIN
  INSERT INTO inbox_twin_handles(owner,handle,automatic)
    SELECT NEW.id,(
      WITH RECURSIVE candidates(handle) AS (
        SELECT 'u-'||lower(hex(randomblob(8)))
        UNION ALL
        SELECT 'u-'||lower(hex(randomblob(14))) FROM candidates
          WHERE EXISTS(SELECT 1 FROM inbox_twin_handles h WHERE h.handle=candidates.handle)
      )
      SELECT handle FROM candidates
      WHERE NOT EXISTS(SELECT 1 FROM inbox_twin_handles h WHERE h.handle=candidates.handle)
      LIMIT 1
    ),1;
END;

CREATE TRIGGER inbox_twin_username_named_insert AFTER INSERT ON inbox_group_twins
  WHEN NEW.named=1 BEGIN
    UPDATE inbox_twin_handles SET automatic=0 WHERE owner=NEW.owner;
END;
CREATE TRIGGER inbox_twin_username_named_update AFTER UPDATE OF named ON inbox_group_twins
  WHEN OLD.named=0 AND NEW.named=1 BEGIN
    UPDATE inbox_twin_handles SET automatic=0 WHERE owner=NEW.owner;
END;
