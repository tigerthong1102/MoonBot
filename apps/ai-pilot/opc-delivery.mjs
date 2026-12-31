import {deliveryContextCurrent,matchesKenTurn} from "./opc-ken-turn.mjs";
import {approvedRevision} from "./opc-memory.mjs";
import {managedPlan} from "./opc.mjs";
import {digest,Fault} from "./ledger.mjs";

function withdrawnDependency(db,owner,id) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='opc_delivery_dependencies'").get()) return;
  const row=db.prepare(
    "SELECT i.* FROM opc_delivery_dependencies i JOIN opc_deliveries d USING(owner,company,task,request) "+
    "WHERE i.owner=? AND i.company=? AND d.expires>?").get(owner,id,Date.now());
  if (!row) return;
  if (row.memory!==(approvedRevision(db,owner,id) ?? null)) return row;
  if (!row.draft && !row.outcome) return;
  const {state}=db.prepare("SELECT state FROM opc_companies WHERE owner=? AND id=?").get(owner,id);
  const record=JSON.parse(state);
  for (const task of record.tasks) if (task.kind==="brief" && task.ken===true) task.kind="ken";
  const after=record.tasks.find(task=>task.ken)?.id;
  if (!after || (row.draft && row.draft!==digest(after)) || (row.outcome && row.outcome!==digest(after)) ||
      !deliveryContextCurrent(record,{after,contextFrom:row.draft && after,outcomeFrom:row.outcome && after})) return row;
}

