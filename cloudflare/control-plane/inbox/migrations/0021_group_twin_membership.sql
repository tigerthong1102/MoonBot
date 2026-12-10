CREATE TABLE inbox_group_twins (
  room TEXT PRIMARY KEY, owner TEXT NOT NULL, stamp TEXT NOT NULL,
  FOREIGN KEY(room,owner) REFERENCES inbox_members(room,person) ON DELETE CASCADE
);
CREATE TRIGGER inbox_group_twin_joined AFTER INSERT ON inbox_group_twins BEGIN
  UPDATE inbox_rooms SET revision=revision+1 WHERE id=NEW.room;
END;
CREATE TRIGGER inbox_group_twin_removed AFTER DELETE ON inbox_group_twins BEGIN
  DELETE FROM inbox_generated_grants WHERE owner=OLD.owner AND json_extract(provider,'$.delegatedGroup')=1
    AND EXISTS(SELECT 1 FROM json_each(rooms) WHERE value=OLD.room||'.'||OLD.stamp);
  UPDATE inbox_rooms SET revision=revision+1 WHERE id=OLD.room;
END;
CREATE TRIGGER inbox_group_twin_member_changed AFTER UPDATE OF state,muted,admin ON inbox_members
  WHEN NEW.state!='active' OR NEW.muted!=0 OR
    (NEW.admin=0 AND EXISTS(SELECT 1 FROM inbox_rooms WHERE id=NEW.room AND owner!=NEW.person)) BEGIN
  DELETE FROM inbox_group_twins WHERE room=NEW.room AND owner=NEW.person;
END;
CREATE TRIGGER inbox_group_twin_manager_transferred AFTER UPDATE OF owner ON inbox_rooms
  WHEN OLD.owner!=NEW.owner AND NOT EXISTS(
    SELECT 1 FROM inbox_members WHERE room=NEW.id AND person=OLD.owner AND state='active' AND muted=0 AND admin=1
  ) BEGIN
  DELETE FROM inbox_group_twins WHERE room=NEW.id AND owner=OLD.owner;
END;
