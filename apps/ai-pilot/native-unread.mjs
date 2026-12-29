export function replyReader(db) {
  const acknowledge = db.prepare(`DELETE FROM mobile_unread_replies WHERE owner=? AND thread=? AND sequence <= (
    SELECT sequence FROM mobile_unread_replies WHERE owner=? AND thread=? AND turn=?
  )`);
  return (owner,thread,throughId) => {
    if (typeof throughId !== "string" || !throughId.endsWith("-answer")) return false;
    return acknowledge.run(owner,thread,owner,thread,throughId.slice(0,-7)).changes > 0;
  };
}

export function nativeUnread(db) {
  const recordArrival = `INSERT OR IGNORE INTO mobile_reply_times(owner,turn,replied_at)
    VALUES (NEW.owner,NEW.id,CAST(round(unixepoch('subsec')*1000) AS INTEGER));`;
  db.exec(`
    CREATE TABLE IF NOT EXISTS mobile_reply_times(
      owner TEXT NOT NULL,turn TEXT NOT NULL,replied_at INTEGER NOT NULL,
      PRIMARY KEY(owner,turn),FOREIGN KEY(owner,turn) REFERENCES mobile_turns(owner,id) ON DELETE CASCADE) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS mobile_reply_time_updated AFTER UPDATE OF answer ON mobile_turns
    WHEN OLD.answer='' AND NEW.answer<>'' AND NEW.state IN ('complete','limited','computer_needed')
    BEGIN ${recordArrival} END;
    CREATE TRIGGER IF NOT EXISTS mobile_reply_time_inserted AFTER INSERT ON mobile_turns
    WHEN NEW.answer<>'' AND NEW.state IN ('complete','limited','computer_needed')
    BEGIN ${recordArrival} END;
    CREATE TABLE IF NOT EXISTS mobile_unread_replies(
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL,thread TEXT NOT NULL,turn TEXT NOT NULL,
      UNIQUE(owner,turn),FOREIGN KEY(owner,turn) REFERENCES mobile_turns(owner,id) ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS mobile_unread_thread ON mobile_unread_replies(owner,thread,sequence);
    CREATE TRIGGER IF NOT EXISTS mobile_reply_arrived AFTER UPDATE OF answer ON mobile_turns
    WHEN OLD.answer='' AND NEW.answer<>'' AND NEW.state IN ('complete','limited','computer_needed')
      AND NOT EXISTS (SELECT 1 FROM mobile_account_group_threads WHERE owner=NEW.owner AND thread=NEW.thread)
    BEGIN
      INSERT OR IGNORE INTO mobile_unread_replies(owner,thread,turn) VALUES (NEW.owner,NEW.thread,NEW.id);
    END;
    CREATE TRIGGER IF NOT EXISTS mobile_answer_inserted AFTER INSERT ON mobile_turns
    WHEN NEW.answer<>'' AND NEW.state IN ('complete','limited','computer_needed')
      AND NOT EXISTS (SELECT 1 FROM mobile_account_group_threads WHERE owner=NEW.owner AND thread=NEW.thread)
    BEGIN
      INSERT OR IGNORE INTO mobile_unread_replies(owner,thread,turn) VALUES (NEW.owner,NEW.thread,NEW.id);
    END;`);
  const pending = db.prepare(`SELECT last.turn,rt.replied_at,
      (SELECT count(*) FROM mobile_unread_replies WHERE owner=? AND thread=?) AS n
    FROM mobile_unread_replies last
    LEFT JOIN mobile_reply_times rt ON rt.owner=last.owner AND rt.turn=last.turn
    WHERE last.owner=? AND last.thread=? ORDER BY last.sequence DESC LIMIT 1`);
  return {
    status(owner, thread) {
      const latest = pending.get(owner,thread,owner,thread);
      if (!latest) return {unread:false};
      return {unread:true,unreadCount:latest.n,unreadThroughId:latest.turn+"-answer",
        ...(latest.replied_at != null && {unreadThroughAt:latest.replied_at})};
    },
    read:replyReader(db),
  };
}
