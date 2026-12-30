import { workLinks } from "./opc-work-links.mjs";
import { localObjectives } from "./opc-objective.mjs";
import { unlockProfile } from "./opc-profile.mjs";
import { localDrafts } from "./opc-ollama.mjs";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { companyStore } from "../apps/ai-pilot/opc.mjs";
import { profileContext } from "../apps/ai-pilot/opc-memory.mjs";
import { Fault } from "../apps/ai-pilot/ledger.mjs";

export function openLocalCompany(directory, http = fetch, locked = true, skillRoot = join(process.cwd(),"skills")) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!locked) return workspace(join(directory,"companies.sqlite"),http,"desktop");
  let active,closed=false,opening=false;
  return {
    get work(){return !closed && active?.work;},
    close(){closed=true;active?.close();active=undefined;},
    async run(body) {
      const denied={error:"opc_locked"};
      if (closed || opening || !body) return denied;
      if (active) return active.run(body);
      if (body.action!=="unlock") return denied;
      opening=true;
      try {
        const store=body.sample===true ? workspace(join(directory,"companies.sqlite"),http,"desktop") :
          await unlockProfile(directory,body,()=>closed,(owner,save,load,current)=>workspace(":memory:",http,owner,save,load,current,skillRoot));
        if (closed) { store.close();return denied; }
        active=store;
        return {data:{unlocked:true}};
      } catch { return denied; }
      finally { opening=false; }
    },
  };
}

function workspace(file,http,owner,save,load,current,skillRoot) {
  const db = new DatabaseSync(file);
  let company,links,inferring;
  try {
    db.exec("PRAGMA secure_delete=ON");
    company = companyStore(db, { localOnly: true, privateProfile: !!save,
      pendingCompany: (account,id)=>account===owner && inferring?.id===id });
    if (save) links=workLinks(db,owner);
    load?.(db);
  } catch (error) {
    db.close();
    throw error;
  }
  const goals=save && localObjectives(http,execute,skillRoot,(id,workId,includeGoal)=>{
    current();
    return profileContext(db,owner,id,workId,includeGoal);
  });
  const drafts=localDrafts(http,id=>execute({action:"read",id}).data,execute);
  return {
    work:links && {
      list(scope){
        try { current();return links.list(scope); } catch { return null; }
      },
      assign(scope,target,selection){
        try {
          current();
          db.exec("BEGIN IMMEDIATE");
          if (!links.assign(scope,target,selection)) { db.exec("ROLLBACK"); return false; }
          save(db);
          db.exec("COMMIT");
          return true;
        } catch {
          if (db.isTransaction) db.exec("ROLLBACK");
          return false;
        }
      },
    },
    close() { goals?.close(); drafts.close(); db.close(); },
    run(body) {
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          Object.hasOwn(body,"account") || Object.hasOwn(body,"owner")) return { error: "opc_invalid" };
      if (body.action==="localModels") return drafts.models();
      if (!goals && body.action==="localDraft") return drafts.generate(body);
      if (body.action==="localDraft" || (goals && ["kenPlan","kenApprove","kenCorrect","kenMeet","kenLead","kenReport"].includes(body.action))) {
        if (inferring) return {error:"opc_busy"};
        inferring={id:body.id};
        const task=body.action==="localDraft" ? drafts.generate(body) : goals.handle(body);
        return task.finally(()=>{inferring=undefined;});
      }
      if (goals && typeof body.action==="string" && body.action.startsWith("ken") && body.action!=="kenCommit")
        return goals.handle(body);
      return execute(body);
    },
  };
  function execute(body,generated,objective,location,skills) {
    try {
      current?.();
      db.exec("BEGIN IMMEDIATE");
      const before=db.prepare("SELECT total_changes() n").get().n;
      const data = company(owner, body, { freshDraft: true, generated,objective,location,skills });
      if (save && body.action!=="memoryPart" && db.prepare("SELECT total_changes() n").get().n!==before) save(db);
      db.exec("COMMIT");
      return { data };
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      return { error: error instanceof Fault ? error.message : "error" };
    }
  }
}
