ALTER TABLE inbox_rooms ADD COLUMN public_key TEXT;
-- Changing a public conversation back to private must not reveal an email to past link holders.
ALTER TABLE inbox_rooms ADD COLUMN handles_only INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX inbox_public_groups ON inbox_rooms(public_key) WHERE public_key IS NOT NULL;
ALTER TABLE inbox_members ADD COLUMN twin_removed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE inbox_members ADD COLUMN join_as TEXT NOT NULL DEFAULT 'person' CHECK(join_as IN ('person','twin','both'));

-- Accepting the explicit invitation binds a fresh seat. It grants no model or history access.
CREATE TRIGGER inbox_accept_named_twin AFTER UPDATE OF state ON inbox_members
WHEN OLD.state='pending' AND NEW.state='active' AND NEW.join_as IN ('twin','both') BEGIN
  UPDATE inbox_rooms SET handles_only=1 WHERE id=NEW.room;
  INSERT INTO inbox_group_twins(room,owner,stamp,named)
    VALUES(NEW.room,NEW.person,lower(hex(randomblob(16))),1);
END;
CREATE TRIGGER inbox_end_twin_membership AFTER DELETE ON inbox_group_twins BEGIN
  DELETE FROM inbox_members WHERE room=OLD.room AND person=OLD.owner AND join_as='twin';
  UPDATE inbox_members SET twin_removed=1,join_as='person' WHERE room=OLD.room AND person=OLD.owner;
END;
DROP TRIGGER inbox_group_twin_member_changed;
CREATE TRIGGER inbox_group_twin_member_changed AFTER UPDATE OF state,muted,admin ON inbox_members
  WHEN NEW.state!='active' OR (NEW.muted!=0 AND NEW.join_as!='twin') OR
    (OLD.admin=1 AND NEW.admin=0 AND EXISTS(SELECT 1 FROM inbox_rooms WHERE id=NEW.room AND owner!=NEW.person)) BEGIN
  DELETE FROM inbox_group_twins WHERE room=NEW.room AND owner=NEW.person;
END;
