import {afterEach,beforeEach,expect,it} from "vitest";
import {startMobileFixture} from "./mobile-chat-fixture.mjs";

const profile={version:1,approved:true,locale:"vi",stage:"existing",template:"agency",name:"Studio",
  goal:"Ký hợp đồng",product:"Thiết kế",audience:"Quán cà phê",source:"Bảng giá",consent:false};
let f,web,phone;
beforeEach(async()=>{
  f=await startMobileFixture();
  f.settings.opcOwners=["alice"];
  web=await f.login("alice");
  const email="alice@example.test";
  await f.call("/code",null,{email});
  const {token}=await (await f.call("/login",null,{client:"companion",email,otp:"12345678"})).json();
  phone=(body,stamp="0")=>fetch(f.url+(body?"/api/opc":"/api/today?since=0"),{
    method:body?"POST":"GET",headers:{authorization:"Bearer "+token,"content-type":"application/json",...(stamp===null?{}:{"x-startupbot-history-generation":stamp})},
    body:body && JSON.stringify({account:"alice",...body}),
  });
});
afterEach(async()=>f.close());

it.each([false,true])("keeps the quote in a separate sales draft with consent=%s",async consent=>{
  const details={...profile,priority:"Phản hồi Mai",customer:"Mai",question:"Có bao gồm in ấn không?",
    quote:"6 triệu đồng, chưa bao gồm in ấn.",consent};
  const {id,revision}=await (await phone({action:"create",version:0,profile:details})).json();
  const brief=await (await phone({id,revision,action:"draft",kind:"brief"})).json();
  expect(brief.tasks[0].output).toContain("Nếu khách đã đồng ý");
  expect(brief.tasks[0].output).not.toContain(details.quote);
  expect(brief.available.includes("sales")).toBe(consent);
  const response=await phone({id,revision:brief.revision,action:"draft",kind:"sales"});
  expect(response.status).toBe(consent ? 200 : 409);
  const view=await (await f.call("/opc",web,{id,account:"alice",action:"read"})).json();
  expect(view.tasks).toHaveLength(consent ? 2 : 1);
  if (consent) {
    const reply=view.tasks.find(task=>task.kind==="sales");
    expect(reply.output).toContain(details.quote);
    expect(reply.output).toBe((await response.json()).tasks.find(task=>task.kind==="sales").output);
  }
  for (const task of view.tasks) expect(task).toMatchObject({status:"review",modelCalls:0,providerCostMicros:0});
  expect(f.generations).toHaveLength(0);
});

it("lists and opens more than ten companies across web and native without bypassing review or version checks",async()=>{
  const index=[];
  for (let version=0;version<12;version++) {
    const name="Công ty "+(version+1);
    const body={action:"create",version,profile:{...profile,name}};
    const response=version%2===0 ? await phone(body) : await f.call("/opc",web,{account:"alice",...body});
    expect(response.status).toBe(200);
    const {id,revision}=await response.json();
    index.push({id,name,revision});
  }
  const last=index.at(-1);
  expect((await phone({action:"create",version:11,profile})).status).toBe(409);
  expect((await phone({action:"create",version:12,profile:{...profile,approved:false}})).status).toBe(400);
  const native=await (await phone({action:"list"})).json();
  expect(native.version).toBe(12);
  expect(native.companies).toHaveLength(12);
  expect(native.companies).toEqual(expect.arrayContaining(index));
  expect(await (await f.call("/opc",web,{account:"alice",action:"list"})).json()).toEqual(native);
  expect(await (await phone({action:"visit",id:last.id})).json()).toMatchObject({...last,tasks:[]});
  expect(f.generations).toHaveLength(0);
});

