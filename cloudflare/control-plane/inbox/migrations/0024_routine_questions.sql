CREATE TABLE inbox_routine_questions (
  id TEXT PRIMARY KEY,
  room TEXT NOT NULL, owner TEXT NOT NULL, peer TEXT NOT NULL, stamp TEXT NOT NULL,
  question TEXT NOT NULL, choices TEXT NOT NULL,
  created INTEGER NOT NULL, expires INTEGER NOT NULL,
  post INTEGER UNIQUE REFERENCES inbox_posts(seq) ON DELETE CASCADE,
  picked INTEGER, reply INTEGER UNIQUE REFERENCES inbox_posts(seq) ON DELETE CASCADE,
  FOREIGN KEY(room,owner) REFERENCES inbox_members(room,person) ON DELETE CASCADE,
  FOREIGN KEY(room,peer) REFERENCES inbox_members(room,person) ON DELETE CASCADE
);
CREATE TRIGGER inbox_routine_question_open AFTER INSERT ON inbox_routine_questions BEGIN
  INSERT INTO inbox_posts(room,author,nonce,kind,body,created)
    VALUES(NEW.room,NEW.owner,NEW.id,'text','AI Twin · '||NEW.question,NEW.created);
  UPDATE inbox_routine_questions SET post=last_insert_rowid() WHERE id=NEW.id;
END;
CREATE TRIGGER inbox_routine_question_replied AFTER UPDATE OF picked ON inbox_routine_questions
WHEN OLD.picked IS NULL AND NEW.picked IS NOT NULL BEGIN
  INSERT INTO inbox_posts(room,author,nonce,kind,body,created)
    VALUES(NEW.room,NEW.peer,NEW.id,'text','↳ '||json_extract(NEW.choices,'$['||NEW.picked||']'),unixepoch('now')*1000);
  UPDATE inbox_routine_questions SET reply=last_insert_rowid() WHERE id=NEW.id;
END;
CREATE TRIGGER inbox_routine_question_revoke AFTER UPDATE OF state,muted ON inbox_members
WHEN NEW.state!='active' OR NEW.muted!=0 BEGIN
  DELETE FROM inbox_routine_questions WHERE room=NEW.room AND (owner=NEW.person OR peer=NEW.person);
END;
