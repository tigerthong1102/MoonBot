import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { openLocalCompany } from "./opc-store.mjs";

const folders = [], stores = new Set();
function open(dir) {
  const store = openLocalCompany(dir,undefined,false);
  stores.add(store);
  return store;
}
function directory() {
  const dir = mkdtempSync(join(tmpdir(),"startupbot-company-"));
  folders.push(dir);
  return dir;
}
afterEach(() => {
  vi.useRealTimers();
  for (const store of stores) store.close();
  stores.clear();
  for (const dir of folders.splice(0)) rmSync(dir,{ recursive:true, force:true });
});
const profile = {version:1,approved:true,locale:"vi",stage:"existing",template:"agency",name:"Studio",
  goal:"Hai đơn hàng",product:"Menu",audience:"Quán cà phê",source:"Bảng giá",consent:true,
  customer:"Mai",question:"Có in không?",quote:"6 triệu đồng, chưa bao gồm in ấn."};
const create = {action:"create",version:0,profile};

it("keeps reviewed terms across a restart without importing accounts or contacting a model", () => {
  const dir=directory(), first=open(dir);
  const {id,revision}=first.run(create).data;
  const draft = first.run({id,revision,action:"draft",kind:"sales"}).data;
  expect(draft.tasks[0]).toMatchObject({modelCalls:0,providerCostMicros:0,status:"review"});
  expect(draft.tasks[0].output).toContain(profile.quote);
  const accept = {id,revision:draft.revision,action:"accept",task:draft.tasks[0].id};
  expect(first.run(accept).data.revision).toBe(3);
  first.close();
  stores.delete(first);
  const second=open(dir);
  expect(second.run(accept)).toEqual({error:"opc_changed"});
  expect(second.run({action:"visit",id}).data.tasks[0].status).toBe("accepted");
  expect(second.run({action:"delete",id,revision:3,confirm:id}).data.companies).toEqual([]);
});

it("rolls back invalid input, isolates desktop profiles and supports daily reminders", () => {
  const db=open(directory());
  expect(db.run({...create,owner:"bob"})).toEqual({error:"opc_invalid"});
  expect(db.run({...create,profile:{}})).toEqual({error:"opc_invalid"});
  const {id,revision}=db.run(create).data;
  expect(open(directory()).run({action:"read",id})).toEqual({error:"opc_missing"});
  const plan=db.run({id,revision,action:"schedule",time:"08:00",timeZone:"Asia/Ho_Chi_Minh",confirm:id});
  expect(plan.data.schedule.nextAt).toBeGreaterThan(Date.now());
});

function localFixture(chat,change={},show={}) {
  const model="example:3b",requests=[];
  const store=openLocalCompany(directory(),async(url,options)=>{
    expect(options.redirect).toBe("error");
    requests.push(url);
    if (url==="http://127.0.0.1:11434/api/tags")
      return Response.json({models:[{model,name:model,digest:"a".repeat(64),details:{format:"gguf"},size:10,...change}]});
    if (url==="http://127.0.0.1:11434/api/show") {
      expect(JSON.parse(options.body)).toEqual({model});
      return Response.json({details:{format:"gguf"},model_info:{"general.architecture":"llama"},...show});
    }
    expect(url).toBe("http://127.0.0.1:11434/api/chat");
    const payload=JSON.parse(options.body);
    await chat(payload);
    const next=payload.format.properties.next.enum[0];
    return Response.json({model,done:true,done_reason:"stop",prompt_eval_count:70,eval_count:8,message:{content:JSON.stringify({next})}});
  },false);
  stores.add(store);
  const {id,revision}=store.run(create).data;
  return {store,requests,body:{id,revision,confirm:id,kind:"marketing",model,action:"localDraft"}};
}

