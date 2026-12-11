CREATE TABLE inbox_mandate_history (
  grant_id TEXT NOT NULL REFERENCES inbox_generated_grants(id) ON DELETE CASCADE,
  room TEXT NOT NULL, person TEXT NOT NULL,
  PRIMARY KEY(grant_id,person),
  FOREIGN KEY(room,person) REFERENCES inbox_members(room,person) ON DELETE CASCADE
);
CREATE TRIGGER inbox_mandate_history_member AFTER UPDATE OF state,muted ON inbox_members
  WHEN NEW.state!='active' OR NEW.muted!=0 BEGIN
  DELETE FROM inbox_mandate_history WHERE room=NEW.room AND person=NEW.person;
END;
CREATE TRIGGER inbox_mandate_history_block AFTER INSERT ON inbox_blocks BEGIN
  DELETE FROM inbox_mandate_history WHERE (person=NEW.person AND grant_id IN
    (SELECT id FROM inbox_generated_grants WHERE owner=NEW.sender)) OR (person=NEW.sender AND grant_id IN
    (SELECT id FROM inbox_generated_grants WHERE owner=NEW.person));
END;

-- A Worker rolled back to the v6 protocol must never activate or publish a v7 mandate.
ALTER TABLE inbox_generated_grants ADD COLUMN mandate_approved INTEGER NOT NULL DEFAULT 0;
CREATE TRIGGER inbox_mandate_approval_version BEFORE UPDATE OF after_seq ON inbox_generated_grants
  WHEN NEW.after_seq IS NOT NULL AND json_type(NEW.provider,'$.mandate')='object' AND NEW.mandate_approved!=1 BEGIN
  SELECT RAISE(IGNORE);
END;
ALTER TABLE inbox_generated_receipts ADD COLUMN mandate_approved INTEGER NOT NULL DEFAULT 0;
CREATE TRIGGER inbox_mandate_receipt_version BEFORE INSERT ON inbox_generated_receipts
  WHEN NEW.mandate_approved!=1 AND EXISTS(SELECT 1 FROM inbox_generated_grants g WHERE g.id=NEW.grant_id
    AND json_type(g.provider,'$.mandate')='object') BEGIN
  SELECT RAISE(IGNORE);
END;
