import { affectedSchedule } from "./schedule-session.mjs";
import { TODAY_MAX_LINES } from "../../shared/today.ts";
import { randomUUID } from "node:crypto";
import { digest, Fault } from "./ledger.mjs";
import { boundedRequest, maximumCost } from "./router.mjs";
import { nextDaily } from "./mobile-reminders.mjs";
import { budgetExposure } from "./managed-budget.mjs";

const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const day = 86_400_000;
const claimLifetime = 300_000;
function localDay(at,timeZone) {
  return new Intl.DateTimeFormat("en-CA",{timeZone,year:"numeric",month:"2-digit",day:"2-digit"}).format(at);
}
const changed = () => new Fault(409,"routine_changed");
function input(body,config,owner,quote) {
  if (typeof body.prompt!=="string" || !body.prompt.trim() || body.prompt.length>2000 ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(body.time) || typeof body.timeZone!=="string" || !body.timeZone.length || body.timeZone.length>100 || body.timeZone!==body.timeZone.trim() ||
      !Number.isSafeInteger(body.runs) || body.runs<1 || body.runs>30) throw new Fault(400,"invalid_routine");
  if (!config.managedLimits?.enabled) throw new Fault(503,"managed_ai_paused");
  if (config.disabledMobileSkills?.includes("chat")) throw new Fault(409,"skill_paused");
  const request={model:config.model,messages:[{role:"user",content:body.prompt}],max_tokens:Math.min(512,config.maxOutput)};
  const perRunMicros=quote ? quote(request,owner) : maximumCost(boundedRequest(request,config,owner),config);
  return {request,model:config.model,perRunMicros,totalMicros:perRunMicros*body.runs,
    nextAt:nextDaily(body.time,body.timeZone,Date.now())};
}

