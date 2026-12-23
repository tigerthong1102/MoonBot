ALTER TABLE inbox_members ADD COLUMN moderator INTEGER NOT NULL DEFAULT 0 CHECK(moderator IN (0,1));
ALTER TABLE inbox_members ADD COLUMN host_retired INTEGER NOT NULL DEFAULT 0 CHECK(host_retired IN (0,1));

CREATE TABLE inbox_assigned_hosts (
  room TEXT PRIMARY KEY,
  person TEXT NOT NULL,
  bot TEXT,
  FOREIGN KEY(room,person) REFERENCES inbox_members(room,person) ON DELETE CASCADE,
  FOREIGN KEY(room,bot) REFERENCES inbox_room_bots(room,bot) ON DELETE CASCADE
);
CREATE TABLE inbox_host_votes (
  room TEXT NOT NULL,
  voter TEXT NOT NULL,
  person TEXT NOT NULL,
  bot TEXT,
  PRIMARY KEY(room,voter),
  FOREIGN KEY(room,voter) REFERENCES inbox_members(room,person) ON DELETE CASCADE,
  FOREIGN KEY(room,person) REFERENCES inbox_members(room,person) ON DELETE CASCADE,
  FOREIGN KEY(room,bot) REFERENCES inbox_room_bots(room,bot) ON DELETE CASCADE
);

CREATE VIEW inbox_hosts AS
  SELECT r.id AS room,h.bot,COALESCE(h.person,(
    SELECT m.person FROM inbox_members m JOIN inbox_rooms current ON current.id=m.room
    WHERE m.room=r.id AND m.state='active' AND m.muted=0 AND m.host_retired=0
      AND (m.person=current.owner OR m.admin=1 OR m.moderator=1)
    ORDER BY (m.person=current.owner) DESC,m.admin DESC,m.after_seq,m.person LIMIT 1
  )) AS person
  FROM inbox_rooms r LEFT JOIN inbox_assigned_hosts h ON h.room=r.id WHERE r.kind='group';

CREATE TRIGGER inbox_host_vote AFTER INSERT ON inbox_host_votes BEGIN
  INSERT INTO inbox_assigned_hosts(room,person,bot)
   SELECT NEW.room,NEW.person,NEW.bot
   WHERE (SELECT count(*) FROM inbox_host_votes WHERE room=NEW.room AND person=NEW.person AND bot IS NEW.bot)*2 >
         (SELECT count(*) FROM inbox_members WHERE room=NEW.room AND state='active' AND muted=0);
  UPDATE inbox_rooms SET revision=revision+1 WHERE id=NEW.room;
END;
CREATE TRIGGER inbox_host_set AFTER INSERT ON inbox_assigned_hosts BEGIN
  DELETE FROM inbox_host_votes WHERE room=NEW.room;
  UPDATE inbox_rooms SET revision=revision+1 WHERE id=NEW.room;
END;
CREATE TRIGGER inbox_host_retirement AFTER UPDATE OF host_retired ON inbox_members WHEN NEW.host_retired=1 BEGIN
  DELETE FROM inbox_assigned_hosts WHERE room=NEW.room AND person=NEW.person;
END;
CREATE TRIGGER inbox_host_changed AFTER UPDATE OF admin,moderator,host_retired,muted,state ON inbox_members BEGIN
  DELETE FROM inbox_host_votes WHERE room=NEW.room;
  DELETE FROM inbox_assigned_hosts WHERE room=NEW.room AND person=NEW.person
    AND (NEW.muted=1 OR NEW.state!='active' OR NEW.admin<OLD.admin
      OR (NEW.admin=0 AND NEW.moderator<OLD.moderator));
  UPDATE inbox_rooms SET revision=revision+1 WHERE id=NEW.room AND kind='group';
END;
CREATE TRIGGER inbox_host_restricted AFTER INSERT ON inbox_bot_restrictions BEGIN
  DELETE FROM inbox_assigned_hosts WHERE room=NEW.room AND bot=NEW.bot;
  DELETE FROM inbox_host_votes WHERE room=NEW.room AND bot=NEW.bot;
END;
CREATE TRIGGER inbox_host_departed AFTER DELETE ON inbox_members BEGIN
  DELETE FROM inbox_host_votes WHERE room=OLD.room;
END;
CREATE TRIGGER inbox_host_transferred AFTER UPDATE OF owner ON inbox_rooms WHEN NEW.owner!=OLD.owner BEGIN
  DELETE FROM inbox_assigned_hosts WHERE room=NEW.id;
  UPDATE inbox_members SET host_retired=0 WHERE room=NEW.id AND person=NEW.owner;
END;
