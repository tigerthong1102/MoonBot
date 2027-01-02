import {approvedRevision,companyMemory,memoryActions,memoryRevision} from "./opc-memory.mjs";
import {companyRegistrations} from "./opc-registration.mjs";
import {changeCompetitors,marketView} from "./opc-competitors.mjs";
import nextCronRuns from "./daily-cron.cjs";
import {compactGoal,goalUsage} from "./opc-ken-history.mjs";
import {outcomeHistory} from "./opc-history.mjs";
import {matchesKenTurn,recordOutcome,textForControlCheck} from "./opc-ken-turn.mjs";
import {businessTypes,isCompanyDraft,roleFor,workKinds} from "./opc-roles.js";
import {hostCapacity,planWork,remaining,requireFresh} from "./opc-work.mjs";
import { reconcileCash } from "./opc-cash.js";
import { nextDaily } from "./mobile-reminders.mjs";
import { draft } from "./opc-drafts.mjs";
import { randomUUID } from "node:crypto";
import { Fault } from "./ledger.mjs";
import {isCompanyLanguage} from "./opc-language.mjs";

const fields = {
  name: 100, goal: 300, source: 200, product: 300, audience: 200,
  priority: 300, deadline: 10, blocker: 300, customer: 120, question: 500,
  quote: 200, brand: 200, performance: 300,
};

function invalid() {
  throw new Fault(400, "opc_invalid");
}

function approved(input, now) {
  if (!input || input.version !== 1 || input.approved !== true ||
      !isCompanyLanguage(input.locale) || !businessTypes.includes(input.template) ||
      !["new","existing"].includes(input.stage) || typeof input.consent !== "boolean") invalid();
  const profile = {version:1, locale:input.locale, template:input.template, stage:input.stage,
    consent:input.consent, updatedAt:now};
  for (const [key,max] of Object.entries(fields)) {
    const value = input[key] ?? "";
    if (typeof value !== "string" || value.length > max || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(textForControlCheck(value))) invalid();
    profile[key] = value.trim();
  }
  if (!profile.name || !profile.source || !profile.goal || !profile.product || !profile.audience) invalid();
  if (profile.template === "custom") {
    const label = input.businessLabel;
    if (typeof label !== "string" || !label.trim() || label.length > 100 ||
        /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(textForControlCheck(label))) invalid();
    profile.businessLabel = label.trim();
  }
  if (input.cash !== undefined && input.cash !== "") {
    const report = reconcileCash(input.cash,input.locale);
    if (report.error) throw new Fault(400,report.error);
    if (typeof input.cashSource !== "string" || !input.cashSource.trim() || input.cashSource.length > 200 ||
        /[\p{Cc}\p{Cf}]/u.test(textForControlCheck(input.cashSource))) invalid();
    profile.cashSource = input.cashSource.trim();
    profile.cash = input.cash;
  } else if (input.cashSource !== undefined && input.cashSource !== "") invalid();
  const date = profile.deadline;
  if (date && (!/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0,10) !== date)) invalid();
  return profile;
}

function following({time,timeZone,weekday},now) {
  if (weekday===undefined) return nextDaily(time,timeZone,now);
  const [hour,minute]=time.split(":").map(Number);
  try {
    return nextCronRuns({type:"cron",expression:minute+" "+hour+" * * "+weekday,timeZone},now,1)[0];
  } catch { invalid(); }
}

function retireObjective(state) {
  const job=state.objective;
  if (!job) return;
  const calls=job.calls.map(c=>c.status==="running"?{...c,status:"unknown"}:c);
  const archived={...job,calls,archivedAt:Date.now()};
  state.previousGoals=[archived,...state.previousGoals??[]];
  while (state.previousGoals.length>5) compactGoal(state,state.previousGoals.pop());
  delete state.objective;
}

function discardObjective(state) {
  const failed=state.objective;
  const previous=state.previousGoals?.[0];
  const restore=(failed?.status==="blocked" || failed?.status==="stopped") && failed.autoTeam && !failed.approvedAt &&
    previous?.status==="accepted" && previous.measurements?.length && failed.replaces===previous.id &&
    failed.goal===previous.goal && (failed.model===previous.model || failed.switchedFrom===previous.model) &&
    (previous.verifiedAt??previous.source)===state.profile.updatedAt && failed.source===state.profile.updatedAt;
  if (restore) state.previousGoals.shift();
  retireObjective(state);
  if (restore) {
    state.objective={...previous};
    delete state.objective.archivedAt;
    state.objective=goalUsage(state).objective??state.objective;
  }
}

