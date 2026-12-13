import {managedPlan} from "./opc.mjs";
import {Fault} from "./ledger.mjs";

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
    CREATE TRIGGER IF NOT EXISTS opc_drop_changed_delivery AFTER UPDATE OF state ON opc_companies
      WHEN json_extract(NEW.state,'$.profile') IS NOT json_extract(OLD.state,'$.profile')
      BEGIN DELETE FROM opc_deliveries WHERE owner=OLD.owner AND company=OLD.id; END;
    CREATE TRIGGER IF NOT EXISTS opc_clear_delivery AFTER INSERT ON mobile_history_generations
      BEGIN DELETE FROM opc_deliveries WHERE owner=NEW.owner; END;`);
  const prune=db.prepare("DELETE FROM opc_deliveries WHERE expires<=?");
  const read=db.prepare("SELECT * FROM opc_deliveries WHERE owner=? AND company=?");
  const remove=db.prepare("DELETE FROM opc_deliveries WHERE owner=? AND company=? AND task=?");
  const scope=r=>["opc-delivery-v1",r.company,r.task,r.request,r.expires];
  function pending(owner,id) {
    prune.run(Date.now());
    return read.get(owner,id);
  }
  // Bind an incomplete notice to a distinct purpose. An old reader must never offer it for approval.
  const incompleteScope=r=>[...scope(r),"incomplete"];
  function stage(session,id,profile,{task,request,output,incomplete}) {
    const owner=session.owner;
    const record=company(owner,{action:"read",id});
    if (record.stale || record.profile.revoked || JSON.stringify(record.profile)!==JSON.stringify(profile))
      throw new Fault(409,"opc_changed");
    const expires=Math.min(profile.updatedAt+86400000,
      db.prepare("SELECT expires FROM mobile_sessions WHERE handle=?").get(session.hash).expires);
    const purpose=incomplete ? incompleteScope : scope;
    const sealed=session.seal(purpose({company:id,task,request,expires}),output);
    db.prepare("INSERT INTO opc_deliveries VALUES(?,?,?,?,?,?,?)").run(owner,id,session.hash,task,request,expires,sealed);
  }
  function restore(session,record,ken) {
    const {owner}=session;
    const {id,revision}=record;
    const row=pending(owner,id);
    if (!row || row.session!==session.hash || record.paused || record.stale || record.profile.revoked ||
        record.plan || record.tasks.some(t=>t.ken)) return;
    const receipt=ken.receipt(owner,id,row.task,row.request);
    if (!receipt) return;
    let delivery;
    try { delivery={output:session.open(scope(row),row.sealed)}; }
    catch {
      try { delivery={output:session.open(incompleteScope(row),row.sealed),incomplete:true}; }
      catch { throw new Fault(409,"opc_changed"); }
    }
    company(owner,{action:managedPlan,id,revision,result:{...receipt,...delivery}});
    remove.run(owner,id,row.task);
    return true;
  }
  return {pending,stage,restore,delivered:(owner,id,task)=>remove.run(owner,id,task)};
}