it("uses one explicit installed model and only marketing fields, then saves a reviewable draft",async()=>{
  let payload;
  const {store,requests,body}=localFixture(data=>{payload=data;});
  const result=await store.run(body);
  expect(result.data.tasks[0]).toMatchObject({status:"review",modelCalls:1,providerCostMicros:0,
    local:{input:70,output:8,model:body.model},output:expect.stringContaining(profile.product)});
  expect(payload.model).toBe(body.model);
  expect(payload).toMatchObject({think:false,options:{num_predict:64}});
  expect(JSON.parse(payload.messages[1].content)).not.toHaveProperty("customer");
  expect(payload.messages[1].content).not.toContain(profile.quote);
  expect((await store.run(body)).error).toBe("opc_changed");
  expect(requests).toHaveLength(3);
});
it("ignores model results after revocation and blocks concurrent dispatch",async()=>{
  const wait=Promise.withResolvers(),entered=Promise.withResolvers();
  const {store,body}=localFixture(()=>{entered.resolve();return wait.promise;});
  const first=store.run(body);
  await entered.promise;
  expect((await store.run(body)).error).toBe("opc_local_failed");
  store.run({...body,action:"revoke"});
  wait.resolve();
  expect(await first).toEqual({error:"opc_changed"});
  expect(store.run({...body,action:"read"}).data.tasks).toEqual([]);
});
it("rejects remote models, unsupported roles, missing confirmation and forged usage",async()=>{
  const {store,body,requests}=localFixture(()=>{}, {remote_host:"remote"});
  for (const change of [{kind:"cash"},{confirm:"other"},{model:"example:cloud"}])
    expect((await store.run({...body,...change})).error).toBe("opc_local_failed");
  expect(requests).toHaveLength(0);
  expect((await store.run(body)).error).toBe("opc_local_failed");
  expect(requests).toHaveLength(1);
  const task=store.run({...body,action:"draft",generated:{output:"forged",modelCalls:1}}).data.tasks[0];
  expect(task.modelCalls).toBe(0);
  expect(task.output).not.toBe("forged");
});

it("checks remote metadata before sending any company data",async()=>{
  const {store,body,requests}=localFixture(()=>{}, {}, {remote_model:"remote"});
  expect((await store.run(body)).error).toBe("opc_local_failed");
  expect(requests).toHaveLength(2);
});
it("preserves a stale local draft through verification and requires explicit fact checking",async()=>{
  const {store,body,requests}=localFixture(()=>{});
  const {data}=await store.run({...body,kind:"sales"});
  const task=data.tasks[0];
  expect(task.output).toContain(profile.quote);
  expect(task.output).toContain(profile.customer);
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(task.createdAt+86400001);
  const accept={action:"accept",id:data.id,task:task.id,revision:data.revision,checkedFacts:true};
  expect(store.run(accept).error).toBe("opc_stale");
  const verified=store.run({...body,action:"verify",revision:data.revision}).data;
  expect(verified.tasks[0]).toMatchObject(task);
  accept.revision=verified.revision;
  expect(store.run({...accept,checkedFacts:false}).error).toBe("opc_invalid");
  expect(store.run(accept).data.tasks[0].status).toBe("accepted");
  expect(requests).toHaveLength(3);
});
it("archives local usage without draft text and clears totals when revoked",async()=>{
  const {store,body}=localFixture(()=>{});
  const {data}=await store.run(body);
  const changed=store.run({...body,action:"replace",revision:data.revision,
    profile:{...profile,goal:"New"},clearTasks:true}).data;
  expect(changed.pastOutcomes.local).toMatchObject({calls:1,input:70,output:8});
  expect(JSON.stringify(changed)).not.toContain(data.tasks[0].output);
  const revoked=store.run({...body,action:"revoke",revision:changed.revision}).data;
  expect(revoked.pastOutcomes).toBeUndefined();
});

it("shares only in-flight tag reads after unlock and returns every local name without inference or profile data",async()=>{
  const item=(name,extra={})=>({name,model:name,digest:"a".repeat(64),size:10,details:{format:"gguf"},...extra});
  const models=[item("org/qwen:9b"),item("org/qwen:9b"),null,item("model:cloud"),item("remote:1b",{remote_host:"other"}),
    item("embed:1b",{capabilities:["embedding"]}),item("chat:latest-omb-32k")];
  const http=vi.fn(async()=>Response.json({models}));
  const store=openLocalCompany(directory(),http);
  stores.add(store);
  const list=()=>store.run({action:"localModels"});
  expect((await list()).error).toBe("opc_locked");
  expect(http).not.toHaveBeenCalled();
  await store.run({action:"unlock",sample:true});
  const [a,b]=await Promise.all([list(),list()]);
  expect(a).toEqual(b);
  expect(a.data).toEqual([
    {id:"org/qwen:9b",available:true},{id:"model:cloud",available:false},{id:"remote:1b",available:false},
    {id:"embed:1b",available:false},{id:"chat:latest-omb-32k",available:true},
  ]);
  expect(http).toHaveBeenCalledExactlyOnceWith("http://127.0.0.1:11434/api/tags",
    {redirect:"error",method:"GET",signal:expect.any(AbortSignal)});
  models.length=0;
  expect(await list()).toEqual({data:[]});
  expect(http).toHaveBeenCalledTimes(2);
  http.mockRejectedValueOnce(new Error("offline"));
  expect(await list()).toEqual({error:"opc_local_failed"});
});

it("rechecks chat capabilities before releasing any draft fields to a selected local model",async()=>{
  const {store,body,requests}=localFixture(()=>{}, {}, {capabilities:["embedding"]});
  expect((await store.run(body)).error).toBe("opc_local_failed");
  expect(requests.map(url=>url.split("/").at(-1))).toEqual(["tags","show"]);
});

