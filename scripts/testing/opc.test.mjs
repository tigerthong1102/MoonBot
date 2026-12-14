import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { companyStore } from "../../apps/ai-pilot/opc.mjs";
import { startMobileFixture } from "./mobile-chat-fixture.mjs";

let f, alice, bob;
beforeEach(async () => {
  f = await startMobileFixture();
  f.settings.opcOwners = ["alice","bob"];
  alice = await f.login("alice");
  bob = await f.login("bob");
});
afterEach(async () => f.close());

const profile = {version:1, approved:true, locale:"vi", name:"Studio", goal:"Giữ khách",
  template:"agency", stage:"existing", consent:false, source:"Bảng giá", product:"Thiết kế", audience:"Cửa hàng"};
const call = (action,body={},cookie=alice) => f.call("/opc",cookie,{account:"alice",action,...body});
const create = (extra={}) => call("create",{version:0,profile,...extra});

it("binds account and company to the verified session and retains data controls after pilot removal", async () => {
  expect((await call("list",{},null)).status).toBe(401);
  expect((await call("list",{},bob)).status).toBe(409);
  const {id} = await (await create()).json();
  expect((await call("read",{id,account:"bob"},bob)).status).toBe(404);
  expect(await (await call("list",{account:"bob"},bob)).json()).toEqual({version:0,companies:[]});
  f.settings.opcOwners = [];
  expect((await create({version:1})).status).toBe(403);
  expect((await call("resume",{id,revision:1})).status).toBe(403);
  expect(await (await call("read",{id})).json()).toMatchObject({profile:{goal:profile.goal}});
  expect((await call("delete",{id,revision:1})).status).toBe(400);
  expect((await call("delete",{id,revision:1,confirm:id})).status).toBe(200);
  expect((await call("read",{id})).status).toBe(404);
  expect((await call("list")).status).toBe(200);
  expect(f.generations).toEqual([]);
});

it("serializes competing creates, edits and lost responses across restart",async () => {
  const pair = await Promise.all([create(),create()]);
  expect(pair.map(r=>r.status).sort()).toEqual([200,409]);
  const {id,revision} = await pair.find(r=>r.ok).json();
  await f.reopen();
  alice = await f.login("alice");
  const same = await call("replace",{id,revision,profile});
  expect(await same.json()).toMatchObject({revision,history:[]});
  const next = await call("replace",{id,revision,profile:{...profile,name:"New"}});
  expect(await next.json()).toMatchObject({revision:2,history:[{name:"Studio"}],profile:{name:"New"}});
  expect((await call("pause",{id,revision})).status).toBe(409);
  expect((await call("revoke",{id,revision:2})).status).toBe(400);
  const revoked = await (await call("revoke",{id,revision:2,confirm:id})).json();
  expect(revoked).toMatchObject({paused:true,profile:{revoked:true},history:[],tasks:[]});
  expect(JSON.stringify(revoked)).not.toContain(profile.source);
  expect((await call("resume",{id,revision:3})).status).toBe(400);
  expect((await call("delete",{id,revision:3,confirm:id})).status).toBe(200);
  expect((await create()).status).toBe(409);
});

it("requires reviewed bounded inputs, checks issuer availability and retires company data with the owner", async () => {
  for (const bad of [{version:2},{approved:false},{name:" "},{product:"x".repeat(301)},
    {deadline:"2026-02-30"},{consent:"yes"},{locale:"unknown"}])
    expect((await create({profile:{...profile,...bad}})).status).toBe(400);
  expect((await create()).status).toBe(200);
  f.behavior.authOffline = true;
  expect((await call("list")).status).toBe(503);
  f.behavior.authOffline = false;
  const second = await call("create",{account:"bob",version:0,profile},bob);
  expect(second.status).toBe(200);
  f.settings.accountDeletionReview = true;
  const {receipt} = await (await f.call("/account-deletion/start",alice,{account:"alice"})).json();
  const result = await f.call("/account-deletion/confirm",alice,{account:"alice",receipt,otp:"12345678",
    confirm:"erase-personal-gateway-data-and-request-account-review"});
  expect(result.status).toBe(202);
  const db = f.ledger.db;
  expect(db.prepare("SELECT owner FROM opc_companies").all()).toEqual([{owner:"bob"}]);
  expect(db.prepare("SELECT owner FROM opc_versions").all()).toEqual([{owner:"bob"}]);
  expect((await call("read",{account:"bob",id:(await second.json()).id},bob)).status).toBe(200);
});