it("keeps native company decisions in sync with the web record",async()=>{
  expect((await (await phone()).json()).opcAccount).toBe("alice");
  const index=await (await phone({action:"list"})).json();
  expect(index).toEqual({version:0,companies:[]});
  const create={action:"create",version:index.version,profile};
  const company=await (await phone(create)).json();
  expect(company.available).toEqual(["brief","marketing","week"]);
  expect((await phone(create)).status).toBe(409);
  const {id}=company;
  const brief=await (await phone({id,action:"draft",kind:"brief",revision:1})).json();
  expect(brief.tasks).toMatchObject([{status:"review",providerCostMicros:0,modelCalls:0}]);
  const task=brief.tasks[0].id;
  const paused=await (await phone({id,action:"pause",revision:2})).json();
  expect(paused.available).toEqual([]);
  expect((await phone({id,action:"accept",revision:2,task})).status).toBe(409);
  const resumed=await (await phone({id,action:"resume",revision:3})).json();
  const decision={action:"accept",id,revision:resumed.revision,task};
  expect((await phone(decision)).status).toBe(200);
  expect((await phone(decision)).status).toBe(409);
  const saved=await (await f.call("/opc",web,{action:"read",id,account:"alice"})).json();
  expect(saved.tasks).toMatchObject([{id:task,status:"accepted"}]);
  expect(f.generations).toHaveLength(0);
});

it("limits current company fields and rechecks pilot access on each native operation",async()=>{
  const {id}=await (await f.call("/opc",web,{account:"alice",action:"create",profile:{...profile,quote:"private quote"},version:0})).json();
  expect((await phone({id,action:"visit",account:"bob"})).status).toBe(409);
  const visit=await (await phone({id,action:"visit"})).json();
  expect(visit.name).toBe("Studio");
  expect(visit).not.toHaveProperty("history");
  expect(JSON.stringify(visit)).not.toContain("private quote");
  expect((await phone({id,action:"delete",revision:1,confirm:id})).status).toBe(400);
  f.settings.opcOwners=[];
  expect(await (await phone()).json()).not.toHaveProperty("opcAccount");
  expect((await phone({action:"list"})).status).toBe(403);
  expect((await phone({id,action:"draft",revision:1,kind:"brief"})).status).toBe(403);
  expect(f.generations).toHaveLength(0);
});

it("rechecks source age if the phone stays open across the freshness boundary",async()=>{
  const {id,revision}=await (await phone({action:"create",version:0,profile})).json();
  f.ledger.db.prepare("UPDATE opc_companies SET state=json_set(state,'$.profile.updatedAt',?) WHERE id=?")
    .run(Date.now()-86400001,id);
  expect((await phone({id,revision,action:"draft",kind:"brief"})).status).toBe(409);
  expect(await (await phone({id,action:"read"})).json()).toMatchObject({revision,stale:true,tasks:[],available:[]});
});

it("keeps earlier usage separate from current drafts and drops it on revocation",async()=>{
  const {id}=await (await phone({action:"create",version:0,profile})).json();
  const call=(action,input)=>f.call("/opc",web,{account:"alice",action,id,...input});
  const read=async company=>(await phone({action:"read",id:company})).json();
  await phone({action:"draft",kind:"brief",revision:1,id});
  const changed=await call("replace",{revision:2,clearTasks:true,profile:{...profile,goal:"Mục tiêu tiếp theo"}});
  expect(changed.status).toBe(200);
  expect((await read(id)).earlierUsage).toEqual({modelCalls:0,providerCostMicros:0});
  const db=f.ledger.db;
  const update=db.prepare("UPDATE opc_outcomes SET calls=?,providerMicros=? WHERE owner=? AND company=?");
  update.run(1,4,"alice",id);
  const expected={modelCalls:1,providerCostMicros:4};
  const next=await (await phone({id,action:"draft",revision:3,kind:"brief"})).json();
  expect(next.earlierUsage).toEqual(expected);
  expect(next.tasks[0].providerCostMicros).toBe(0);
  const other=await (await phone({action:"create",version:1,profile})).json();
  expect(other.id).toBeTruthy();
  expect(await read(other.id)).not.toHaveProperty("earlierUsage");
  await f.reopen();
  expect((await read(id)).earlierUsage).toEqual(expected);
  f.ledger.db.prepare("UPDATE opc_outcomes SET providerMicros=NULL WHERE owner=? AND company=?").run("alice",id);
  expect((await read(id)).earlierUsage).toEqual({modelCalls:1,providerCostMicros:null});
  web=await f.login("alice");
  expect((await call("revoke",{revision:next.revision,confirm:id})).status).toBe(200);
  expect(await read(id)).not.toHaveProperty("earlierUsage");
  expect(f.generations).toHaveLength(0);
});

