import { randomUUID } from "node:crypto";
import { digest, Fault } from "./ledger.mjs";

export const GROUP_CONSENT_VERSION = "group-managed-ai-v2";
export const groupUUID = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
function tablePresent(db,name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}
export function groupThreadsPresent(db) {
  return tablePresent(db,"mobile_account_group_threads");
}
export function groupThread(db,owner,thread) {
  return typeof thread==="string" && groupThreadsPresent(db) && !!db.prepare(
    "SELECT 1 FROM mobile_account_group_threads WHERE owner=? AND thread=? COLLATE NOCASE"
  ).get(owner,thread);
}
export function groupReference(db,owner,id) {
  if (typeof id!=="string" || !groupThreadsPresent(db)) return false;
  if(groupThread(db,owner,id)||db.prepare(`SELECT 1 FROM mobile_turns t JOIN mobile_account_group_threads g
    ON g.owner=t.owner AND g.thread=t.thread WHERE t.owner=? AND t.id=? COLLATE NOCASE`).get(owner,id))return true;
  // Snapshot readers can encounter an older/partial schema. The existing
  // group-thread map alone is enough to withhold its rows; do not require
  // future speaker or handoff tables to be present.
  if(tablePresent(db,"mobile_account_group_turns")&&db.prepare("SELECT 1 FROM mobile_account_group_turns WHERE owner=? AND id=? COLLATE NOCASE").get(owner,id))return true;
  return tablePresent(db,"mobile_handoff_attempts")&&!!db.prepare(`
    SELECT 1 FROM mobile_handoff_attempts h JOIN mobile_turns t ON t.owner=h.owner AND t.id=h.source
      JOIN mobile_account_group_threads g ON g.owner=t.owner AND g.thread=t.thread
      WHERE h.owner=? AND (h.id=? COLLATE NOCASE OR h.source=? COLLATE NOCASE) LIMIT 1`).get(owner,id,id);
}
export function installGroupAuthority(ledger, metadataPreview, conversationEnabled) {
  const {db}=ledger, enabled=metadataPreview===true && conversationEnabled===true;
  const tx=work=>db.isTransaction?work():ledger.tx(work);
  db.exec(`
    -- Session-wide v2 grants from private predecessors have no room binding.
    -- Never migrate them. Erasing history removes authority with its thread.
    CREATE TABLE IF NOT EXISTS mobile_account_group_scoped_consent(
      session TEXT NOT NULL REFERENCES mobile_sessions(handle) ON DELETE CASCADE,
      owner TEXT NOT NULL,group_id TEXT NOT NULL,thread TEXT NOT NULL,version TEXT NOT NULL,
      revision TEXT NOT NULL UNIQUE,grant_id TEXT UNIQUE,changed_at INTEGER NOT NULL,
      PRIMARY KEY(session,owner,group_id,thread,version),
      FOREIGN KEY(owner,group_id) REFERENCES mobile_account_group_threads(owner,group_id) ON DELETE CASCADE,
      FOREIGN KEY(owner,thread) REFERENCES mobile_account_group_threads(owner,thread) ON DELETE CASCADE);
    CREATE TRIGGER IF NOT EXISTS sb_group_thread_no_legacy_membership_insert
      BEFORE INSERT ON mobile_native_task_groups WHEN EXISTS(
        SELECT 1 FROM mobile_account_group_threads g WHERE g.owner=NEW.owner AND
        (g.thread=NEW.thread COLLATE NOCASE OR g.thread=NEW.bot COLLATE NOCASE))
      BEGIN SELECT RAISE(ABORT,'account_group_thread'); END;
    CREATE TRIGGER IF NOT EXISTS sb_group_thread_no_legacy_membership_update
      BEFORE UPDATE ON mobile_native_task_groups WHEN EXISTS(
        SELECT 1 FROM mobile_account_group_threads g WHERE g.owner=NEW.owner AND
        (g.thread=NEW.thread COLLATE NOCASE OR g.thread=NEW.bot COLLATE NOCASE))
      BEGIN SELECT RAISE(ABORT,'account_group_thread'); END;
    CREATE TRIGGER IF NOT EXISTS sb_group_thread_no_existing_legacy_membership
      BEFORE INSERT ON mobile_account_group_threads WHEN EXISTS(
        SELECT 1 FROM mobile_native_task_groups g WHERE g.owner=NEW.owner AND
        (g.thread=NEW.thread COLLATE NOCASE OR g.bot=NEW.thread COLLATE NOCASE))
      BEGIN SELECT RAISE(ABORT,'account_group_thread'); END;
  `);
  const capability=metadataPreview===true?{metadataPreview:true,...(enabled?{groupConsentVersion:GROUP_CONSENT_VERSION,groupConsentScope:"group"}:{})}:{};
  function guard(owner,path,body,method) {
    if (/^\/api\/(?:account-agents|account-groups|account-group-consent)(?:\/|$)/.test(path)) {
      if (metadataPreview===true && (
        (["/api/account-agents","/api/account-groups"].includes(path)&&["GET","POST"].includes(method)) ||
        (enabled&&method==="GET"&&/^\/api\/account-groups\/[\da-fA-F-]{36}\/(messages|export)$/.test(path)) ||
        (enabled&&["GET","POST"].includes(method)&&/^\/api\/account-groups\/[\da-fA-F-]{36}\/consent$/.test(path)) ||
        (enabled&&method==="POST"&&/^\/api\/account-groups\/[\da-fA-F-]{36}\/(messages|interrupt)$/.test(path))
      )) return;
      throw new Fault(404,"not_found");
    }
    const route=/^\/api\/(?:bots|threads)\/([\da-fA-F-]{36})\/[^/]+(?:\/([\da-fA-F-]{36}))?$/.exec(path);
    const raw=["/mobile/send","/mobile/sync","/mobile/history","/mobile/delete","/mobile/rename",
      "/mobile/provider/use-wallet","/mobile/desktop-draft","/mobile/desktop-status"].includes(path);
    if (!route&&!raw) return;
    for (const id of [route?.[1],route?.[2],body?.thread,body?.threadId,body?.source,body?.id,body?.sendId,body?.turnId])
      if (groupReference(db,owner,id)) throw new Fault(404,"not_found");
  }
  function requireConsent(owner,session,groupId,thread,grantId) {
    ledger.requireOpen(owner);
    if(!enabled || session.owner!==owner || !groupUUID(grantId) ||
      !db.prepare(`SELECT 1 FROM mobile_account_group_scoped_consent c JOIN mobile_sessions ms ON ms.handle=c.session
        WHERE c.session=? AND c.owner=? AND c.group_id=? AND c.thread=? AND c.version=? AND c.grant_id=? AND ms.owner=c.owner AND ms.expires>?
        AND NOT EXISTS (SELECT 1 FROM mobile_pending_logout p WHERE p.session=c.session)`)
        .get(session.hash,owner,groupId,thread,GROUP_CONSENT_VERSION,grantId,Date.now()))
      throw new Fault(403,"group_consent_required");
  }
  function consent(owner,session,groupId,thread,method,body) {
    ledger.requireOpen(owner);
    if(!enabled)throw new Fault(404,"not_found");
    if(method==="POST"&&(!body||Object.keys(body).some(k=>!["account","version","revision","accepted"].includes(k))||
      body.account!==owner||body.version!==GROUP_CONSENT_VERSION||typeof body.accepted!=="boolean"||!groupUUID(body.revision)))
      throw new Fault(400,"invalid_group_consent");
    const current=tx(()=>{
      if(session.owner!==owner || !db.prepare(`SELECT 1 FROM mobile_sessions WHERE handle=? AND owner=? AND expires>?
        AND NOT EXISTS (SELECT 1 FROM mobile_pending_logout WHERE session=?)`).get(session.hash,owner,Date.now(),session.hash))
        throw new Fault(401,"signed_out");
      if(!db.prepare("SELECT 1 FROM mobile_account_group_threads WHERE owner=? AND group_id=? AND thread=?")
          .get(owner,groupId,thread))throw new Fault(409,"group_changed");
      const key=[session.hash,owner,groupId,thread,GROUP_CONSENT_VERSION];
      const prior=db.prepare(`SELECT revision,grant_id FROM mobile_account_group_scoped_consent
        WHERE session=? AND owner=? AND group_id=? AND thread=? AND version=?`).get(...key);
      if(method==="GET"){
        if(prior)return prior;
        const revision=randomUUID();
        db.prepare(`INSERT INTO mobile_account_group_scoped_consent
          (session,owner,group_id,thread,version,revision,grant_id,changed_at) VALUES(?,?,?,?,?,?,NULL,?)`)
          .run(...key,revision,Date.now());
        return {revision,grant_id:null};
      }
      if(!prior||prior.revision!==body.revision)throw new Fault(409,"group_consent_changed");
      const revision=randomUUID(),grant=body.accepted?randomUUID():null;
      if(db.prepare(`UPDATE mobile_account_group_scoped_consent SET revision=?,grant_id=?,changed_at=?
        WHERE session=? AND owner=? AND group_id=? AND thread=? AND version=? AND revision=?`).run(revision,grant,Date.now(),...key,body.revision).changes!==1)
        throw new Fault(409,"group_consent_changed");
      return {revision,grant_id:grant};
    });
    return {account:owner,groupId,version:GROUP_CONSENT_VERSION,revision:current.revision,accepted:!!current.grant_id,
      ...(current.grant_id?{grantId:current.grant_id}:{})};
  }
  function fingerprint(bounded,run) {
    return digest(JSON.stringify(["mobile-account-group-v1",run.groupId,run.threadId,run.responderId,digest(JSON.stringify(bounded))]));
  }
  return {enabled,capability,guard,requireConsent,consent,fingerprint};
}
