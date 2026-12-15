import { open, seal } from "../mobile-sessions.mjs";
import { requireState as check } from "./periods.mjs";

const day = 86400000;
export function workRecovery(s, master, usage) {
  s.db.exec(`CREATE TABLE IF NOT EXISTS ai_saved_work(
    owner TEXT NOT NULL,task TEXT NOT NULL,expires INTEGER NOT NULL,
    PRIMARY KEY(owner,task),FOREIGN KEY(owner,task) REFERENCES ai_work(owner,task));
    CREATE INDEX IF NOT EXISTS ai_saved_work_expiry ON ai_saved_work(expires);
    CREATE TABLE IF NOT EXISTS ai_saved_result(
      owner TEXT NOT NULL,task TEXT NOT NULL,step INTEGER NOT NULL,content BLOB NOT NULL,
      PRIMARY KEY(owner,task,step),FOREIGN KEY(owner,task) REFERENCES ai_saved_work(owner,task) ON DELETE CASCADE,
      FOREIGN KEY(owner,task,step) REFERENCES ai_steps(owner,task,step));`);
  const prune = () => s.run("DELETE FROM ai_saved_work WHERE expires<=?", Date.now());
  prune();
  const record = (owner, task) =>
    s.get(
      `SELECT w.owner,w.task,w.kind,w.grantId AS period,w.budget,w.stopped,x.expires
    FROM ai_saved_work x JOIN ai_work w USING(owner,task) WHERE x.owner=? AND x.task=? AND x.expires>?`,
      owner,
      task,
      Date.now(),
    );
  const scope = (r, step) =>
    JSON.stringify(["saved-work-v1", s.environment, r.owner, r.period, r.task, r.kind, r.budget, r.expires, step]);
  function enroll(owner, task, period) {
    const g = s.active(owner);
    check(g.id === period, "period_changed");
    prune();
    check(s.get("SELECT count(*) n FROM ai_saved_work WHERE owner=?", owner).n < 20, "saved_work_limit");
    s.run("INSERT INTO ai_saved_work VALUES(?,?,?)", owner, task, Math.min(g.end, Date.now() + day));
  }
  function save(owner, task, step, data) {
    const r = record(owner, task);
    if (!r || r.stopped) return;
    const text = JSON.stringify(data);
    if (Buffer.byteLength(text) > 96000) return;
    s.run("INSERT INTO ai_saved_result VALUES(?,?,?,?)", owner, task, step, seal(master, scope(r, step), text));
  }
  function preview(owner, period, job) {
    const data = s.get("SELECT content FROM ai_saved_result WHERE owner=? AND task=? AND step=0", owner, job.task);
    if (!data) return;
    try {
      const { question } = JSON.parse(open(master, scope({ ...job, owner, period }, 0), data.content));
      const text = [...question.trim().replace(/\s+/gu, " ")];
      return text.slice(0, 120).join("") + (text.length > 120 ? "…" : "");
    } catch {
      return;
    }
  }
  function recent(owner, period, adaptive, showBrief) {
    check(s.active(owner).id === period, "period_changed");
    prune();
    const jobs = s.all(
      `SELECT w.task,w.kind,w.budget,w.stopped,x.expires FROM ai_saved_work x
      JOIN ai_work w USING(owner,task) WHERE x.owner=? AND w.grantId=? ORDER BY x.rowid DESC LIMIT 20`,
      owner,
      period,
    );
    return { jobs: jobs.filter(j => (j.kind === "kenTeam") === adaptive).map(j => ({
      ...j, budget: j.budget === 0 ? null : j.budget, stopped: Boolean(j.stopped), ...usage(owner, j.task),
      ...(adaptive && showBrief ? { preview: preview(owner, period, j) } : {}),
    })) };
  }
  function restore(owner, task, period) {
    check(s.active(owner).id === period, "period_changed");
    const r = record(owner, task);
    check(r && r.period === period, "work_changed");
    const totals = usage(owner, task);
    const records = s.all(
      "SELECT step,content FROM ai_saved_result WHERE owner=? AND task=? ORDER BY step",
      owner,
      task,
    );
    const log = [];
    let continuation;
    for (const { step, content } of records) {
      check(step === log.length, "work_changed");
      let data;
      try {
        data = JSON.parse(open(master, scope(r, step), content));
      } catch {
        check(false, "work_changed");
      }
      const { question, role, reply, model } = data;
      log.push({ question, role, reply, model,
        ...(r.kind === "kenTeam" ? {department:data.department,total:data.total} : {}) });
      continuation = data.continuation;
    }
    const incomplete = log.length !== totals.steps || !log.length;
    const done = Boolean(r.stopped || !continuation || incomplete);
    return {
      ...totals,
      log,
      done,
      incomplete,
      ...(r.kind === "kenTeam" ? {canCorrect: !done} : {}),
      stopped: Boolean(r.stopped),
      continuation: done ? undefined : continuation,
    };
  }
  function forget(owner, task, period) {
    return s.ledger.tx(() => {
      const r = record(owner, task);
      check(r && r.period === period, "work_changed");
      s.run("UPDATE ai_work SET stopped=1 WHERE owner=? AND task=?", owner, task);
      s.run("DELETE FROM ai_saved_work WHERE owner=? AND task=?", owner, task);
      return { stopped: true };
    });
  }
  return { prune, enroll, save, recent, restore, forget };
}