it("preserves Persian word boundaries in the profile and custom business label",async()=>{
  const create=businessLabel=>phone({action:"create",version:0,profile:{...profile,locale:"fa",template:"custom",name:businessLabel,businessLabel}});
  for (const value of ["\u200c","a\u200c","\u200ca","a\u202eb","a\u200bb"]) expect((await create(value)).status).toBe(400);
  const label="فروشگاه خرده‌فروشی";
  const saved=await create(label);
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject({businessLabel:label});
});

it("keeps the approved business type and omits stale custom values in the native view",async()=>{
  const create=(version,template,businessLabel)=>phone({action:"create",version,profile:{...profile,template,businessLabel}});
  for(const value of [" ","x".repeat(101),"Food\nservice",false]) expect((await create(0,"custom",value)).status).toBe(400);
  expect((await create(0,"unlisted")).status).toBe(400);
  const saved=await (await create(0,"custom","  Ceramic restoration  ")).json();
  expect(saved).toMatchObject({template:"custom",businessLabel:"Ceramic restoration"});
  const next=await (await phone({action:"visit",id:saved.id})).json();
  expect(next.businessLabel).toBe("Ceramic restoration");
  for (const [index,value] of ["unknown","realEstate","agency","shop","saas"].entries()) {
    const record=await (await create(index+1,value,"previous entry")).json();
    expect(record.template).toBe(value);
    expect(record.businessLabel).toBeUndefined();
    const draft=await (await phone({action:"draft",id:record.id,revision:record.revision,kind:"week"})).json();
    expect(draft.tasks[0].output).toContain("Ngày 3");
    expect(draft.tasks[0].output).not.toContain("previous entry");
  }
});

it("tracks observations per company and revision without refreshing the profile or calling the provider",async()=>{
  const a=await (await phone({action:"create",version:0,profile})).json();
  const b=await (await phone({action:"create",version:1,profile})).json();
  const post=(company,fields)=>phone({id:company.id,revision:company.revision,...fields});
  const add={action:"competitorAdd",name:"  Xưởng Vân  "};
  const scoped=await (await post(a,{action:"competitorArea",area:"Bến Tre, VN"})).json();
  expect(scoped.marketArea).toBe("Bến Tre, VN");
  const view=await (await post(scoped,add)).json();
  const entry=view.competitors[0].id;
  expect(view.competitors).toEqual([{id:entry,name:"Xưởng Vân",observations:[],due:true}]);
  expect((await post(a,add)).status).toBe(409);
  expect((await post(view,{...add,name:"xưởng  vân"})).status).toBe(400);
  const next={action:"competitorNote",entry,source:"Price list",note:"New plan"};
  expect((await post(b,next)).status).toBe(400);
  expect((await post(view,{...next,source:" "})).status).toBe(400);
  const updated=await (await post(view,next)).json();
  expect(updated.competitors[0]).toMatchObject({due:false,observations:[{note:"New plan",source:"Price list",area:"Bến Tre, VN"}]});
  expect(updated.updatedAt).toBe(a.updatedAt);
  const other=await (await phone({action:"read",id:b.id})).json();
  expect(other.competitors).toEqual([]);
  expect(other.marketArea).toBeUndefined();
  const remove={action:"competitorRemove",entry};
  expect((await post(updated,remove)).status).toBe(400);
  expect((await (await post(updated,{...remove,confirm:entry})).json()).competitors).toEqual([]);
  expect(f.generations).toHaveLength(0);
});

