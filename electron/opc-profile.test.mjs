import {afterEach,expect,it} from "vitest";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomUUID} from "node:crypto";
import {openLocalCompany} from "./opc-store.mjs";

const stores=[],dirs=[];
afterEach(()=>{
  for(const store of stores.splice(0))store.close();
  for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});
});
function fixture(){
  const dir=mkdtempSync(join(tmpdir(),"company-profile-"));
  dirs.push(dir);
  const session=()=>{
    const store=openLocalCompany(dir,undefined,true);
    stores.push(store);
    return store;
  };
  return {session,dir};
}
const record={action:"create",version:0,profile:{version:1,approved:true,locale:"vi",stage:"existing",template:"agency",name:"Test-private-studio",
  goal:"Hai đơn hàng",product:"Menu",audience:"Quán cà phê",source:"Bảng giá",consent:false}};
const login={action:"unlock",name:"studio",passphrase:randomUUID(),create:true};
const list={action:"list"};
it("separates profiles on one OS account and never silently imports shared samples",async()=>{
  const {session,dir}=fixture(),a=session(),b=session(),sample=session();
  expect((await a.run(list)).error).toBe("opc_locked");
  await sample.run({action:"unlock",sample:true});
  await sample.run(record);
  expect((await a.run(login)).data.unlocked).toBe(true);
  expect((await a.run(list)).data.companies).toEqual([]);
  const {id}= (await a.run(record)).data;
  const file=readFileSync(join(dir,"profiles.sqlite"));
  expect(file.includes(record.profile.name)).toBe(false);
  expect(file.includes(login.passphrase)).toBe(false);
  a.close();
  expect((await a.run(list)).error).toBe("opc_locked");
  expect((await b.run({...login,create:false,passphrase:randomUUID()})).error).toBe("opc_locked");
  expect((await b.run(login)).error).toBe("opc_locked");
  await b.run({...login,name:"other"});
  expect((await b.run({action:"read",id})).error).toBe("opc_missing");
  const reopened=session();
  await reopened.run({...login,create:false});
  expect((await reopened.run({action:"read",id})).data.profile.name).toBe(record.profile.name);
});
it("rejects stale writes and protects lock during asynchronous unlock",async()=>{
  const {session}=fixture(),a=session(),b=session(),c=session();
  await a.run(login);
  await b.run({...login,create:false});
  await a.run(record);
  expect((await b.run(record)).error).toBe("opc_changed");
  const waiting=c.run({...login,create:false});
  c.close();
  expect((await waiting).error).toBe("opc_locked");
});

it("locks stale reads, restores an encrypted copy only into an empty profile and refuses tampering",async()=>{
  const {session}=fixture(),a=session(),b=session();
  await a.run(login);
  await b.run({...login,create:false});
  const {id}=(await a.run(record)).data;
  expect((await b.run(list)).error).toBe("opc_changed");
  const {data:backup}=await a.run({action:"backup"});
  expect(backup).not.toContain(record.profile.name);
  expect((await session().run({...login,backup})).error).toBe("opc_locked");
  const restore=fixture().session();
  expect((await restore.run({...login,backup:backup.replace('"version":2','"version":3')})).error).toBe("opc_locked");
  expect((await restore.run({...login,backup})).data.unlocked).toBe(true);
  const restored=(await restore.run({action:"read",id})).data;
  expect(restored.profile.name).toBe(record.profile.name);
  expect(restored.paused && restored.stale).toBe(true);
});
it("does not persist profiles after closing during creation",async()=>{
  const {session}=fixture(),store=session();
  const result=store.run(login);
  store.close();
  expect((await result).error).toBe("opc_locked");
  expect((await session().run(login)).data.unlocked).toBe(true);
});
it("keeps restored drafts stale until re-verification and then accepts only the regenerated template",async()=>{
  const a=fixture().session(),b=fixture().session();
  await a.run(login);
  const {id,revision}=(await a.run(record)).data;
  const original=(await a.run({action:"draft",id,revision,kind:"brief"})).data.tasks[0].id;
  const backup=(await a.run({action:"backup"})).data;
  await b.run({...login,backup});
  let current=(await b.run({action:"read",id})).data;
  const run=(action,task)=>b.run({action,id,revision:current.revision,confirm:id,task});
  current=(await run("resume")).data;
  expect((await run("accept",original)).error).toBe("opc_stale");
  current=(await run("verify")).data;
  expect((await run("accept",original)).error).toBe("opc_changed");
  expect((await run("accept",current.tasks[0].id)).data.tasks[0].status).toBe("accepted");
});
