-- An existing receipt identifies the automated question even after it expires.
-- Earlier selected answers retain the peer account. Its username at the time
-- of the answer was never recorded.
UPDATE inbox_rooms SET revision = revision + 1 WHERE id IN (
  SELECT q.room FROM inbox_routine_questions q
  JOIN inbox_posts p ON p.seq = q.post
  WHERE p.bot_name IS NULL
);
UPDATE inbox_posts SET bot_name = 'AI Twin'
WHERE bot_name IS NULL AND seq IN (SELECT post FROM inbox_routine_questions);

DROP TRIGGER inbox_routine_question_open;
CREATE TRIGGER inbox_routine_question_open AFTER INSERT ON inbox_routine_questions BEGIN
  INSERT INTO inbox_posts(room,author,nonce,kind,body,created,bot_name)
    VALUES(NEW.room,NEW.owner,NEW.id,'text','AI Twin · '||NEW.question,NEW.created,'AI Twin');
  UPDATE inbox_routine_questions SET post=last_insert_rowid() WHERE id=NEW.id;
END;

DROP TRIGGER inbox_routine_question_replied;
CREATE TRIGGER inbox_routine_question_replied AFTER UPDATE OF picked ON inbox_routine_questions
WHEN OLD.picked IS NULL AND NEW.picked IS NOT NULL BEGIN
  INSERT INTO inbox_posts(room,author,nonce,kind,body,created,author_username)
    VALUES(NEW.room,NEW.peer,NEW.id,'text','↳ '||json_extract(NEW.choices,'$['||NEW.picked||']'),
      unixepoch('now')*1000,(SELECT handle FROM inbox_twin_handles WHERE owner=NEW.peer));
  UPDATE inbox_routine_questions SET reply=last_insert_rowid() WHERE id=NEW.id;
END;
