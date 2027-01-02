import { expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { workBridge, workLinks } from "./opc-work-links.mjs";

it("isolates private assignments by main window, workspace, account and unlock",()=>{
  let scope="workspace-one";
  const handlers={};
  const work={list:vi.fn(()=>({companies:[],links:[]})),assign:vi.fn(()=>true)};
  let vault={store:{work}};
  const sender={isLoadingMainFrame:()=>false,send:vi.fn()};
  const event={sender};
  const requireMainWindowSender=vi.fn();
  const changed=workBridge({
    ipcMain:{handle:(key,fn)=>{handlers[key]=fn;}},
    localOnly:(_,fn)=>fn,requireMainWindowSender,toolsWindow:()=>({webContents:sender}),
    workspace:()=>scope,current:()=>vault,
  });
  const list=handlers["opc:work-list"],assign=handlers["opc:work-assign"];
  const target=JSON.stringify(["bot","ken","item"]);
  expect(list({sender:{}})).toBeNull();
  const first=list(event);
  expect(requireMainWindowSender).toHaveBeenCalledWith(event);
  scope=null;
  expect(list(event)).toBeNull();
  expect(assign(event,target,"one",first.revision)).toBe(false);
  scope="workspace-two";
  expect(assign(event,target,"one",first.revision)).toBe(false);
  const next=list(event);
  expect(assign(event,JSON.stringify(["bot","cloud:ken","item"]),"one",next.revision)).toBe(false);
  expect(assign(event,target,"one",next.revision)).toBe(true);
  expect(sender.send).toHaveBeenCalledWith("opc:work-changed");
  expect(assign(event,target,null,next.revision)).toBe(false);
  const locked=list(event);
  expect(next.scopeRevision).not.toBe(first.scopeRevision);
  expect(locked.scopeRevision).toBe(next.scopeRevision);
  expect(locked.revision).not.toBe(next.revision);
  vault=null;
  changed();
  expect(list(event)).toBeNull();
  vault={store:{work}};
  expect(assign(event,target,"one",locked.revision)).toBe(false);
  expect(work.assign.mock.calls).toEqual([["workspace-two",target,"one"]]);
  const refreshed=list(event);
  vault={store:{work:{...work}}};
  expect(assign(event,target,["one","two"],refreshed.revision)).toBe(false);
  const unlocked=list(event);
  expect(assign(event,target,["one","two"],unlocked.revision)).toBe(true);
  expect(work.assign).toHaveBeenLastCalledWith("workspace-two",target,["one","two"]);
  expect(assign(event,target,null,unlocked.revision)).toBe(false);
});

it("migrates the single-link schema and isolates every assignment by owner and workspace",()=>{
  const db=new DatabaseSync(":memory:");
  const first='["bot","same","t"]', second='["group","same","t"]';
  try {
    db.exec(`CREATE TABLE opc_companies(owner TEXT,id TEXT,state TEXT, PRIMARY KEY(owner,id));
      CREATE TABLE opc_work_links(owner TEXT,workspace TEXT,target TEXT,id TEXT,PRIMARY KEY(owner,workspace,target));
      CREATE TRIGGER opc_unlink AFTER DELETE ON opc_companies BEGIN
        DELETE FROM opc_work_links WHERE owner=OLD.owner AND id=OLD.id; END;`);
    for (const owner of ["a","b"]) {
      for (const id of ["x","y"]) db.prepare("INSERT INTO opc_companies VALUES(?,?,?)")
        .run(owner,id,JSON.stringify({profile:{name:owner+id},paused:false}));
      db.prepare("INSERT INTO opc_work_links VALUES(?,?,?,?)").run(owner,"space",first,"x");
    }
    const a=workLinks(db,"a"),b=workLinks(db,"b");
    const original=[{target:first,companyId:"x"}];
    expect(a.list("space").links).toEqual(original);
    expect(a.assign("space",first,["x","y"])).toBe(true);
    expect(a.assign("space",second,["y","x"])).toBe(true);
    expect(a.assign("another",second,"x")).toBe(true);
    const all=a.list("space").links;
    expect(all).toHaveLength(4);
    for (const invalid of [["x","x"],["missing","x"],[1],[null],false,{},undefined]) {
      expect(a.assign("space",first,invalid)).toBe(false);
      expect(a.list("space").links).toEqual(all);
    }
    expect(a.assign("",first,[])).toBe(false);
    expect(a.list(null)).toBeNull();
    expect(b.list("space").links).toEqual(original);
    db.exec("UPDATE opc_companies SET state=json_set(state,'$.paused',1) WHERE owner='a' AND id='x'");
    expect(a.assign("space",first,["y"])).toBe(true);
    expect(a.assign("space",first,["y","x"])).toBe(false);
    expect(a.list("space").links).toHaveLength(3);
    db.exec("UPDATE opc_companies SET state=json_set(state,'$.profile.revoked',1) WHERE owner='a' AND id='x'");
    expect(a.list("space").links).toEqual([{target:first,companyId:"y"},{target:second,companyId:"y"}]);
    expect(a.list("another").links).toEqual([]);
    expect(a.assign("space",first,["x","y"])).toBe(false);
    db.exec("DELETE FROM opc_companies WHERE owner='a' AND id='y'");
    expect(a.list("space")).toEqual({companies:[],links:[]});
    expect(b.list("space").links).toEqual(original);
    expect(db.prepare("SELECT COUNT(*) n FROM opc_work_links WHERE owner='a'").get().n).toBe(0);
  } finally { db.close(); }
});