it("persists four scoped deliverables through restart, prevents duplicates and requires a human decision",async () => {
  const info = {...profile,customer:"Mai",question:"Chi phí?",quote:"200.000 VND",consent:true};
  const {id} = await (await create({profile:info})).json();
  let revision = 1;
  for (const kind of ["brief","sales","marketing","week"]) {
    const result = await (await call("draft",{id,revision,kind})).json();
    expect(result.tasks[0]).toMatchObject({kind,status:"review",modelCalls:0,providerCostMicros:0});
    expect(result.tasks[0].output).toContain(info.source);
    revision++;
    expect(await (await call("draft",{id,revision,kind})).json()).toEqual(result);
  }
  await f.reopen();
  alice = await f.login("alice");
  const {tasks} = await (await call("read",{id})).json();
  expect(tasks).toHaveLength(4);
  const task = tasks[0].id;
  const answers = await Promise.all(["accept","reject"].map(action=>call(action,{id,revision,task})));
  expect(answers.map(r=>r.status).sort()).toEqual([200,409]);
  revision++;
  expect((await call("accept",{id,revision,task})).status).toBe(409);
  expect((await call("replace",{id,revision,profile})).status).toBe(400);
  const revoked = await (await call("revoke",{id,revision,confirm:id})).json();
  expect(revoked.tasks).toEqual([]);
  expect(JSON.stringify(revoked)).not.toContain("Mai");
  expect(f.generations).toEqual([]);
  expect(f.ledger.db.prepare("SELECT * FROM requests").all()).toEqual([]);
});

it("blocks unconsented contact, paused work, stale acceptance and cross-company reviews",async () => {
  const {id} = await (await create()).json();
  expect((await call("draft",{id,revision:1,kind:"sales"})).status).toBe(409);
  await call("pause",{id,revision:1});
  expect((await call("draft",{id,revision:2,kind:"brief"})).status).toBe(409);
  await call("resume",{id,revision:2});
  const {tasks} = await (await call("draft",{id,revision:3,kind:"brief"})).json();
  const other = await (await create({version:1})).json();
  const task = tasks[0].id;
  expect((await call("accept",{id:other.id,revision:1,task})).status).toBe(409);
  f.ledger.db.prepare("UPDATE opc_companies SET state=json_set(state,'$.tasks[0].sourceUpdatedAt',0) WHERE id=?").run(id);
  expect((await call("accept",{id,revision:4,task})).status).toBe(409);
  expect((await call("reject",{id,revision:4,task})).status).toBe(200);
});

it("requires explicit re-verification after a day and replaces only pending previews",async () => {
  const {id} = await (await create()).json();
  const first = await (await call("draft",{id,revision:1,kind:"week"})).json();
  await call("accept",{id,revision:2,task:first.tasks[0].id});
  const {tasks} = await (await call("draft",{id,revision:3,kind:"brief"})).json();
  const verify = () => call("verify",{id,revision:4,confirm:id});
  expect((await verify()).status).toBe(409);
  const clock = vi.spyOn(Date,"now").mockReturnValue(Date.now()+86401000);
  try {
    const store = companyStore(f.ledger.db);
    const check = () => f.ledger.tx(()=>store("alice",{action:"verify",id,revision:4,confirm:id}));
    const result = check();
    expect(result.tasks[0].id).not.toBe(tasks[0].id);
    expect(result.tasks[0].output).toContain(new Date(Date.now()).toISOString());
    expect(result.tasks[1]).toEqual(tasks[1]);
    expect(()=>check()).toThrow();
    expect(f.ledger.tx(()=>store("alice",{action:"accept",id,revision:5,task:result.tasks[0].id})).tasks[0].status).toBe("accepted");
  } finally { clock.mockRestore(); }
});