it("retains separate company registrations and work links only in the private vault",async()=>{
  const dir=directory();
  const store=openLocalCompany(dir);
  stores.add(store);
  const credentials={action:"unlock",name:"Work",create:true,passphrase:"test vault password only"};
  expect((await store.run(credentials)).data.unlocked).toBe(true);
  const first=(await store.run(create)).data;
  const second=(await store.run({...create,version:1})).data;
  const {id}=first;
  expect(first.registrationAvailable).toBe(true);
  const registration={legalName:"Studio",number:"PRIVATE-TEST",authority:"",issuedOn:""};
  const save={action:"registrationSave",id,registration,revision:0};
  expect((await store.run(save)).data.registration).toEqual(registration);
  const target=JSON.stringify(["bot","ken","project-1"]);
  expect(store.work.assign("space-a",target,id)).toBe(true);
  expect(store.work.assign("space-b",target,second.id)).toBe(true);
  expect(store.work.assign("space-a","invalid",second.id)).toBe(false);
  for (const place of ["cloud:", "s123abcde:"]) {
    expect(store.work.assign("space-a",JSON.stringify(["bot",place+"ken","one"]),second.id)).toBe(false);
    expect(store.work.assign("space-a",JSON.stringify(["group","sales",place+"one"]),second.id)).toBe(false);
  }
  expect(store.work.assign("space-a",target,"absent")).toBe(false);
  expect(store.work.list("space-a").links).toEqual([{target,companyId:id}]);
  expect(JSON.stringify(store.work.list("space-a"))).not.toContain(registration.number);
  const backup=(await store.run({action:"backup"})).data;
  expect(backup).not.toContain(registration.number);
  const snapshot=JSON.parse(backup);
  expect(snapshot.format).toBe("opc-private-v2");
  const invalid=openLocalCompany(directory());
  stores.add(invalid);
  const mislabeled=JSON.stringify({...snapshot,format:"opc-private-v1"});
  expect(await invalid.run({...credentials,backup:mislabeled})).toEqual({error:"opc_locked"});
  store.close();
  stores.delete(store);
  expect(store.work).toBeFalsy();
  const restored=openLocalCompany(directory());
  stores.add(restored);
  expect((await restored.run({...credentials,backup})).data.unlocked).toBe(true);
  expect((await restored.run({id,action:"registrationRead"})).data.registration).toEqual(registration);
  expect(restored.work.list("space-b").links).toEqual([{target,companyId:second.id}]);
  expect(restored.work.assign("space-a",target,null)).toBe(true);
  expect(restored.work.list("space-a").links).toEqual([]);
  const sample=open(directory());
  const demo=sample.run(create).data;
  expect(demo.registrationAvailable).toBeUndefined();
  expect(sample.run({...save,id:demo.id}).error).toBe("opc_disabled");
  expect(sample.work).toBeFalsy();
});

it("preserves multiple assignments in encrypted backups and rejects stale vault mutations",async()=>{
  const dir=directory();
  const credentials={action:"unlock",name:"Shared work",create:true,passphrase:"test vault password only"};
  const session=async (path,options={})=>{
    const store=openLocalCompany(path);
    stores.add(store);
    expect((await store.run({...credentials,...options})).data?.unlocked).toBe(true);
    return store;
  };
  const store=await session(dir);
  const first=(await store.run(create)).data;
  const second=(await store.run({...create,version:1})).data;
  const target=JSON.stringify(["group","retail","private-job"]);
  const ids=[first.id,second.id].sort();
  const stale=await session(dir,{create:false});
  expect(store.work.assign("scope",target,ids)).toBe(true);
  expect(stale.work.list("scope")).toBeNull();
  expect(stale.work.assign("scope",target,null)).toBe(false);
  const {data:backup}=await store.run({action:"backup"});
  expect(backup).not.toContain("private-job");
  const reopened=await session(dir,{create:false});
  const restored=await session(directory(),{backup});
  for (const vault of [reopened,restored]) {
    expect(vault.work.list("scope").links).toEqual(ids.map(companyId=>({target,companyId})));
    expect(vault.work.list("different").links).toEqual([]);
  }
  expect(restored.work.list("scope").companies.every(c=>c.paused)).toBe(true);
  expect(restored.work.assign("scope",target,first.id)).toBe(true);
  expect(restored.work.assign("scope",target,ids)).toBe(false);
  expect(restored.work.list("scope").links).toEqual([{target,companyId:first.id}]);
  expect((await reopened.run({id:first.id,action:"revoke",revision:first.revision,confirm:first.id})).data.paused).toBe(true);
  expect(reopened.work.list("scope").links).toEqual([{target,companyId:second.id}]);
});
