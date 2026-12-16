ALTER TABLE inbox_rooms ADD COLUMN contact_peer TEXT REFERENCES "user"(id) ON DELETE CASCADE;
ALTER TABLE inbox_rooms ADD COLUMN intro_nonce TEXT;
ALTER TABLE inbox_rooms ADD COLUMN contact_requested INTEGER NOT NULL DEFAULT 0;
ALTER TABLE inbox_blocks ADD COLUMN private_contact INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX inbox_contact_pair ON inbox_rooms(min(owner,contact_peer),max(owner,contact_peer))
  WHERE contact_peer IS NOT NULL;

CREATE TRIGGER inbox_contact_recipient AFTER INSERT ON inbox_rooms
WHEN NEW.contact_peer IS NOT NULL
BEGIN
  INSERT INTO inbox_members(room,person,state) VALUES(NEW.id,NEW.contact_peer,'pending');
END;

CREATE TRIGGER inbox_contact_introduction AFTER INSERT ON inbox_posts
WHEN EXISTS(SELECT 1 FROM inbox_rooms r JOIN inbox_members m ON m.room=r.id AND m.person=r.contact_peer
  WHERE r.id=NEW.room AND m.state='pending' AND r.owner=NEW.author AND r.intro_nonce IS NULL)
BEGIN
  UPDATE inbox_rooms SET intro_nonce=NEW.nonce, revision=revision+1 WHERE id=NEW.room;
END;