function retireInvalidated(db,owner,id,ken) {
  if (!db.isTransaction || !ken?.receipt ||
      !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='opc_delivery_invalidations'").get()) return;
  const row=db.prepare(
    "SELECT i.task,i.request,i.revision FROM opc_delivery_invalidations i "+
    "JOIN opc_deliveries d USING(owner,company,task,request) WHERE i.owner=? AND i.company=? AND d.expires>?")
    .get(owner,id,Date.now()) ?? withdrawnDependency(db,owner,id);
  if (!row || !ken.receipt(owner,id,row.task,row.request)) return;
  db.prepare("UPDATE opc_companies SET revision=revision+1 WHERE owner=? AND id=? AND revision=?")
    .run(owner,id,row.revision);
  db.prepare("DELETE FROM opc_deliveries WHERE owner=? AND company=? AND task=? AND request=?")
    .run(owner,id,row.task,row.request);
  return true;
}

export function pendingMemoryWork(db,pending,getKen) {
  return (owner,id)=>pending(owner,id) && (!retireInvalidated(db,owner,id,getKen()) || pending(owner,id));
}

// Keep an undelivered completion local to the originating mobile session.
// A new receipt can arrive after a restart. Never issue another provider call here.
export function planDelivery(db,company) {
  db.exec(`CREATE TABLE IF NOT EXISTS opc_deliveries(
    owner TEXT NOT NULL, company TEXT NOT NULL, session TEXT NOT NULL,
    task TEXT NOT NULL, request TEXT NOT NULL, expires INTEGER NOT NULL, sealed BLOB NOT NULL,
    PRIMARY KEY(owner,company),
    FOREIGN KEY(owner,company) REFERENCES opc_companies(owner,id) ON DELETE CASCADE,
    FOREIGN KEY(session) REFERENCES mobile_sessions(handle) ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS opc_delivery_expiry ON opc_deliveries(expires);
    CREATE TABLE IF NOT EXISTS opc_delivery_invalidations(
      owner TEXT NOT NULL, company TEXT NOT NULL, task TEXT NOT NULL, request TEXT NOT NULL, revision INTEGER NOT NULL,
      PRIMARY KEY(owner,company),
      FOREIGN KEY(owner,company) REFERENCES opc_deliveries(owner,company) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS opc_delivery_dependencies(
      owner TEXT NOT NULL, company TEXT NOT NULL, task TEXT NOT NULL, request TEXT NOT NULL, revision INTEGER NOT NULL,
      memory TEXT, draft TEXT, outcome TEXT, PRIMARY KEY(owner,company),
      FOREIGN KEY(owner,company) REFERENCES opc_deliveries(owner,company) ON DELETE CASCADE);
    CREATE TRIGGER IF NOT EXISTS opc_drop_changed_delivery AFTER UPDATE OF state ON opc_companies
      WHEN json_extract(NEW.state,'$.profile') IS NOT json_extract(OLD.state,'$.profile')
      BEGIN DELETE FROM opc_deliveries WHERE owner=OLD.owner AND company=OLD.id; END;
    CREATE TRIGGER IF NOT EXISTS opc_clear_delivery AFTER INSERT ON mobile_history_generations
      BEGIN DELETE FROM opc_deliveries WHERE owner=NEW.owner; END;`);
  const prune=db.prepare("DELETE FROM opc_deliveries WHERE expires<=?");
  const read=db.prepare("SELECT * FROM opc_deliveries WHERE owner=? AND company=?");
  const remove=db.prepare("DELETE FROM opc_deliveries WHERE owner=? AND company=? AND task=?");
  const advance=db.prepare("UPDATE opc_companies SET revision=revision+1 WHERE owner=? AND id=? AND revision=?");
  const scope=(r,version="v2")=>["opc-delivery-"+version,r.company,r.task,r.request,r.expires];
  function pending(owner,id) {
    prune.run(Date.now());
    return read.get(owner,id);
  }
  function stage(session,id,quotedRevision,profile,{task,request,output,incomplete,after,question,contextFrom,outcomeFrom,memoryRevision,memorySources}) {
    const owner=session.owner;
    const record=company(owner,{action:"read",id});
    if (record.stale || record.profile.revoked || JSON.stringify(record.profile)!==JSON.stringify(profile))
      throw new Fault(409,"opc_changed");
    const invalidated=memoryRevision!==approvedRevision(db,owner,id) ||
      !deliveryContextCurrent(record,{after,contextFrom,outcomeFrom});
    const payload=invalidated ? {invalidated,quotedRevision,memoryRevision} :
      {quotedRevision,output,incomplete,after,question,contextFrom,outcomeFrom,memoryRevision,memorySources};
    const expires=Math.min(profile.updatedAt+86400000,
      db.prepare("SELECT expires FROM mobile_sessions WHERE handle=?").get(session.hash).expires);
    const sealed=session.seal(scope({company:id,task,request,expires}),JSON.stringify(payload));
    db.prepare("INSERT INTO opc_deliveries VALUES(?,?,?,?,?,?,?)").run(owner,id,session.hash,task,request,expires,sealed);
    if (invalidated) db.prepare("INSERT INTO opc_delivery_invalidations VALUES(?,?,?,?,?)")
      .run(owner,id,task,request,quotedRevision);
    else db.prepare("INSERT INTO opc_delivery_dependencies VALUES(?,?,?,?,?,?,?,?)")
      .run(owner,id,task,request,quotedRevision,memoryRevision ?? null,
        contextFrom ? digest(contextFrom) : null,outcomeFrom ? digest(outcomeFrom) : null);
    return !invalidated;
  }
  function restore(session,record,ken) {
    const {owner}=session;
    const {id,revision}=record;
    const row=pending(owner,id);
    if (!row || record.paused || record.stale || record.profile.revoked || record.plan) return;
    if (row.session!==session.hash) return retireInvalidated(db,owner,id,ken);
    const receipt=ken.receipt(owner,id,row.task,row.request);
    if (!receipt) return;
    let delivery;
    try { delivery=JSON.parse(session.open(scope(row),row.sealed)); }
    catch {
      try { session.open(scope(row,"v1"),row.sealed); }
      catch { throw new Fault(409,"opc_changed"); }
      delivery={incomplete:true,output:record.profile.locale==="vi"
        ? "Không xác minh được kế hoạch cũ đã hoàn tất. Đã giữ lại biên lai và không gọi lại AI."
        : "The earlier plan could not be verified as complete. The receipt was kept without another AI call."};
    }
    const {quotedRevision=revision,...answer}=delivery;
    if (answer.invalidated || answer.memoryRevision!==approvedRevision(db,owner,id) ||
        !deliveryContextCurrent(record,answer)) {
      if (quotedRevision===revision && advance.run(owner,id,revision).changes!==1) throw new Fault(409,"opc_changed");
      remove.run(owner,id,row.task);
      return true;
    }
    if (!matchesKenTurn(record,answer)) return;
    company(owner,{action:managedPlan,id,revision,result:{...receipt,...answer}});
    remove.run(owner,id,row.task);
    return true;
  }
  return {pending,stage,restore,delivered:(owner,id,task)=>remove.run(owner,id,task)};
}