it("keeps registration private across same-name companies, edits, stale writes and owners",async()=>{
  const law={legalName:"Studio LLC",number:"PRIVATE-3105",authority:"Office",issuedOn:"2024-02-29"};
  const created=await (await phone({action:"create",profile,version:0})).json();
  const {id,revision}=created;
  expect(created.registrationAvailable).toBe(true);
  const other=await (await phone({action:"create",profile,version:1})).json();
  const read=async key=>(await phone({action:"registrationRead",id:key})).json();
  const write=(rev,value)=>phone({action:"registrationSave",id,revision:rev,registration:value});
  for (const wrong of [{...law,legalName:"  "},{...law,issuedOn:"2025-02-29"},{...law,number:"copy\nme"},
    {...law,authority:"x".repeat(161)},{...law,number:"\u202e"},{...law,scan:"private"}]) {
    expect((await write(0,wrong)).status).toBe(400);
  }
  expect(await read(id)).toEqual({id,registration:null,revision:0});
  expect((await phone({action:"registrationSave",id,revision:0,registration:law},"1")).status).toBe(409);
  expect((await phone({action:"registrationSave",id,revision:0,registration:law},null)).status).toBe(409);
  expect(await (await write(0,law)).json()).toEqual({id,registration:law,revision:1});
  expect((await write(0,null)).status).toBe(409);
  expect((await phone({action:"registrationRead",account:"bob",id})).status).toBe(409);
  expect(await read(other.id)).toEqual({id:other.id,registration:null,revision:0});
  expect((await (await f.call("/opc",web,{action:"registrationRead",account:"alice",id})).json()).registration).toEqual(law);
  const task=await (await phone({action:"draft",kind:"brief",revision,id})).json();
  expect(task.tasks).toHaveLength(1);
  const saved=await (await write(1,{...law,number:"PRIVATE-3106"})).json();
  expect(saved.revision).toBe(2);
  expect((await read(id)).registration.number).toBe("PRIVATE-3106");
  const view=await (await f.call("/opc",web,{action:"read",account:"alice",id})).json();
  expect(view.tasks).toHaveLength(1);
  expect(view.revision).toBe(task.revision);
  expect(JSON.stringify([view,task,await (await phone({action:"list"})).json()])).not.toContain("PRIVATE-");
  expect(await (await write(2,null)).json()).toEqual({id,registration:null,revision:3});
  expect((await write(0,law)).status).toBe(409);
  f.settings.opcOwners=[];
  expect((await phone({action:"registrationRead",id})).status).toBe(403);
  expect((await write(3,law)).status).toBe(403);
  expect(f.generations).toHaveLength(0);
});

it("renames without resetting source freshness and protects work based on the old name",async()=>{
  const created=await (await phone({action:"create",version:0,profile})).json();
  const {id}=created;
  expect(created.renameAvailable).toBe(true);
  const law={legalName:"Official name",number:"DEMO",authority:"",issuedOn:""};
  expect((await phone({action:"registrationSave",id,revision:0,registration:law})).status).toBe(200);
  const before=await (await phone({action:"read",id})).json();
  const change={action:"rename",id,revision:before.revision,name:"Studio B"};
  expect((await phone({...change,name:"   "})).status).toBe(400);
  expect((await phone({...change,profile})).status).toBe(400);
  expect((await phone(change,"3")).status).toBe(409);
  const after=await (await phone(change)).json();
  expect(after).toMatchObject({id,name:"Studio B",revision:before.revision+1,updatedAt:before.updatedAt,tasks:before.tasks});
  expect((await phone(change)).status).toBe(409);
  expect((await (await phone({action:"registrationRead",id})).json()).registration).toEqual(law);
  expect((await (await phone({action:"list"})).json()).companies[0].name).toBe("Studio B");
  const draft=await (await phone({action:"draft",id,revision:after.revision,kind:"brief"})).json();
  expect(draft.tasks).toHaveLength(1);
  expect(draft.renameAvailable).toBeUndefined();
  expect((await phone({...change,name:"Unsafe",revision:draft.revision})).status).toBe(409);
});

it("rejects a stale generation and a destructive confirmation predating a registration change",async()=>{
  const call=body=>f.call("/opc",web,{account:"alice",historyGeneration:0,...body});
  for (const name of ["A\u2028B","A\u2029B","A\ud800B"])
    expect((await call({action:"create",profile:{...profile,name},version:0})).status).toBe(400);
  const {id,revision}=await (await call({action:"create",profile,version:0})).json();
  const save={action:"registrationSave",id,revision:0,registration:{legalName:"A",authority:"",issuedOn:"",number:"A1"}};
  expect((await call(save)).status).toBe(200);
  const confirm={id,revision,confirm:id};
  for (const action of ["delete","revoke"]) expect((await call({...confirm,action})).status).toBe(409);
  const erase=await f.call("/history/erase",web,{account:"alice",historyGeneration:0,confirm:"erase-standalone-history"});
  expect(erase.status).toBe(200);
  expect((await call({...save,revision:1,registration:null})).status).toBe(409);
  expect((await call({action:"registrationRead",id})).status).toBe(409);
  const fresh=await (await call({action:"read",id,historyGeneration:1})).json();
  expect(fresh.registrationRevision).toBe(1);
  expect((await call({action:"delete",...confirm,historyGeneration:1,registrationRevision:1})).status).toBe(200);
});

