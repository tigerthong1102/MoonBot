import { randomInt } from "node:crypto";

function validTarget(value) {
  if (typeof value!=="string" || value.length>3200) return false;
  try {
    const ids=JSON.parse(value);
    return Array.isArray(ids) && ids.length===3 && ["bot","group"].includes(ids[0]) &&
      ids.every(id=>typeof id==="string" && id.trim() && id.length<=256 && !/[\p{Cc}\p{Cs}]/u.test(id) && !/^(?:cloud|s[0-9a-f]{8}):(?=.)/.test(id)) &&
      JSON.stringify(ids)===value;
  } catch { return false; }
}

const validScope=value=>typeof value==="string" && value.trim().length>0 && !/[\p{Cc}\p{Cs}]/u.test(value);

function setupLinks(db) {
  const table="CREATE TABLE IF NOT EXISTS opc_work_links("+
    "owner TEXT NOT NULL,workspace TEXT NOT NULL,target TEXT NOT NULL,id TEXT NOT NULL,PRIMARY KEY(owner,workspace,target,id));";
  const legacy=db.prepare("PRAGMA table_info(opc_work_links)").all().some(c=>c.name==="id" && !c.pk);
  if (legacy) {
    db.exec("SAVEPOINT migrate_work_links");
    try {
      db.exec("DROP TRIGGER IF EXISTS opc_unlink; DROP TRIGGER IF EXISTS opc_unlink_revoked;"+
        "ALTER TABLE opc_work_links RENAME TO opc_single_links;"+table+
        "INSERT INTO opc_work_links SELECT owner,workspace,target,id FROM opc_single_links;"+
        "DROP TABLE opc_single_links; RELEASE migrate_work_links");
    } catch (error) {
      db.exec("ROLLBACK TO migrate_work_links; RELEASE migrate_work_links");
      throw error;
    }
  } else db.exec(table);
  db.exec("CREATE TRIGGER IF NOT EXISTS opc_unlink AFTER DELETE ON opc_companies BEGIN "+
    "DELETE FROM opc_work_links WHERE owner=OLD.owner AND id=OLD.id; END;"+
    "CREATE TRIGGER IF NOT EXISTS opc_unlink_revoked AFTER UPDATE OF state ON opc_companies "+
    "WHEN json_extract(NEW.state,'$.profile.revoked')=1 BEGIN "+
    "DELETE FROM opc_work_links WHERE owner=NEW.owner AND id=NEW.id; END;");
}

export function workLinks(db,owner) {
  setupLinks(db);
  const companies=db.prepare("SELECT id,json_extract(state,'$.profile.name') AS name,json_extract(state,'$.paused') AS paused FROM opc_companies "+
    "WHERE owner=? AND COALESCE(json_extract(state,'$.profile.revoked'),0)=0 ORDER BY id");
  const links=db.prepare("SELECT target,id AS companyId FROM opc_work_links WHERE owner=? AND workspace=? ORDER BY target,id");
  const assigned=db.prepare("SELECT id FROM opc_work_links WHERE owner=? AND workspace=? AND target=?");
  const remove=db.prepare("DELETE FROM opc_work_links WHERE owner=? AND workspace=? AND target=? AND id=?");
  const add=db.prepare("INSERT INTO opc_work_links VALUES(?,?,?,?)");
  return {
    list(workspace) {
      if (!validScope(workspace)) return null;
      const visible=companies.all(owner).map(({id,name,paused})=>({id,name,paused:!!paused}));
      const allowed=new Set(visible.map(row=>row.id));
      return {companies:visible,links:links.all(owner,workspace).filter(row=>allowed.has(row.companyId)&&validTarget(row.target))};
    },
    assign(workspace,target,selection) {
      if (!validScope(workspace) || !validTarget(target)) return false;
      const ids=selection===null?[]:Array.isArray(selection)?selection:[selection];
      const visible=new Map(companies.all(owner).map(row=>[row.id,row]));
      if (ids.length>visible.size) return false;
      const next=new Set(ids);
      if (next.size!==ids.length) return false;
      const previous=new Set(assigned.all(owner,workspace,target).map(row=>row.id));
      for (const id of next) {
        const company=visible.get(id);
        if (!company || (company.paused && !previous.has(id))) return false;
      }
      for (const id of previous) if (!next.has(id)) remove.run(owner,workspace,target,id);
      for (const id of next) if (!previous.has(id)) add.run(owner,workspace,target,id);
      return true;
    },
  };
}

export function workBridge({ipcMain,localOnly,requireMainWindowSender,toolsWindow,current,workspace}) {
  let revision=randomInt(1,2**47);
  let lastScope,lastWork,scopeRevision=revision;
  function changed(resetScope=true) {
    revision++;
    if (resetScope) lastScope=lastWork=undefined;
    const win=toolsWindow?.();
    if (win && !win.webContents.isLoadingMainFrame()) win.webContents.send("opc:work-changed");
  }
  function access(event) {
    requireMainWindowSender(event);
    const win=toolsWindow?.();
    if (!win || win.webContents!==event.sender || win.webContents.isLoadingMainFrame()) return null;
    return current()?.store?.work;
  }
  ipcMain.handle("opc:work-list",localOnly("opc:work-list",event=>{
    const work=access(event);
    const scope=work && workspace();
    const result=validScope(scope) && work.list(scope);
    if (!result) {
      lastScope=lastWork=undefined;
      return null;
    }
    if (scope!==lastScope || work!==lastWork) scopeRevision=++revision;
    lastScope=scope;
    lastWork=work;
    return {...result,revision,scopeRevision};
  }));
  ipcMain.handle("opc:work-assign",localOnly("opc:work-assign",(event,target,selection,expected)=>{
    const work=access(event);
    if (!work || work!==lastWork || lastScope!==workspace()) {
      lastScope=lastWork=undefined;
      return false;
    }
    if (revision!==expected || !validTarget(target) || !work.assign(lastScope,target,selection)) return false;
    changed(false);
    return true;
  }));
  return changed;
}
