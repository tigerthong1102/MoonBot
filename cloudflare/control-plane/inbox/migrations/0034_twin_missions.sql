-- A delegation is a finite, owner-written conversation, never a grant of tool access.
ALTER TABLE inbox_twin_direct ADD COLUMN missions TEXT NOT NULL DEFAULT 'free'
  CHECK(missions IN ('free','ask','off'));
ALTER TABLE inbox_posts ADD COLUMN twin_km REAL;
CREATE TABLE inbox_twin_missions (
  room TEXT PRIMARY KEY REFERENCES inbox_rooms(id) ON DELETE CASCADE,
  id TEXT NOT NULL UNIQUE,
  owner TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  peer TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL,
  first_body TEXT NOT NULL,
  followups TEXT NOT NULL,
  fare TEXT NOT NULL,
  taxi_rate TEXT,
  step INTEGER NOT NULL DEFAULT 0,
  last_in INTEGER REFERENCES inbox_posts(seq) ON DELETE CASCADE,
  phase TEXT NOT NULL DEFAULT 'waiting' CHECK(phase IN ('waiting','review','done','stopped')),
  first_post INTEGER REFERENCES inbox_posts(seq) ON DELETE CASCADE,
  CHECK(owner!=peer)
);
CREATE INDEX inbox_mission_expiry ON inbox_twin_missions(expires);
CREATE INDEX inbox_mission_owner ON inbox_twin_missions(owner);
CREATE INDEX inbox_mission_first ON inbox_twin_missions(first_post);
CREATE INDEX inbox_mission_last ON inbox_twin_missions(last_in);
CREATE TRIGGER inbox_mission_begin AFTER INSERT ON inbox_twin_missions BEGIN
  INSERT INTO inbox_posts(room,author,nonce,kind,body,created,bot_name,twin_handle)
    SELECT NEW.room,NEW.owner,'mission-'||NEW.id,'text',NEW.first_body,NEW.expires-86400000,'AI Twin',handle
      FROM inbox_twin_handles WHERE owner=NEW.owner;
  UPDATE inbox_twin_missions SET first_post=last_insert_rowid() WHERE id=NEW.id;
END;

-- Only the authenticated post route supplies a signal. A peer can advance to a
-- pre-approved line, never supply the text, recipient, authority or command.
CREATE TRIGGER inbox_mission_turn AFTER INSERT ON inbox_posts
WHEN NEW.twin_prompt>=2 BEGIN
  INSERT INTO inbox_posts(room,author,nonce,kind,body,created,bot_name,twin_handle)
    SELECT x.room,x.owner,'turn-'||NEW.seq,'text',
      CASE NEW.twin_prompt WHEN 3 THEN x.fare WHEN 6 THEN
        'Taxi ≈ ' || rtrim(rtrim(printf('%,.2f',json_extract(x.taxi_rate,'$.base')+NEW.twin_km*json_extract(x.taxi_rate,'$.perKm')),'0'),'.')
        ||' '||json_extract(x.taxi_rate,'$.currency')||' ('||printf('%g',NEW.twin_km)||' km)'
        ELSE json_extract(x.followups,'$['||x.step||']') END,
      NEW.created,'AI Twin',h.handle
    FROM inbox_twin_missions x JOIN inbox_twin_handles h ON h.owner=x.owner
    LEFT JOIN inbox_twin_direct prefs ON prefs.owner=x.owner
    WHERE x.room=NEW.room AND x.peer=NEW.author AND x.expires>NEW.created AND x.phase='waiting'
      AND coalesce(prefs.enabled,1)=1 AND coalesce(prefs.missions,'free')='free'
      AND ((NEW.twin_prompt=2 AND x.step<json_array_length(x.followups)) OR (NEW.twin_prompt=3 AND x.fare!='')
        OR (NEW.twin_prompt=6 AND NEW.twin_km BETWEEN 0.1 AND 1000 AND x.taxi_rate IS NOT NULL))
      AND NOT EXISTS(SELECT 1 FROM inbox_blocks b WHERE (b.person=x.owner AND b.sender=x.peer) OR (b.person=x.peer AND b.sender=x.owner));
  UPDATE inbox_twin_missions SET last_in=NEW.seq,
    step=step+iif(changes()=1 AND NEW.twin_prompt=2,1,0),
    fare=iif(NEW.twin_prompt IN (3,6),'',fare),
    taxi_rate=iif(NEW.twin_prompt IN (3,6),NULL,taxi_rate),
    phase=iif(NEW.twin_prompt=5,'done',iif(changes()=1,'waiting','review'))
    WHERE room=NEW.room AND peer=NEW.author AND expires>NEW.created AND phase IN ('waiting','review');
END;

-- Human takeover, a block, a cleared conversation or permission withdrawal ends the plan.
CREATE TRIGGER inbox_mission_takeover AFTER INSERT ON inbox_posts WHEN NEW.bot_name IS NULL BEGIN
  DELETE FROM inbox_twin_missions WHERE room=NEW.room AND owner=NEW.author;
  UPDATE inbox_twin_missions SET phase='review',last_in=NEW.seq WHERE room=NEW.room AND peer=NEW.author
    AND phase IN ('waiting','review') AND NEW.twin_prompt=0;
END;
CREATE TRIGGER inbox_mission_member_left AFTER DELETE ON inbox_members BEGIN
  DELETE FROM inbox_twin_missions WHERE room=OLD.room;
END;
CREATE TRIGGER inbox_mission_hidden AFTER INSERT ON inbox_hidden_posts BEGIN
  DELETE FROM inbox_twin_missions WHERE first_post=NEW.post OR last_in=NEW.post;
END;
CREATE TRIGGER inbox_mission_cleared AFTER UPDATE OF cleared_through,after_seq ON inbox_members
WHEN NEW.cleared_through>OLD.cleared_through OR (OLD.state='active' AND NEW.after_seq>OLD.after_seq) BEGIN
  DELETE FROM inbox_twin_missions WHERE room=NEW.room;
END;
CREATE TRIGGER inbox_mission_set_review AFTER UPDATE OF missions ON inbox_twin_direct
WHEN NEW.missions='ask' BEGIN
  UPDATE inbox_twin_missions SET followups='[]',fare='',taxi_rate=NULL WHERE owner=NEW.owner;
END;
CREATE TRIGGER inbox_mission_start_review AFTER INSERT ON inbox_twin_direct
WHEN NEW.missions='ask' BEGIN
  UPDATE inbox_twin_missions SET followups='[]',fare='',taxi_rate=NULL WHERE owner=NEW.owner;
END;
CREATE TRIGGER inbox_mission_disabled AFTER UPDATE OF enabled,missions ON inbox_twin_direct
WHEN NEW.enabled=0 OR NEW.missions='off' BEGIN
  DELETE FROM inbox_twin_missions WHERE owner=NEW.owner;
END;
CREATE TRIGGER inbox_mission_initial_disabled AFTER INSERT ON inbox_twin_direct
WHEN NEW.enabled=0 OR NEW.missions='off' BEGIN
  DELETE FROM inbox_twin_missions WHERE owner=NEW.owner;
END;
