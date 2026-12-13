import assert from "node:assert/strict";
import test from "node:test";
import {startMobileFixture} from "../../../scripts/testing/mobile-chat-fixture.mjs";
import {inferenceFixture} from "./inference-fixture.mjs";
import {consumption,bindIssuer} from "./consumption.mjs";

async function setup(t) {
  const f=await startMobileFixture();
  const {s,ai,calls,options}=inferenceFixture();
  t.after(async()=>{await f.close();s.db.close();});
  bindIssuer(s,f.settings.accountOrigin);
  f.settings.commercial=consumption(s,ai,["a","b","c"]);
  const email="a@example.test";
  await f.call("/code",null,{email});
  const {token}=await (await f.call("/login",null,{email,otp:"12345678",client:"companion"})).json();
  const post=body=>fetch(f.url+"/api/opc",{method:"POST",headers:{authorization:"Bearer "+token,
    "content-type":"application/json"},body:JSON.stringify({account:"a",...body})});
  const profile={version:1,approved:true,name:"Private company",stage:"new",template:"saas",goal:"Validate calendars",
    product:"Private product",audience:"Private audience",source:"Internal",locale:"en",consent:false};
  const result=await post({action:"create",version:0,profile});
  const record=await result.json();
  assert.equal(result.status,200,JSON.stringify(record));
  const {id,revision,ken}=record;
  const body={action:"kenPlan",id,revision,confirm:id,model:ken.models[0],period:ken.period,limit:ken.limit};
  return {body,post,s,calls,options,f};
}
test("native Ken bills only a confirmed goal and saves one receipt through review",async t=>{
  const {body,post,s,calls}=await setup(t);
  for(const patch of [{account:"b"},{confirm:"other"},{limit:0},{period:"other"},{model:"unknown"},{revision:0}]){
    assert.notEqual((await post({...body,...patch})).status,200);
  }
  assert.equal(calls.length,0);
  const r=await post(body),record=await r.json();
  assert.equal(r.status,200,JSON.stringify(record));
  assert.equal(record.ken,undefined);
  assert.equal(record.tasks[0].providerCostMicros,4);
  assert.equal(record.tasks[0].modelCalls,1);
  assert.equal(s.active("a").spent,4);
  assert.equal(s.active("b").spent,0);
  assert.equal(s.get("SELECT company FROM ai_ken_plans WHERE owner='a'").company,body.id);
  const prompt=JSON.stringify(calls[0].body.messages);
  assert.match(prompt,/Validate calendars/);
  assert.doesNotMatch(prompt,/Private|Internal/);
  assert.notEqual((await post(body)).status,200);
  const accepted=await (await post({action:"accept",id:body.id,revision:record.revision,task:record.tasks[0].id})).json();
  assert.equal(accepted.tasks[0].status,"accepted");
  assert.equal(calls.length,1);
});
test("pending provider evidence does not permit duplicate charges after a lost response",async t=>{
  const {body,post,calls,options,s}=await setup(t);
  options.pending=true;
  assert.notEqual((await post(body)).status,200);
  assert.notEqual((await post(body)).status,200);
  assert.equal(calls.length,1);
  assert.ok(s.active("a").pending>0);
  const read=await (await post({action:"read",id:body.id})).json();
  assert.equal(read.ken,undefined);
  assert.deepEqual(read.tasks,[]);
  const paused=await (await post({action:"pause",id:body.id,revision:read.revision})).json();
  const resumed=await (await post({action:"resume",id:body.id,revision:paused.revision})).json();
  assert.ok(resumed.revision>read.revision);
  assert.equal(resumed.ken,undefined);
  assert.notEqual((await post({...body,revision:resumed.revision})).status,200);
  assert.equal(calls.length,1);
});
test("explicit source recheck restores review without replacing or rebilling a stale Ken plan",async t=>{
  const {body,post,f,calls,s}=await setup(t);
  const {revision,tasks:[draft]}=await (await post(body)).json();
  const {id}=body;
  f.ledger.db.prepare(`UPDATE opc_companies SET state=json_set(state,
    '$.profile.updatedAt',1,'$.tasks[0].sourceUpdatedAt',1) WHERE owner=? AND id=?`).run("a",id);
  const accept={action:"accept",id,revision,task:draft.id};
  assert.equal((await post(accept)).status,409);
  const {companyStore}=await import("../opc.mjs");
  const company=companyStore(f.ledger.db);
  const next=f.ledger.tx(()=>company("a",{action:"verify",id,revision,confirm:id}));
  assert.equal(next.tasks[0].output,draft.output);
  assert.equal(next.tasks[0].providerCostMicros,draft.providerCostMicros);
  const result=await post({...accept,revision:next.revision});
  assert.equal(result.status,200);
  assert.equal((await result.json()).tasks[0].status,"accepted");
  assert.equal(calls.length,1);
  assert.equal(s.active("a").spent,4);
});
test("confirmed refusal requires a fresh approval and allows only one replacement reservation",async t=>{
  const {body,post,calls,options,s}=await setup(t);
  const read=async()=> (await (await post({action:"read",id:body.id})).json()).ken;
  options.reject=true;
  assert.notEqual((await post(body)).status,200);
  assert.equal(s.active("a").spent,0);
  assert.equal(s.active("a").pending,0);
  options.reject=false;
  const offer=await read();
  assert.ok(offer?.retryOf);
  assert.notEqual((await post(body)).status,200);
  assert.notEqual((await post({...body,retryOf:"wrong"})).status,200);
  assert.equal(calls.length,1);
  const fresh={...body,retryOf:offer.retryOf};
  const responses=await Promise.all([post(fresh),post(fresh)]);
  assert.equal(responses.filter(r=>r.status===200).length,1);
  assert.equal(calls.length,2);
  assert.equal(s.active("a").spent,4);
  assert.equal(s.active("b").spent,0);
  assert.equal(s.get("SELECT count(*) n FROM ai_rejected_steps WHERE owner='a'").n,1);
  assert.equal(await read(),undefined);
});
test("a network timeout without confirmed rejection never unlocks a second paid attempt",async t=>{
  const {body,post,calls,options,s}=await setup(t);
  options.interrupt=true;
  assert.notEqual((await post(body)).status,200);
  const {request}=s.get("SELECT request FROM ai_ken_plans WHERE owner='a'");
  assert.ok(s.active("a").pending>0);
  options.interrupt=false;
  assert.notEqual((await post({...body,retryOf:request})).status,200);
  assert.equal(calls.length,1);
  s.ledger.settle("a",request,"gen-zero",0);
  const read=await (await post({action:"read",id:body.id})).json();
  assert.equal(read.ken,undefined);
  assert.notEqual((await post({...body,retryOf:request})).status,200);
  assert.equal(calls.length,1);
});

test("the selected Ken model sets the ceiling, stale consent and a changed price stop before dispatch", async t=>{
  const {body,post,s,calls}=await setup(t);
  const [first,second]=s.catalog.read().plans[0].models;
  let completion=40;
  s.modelRates=()=>[{id:first,prompt:0.1,completion:0.5},{id:second,prompt:8,completion}];
  const view=await (await post({action:"read",id:body.id})).json();
  assert.deepEqual(view.ken.modelLimits,{[first]:1884,[second]:150720});
  const selected={...body,model:second,limit:view.ken.modelLimits[second]};
  for(const limit of [body.limit,view.ken.modelLimits[first],200001]){
    assert.notEqual((await post({...selected,limit})).status,200);
  }
  completion=41;
  assert.notEqual((await post(selected)).status,200);
  assert.equal(calls.length,0);
  completion=40;
  assert.equal((await post(selected)).status,200);
  assert.equal(calls.length,1);
  assert.equal(calls[0].body.model,second);
  assert.equal(s.active("b").spent,0);
});
