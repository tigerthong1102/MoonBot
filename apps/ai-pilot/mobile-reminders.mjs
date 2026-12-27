import nextCronRuns from "./daily-cron.cjs";
import { TODAY_MAX_LINES, TODAY_MAX_WINDOW_MS } from "../../shared/today.ts";
import { Fault } from "./ledger.mjs";

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const dailyTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export function nextDaily(time, timeZone, now) {
  const [hour, minute] = time.split(":").map(Number);
  try {
    return nextCronRuns({type:"cron", expression:minute+" "+hour+" * * *", timeZone},now,1)[0];
  } catch {
    throw new Fault(400,"invalid_reminder_time");
  }
}

export function mobileReminders(ledger) {
  const {db} = ledger;
  db.exec(`
    CREATE TABLE IF NOT EXISTS mobile_chat_completions(owner TEXT NOT NULL,id TEXT NOT NULL,finishedAt INTEGER NOT NULL,
      PRIMARY KEY(owner,id), FOREIGN KEY(owner,id) REFERENCES mobile_turns(owner,id) ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS mobile_chat_completed_at ON mobile_chat_completions(owner,finishedAt,id);
    CREATE TABLE IF NOT EXISTS mobile_reminder_versions(owner TEXT PRIMARY KEY, revision INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS mobile_reminders(owner TEXT NOT NULL,id TEXT NOT NULL,title TEXT NOT NULL,
      time TEXT NOT NULL,timeZone TEXT NOT NULL,nextAt INTEGER NOT NULL, PRIMARY KEY(owner,id));
    CREATE INDEX IF NOT EXISTS mobile_reminders_due ON mobile_reminders(nextAt,owner,id);
    CREATE TABLE IF NOT EXISTS mobile_reminder_receipts(owner TEXT NOT NULL,reminder TEXT NOT NULL,
      scheduledFor INTEGER NOT NULL,recordedAt INTEGER NOT NULL, PRIMARY KEY(owner,reminder,scheduledFor),
      FOREIGN KEY(owner,reminder) REFERENCES mobile_reminders(owner,id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS mobile_reminder_original_titles(
      owner TEXT NOT NULL,reminder TEXT NOT NULL,scheduledFor INTEGER NOT NULL,title TEXT NOT NULL,
      PRIMARY KEY(owner,reminder,scheduledFor), FOREIGN KEY(owner,reminder,scheduledFor)
      REFERENCES mobile_reminder_receipts(owner,reminder,scheduledFor) ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS mobile_reminder_feed ON mobile_reminder_receipts(owner,recordedAt);
  `);
  const version = owner => db.prepare("SELECT revision FROM mobile_reminder_versions WHERE owner=?").get(owner)?.revision ?? 0;
  const bump = db.prepare("INSERT INTO mobile_reminder_versions VALUES (?,1) ON CONFLICT(owner) DO UPDATE SET revision=revision+1");
  const list = db.prepare("SELECT id,title,time,timeZone,nextAt FROM mobile_reminders WHERE owner=? ORDER BY nextAt,id");
  const due = db.prepare("SELECT owner,id,time,timeZone,nextAt FROM mobile_reminders WHERE nextAt<=? ORDER BY nextAt,owner,id LIMIT 32");
  function record(row,now) {
    db.prepare("INSERT OR IGNORE INTO mobile_reminder_receipts VALUES (?,?,?,?)").run(row.owner,row.id,row.nextAt,now);
    db.prepare(`DELETE FROM mobile_reminder_receipts WHERE owner=? AND reminder=? AND scheduledFor NOT IN
      (SELECT scheduledFor FROM mobile_reminder_receipts WHERE owner=? AND reminder=? ORDER BY scheduledFor DESC LIMIT 32)`)
      .run(row.owner,row.id,row.owner,row.id);
  }
  function tick(now = Date.now()) {
    if (!db.prepare("SELECT 1 FROM mobile_reminders WHERE nextAt<=? LIMIT 1").get(now)) return 0;
    return ledger.tx(() => {
      const rows = due.all(now);
      for (const row of rows) {
        const next = nextDaily(row.time,row.timeZone,now);
        record(row,now);
        db.prepare("UPDATE mobile_reminders SET nextAt=? WHERE owner=? AND id=?").run(next,row.owner,row.id);
      }
      return rows.length;
    });
  }
  function listing(owner) {
    return {revision:version(owner), reminders:list.all(owner)};
  }
  function edit(owner, body, action, authorize) {
    if (!["create","update","remove"].includes(action)) throw new Fault(400,"invalid_reminder");
    const remove = action === "remove", update = action === "update";
    const {id,revision} = body;
    if (!uuid.test(id) || !Number.isSafeInteger(revision) || revision < 0) throw new Fault(400,"invalid_reminder");
    return ledger.tx(() => {
      authorize();
      const prior = db.prepare("SELECT * FROM mobile_reminders WHERE owner=? AND id=?").get(owner,id);
      if (remove && !prior) return listing(owner);
      if (!remove && prior && prior.title === body.title && prior.time === body.time && prior.timeZone === body.timeZone) return listing(owner);
      if (revision !== version(owner) || (!remove && Boolean(prior) !== update)) throw new Fault(409,"reminders_changed");
      if (remove) {
        db.prepare("DELETE FROM mobile_reminders WHERE owner=? AND id=?").run(owner,id);
      } else {
        if (typeof body.title !== "string" || !body.title.trim() || body.title !== body.title.trim() ||
            Buffer.byteLength(body.title)>480 || typeof body.time !== "string" || !dailyTime.test(body.time) ||
            typeof body.timeZone !== "string" || body.timeZone !== body.timeZone.trim()) throw new Fault(400,"invalid_reminder");
        const now = Date.now();
        if (update) {
          const dueNow = prior.nextAt <= now;
          const next = dueNow || prior.time !== body.time || prior.timeZone !== body.timeZone
            ? nextDaily(body.time,body.timeZone,now) : prior.nextAt;
          if (dueNow) record(prior,now);
          if (prior.title !== body.title) {
            db.prepare(`INSERT OR IGNORE INTO mobile_reminder_original_titles(owner,reminder,scheduledFor,title)
              SELECT owner,reminder,scheduledFor,? FROM mobile_reminder_receipts WHERE owner=? AND reminder=?`)
              .run(prior.title,owner,id);
          }
          db.prepare("UPDATE mobile_reminders SET title=?,time=?,timeZone=?,nextAt=? WHERE owner=? AND id=?")
            .run(body.title,body.time,body.timeZone,next,owner,id);
        } else {
          if (db.prepare("SELECT count(*) n FROM mobile_reminders WHERE owner=?").get(owner).n >= 24) throw new Fault(409,"reminders_full");
          const next = nextDaily(body.time,body.timeZone,now);
          db.prepare("INSERT INTO mobile_reminders VALUES (?,?,?,?,?,?)").run(owner,id,body.title,body.time,body.timeZone,next);
        }
      }
      bump.run(owner);
      return listing(owner);
    });
  }
  function today(owner, requestedSince, now = Date.now()) {
    if (!["number","string"].includes(typeof requestedSince) || String(requestedSince).trim() === "" || !Number.isSafeInteger(Number(requestedSince))) throw new Fault(400,"invalid_window");
    const since = Math.min(now,Math.max(Number(requestedSince),now-TODAY_MAX_WINDOW_MS));
    const receipts = db.prepare(`SELECT r.id,COALESCE(t.title,r.title) AS title,f.scheduledFor,f.recordedAt FROM mobile_reminder_receipts f
      JOIN mobile_reminders r ON r.owner=f.owner AND r.id=f.reminder
      LEFT JOIN mobile_reminder_original_titles t ON t.owner=f.owner AND t.reminder=f.reminder AND t.scheduledFor=f.scheduledFor
      WHERE f.owner=? AND f.recordedAt BETWEEN ? AND ?
      ORDER BY f.recordedAt DESC,r.id LIMIT ?`).all(owner,since,now,TODAY_MAX_LINES);
    const groupTable=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mobile_account_group_threads'").get();
    const exclude=groupTable?`AND NOT EXISTS(SELECT 1 FROM mobile_account_group_threads gh WHERE gh.owner=m.owner AND gh.thread=m.thread COLLATE NOCASE)`:"";
    const turns = db.prepare(`SELECT m.id,m.thread AS threadId,g.bot AS botId,t.title,c.finishedAt AS at
      FROM mobile_chat_completions c JOIN mobile_turns m ON m.owner=c.owner AND m.id=c.id
      JOIN mobile_threads t ON t.owner=m.owner AND t.id=m.thread
      JOIN mobile_native_task_groups g ON g.owner=m.owner AND g.thread=m.thread
      WHERE c.owner=? AND c.finishedAt BETWEEN ? AND ? ${exclude} ORDER BY c.finishedAt DESC,c.id DESC LIMIT ?`)
      .all(owner,since,now,TODAY_MAX_LINES);
    const total = db.prepare(`SELECT count(*) n FROM mobile_chat_completions c JOIN mobile_turns m ON m.owner=c.owner AND m.id=c.id
      WHERE c.owner=? AND c.finishedAt BETWEEN ? AND ? ${exclude}`).get(owner,since,now).n;
    return {since,until:now,tiles:[],minutesSaved:0,routines:{ok:0,failed:0},routineCount:0,needsYou:[],
      lines:turns.map(row => ({...row,startedBy:"person",ok:true,outcomes:{}})),
      moreLines:total-turns.length, reminders:receipts};
  }
  function recordCompletion(owner,id,at) {
    db.prepare("INSERT INTO mobile_chat_completions VALUES (?,?,?)").run(owner,id,at);
  }
  let timer;
  function start() {
    const run = () => {
      try { tick(); }
      catch (error) { console.error("Mobile reminder scheduler:",error.code ?? error.name); }
    };
    run();
    timer = setInterval(run,15000);
    timer.unref();
  }
  return {tick,listing,edit,today,recordCompletion,start,stop:() => clearInterval(timer)};
}
