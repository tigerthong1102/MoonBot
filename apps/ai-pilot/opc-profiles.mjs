import { memoryActions } from "./opc-memory.mjs";
import { Fault } from "./fault.mjs";

export const profileActions = new Set([...memoryActions,"export","privateExport","list","read","create","rename","verify","replace","registrationRead","registrationSave","pause","resume","revoke","delete"]);
export const profileManagement = new Set([...memoryActions,"create","rename","registrationRead","registrationSave"]);
export const browserProfileManagement = new Set([...profileManagement,"list","read","replace","verify","pause","resume"]);
const nativeProfiles = new Set([...memoryActions,"list","read","create","rename","registrationRead","registrationSave","pause","resume"]);
const profileChanges = new Set(["rename","replace","verify","pause","resume"]);

export function pendingCompanyWork(db) {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?");
  const delivery = table.get("opc_deliveries") &&
    db.prepare("SELECT 1 FROM opc_deliveries WHERE owner=? AND company=? AND expires>? LIMIT 1");
  const holds = ["ai_ken_plans","opc_attribution"].filter(name=>table.get(name)).map(name=>
    db.prepare("SELECT 1 FROM "+name+" p JOIN requests r ON p.owner=r.owner AND p.request=r.id "+
      "WHERE p.owner=? AND p.company=? AND r.state='held' LIMIT 1"));
  return (owner,id)=>!!delivery?.get(owner,id,Date.now()) || holds.some(statement=>statement.get(owner,id));
}

export function companyProfiles(db,company,pendingKen) {
  const pending = pendingCompanyWork(db);
  const scheduled = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='opc_authorizations'").get() &&
    db.prepare("SELECT 1 FROM opc_authorizations WHERE owner=? AND company=? LIMIT 1");
  const removeProof=scheduled &&
    db.prepare("DELETE FROM opc_authorizations WHERE owner=? AND company=?");
  function canEdit(owner,record) {
    return !record.profile.revoked && !record.plan && !record.objective && !record.schedule &&
      record.tasks.length === 0 && !pendingKen?.(owner,record.id) &&
      !pending(owner,record.id) && !scheduled?.get(owner,record.id);
  }

  return function profiles(owner,body,native) {
    const {action,id} = body;
    if (!(native ? nativeProfiles : profileActions).has(action)) throw new Fault(403,"opc_disabled");
    if (action==="export") {
      if (!Object.keys(body).every(k=>["action","id","account","historyGeneration"].includes(k))) throw new Fault(400,"opc_invalid");
      return company(owner,{action:"read",id});
    }
    if (profileChanges.has(action)) {
      const before = company(owner,{action:"read",id});
      if (before.revision !== body.revision) throw new Fault(409,"opc_changed");
      if (!canEdit(owner,before)) throw new Fault(409,"opc_locked");
    }
    const record = company(owner,body,{profilesOnly:true});
    if (action==="revoke" || action==="delete") removeProof?.run(owner,id);
    if (action === "list" || action === "delete") {
      const index = {...record,profilesOnly:true};
      if (body.paged && Buffer.byteLength(JSON.stringify(index)) > 16384)
        throw new Fault(503,"opc_unavailable");
      return index;
    }
    if (memoryActions.has(action) || action==="privateExport" || action === "registrationRead" || action === "registrationSave") return record;
    const {profile,paused,revision,stale=false} = record;
    const editable = canEdit(owner,record);
    const capabilities = {profilesOnly:true,renameAvailable:editable && record.renameAvailable === true,
      editAvailable:editable,verifyAvailable:editable && !paused,pauseAvailable:editable,
      ...(record.registrationAvailable && !profile.revoked ? {registrationAvailable:true} : {})};
    const core = {id:record.id,revision,paused,stale,...capabilities,tasks:[]};
    if (!native) return {...core,profile,history:record.history,hostedAvailable:false,
      ...(record.memoryRevision ? {memoryRevision:record.memoryRevision} : {}),
      ...(record.registrationRevision ? {registrationRevision:record.registrationRevision} : {})};
    const {name,locale,goal,priority,deadline,blocker,source,updatedAt,revoked=false} = profile;
    const business = revoked ? {} : {template:profile.template,businessLabel:profile.businessLabel};
    return {...core,...business,name,locale,goal,priority,deadline,blocker,source,updatedAt,revoked,
      hasRemaining:false,available:[]};
  };
}