it("checks a daily brief on the next authorized visit only and coalesces missed days",async () => {
  const {id} = await (await create()).json();
  const input = {id,revision:1,time:"08:00",timeZone:"Asia/Ho_Chi_Minh",confirm:id};
  expect((await call("schedule",{...input,time:"24:00"})).status).toBe(400);
  expect((await call("schedule",{...input,timeZone:"Invalid/zone"})).status).toBe(400);
  const enabled = await (await call("schedule",input)).json();
  expect(new Date(enabled.schedule.nextAt).toISOString().slice(11,16)).toBe("01:00");
  await f.reopen();
  alice = await f.login("alice");
  const due = ()=>f.ledger.db.prepare("UPDATE opc_companies SET state=json_set(state,'$.schedule.nextAt',1) WHERE id=?").run(id);
  due();
  expect((await (await call("read",{id})).json()).tasks).toHaveLength(0);
  await call("pause",{id,revision:2});
  expect((await (await call("visit",{id})).json()).tasks).toHaveLength(0);
  await call("resume",{id,revision:3});
  const visits = await Promise.all([1,2].map(async()=> (await call("visit",{id})).json()));
  expect(visits[0]).toEqual(visits[1]);
  expect(visits[0].tasks).toHaveLength(1);
  due();
  const unchanged = await (await call("visit",{id})).json();
  expect(unchanged.tasks).toEqual(visits[0].tasks);
  const replaced = await (await call("replace",{id,revision:unchanged.revision,clearTasks:true,
    profile:{...profile,priority:"Hẹn khách"}})).json();
  expect(replaced.tasks).toEqual([]);
  due();
  const fresh = await (await call("visit",{id})).json();
  expect(fresh.tasks[0].output).toContain("Hẹn khách");
  f.settings.opcOwners = [];
  expect((await call("visit",{id})).status).toBe(403);
  const cancel = await (await call("unschedule",{id,revision:fresh.revision})).json();
  expect(cancel.schedule).toBeUndefined();
  expect(cancel.tasks).toEqual(fresh.tasks);
  f.settings.opcOwners = ["alice"];
  const again = await (await call("schedule",{...input,revision:cancel.revision})).json();
  await call("revoke",{id,revision:again.revision,confirm:id});
  const revoked = await (await call("visit",{id})).json();
  expect(revoked.schedule).toBeUndefined();
  expect(revoked.tasks).toEqual([]);
  expect(f.generations).toEqual([]);
});

it("rechecks the sandbox subscription at the gateway and keeps export after refund or expiry", async () => {
  f.settings.opcOwners = [];
  f.settings.opcSandboxCatalogVersion = f.config.version;
  const access = async () => (await (await f.call("/threads",alice)).json()).opc;
  expect(await access()).toBeUndefined();
  f.ledger.issue("alice");
  const order = f.ledger.order("alice","monthly",f.config,"subscription");
  f.ledger.trackSubscription(order,{id:"test",metadata:{order:"subscription"},status:"active"});
  expect((await create()).status).toBe(403);
  f.ledger.grant(order,{id:"grant",payment:"payment",start:Date.now()-1000,end:Date.now()+60000});
  expect(await access()).toBe("pilot");
  const {id} = await (await create()).json();
  const db = f.ledger.db;
  f.config.version = "next-version";
  f.save();
  expect(await access()).toBe("export");
  expect((await call("draft",{id,revision:1,kind:"week"})).status).toBe(403);
  f.config.version = order.version;
  f.save();
  db.prepare("UPDATE grants SET end=? WHERE id='grant'").run(Date.now());
  expect(await access()).toBe("export");
  expect((await call("draft",{id,revision:1,kind:"week"})).status).toBe(403);
  db.prepare("UPDATE grants SET end=? WHERE id='grant'").run(Date.now()+60000);
  expect(await access()).toBe("pilot");
  db.prepare("INSERT INTO reversals VALUES ('refund','payment',1)").run();
  expect(await access()).toBe("export");
  expect((await call("draft",{id,revision:1,kind:"week"})).status).toBe(403);
  expect((await call("read",{id})).status).toBe(200);
  expect((await call("delete",{id,revision:1,confirm:id})).status).toBe(200);
});

it("requires an owner acknowledgement for the new contact and drops the old draft",async()=>{
  const first = {...profile,customer:"Mai",question:"Private question",quote:"Private quote",consent:true};
  const {id} = await (await create({profile:first})).json();
  await call("draft",{id,revision:1,kind:"sales"});
  const update = {id,revision:2,clearTasks:true,profile:{...first,customer:"An",question:"Support?"}};
  expect((await call("replace",update)).status).toBe(400);
  expect((await call("replace",{...update,consentFor:"Mai"})).status).toBe(400);
  const carried = {...update,profile:{...first,customer:"An",quote:""},consentFor:"An"};
  expect((await call("replace",{...update,consentFor:"An"})).status).toBe(400);
  update.profile.quote = "";
  expect((await call("replace",carried)).status).toBe(400);
  expect((await call("replace",{...carried,reviewedFor:{question:"Mai"}})).status).toBe(400);
  const next = await (await call("replace",{...update,consentFor:"An"})).json();
  expect(next.tasks).toEqual([]);
  const result = await (await call("draft",{id,revision:next.revision,kind:"sales"})).json();
  expect(result.tasks[0].output).toContain("An");
  expect(result.tasks[0].output).not.toContain("Private question");
});

