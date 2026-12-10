CREATE TABLE inbox_twin_handles (
  owner TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  handle TEXT COLLATE NOCASE NOT NULL UNIQUE
    CHECK(length(handle) BETWEEN 3 AND 30 AND handle = lower(handle) COLLATE BINARY
      AND substr(handle,1,1) GLOB '[a-z]' AND handle NOT GLOB '*[^a-z0-9_-]*')
);

DROP TRIGGER inbox_group_twin_joined;
DROP TRIGGER inbox_group_twin_removed;
DROP TRIGGER inbox_group_twin_member_changed;
DROP TRIGGER inbox_group_twin_manager_transferred;
CREATE TABLE inbox_group_twins_new (
  room TEXT NOT NULL, owner TEXT NOT NULL, stamp TEXT NOT NULL, named INTEGER NOT NULL DEFAULT 0 CHECK(named IN(0,1)),
  PRIMARY KEY(room,owner),
  FOREIGN KEY(room,owner) REFERENCES inbox_members(room,person) ON DELETE CASCADE
);
INSERT INTO inbox_group_twins_new(room,owner,stamp) SELECT room,owner,stamp FROM inbox_group_twins;
DROP TABLE inbox_group_twins;
ALTER TABLE inbox_group_twins_new RENAME TO inbox_group_twins;
CREATE TRIGGER inbox_group_twin_joined AFTER INSERT ON inbox_group_twins BEGIN
  UPDATE inbox_rooms SET revision=revision+1 WHERE id=NEW.room;
  UPDATE inbox_posts SET generated_notice=NULL WHERE room=NEW.room AND
    (SELECT count(*) FROM inbox_group_twins WHERE room=NEW.room)>1 AND
    (lower(substr(body,1,6))='@twin ' OR lower(substr(body,1,9))='@ai twin ') AND
    generated_notice IN(SELECT id FROM inbox_generated_grants WHERE json_extract(provider,'$.delegatedGroup')=1);
END;
CREATE TRIGGER inbox_group_twin_removed AFTER DELETE ON inbox_group_twins BEGIN
  DELETE FROM inbox_generated_grants WHERE owner=OLD.owner AND json_extract(provider,'$.delegatedGroup')=1
    AND EXISTS(SELECT 1 FROM json_each(rooms) WHERE value=OLD.room||'.'||OLD.stamp);
  UPDATE inbox_rooms SET revision=revision+1 WHERE id=OLD.room;
END;
CREATE TRIGGER inbox_group_twin_named AFTER UPDATE OF stamp ON inbox_group_twins
  WHEN OLD.stamp!=NEW.stamp BEGIN
  DELETE FROM inbox_generated_grants WHERE owner=OLD.owner AND json_extract(provider,'$.delegatedGroup')=1
    AND EXISTS(SELECT 1 FROM json_each(rooms) WHERE value=OLD.room||'.'||OLD.stamp);
  UPDATE inbox_rooms SET revision=revision+1 WHERE id=NEW.room;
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

DROP TRIGGER inbox_generated_activate;
DROP TRIGGER inbox_generated_bound_manager_changed;
DROP TRIGGER inbox_generated_bound_manager_removed;
DROP TRIGGER inbox_generated_bound_manager_transferred;
CREATE TABLE inbox_generated_rooms_new (
  room TEXT NOT NULL REFERENCES inbox_rooms(id) ON DELETE CASCADE,
  grant_id TEXT NOT NULL REFERENCES inbox_generated_grants(id) ON DELETE CASCADE,
  PRIMARY KEY(room,grant_id)
);
INSERT INTO inbox_generated_rooms_new SELECT room,grant_id FROM inbox_generated_rooms;
DROP TABLE inbox_generated_rooms;
ALTER TABLE inbox_generated_rooms_new RENAME TO inbox_generated_rooms;
CREATE INDEX inbox_generated_rooms_by_grant ON inbox_generated_rooms(grant_id);
CREATE TRIGGER inbox_generated_activate AFTER UPDATE OF after_seq ON inbox_generated_grants
  WHEN OLD.after_seq IS NULL AND NEW.after_seq IS NOT NULL BEGIN
  INSERT INTO inbox_generated_rooms(room,grant_id) SELECT substr(value,1,36),NEW.id FROM json_each(NEW.rooms)
    WHERE value NOT IN ('all-direct','all-managed-groups');
END;
CREATE TRIGGER inbox_generated_bound_manager_changed AFTER UPDATE OF state,muted,admin ON inbox_members
  WHEN (OLD.state='active' AND NEW.state!='active') OR (OLD.muted=0 AND NEW.muted!=0)
    OR (OLD.admin=1 AND NEW.admin=0 AND EXISTS(SELECT 1 FROM inbox_rooms WHERE id=NEW.room AND kind='group' AND owner!=NEW.person)) BEGIN
  DELETE FROM inbox_generated_grants WHERE owner=NEW.person AND id IN (SELECT grant_id FROM inbox_generated_rooms WHERE room=NEW.room);
END;
CREATE TRIGGER inbox_generated_bound_manager_removed AFTER DELETE ON inbox_members BEGIN
  DELETE FROM inbox_generated_grants WHERE owner=OLD.person AND id IN (SELECT grant_id FROM inbox_generated_rooms WHERE room=OLD.room);
END;
CREATE TRIGGER inbox_generated_bound_manager_transferred AFTER UPDATE OF owner ON inbox_rooms
  WHEN OLD.owner!=NEW.owner AND OLD.kind='group' AND NOT EXISTS(
    SELECT 1 FROM inbox_members WHERE room=NEW.id AND person=OLD.owner AND state='active' AND muted=0 AND admin=1
  ) BEGIN
  DELETE FROM inbox_generated_grants WHERE owner=OLD.owner AND id IN (SELECT grant_id FROM inbox_generated_rooms WHERE room=NEW.id);
END;

-- A rolled-back Worker may still assign a bare mention while multiple Twin seats exist.
CREATE TRIGGER inbox_group_twin_ambiguous_post AFTER INSERT ON inbox_posts
  WHEN NEW.generated_notice IS NOT NULL AND
    (SELECT count(*) FROM inbox_group_twins WHERE room=NEW.room)>1 AND
    (lower(substr(NEW.body,1,6))='@twin ' OR lower(substr(NEW.body,1,9))='@ai twin ') AND
    EXISTS(SELECT 1 FROM inbox_generated_grants g WHERE g.id=NEW.generated_notice AND json_extract(g.provider,'$.delegatedGroup')=1)
  BEGIN
    UPDATE inbox_posts SET generated_notice=NULL WHERE seq=NEW.seq;
  END;