function prepare(state,kind,now,origin="manual") {
  const output = draft(kind,state.profile,now);
  const {role,version:roleVersion} = roleFor(kind);
  const plan = state.plan?.kinds.includes(kind) ? {plan:state.plan.id,origin} : {};
  state.tasks.unshift({id:randomUUID(),kind,role,roleVersion,...plan,status:"review",createdAt:now,
    sourceUpdatedAt:state.profile.updatedAt,output,modelCalls:0,providerCostMicros:0});
}

export const managedPlan=Symbol("approved Ken plan");
export const managedSource=Symbol("Ken source record");

const indexPageBytes = 16_384;
const companyKey = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

function indexPage(rows, version) {
  const companies = [];
  let bytes = Buffer.byteLength(JSON.stringify({version,companies,nextAfter:"0".repeat(36),reviewOnly:true,profileAccess:true}));
  for (const row of rows) {
    bytes += Buffer.byteLength(JSON.stringify(row)) + (companies.length ? 1 : 0);
    if (bytes > indexPageBytes) {
      if (!companies.length) invalid();
      return {version,companies,nextAfter:companies.at(-1).id};
    }
    companies.push(row);
  }
  return {version,companies};
}

export function companyStore(db, {localOnly = false, privateProfile = false, pendingCompany, pendingMemory = pendingCompany} = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS opc_companies(
      owner TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL, state TEXT NOT NULL,
      PRIMARY KEY(owner,id));
    CREATE TABLE IF NOT EXISTS opc_versions(owner TEXT PRIMARY KEY, version INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS opc_index_edits(owner TEXT PRIMARY KEY, edits INTEGER NOT NULL);
    CREATE TRIGGER IF NOT EXISTS opc_index_edited AFTER UPDATE OF revision,state ON opc_companies
    WHEN OLD.revision IS NOT NEW.revision OR json_extract(OLD.state,'$.profile.name') IS NOT json_extract(NEW.state,'$.profile.name')
    BEGIN
      INSERT INTO opc_index_edits VALUES(NEW.owner,1) ON CONFLICT(owner) DO UPDATE SET edits=edits+1;
    END;
    CREATE TRIGGER IF NOT EXISTS opc_index_retired AFTER DELETE ON opc_versions BEGIN
      DELETE FROM opc_index_edits WHERE owner=OLD.owner;
    END;
  `);
  if (!localOnly) db.exec(`
    CREATE TRIGGER IF NOT EXISTS opc_retire AFTER INSERT ON account_deletions BEGIN
      DELETE FROM opc_companies WHERE owner=NEW.owner;
      DELETE FROM opc_versions WHERE owner=NEW.owner;
    END;
  `);
  const registration = !localOnly || privateProfile ? companyRegistrations(db) : null;
  const memory = registration && companyMemory(db,pendingMemory);
  const protectedRecord = registration && db.prepare("SELECT revision FROM opc_registrations WHERE owner=? AND id=? AND data IS NOT NULL");
  const history = outcomeHistory(db);
  const list = db.prepare("SELECT id,revision,json_extract(state,'$.profile.name') AS name FROM opc_companies WHERE owner=? AND id>? ORDER BY id");
  const hasKey = db.prepare("SELECT 1 FROM opc_companies WHERE owner=? AND id=?");
  const read = db.prepare("SELECT revision,state FROM opc_companies WHERE owner=? AND id=?");
  const version = db.prepare("SELECT version FROM opc_versions WHERE owner=?");
  const edits = db.prepare("SELECT edits FROM opc_index_edits WHERE owner=?");
  const bump = db.prepare("INSERT INTO opc_versions VALUES(?,1) ON CONFLICT(owner) DO UPDATE SET version=version+1");
  return function company(owner, body, {freshDraft=false,hosted=false,occurrence,generated,objective,location,skills,profilesOnly=false}={}) {
    if (generated && (!localOnly || body.action!=="draft")) invalid();
    if (localOnly && (hosted || occurrence)) invalid();
    if (!db.isTransaction) throw new Error("Company operation requires a transaction");
    const {action,id,revision} = body;
    const now = Date.now();
    const currentVersion = () => version.get(owner)?.version ?? 0;
    function index() {
      return {version:currentVersion(), companies:list.all(owner,"")};
    }
    if (action === "list" && body.paged !== undefined) {
      if (body.paged !== true) invalid();
      const version = currentVersion() + (edits.get(owner)?.edits ?? 0);
      if (body.after !== undefined) {
        if (typeof body.after !== "string" || !companyKey.test(body.after) || !Number.isSafeInteger(body.version)) invalid();
        if (body.version !== version || !hasKey.get(owner,body.after)) throw new Fault(409,"opc_changed");
      } else if (body.version !== undefined) invalid();
      return indexPage(list.iterate(owner,body.after ?? ""),version);
    }
    if (action === "list") return index();
    if (action === "create") {
      if (body.version !== currentVersion()) throw new Fault(409,"opc_changed");
      const key = randomUUID();
      const state = {profile:approved(body.profile,now),paused:false,history:[],tasks:[]};
      db.prepare("INSERT INTO opc_companies VALUES(?,?,1,?)").run(owner,key,JSON.stringify(state));
      bump.run(owner);
      return {id:key,revision:1,...state,renameAvailable:true,...(registration ? {registrationAvailable:true}:{})};
    }
    if (typeof id !== "string" || id.length !== 36) invalid();
    const row = read.get(owner,id);
    if (!row) throw new Fault(404,"opc_missing");
    const state = JSON.parse(row.state);
    if (action==="privateExport") {
      if (!registration || !memory || state.profile.revoked) throw new Fault(403,"opc_disabled");
      if (Object.hasOwn(body,"key")) return memory(owner,{...body,action:"memoryFile"},state,true);
      const legal=registration(owner,{id,action:"registrationRead"},state);
      return memory(owner,{...body,action:"memoryList"},state,true,legal);
    }
    if (memoryActions.has(action)) {
      if (!memory) throw new Fault(403,"opc_disabled");
      return memory(owner,body,state,profilesOnly);
    }
    if (action === "registrationRead" || action === "registrationSave") {
      if (!registration) throw new Fault(403,"opc_disabled");
      return registration(owner,body,state);
    }
    for (const task of state.tasks) {
      if (task.kind==="brief" && task.ken===true) task.kind="ken";
    }
    const canRename = () => !state.profile.revoked && !state.plan && !state.objective && !state.schedule &&
      !state.tasks.length && !pendingCompany?.(owner,id);
    const registrationRevision = protectedRecord?.get(owner,id)?.revision;
    const memoryStamp=memory ? memoryRevision(db,owner,id) : undefined;
    const view = current => ({id,revision:current,...state,...(!state.profile.revoked && memoryStamp ? {memoryRevision:memoryStamp} : {}),renameAvailable:canRename(),
      tasks:action===managedSource ? state.tasks : state.tasks.map(({memorySources:_memorySources,...task})=>task),
      ...(!state.profile.revoked && registrationRevision ? {registrationRevision} : {}),...(registration && !state.profile.revoked ? {registrationAvailable:true}:{}),...marketView(state,now),...(localOnly?goalUsage(state):{}),...history.summary(owner,id),...(state.plan ? {workLimit:hostCapacity(),remaining:remaining(state)} : {}),stale:now-state.profile.updatedAt >= 86400000});
    if (state.profile.revoked) delete state.skills;
    if (action === "read" || action===managedSource) return view(row.revision);
    if (action === "visit") {
      const plan = state.schedule;
      if (!plan || plan.inactive || state.paused || state.profile.revoked || now < plan.nextAt) return view(row.revision);
      if (plan.hosted && (!occurrence || occurrence.schedule!==plan.id || occurrence.due!==plan.nextAt)) return view(row.revision);
      const due=plan.nextAt;
      plan.nextAt = following(plan,now);
      const age=now-state.profile.updatedAt;
      let status="unchanged";
      if (!Number.isFinite(age) || age<0 || age>=86400000) status="stale";
      else if (!state.tasks.some(task=>task.kind==="brief" && task.sourceUpdatedAt===state.profile.updatedAt)) {
        history.archive(owner,id,state.tasks.filter(task=>task.kind==="brief"),now);
        state.tasks=state.tasks.filter(task=>task.kind!=="brief");
        prepare(state,"brief",now,"schedule");
        status="prepared";
      }
      if (plan.hosted) {
        const event={schedule:plan.id,due,checkedAt:now,status};
        if (status==="prepared") {
          event.task=state.tasks[0].id;
          state.tasks[0].occurrence={schedule:plan.id,due};
        }
        state.checks=[event,...(state.checks ?? [])].slice(0,32);
      }
      db.prepare("UPDATE opc_companies SET state=?,revision=revision+1 WHERE owner=? AND id=? AND revision=?")
        .run(JSON.stringify(state),owner,id,row.revision);
      return view(row.revision+1);
    }
    if (action === "work" || action === "cancelPlan") {
      if (!state.plan || state.plan.id!==body.plan || state.plan.version!==1) throw new Fault(409,"opc_changed");
      if (action === "work") {
        requireFresh(state,now);
        if (!state.plan.kinds.includes(body.kind) || state.plan.limitMicros!==0) invalid();
        if (!remaining(state).includes(body.kind)) return {kind:body.kind,revision:row.revision};
        prepare(state,body.kind,now,"plan");
      } else delete state.plan;
      db.prepare("UPDATE opc_companies SET state=?,revision=revision+1 WHERE owner=? AND id=? AND revision=?")
        .run(JSON.stringify(state),owner,id,row.revision);
      return action==="work" ? {kind:body.kind,revision:row.revision+1} : view(row.revision+1);
    }
    if (revision !== row.revision) throw new Fault(409,"opc_changed");
    if (action === "delete" || action === "revoke") {
      if (body.confirm !== id) invalid();
      if (body.registrationRevision !== registrationRevision || body.memoryRevision !== memoryStamp) throw new Fault(409,"opc_changed");
    }
    if (action === "delete") {
      db.prepare("DELETE FROM opc_companies WHERE owner=? AND id=?").run(owner,id);
      bump.run(owner);
      return index();
    }
    if (action === "rename") {
      if (!canRename()) throw new Fault(409,"opc_changed");
      if (Object.keys(body).some(k=>!["action","id","account","historyGeneration","revision","name"].includes(k)) ||
          typeof body.name !== "string" || body.name.length>fields.name || !body.name.trim() ||
          /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(textForControlCheck(body.name))) invalid();
      if (body.name.trim() !== state.profile.name) delete state.location;
      state.profile.name=body.name.trim();
    } else if (["competitorArea","competitorAdd","competitorNote","competitorRemove"].includes(action)) {
      changeCompetitors(state,body,now);
    } else if (action==="kenSkillsCommit") {
      if (!localOnly || !Array.isArray(skills) || state.profile.revoked || state.objective) invalid();
      state.skills=skills;
    } else if (action==="kenLocationCommit") {
      if (!localOnly || !location || state.profile.revoked || state.objective) invalid();
      state.location=location;
    } else if (action==="kenCommit") {
      if (!localOnly || objective===undefined) invalid();
      if (objective===null) discardObjective(state);
      else {
        if (state.objective && objective.replaces===state.objective.id && objective.id!==state.objective.id) retireObjective(state);
        state.objective=objective;
      }
    } else if (action === "plan") {
      state.plan = planWork(state,body,now);
    } else if (action==="kenOutcome") {
      requireFresh(state,now);
      if (localOnly) invalid();
      recordOutcome(state,body);
    } else if (action===managedPlan) {
      requireFresh(state,now);
      if (localOnly || state.plan || !matchesKenTurn(state,body.result)) invalid();
      if (body.result.memoryRevision!==approvedRevision(db,owner,id)) throw new Fault(409,"opc_changed");
      state.tasks.unshift({...body.result,kind:"ken",role:"chief",roleVersion:1,
        status:body.result.incomplete?"rejected":"review",createdAt:now,sourceUpdatedAt:state.profile.updatedAt});
    } else if (action === "replace") {
      const profile = approved(body.profile,now);
      if (state.profile.cash && body.profile.cash === undefined) invalid();
      if (profile.customer !== state.profile.customer && state.profile.customer) {
        for (const key of ["question","quote"]) {
          if (profile[key] && profile[key] === state.profile[key] && body.reviewedFor?.[key] !== profile.customer)
            invalid();
        }
      }
      const changedContact = ["customer","question","source"].some(key => profile[key] !== state.profile[key]);
      if (profile.consent && (changedContact || !state.profile.consent) &&
          (!profile.customer || body.consentFor !== profile.customer)) invalid();
      if (profile.cash === state.profile.cash && Object.entries(profile).every(([key,value]) => key === "updatedAt" || value === state.profile[key]))
        return view(revision);
      if (state.tasks.length && body.clearTasks !== true) invalid();
      history.archive(owner,id,state.tasks,now);
      state.history = [state.profile,...state.history].slice(0,4);
      if (state.profile.name!==profile.name) delete state.location;
      if (profile.goal!==state.profile.goal) state.memoryGoalId="goal:"+randomUUID();
      state.profile = profile;
      retireObjective(state);
      delete state.plan;
      state.tasks = [];
    } else if (action === "revoke") {
      const {name,locale,stage,template} = state.profile;
      state.profile = {name,locale,stage,template,version:1,revoked:true};
      delete state.plan;
      state.tasks = [];
      delete state.checks;
      delete state.objective;
      delete state.previousGoals;
      delete state.olderGoalUsage;
      delete state.location;
      delete state.skills;
      delete state.competitors;
      delete state.marketArea;
      history.clear(owner,id);
      state.history = [];
      delete state.schedule;
      state.paused = true;
    } else if (action === "pause" || action === "resume") {
      if (state.profile.revoked && action === "resume") invalid();
      if (action === "pause") delete state.plan;
      state.paused = action === "pause";
    } else if (action === "verify") {
      if (state.paused || state.profile.revoked || body.confirm !== id) invalid();
      if (now - state.profile.updatedAt < 86400000) throw new Fault(409,"opc_changed");
      delete state.plan;
      const current=state.objective;
      if (current?.status==="accepted" && (current.verifiedAt??current.source)===state.profile.updatedAt)
        current.verifiedAt=now;
      else retireObjective(state);
      state.profile.updatedAt = now;
      for (const task of state.tasks) {
        if (task.ken) {
          if (task.status === "review") task.sourceUpdatedAt = now;
          continue;
        }
        if (task.status !== "review" || !workKinds.includes(task.kind)) continue;
        if (task.local) {
          task.verifiedAt=now;
          continue;
        }
        history.archive(owner,id,[task],now);
        delete task.plan;
        delete task.occurrence;
        delete task.verifiedAt;
        delete task.origin;
        task.id = randomUUID();
        task.createdAt = task.sourceUpdatedAt = now;
        task.output = draft(task.kind,state.profile,now);
        task.role = roleFor(task.kind).role;
        task.roleVersion = roleFor(task.kind).version;
      }
    } else if (action === "schedule") {
      const {time,timeZone} = body;
      if (state.paused || state.profile.revoked || body.confirm !== id ||
          typeof time !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) ||
          typeof timeZone !== "string" || !timeZone || timeZone.length > 80) invalid();
      if (body.hosted && !hosted) invalid();
      const weekday = body.weekday;
      if (weekday!==undefined && (!hosted || !Number.isInteger(weekday) || weekday<0 || weekday>6)) invalid();
      const nextAt = following({time,timeZone,weekday},now);
      if (!Number.isSafeInteger(nextAt) || nextAt <= now) invalid();
      state.schedule = {time,timeZone,nextAt,approvedAt:now,...(hosted ? {hosted:true,id:randomUUID(),weekday} : {})};
    } else if (action === "unschedule") {
      delete state.schedule;
    } else if (action === "draft") {
      if (freshDraft) requireFresh(state,now);
      if (state.paused || state.profile.revoked) throw new Fault(409,"opc_paused");
      if (!workKinds.includes(body.kind)) invalid();
      if (state.tasks.some(task => task.kind === body.kind)) return view(revision);
      prepare(state,body.kind,now);
      if (generated) Object.assign(state.tasks[0],generated);
    } else if (action === "measure") {
      const task = state.tasks.find(item => item.id === body.task);
      if (!task || task.status === "review") throw new Fault(409,"opc_changed");
      const {manualMinutes,spentMinutes,corrected} = body;
      const minutes = value => Number.isSafeInteger(value) && value >= 0 && value <= 1440;
      if (!minutes(spentMinutes) || typeof corrected !== "boolean") invalid();
      if (task.status === "accepted" ? !minutes(manualMinutes) : manualMinutes !== null) invalid();
      task.measurement = {manualMinutes,spentMinutes,corrected,updatedAt:now};
    } else if (action === "accept" || action === "reject") {
      const task = state.tasks.find(item => item.id === body.task);
      if (!task || !isCompanyDraft(task) || task.status !== "review") throw new Fault(409,"opc_changed");
      if (action==="accept" && task.local && body.checkedFacts!==true) invalid();
      const verified=task.verifiedAt ?? task.sourceUpdatedAt;
      if (action === "accept" && (now < verified || now-verified >= 86400000))
        throw new Fault(409,"opc_stale");
      task.status = action === "accept" ? "accepted" : "rejected";
      task.reviewedAt = now;
    } else invalid();
    db.prepare("UPDATE opc_companies SET state=?,revision=revision+1 WHERE owner=? AND id=? AND revision=?")
      .run(JSON.stringify(state),owner,id,revision);
    return view(revision+1);
  };
}