it("only records bounded owner estimates for decided work and clears them on revocation",async () => {
  const {id} = await (await create()).json();
  const {tasks:[{id:task}]} = await (await call("draft",{id,revision:1,kind:"brief"})).json();
  const measure = overrides => call("measure",{id,revision:3,task,manualMinutes:null,spentMinutes:2,corrected:false,...overrides});
  expect((await measure({revision:2})).status).toBe(409);
  expect((await call("reject",{id,revision:2,task})).status).toBe(200);
  for (const bad of [{spentMinutes:null},{spentMinutes:-1},{spentMinutes:0.1},{spentMinutes:1441},
    {manualMinutes:10},{corrected:1}]) expect((await measure(bad)).status).toBe(400);
  f.settings.opcOwners = [];
  expect((await measure()).status).toBe(403);
  f.settings.opcOwners = ["alice"];
  expect((await measure()).status).toBe(200);
  expect((await measure()).status).toBe(409);
  await f.reopen();
  alice = await f.login("alice");
  const read = await (await call("read",{id})).json();
  expect(read.tasks[0]).toMatchObject({status:"rejected",measurement:{manualMinutes:null,spentMinutes:2,corrected:false}});
  const revoked = await (await call("revoke",{id,revision:4,confirm:id})).json();
  expect(JSON.stringify(revoked)).not.toContain("measurement");
  expect(revoked.tasks).toEqual([]);
});

it("never assigns a default baseline to accepted work",async () => {
  const {id} = await (await create()).json();
  const {tasks:[{id:task}]} = await (await call("draft",{id,revision:1,kind:"brief"})).json();
  expect((await call("accept",{id,revision:2,task})).status).toBe(200);
  for (const manualMinutes of [undefined,null,-1,"30",1441])
    expect((await call("measure",{id,task,revision:3,manualMinutes,spentMinutes:0,corrected:false})).status).toBe(400);
});

it("rechecks known drafts without rewriting unknown work or granting it approval",async()=>{
  const {id}=await (await create()).json();
  const prior=await (await call("draft",{id,revision:1,kind:"brief"})).json();
  const future={kind:"future",status:"review",id:"future-id",sourceUpdatedAt:1,createdAt:1,output:"Later"};
  const db=f.ledger.db;
  db.prepare("UPDATE opc_companies SET state=json_insert(state,'$.tasks[#]',json(?)) WHERE owner=? AND id=?")
    .run(JSON.stringify(future),"alice",id);
  const clock=vi.spyOn(Date,"now").mockReturnValue(prior.profile.updatedAt+86400001);
  try {
    const store=companyStore(db);
    const next=f.ledger.tx(()=>store("alice",{action:"verify",id,revision:2,confirm:id}));
    expect(next.tasks[0]).toMatchObject({kind:"brief",role:"chief",roleVersion:1,sourceUpdatedAt:Date.now()});
    expect(next.tasks[1]).toEqual(future);
    expect(()=>f.ledger.tx(()=>store("alice",{action:"accept",id,revision:3,task:future.id}))).toThrow("opc_changed");
  }finally{clock.mockRestore()}
});

it("archives only measured economics across profile replacement, once per task and scoped to the company", async () => {
  const {id} = await (await create()).json();
  const {tasks:[task]} = await (await call("draft",{id,revision:1,kind:"brief"})).json();
  await call("accept",{id,revision:2,task:task.id});
  await call("measure",{id,revision:3,task:task.id,spentMinutes:8,manualMinutes:5,corrected:true});
  const edit = {id,revision:4,profile:{...profile,goal:"New"},clearTasks:true};
  const result = await (await call("replace",edit)).json();
  expect(result.pastOutcomes).toEqual({total:1,accepted:1,rejected:0,abandoned:0,recorded:1,
    corrected:1,savedMinutes:-3,modelCalls:0,providerCostMicros:0});
  expect((await call("replace",edit)).status).toBe(409);
  expect((await call("read",{id,account:"bob"},bob)).status).toBe(404);
  const other = await (await create({version:1})).json();
  expect(await (await call("read",{id:other.id})).json()).not.toHaveProperty("pastOutcomes");
  await f.reopen();
  alice = await f.login("alice");
  expect((await (await call("read",{id})).json()).pastOutcomes).toEqual(result.pastOutcomes);
  await call("draft",{id,revision:5,kind:"brief"});
  const next = await (await call("replace",{...edit,revision:6,profile})).json();
  expect(next.pastOutcomes).toMatchObject({total:2,abandoned:1,savedMinutes:null});
  const revoked = await (await call("revoke",{id,revision:7,confirm:id})).json();
  expect(revoked.revision).toBe(8);
  expect(revoked).not.toHaveProperty("pastOutcomes");
});