it("lets verified free owners manage profiles and registrations across clients without a paid grant", async()=>{
  f.settings.opcOwners=[];
  f.settings.businessProfiles="verified-owners";
  const post=body=>f.call("/opc",web,{account:"alice",historyGeneration:0,...body});
  expect(await (await phone()).json()).not.toHaveProperty("opcAccount");
  expect((await (await phone({action:"list",paged:true})).json()).profilesOnly).toBe(true);
  expect((await (await f.call("/threads",web)).json()).opc).toBe("profiles");
  const created=await (await phone({action:"create",version:0,profile})).json();
  expect(created).toMatchObject({profilesOnly:true,name:profile.name,available:[],tasks:[],registrationAvailable:true});
  const {id,revision}=created;
  const registration={legalName:"Studio",number:"Only mine",authority:"",issuedOn:""};
  expect((await post({action:"registrationSave",id,revision:0,registration})).status).toBe(200);
  expect(await (await phone({action:"registrationRead",id})).json()).toEqual({id,revision:1,registration});
  const other=await f.login("bob");
  expect((await f.call("/opc",other,{action:"registrationRead",id,account:"bob",historyGeneration:0})).status).toBe(404);
  for(const action of ["draft","work","schedule","plan"]) {
    expect((await phone({id,action,revision,kind:"brief"})).status).toBe(403);
    expect((await post({id,action,revision,kind:"brief"})).status).toBe(403);
  }
  expect((await phone({id,action:"rename",revision,name:"New name"})).status).toBe(200);
  expect((await (await post({id,action:"read"})).json()).profile.name).toBe("New name");
  f.settings.businessProfiles="true";
  expect((await phone({action:"registrationRead",id})).status).toBe(403);
  expect(f.generations).toHaveLength(0);
});

it("keeps existing work intact when a user with outstanding tasks edits from profile-only Settings",async()=>{
  const {id}=await (await phone({action:"create",version:0,profile})).json();
  const {revision}=await (await phone({action:"draft",id,kind:"brief",revision:1})).json();
  const stored=()=>f.ledger.db.prepare("SELECT revision,state FROM opc_companies WHERE id=? AND owner=?").get(id,"alice");
  const before=stored();
  f.settings.businessProfiles="verified-owners";
  f.settings.opcOwners=[];
  const post=body=>f.call("/opc",web,{account:"alice",historyGeneration:0,id,revision,...body});
  const limited=await (await post({action:"read"})).json();
  expect(limited).toMatchObject({profilesOnly:true,pauseAvailable:false,editAvailable:false,renameAvailable:false,tasks:[]});
  for(const action of ["cancelPlan","unschedule"]) {
    const response=await post({action});
    expect(response.status).toBe(403);
    expect(await response.json()).not.toHaveProperty("tasks");
  }
  for(const action of ["replace","rename","pause","resume","verify"]) {
    expect((await post({action,clearTasks:true,profile,name:"Overwrite",confirm:id})).status).toBe(409);
  }
  expect(stored()).toEqual(before);
});

it("retires only the selected authorization on successful profile revocation after a downgrade",async()=>{
  const db=f.ledger.db;
  const {id}=await (await phone({action:"create",profile,version:0})).json();
  const store=db.prepare("INSERT INTO opc_authorizations(owner,company,schedule,proof,expires,generation,retry) VALUES(?,?,'test','synthetic',1,1,0)");
  store.run("alice",id);
  store.run("bob",id);
  f.settings.businessProfiles="verified-owners";
  f.settings.opcOwners=[];
  const revoke=revision=>f.call("/opc",web,{account:"alice",historyGeneration:0,id,action:"revoke",revision,confirm:id});
  const owners=()=>db.prepare("SELECT owner FROM opc_authorizations WHERE company=? ORDER BY owner").all(id).map(row=>row.owner);
  expect((await revoke(3)).status).toBe(409);
  expect(owners()).toEqual(["alice","bob"]);
  expect((await revoke(1)).status).toBe(200);
  expect(owners()).toEqual(["bob"]);
});

