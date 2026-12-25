-- Each installation belongs to a live Inbox session, never to a paired computer.
CREATE TABLE inbox_push_devices (
  session TEXT PRIMARY KEY REFERENCES session(id) ON DELETE CASCADE,
  platform TEXT NOT NULL, environment TEXT NOT NULL, token TEXT NOT NULL,
  updated INTEGER NOT NULL, UNIQUE(platform,token)
);
-- One pending wakeup per room and device. No message or sender content.
CREATE TABLE inbox_push_events (
  device TEXT NOT NULL REFERENCES inbox_push_devices(session) ON DELETE CASCADE,
  room TEXT NOT NULL, person TEXT NOT NULL, seq INTEGER, created INTEGER NOT NULL,
  PRIMARY KEY(room,device),
  FOREIGN KEY(room,person) REFERENCES inbox_members(room,person) ON DELETE CASCADE
);
CREATE INDEX inbox_push_by_device ON inbox_push_events(device);
CREATE TRIGGER inbox_push_post AFTER INSERT ON inbox_posts
WHEN EXISTS(SELECT 1 FROM inbox_push_devices)
BEGIN
  INSERT INTO inbox_push_events(device,room,person,seq,created)
    SELECT d.session,m.room,m.person,NEW.seq,NEW.created FROM inbox_members m
    JOIN session s ON s.userId=m.person JOIN inbox_push_devices d ON d.session=s.id
    WHERE m.room=NEW.room AND m.person!=NEW.author AND m.silenced=0
      AND (m.state='active' OR EXISTS(SELECT 1 FROM inbox_rooms r
        WHERE r.id=m.room AND r.contact_peer=m.person AND r.owner=NEW.author))
    ON CONFLICT(room,device) DO UPDATE SET seq=excluded.seq,created=excluded.created;
END;
CREATE TRIGGER inbox_push_invited AFTER INSERT ON inbox_members
WHEN NEW.state='pending' AND EXISTS(SELECT 1 FROM inbox_rooms r WHERE r.id=NEW.room
  AND (r.contact_peer IS NULL OR r.contact_requested=1))
BEGIN
  INSERT INTO inbox_push_events(device,room,person,created)
    SELECT d.session,NEW.room,NEW.person,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)
    FROM session s JOIN inbox_push_devices d ON d.session=s.id WHERE s.userId=NEW.person
    ON CONFLICT(room,device) DO NOTHING;
END;
CREATE TRIGGER inbox_push_contact AFTER UPDATE OF contact_requested ON inbox_rooms
WHEN OLD.contact_requested=0 AND NEW.contact_requested=1 AND NEW.intro_nonce IS NULL
BEGIN
  INSERT INTO inbox_push_events(device,room,person,created)
    SELECT d.session,NEW.id,m.person,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)
    FROM inbox_members m JOIN session s ON s.userId=m.person JOIN inbox_push_devices d ON d.session=s.id
    WHERE m.room=NEW.id AND m.person=NEW.contact_peer AND m.state='pending'
    ON CONFLICT(room,device) DO NOTHING;
END;