export function mobileAiRoutines(ledger,gateway,readConfig,issuer,monotonic=()=>performance.now()) {
  const {db}=ledger;
  const settingsFor = model => gateway.commercialPeriod === true ? readConfig(model) : readConfig();
  db.exec(`CREATE TABLE IF NOT EXISTS ai_schedule_generations(owner TEXT PRIMARY KEY,generation INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS ai_schedule_quotes(owner TEXT NOT NULL,id TEXT NOT NULL,fingerprint TEXT NOT NULL,
    firstAt INTEGER NOT NULL,expires INTEGER NOT NULL,validUntil INTEGER NOT NULL,PRIMARY KEY(owner,id));
    CREATE TABLE IF NOT EXISTS ai_schedules(
    owner TEXT NOT NULL,id TEXT NOT NULL,prompt TEXT NOT NULL,time TEXT NOT NULL,timeZone TEXT NOT NULL,
    model TEXT NOT NULL,cap INTEGER NOT NULL,remaining INTEGER NOT NULL,nextAt INTEGER NOT NULL,
    intent TEXT NOT NULL,consent TEXT NOT NULL,expires INTEGER NOT NULL,version INTEGER NOT NULL,active INTEGER NOT NULL,PRIMARY KEY(owner,id));
    CREATE INDEX IF NOT EXISTS ai_schedule_due ON ai_schedules(active,nextAt);
    CREATE TABLE IF NOT EXISTS ai_schedule_runs(
    owner TEXT NOT NULL,id TEXT NOT NULL,routine TEXT NOT NULL,version INTEGER NOT NULL,due INTEGER NOT NULL,
    claimed INTEGER NOT NULL,status TEXT NOT NULL,output TEXT,finished INTEGER,reconcileAt INTEGER,PRIMARY KEY(owner,id),UNIQUE(owner,routine,due));
    CREATE TABLE IF NOT EXISTS ai_schedule_dispatch_authority(owner TEXT NOT NULL,id TEXT NOT NULL,PRIMARY KEY(owner,id));
    CREATE TRIGGER IF NOT EXISTS ai_schedule_dispatch_fence BEFORE UPDATE OF status ON ai_schedule_runs
    WHEN NEW.status='dispatched' AND OLD.status<>'dispatched' AND NOT EXISTS
    (SELECT 1 FROM ai_schedule_dispatch_authority WHERE owner=NEW.owner AND id=NEW.id)
    BEGIN SELECT RAISE(ABORT,'issuer verification required'); END;`);
  ledger.tx(() => {
    if (!db.prepare("PRAGMA table_info(ai_schedules)").all().some(column => column.name === "issuerBinding"))
      db.exec("ALTER TABLE ai_schedules ADD COLUMN issuerBinding TEXT");
    if (!db.prepare("PRAGMA table_info(ai_schedules)").all().some(column => column.name === "issuerProof"))
      db.exec("ALTER TABLE ai_schedules ADD COLUMN issuerProof TEXT");
  });
  const schedule=db.prepare("SELECT * FROM ai_schedules WHERE owner=? AND id=?");
  function listing(owner) {
    const now=Date.now(), cutoff=now-claimLifetime;
    const schedules=db.prepare("SELECT id,prompt,time,timeZone,model,cap,remaining,nextAt,expires,version,active FROM ai_schedules WHERE owner=? ORDER BY rowid DESC LIMIT 32").all(owner);
    if (gateway.commercialPeriod) {
      const pending=db.prepare(`SELECT 1 FROM ai_schedule_runs WHERE owner=? AND routine=? AND version=?
        AND status IN ('planned','reserved') AND claimed>=? LIMIT 1`);
      for (const row of schedules)
        if (row.active && row.expires>now) row.pendingDispatch=Boolean(pending.get(owner,row.id,row.version,cutoff));
    }
    return {schedules, runs:db.prepare(`SELECT j.routine,j.due,j.finished,CASE WHEN j.status='received' AND r.state='settled' THEN 'completed'
        WHEN j.status IN ('planned','reserved') AND j.claimed<? THEN 'skipped'
        WHEN j.status='dispatched' AND j.claimed<? THEN 'unconfirmed' ELSE j.status END status,
        CASE WHEN j.status='received' AND r.state='settled' THEN j.output END output FROM ai_schedule_runs j LEFT JOIN requests r USING(owner,id)
        WHERE j.owner=? ORDER BY j.due DESC LIMIT 32`).all(cutoff,cutoff,owner)};
  }
  function edit(owner,op,body,issuerProof,binding=null) {
    const persistent=issuerProof?.afterLogout===true;
    if (op==="list") return listing(owner);
    if (op==="quote") {
      const {model,perRunMicros,totalMicros,nextAt}=input(body,settingsFor(body.model),owner,gateway.routineQuote);
      const now=Date.now(),expires=Math.min(now+31*day,issuerProof?.expiresAt ?? 0),quoteId=randomUUID();
      if (!Number.isSafeInteger(expires) || expires<=now || nextAt>=expires) throw new Fault(409,"routine_changed");
      db.prepare("DELETE FROM ai_schedule_quotes WHERE validUntil<=?").run(now);
      if (db.prepare("SELECT count(*) n FROM ai_schedule_quotes WHERE owner=?").get(owner).n>=32) throw new Fault(429,"account_rate_limit");
      const fingerprint=digest(JSON.stringify([body.prompt,body.time,body.timeZone,body.runs,model,perRunMicros,nextAt,expires,...(persistent?["account"]:[])]));
      db.prepare("INSERT INTO ai_schedule_quotes VALUES (?,?,?,?,?,?)").run(owner,quoteId,fingerprint,nextAt,expires,Math.min(nextAt,now+300000));
      return {model,perRunMicros,totalMicros,nextAt,expires,quoteId};
    }
    if (!uuid.test(body.id)) throw new Fault(400,"invalid_routine");
    const prior=schedule.get(owner,body.id);
    if (op==="receipt") return {schedule:prior ? {id:prior.id,model:prior.model,cap:prior.cap,nextAt:prior.nextAt,expires:prior.expires,remaining:prior.remaining,active:prior.active} : null};
    if (op==="revoke") {
      if (!prior || (prior.version!==body.version && !(prior.active===0 && prior.version===body.version+1))) throw changed();
      if (!prior.active) return listing(owner);
      db.prepare("UPDATE ai_schedules SET active=0,version=version+1 WHERE owner=? AND id=?").run(owner,body.id);
      return listing(owner);
    }
    const {model,perRunMicros,totalMicros,nextAt}=input(body,settingsFor(body.model),owner,gateway.routineQuote);
    if (op!=="enable" || body.consent!==(persistent?"schedule-managed-ai-account":"schedule-managed-ai") || body.model!==model ||
      body.perRunMicros!==perRunMicros || body.totalMicros!==totalMicros) throw changed();
    const intent=digest(JSON.stringify([body.prompt,body.time,body.timeZone,body.runs]));
    const fingerprint=digest(JSON.stringify([body.prompt,body.time,body.timeZone,body.runs,model,perRunMicros,body.nextAt,body.expires,...(persistent?["account"]:[])]));
    if (!Number.isSafeInteger(body.expires) || !uuid.test(body.quoteId)) throw changed();
    if (prior) {
      if (!prior.active || prior.consent!==fingerprint) throw changed();
      return listing(owner);
    }
    const quote=db.prepare("SELECT fingerprint,firstAt,expires,validUntil FROM ai_schedule_quotes WHERE owner=? AND id=?").get(owner,body.quoteId);
    const now=Date.now();
    if (!quote || quote.fingerprint!==fingerprint || quote.expires!==body.expires || quote.validUntil<=now || quote.firstAt!==nextAt || body.nextAt!==nextAt ||
      quote.expires<=now || quote.expires>now+31*day) throw changed();
    db.prepare("DELETE FROM ai_schedule_quotes WHERE owner=? AND id=?").run(owner,body.quoteId);
    if (db.prepare("SELECT 1 FROM ai_schedules WHERE owner=? AND intent=? AND active=1 AND expires>? AND remaining>0").get(owner,intent,Date.now()))
      throw changed();
    if (db.prepare("SELECT count(*) n FROM ai_schedules WHERE owner=? AND expires>?").get(owner,Date.now()).n>=32)
      throw new Fault(409,"routine_limit");
    if (db.prepare("SELECT count(*) n FROM ai_schedules WHERE owner=? AND active=1 AND expires>? AND remaining>0").get(owner,Date.now()).n>=4)
      throw new Fault(409,"routine_limit");
    if (typeof issuerProof?.proof !== "string" || !issuerProof.proof || !Number.isSafeInteger(issuerProof.expiresAt) || issuerProof.expiresAt < quote.expires) throw new Fault(503,"account_unavailable");
    db.prepare("INSERT INTO ai_schedules (owner,id,prompt,time,timeZone,model,cap,remaining,nextAt,intent,consent,expires,version,active,issuerProof,issuerBinding) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,1,?,?)").run(owner,body.id,body.prompt,body.time,body.timeZone,
      model,perRunMicros,body.runs,nextAt,intent,fingerprint,quote.expires,issuerProof.proof,persistent ? "account" : binding);
    return listing(owner);
  }
  function generation(owner) {
    return db.prepare("SELECT generation FROM ai_schedule_generations WHERE owner=?").get(owner)?.generation ?? 0;
  }
  function revokeOwner(owner,scope) {
    db.prepare(`INSERT INTO ai_schedule_generations(owner,generation) VALUES (?,1)
      ON CONFLICT(owner) DO UPDATE SET generation=generation+1`).run(owner);
    const stop=db.prepare("UPDATE ai_schedules SET active=0,version=version+1 WHERE owner=? AND id=? AND active=1");
    for (const row of db.prepare("SELECT id,issuerBinding,issuerProof FROM ai_schedules WHERE owner=? AND active=1").all(owner)) {
      if (affectedSchedule(owner,scope,row.issuerBinding,row.issuerProof)) stop.run(owner,row.id);
    }
  }
  function today(owner,since,until) {
    const count=db.prepare("SELECT count(*) n FROM ai_schedules WHERE owner=? AND active=1 AND expires>? AND remaining>0").get(owner,until).n;
    const completed=`FROM ai_schedule_runs j JOIN requests r USING(owner,id) WHERE j.owner=? AND r.state='settled' AND j.status='received' AND j.finished BETWEEN ? AND ?`;
    const ok=db.prepare("SELECT count(*) n "+completed).get(owner,since,until).n;
    const runs=db.prepare("SELECT j.routine,j.due,j.finished,'completed' status,j.output "+completed+" ORDER BY j.finished DESC LIMIT ?").all(owner,since,until,TODAY_MAX_LINES);
    return {count,ok,runs};
  }
  function claim(now) {
    return ledger.tx(()=>{
      const row=db.prepare("SELECT * FROM ai_schedules WHERE active=1 AND remaining>0 AND nextAt<=? AND expires>? ORDER BY nextAt,owner,id LIMIT 1").get(now,now);
      if (!row) return;
      let next, sameDay;
      try {
        if (typeof row.timeZone !== "string" || row.timeZone !== row.timeZone.trim()) throw changed();
        next = nextDaily(row.time,row.timeZone,now);
        sameDay = localDay(row.nextAt,row.timeZone) === localDay(now,row.timeZone);
      } catch {
        db.prepare("UPDATE ai_schedules SET active=0,version=version+1 WHERE owner=? AND id=?").run(row.owner,row.id);
        return {advanced:true};
      }
      if (!sameDay) {
        db.prepare("UPDATE ai_schedules SET nextAt=? WHERE owner=? AND id=?").run(next,row.owner,row.id);
        return {advanced:true};
      }
      const run=randomUUID();
      db.prepare("INSERT INTO ai_schedule_runs VALUES (?,?,?,?,?,?,'planned',NULL,NULL,NULL)").run(row.owner,run,row.id,row.version,row.nextAt,now);
      db.prepare("UPDATE ai_schedules SET remaining=remaining-1,nextAt=? WHERE owner=? AND id=?")
        .run(next,row.owner,row.id);
      return {...row,run,claimed:now};
    });
  }
  async function recover() {
    ledger.recoverPreparing();
    const now=Date.now();
    const pending=ledger.tx(()=>{
      const row=db.prepare(`SELECT j.owner,j.id FROM ai_schedule_runs j JOIN requests r USING(owner,id)
        WHERE r.state='held' AND r.generation IS NOT NULL AND j.reconcileAt<=?
        ORDER BY j.reconcileAt LIMIT 1`).get(now);
      if (row) db.prepare("UPDATE ai_schedule_runs SET reconcileAt=? WHERE owner=? AND id=?").run(now+300000,row.owner,row.id);
      return row;
    });
    if (pending) {
      try { await gateway.reconcile(pending.owner,pending.id); }
      catch (error) { if (!(error instanceof Fault)) throw error; }
    }
  }
  async function tick() {
    await recover();
    const row=claim(Date.now());
    if (!row) return false;
    if (row.advanced) return true;
    const {owner,run}=row;
    function authorized(amount) {
      if (gateway.commercialPeriod && row.claimed<Date.now()-claimLifetime) return false;
      const current=schedule.get(owner,row.id);
      const config=settingsFor(row.model),limits=config.managedLimits;
      return localDay(Date.now(),row.timeZone)===localDay(row.nextAt,row.timeZone) && current?.active && current.version===row.version && current.expires>Date.now() &&
        config.model===row.model && limits?.enabled && !config.disabledMobileSkills?.includes("chat") && amount<=row.cap &&
        !db.prepare("SELECT 1 FROM managed_suspensions WHERE owner=?").get(owner);
    }
    function transition(from,to) {
      return db.prepare("UPDATE ai_schedule_runs SET status=? WHERE owner=? AND id=? AND status=?").run(to,owner,run,from).changes;
    }
    let hold, issuerVerifiedAt;
    try {
      if (!issuer || !await issuer.check(row.issuerProof,owner)) throw changed();
      const config=settingsFor(row.model);
      const prompt=gateway.routinePrompt ? gateway.routinePrompt(row) : row.prompt;
      const executionQuote=gateway.commercialPeriod ? () => row.cap : gateway.routineQuote;
      const {request}=input({...row,prompt,runs:1},config,owner,executionQuote);
      await gateway.run(owner,run,request,config,undefined,{
        async verifyIssuer() { if (!await issuer.check(row.issuerProof,owner)) throw changed(); issuerVerifiedAt={mono:monotonic(),wall:Date.now()}; },
        reserve(amount) {
          if (gateway.commercialPeriod && amount>row.cap && authorized(0)) throw new Fault(409,"routine_cap_exceeded");
          if (!authorized(amount) || !transition("planned","reserved")) throw changed();
          if (gateway.commercialPeriod !== true) ledger.claimMobileTrialInTransaction(owner,readConfig());
          hold=amount;
        },
        dispatch() {
          const limits=settingsFor(row.model).managedLimits;
          const age=monotonic()-issuerVerifiedAt?.mono,wallAge=Date.now()-issuerVerifiedAt?.wall;
          if (!Number.isFinite(age) || age<0 || age>5000 || !Number.isFinite(wallAge) || wallAge<0 || wallAge>5000 || !authorized(hold) || !limits) return false;
          const active=db.prepare("SELECT count(*) n FROM active_requests WHERE owner=? AND expires>?").get(owner,Date.now()).n;
          const rate=db.prepare("SELECT count FROM managed_rate WHERE owner=? AND start>?").get(owner,Date.now()-60000)?.count ?? 0;
          if (active>limits.concurrent || rate>limits.requestsPerMinute) return false;
          const disallowed=db.prepare(`SELECT 1 FROM allocations a JOIN grants g ON a.grantId=g.id JOIN users u ON u.id=a.owner JOIN orders o ON o.id=g.orderId
            WHERE a.owner=? AND a.request=? AND (EXISTS(SELECT 1 FROM reversals WHERE payment=g.payment AND amount>0) OR
            EXISTS(SELECT 1 FROM disputes WHERE payment=g.payment AND held>0) OR (g.end IS NOT NULL AND g.end<=?) OR
            (g.end IS NULL AND u.spendExtras=0) OR (?=1 AND o.sku='mobile_trial'))`).get(owner,run,Date.now(),Number(Boolean(limits.trialPaused)));
          if (disallowed) return false;
          const exposure=budgetExposure(db);
          if (exposure.day>limits.dailyMicros || exposure.month>limits.monthlyMicros) return false;
          db.prepare("INSERT INTO ai_schedule_dispatch_authority(owner,id) VALUES (?,?)").run(owner,run);
          const dispatched=transition("reserved","dispatched");
          db.prepare("DELETE FROM ai_schedule_dispatch_authority WHERE owner=? AND id=?").run(owner,run);
          return dispatched;
        },
        received(result) {
          db.prepare("UPDATE ai_schedule_runs SET reconcileAt=? WHERE owner=? AND id=?").run(Date.now()+300000,owner,run);
          const choice=result.choices?.[0],output=choice?.message?.content;
          if (choice?.finish_reason==="stop" && typeof output==="string" && output.trim() && output.length<=16000)
            db.prepare("UPDATE ai_schedule_runs SET status='received',output=?,finished=? WHERE owner=? AND id=? AND status='dispatched'").run(output,Date.now(),owner,run);
          else transition("dispatched","incomplete");
        }
      });
    } catch (error) {
      ledger.tx(()=>{
        const pause = error instanceof Fault && gateway.pauseReason?.(error.message);
        if (pause && transition("planned",pause)) {
          const paused=db.prepare(`UPDATE ai_schedules SET active=0,version=version+1,remaining=remaining+1
            WHERE owner=? AND id=? AND version=? AND active=1`).run(owner,row.id,row.version);
          if (!paused.changes) transition(pause,"skipped");
          return;
        }
        transition("planned","skipped");
        transition("reserved","skipped");
        transition("dispatched","unconfirmed");
      });
    }
    return true;
  }
  return {edit,tick,listing,today,revokeOwner,generation,issueProof:(token,persistent) => issuer.issue(token,persistent)};
}