it("keeps verified profile access separate from permission to run a paid task",async()=>{
  const {id}=await (await phone({action:"create",version:0,profile})).json();
  const {revision}=await (await phone({action:"draft",kind:"brief",id,revision:1})).json();
  f.settings.opcOwners=[];
  f.settings.commercial={usage:()=>({active:false,canRestore:true})};
  f.settings.businessProfiles="verified-owners";
  const list=await (await phone({action:"list",paged:true})).json();
  expect(list).toMatchObject({reviewOnly:true,profileAccess:true});
  const post=body=>f.call("/opc",web,{account:"alice",historyGeneration:0,...body});
  expect((await (await f.call("/threads",web)).json()).opc).toBe("profiles");
  expect(await (await post({action:"read",id})).json()).toMatchObject({registrationAvailable:true,profilesOnly:true});
  expect((await post({action:"draft",kind:"brief",id,revision})).status).toBe(403);
  const read=await (await phone({action:"read",id})).json();
  expect(read).toMatchObject({available:[],registrationAvailable:true});
  expect(read.tasks).toHaveLength(1);
  const registration={legalName:"Another studio",number:"Private",authority:"",issuedOn:""};
  expect((await phone({action:"registrationSave",id,revision:0,registration})).status).toBe(200);
  expect((await phone({action:"rename",id,revision,name:"Other"})).status).toBe(409);
  const memory=await (await phone({action:"memoryList",id})).json();
  expect(memory.companies[0].work).toEqual([{id:"goal:"+id,title:profile.goal}]);
  const item={key:"",revision:0,kind:"note",title:"Studio",note:"Photo",location:"",approved:false,companyIds:[id],workIds:[]};
  expect((await phone({action:"memorySave",id,item})).status).toBe(200);
  expect((await phone({action:"draft",kind:"marketing",id,revision})).status).toBe(403);
  const snapshot=await (await phone({action:"list"})).json();
  expect(snapshot.companies).toEqual(list.companies);
  expect(snapshot.profileAccess).toBe(true);
  expect((await phone({action:"create",version:snapshot.version,profile})).status).toBe(200);
  f.settings.businessProfiles="disabled";
  expect((await (await phone({action:"list"})).json()).profileAccess).toBeUndefined();
  expect((await phone({action:"memoryList",id})).status).toBe(403);
  expect((await post({action:"registrationRead",id})).status).toBe(403);
  const backup=await (await post({action:"privateExport",id})).json();
  expect(backup.registration).toEqual(registration);
  expect(backup.items).toHaveLength(1);
  const other=await f.login("bob");
  expect((await f.call("/opc",other,{action:"privateExport",account:"bob",id,historyGeneration:0})).status).toBe(404);
  expect((await post({action:"privateExport",id,historyGeneration:1})).status).toBe(409);
});

it("honors the advertised profile edits after a verified owner's AI allowance ends",async()=>{
  f.settings.opcOwners=[];
  f.settings.businessProfiles="verified-owners";
  f.settings.commercial={usage:()=>({active:false,canRestore:true})};
  const post=body=>f.call("/opc",web,{account:"alice",historyGeneration:0,...body});
  const {id}=await (await post({action:"create",version:0,profile})).json();
  const view=()=>post({action:"read",id}).then(res=>res.json());
  const shown=await view();
  expect(shown).toMatchObject({profilesOnly:true,editAvailable:true,pauseAvailable:true});
  const changed={...profile,goal:"Prepare a second film"};
  const edit=await post({action:"replace",id,revision:shown.revision,profile:changed,clearTasks:true});
  expect(edit.status).toBe(200);
  expect((await edit.json()).profile.goal).toBe(changed.goal);
  for (const action of ["pause","resume"]) {
    const current=await view();
    expect(current.pauseAvailable).toBe(true);
    const response=await post({action,id,revision:current.revision});
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({profilesOnly:true,paused:action==="pause",registrationAvailable:true});
  }
  expect((await post({action:"draft",id,revision:(await view()).revision,kind:"brief"})).status).toBe(403);
});
