import assert from "node:assert/strict";
import test from "node:test";
import {Fault} from "../fault.mjs";
import {createCompanyGateway} from "../opc-gateway.mjs";
import {setup} from "./ken-fixture.mjs";

async function send(post,body) {
  const response=await post(body,0);
  assert.equal(response.status,200,body.action);
  return response.json();
}

test("an active gateway cannot rename over an undelivered paid answer",async t=>{
  const {body,post,s,options,f,ai,calls}=await setup(t);
  const {id,revision}=body;
  const gateway=createCompanyGateway(f.ledger,{
    accountOrigin:"https://startupbot-accounts.startupbot-pilot-038904.workers.dev",
    opcPilotOwners:"a",commercial:f.settings.commercial,
  },Fault);
  const run=(native,command)=>gateway.handle({
    owner:"a",native,generation:0,body:{account:"a",historyGeneration:0,id,...command},
    request:{method:"POST",url:native?"/api/opc":"/mobile/opc",raw:{signal:new AbortController().signal},
      headers:{"content-type":"application/json","x-startupbot-history-generation":"0"}},
    session:{run:work=>f.ledger.tx(work)},
  });
  for(const native of [false,true])assert.equal((await run(native,{action:"read"})).renameAvailable,true);
  options.pending=true;
  options.reply="Original answer";
  assert.notEqual((await post(body,0)).status,200);
  const {request,task}=s.get("SELECT request,task FROM ai_ken_plans WHERE owner='a'");
  options.pending=false;
  await ai.reconcile("a",request);
  for(const native of [false,true]) {
    assert.notEqual((await run(native,{action:"read"})).renameAvailable,true);
    await assert.rejects(run(native,{action:"rename",name:"Changed",revision}),{status:409,message:"opc_changed"});
    assert.equal(f.ledger.db.prepare("SELECT task FROM opc_deliveries WHERE owner=? AND company=?").get("a",id).task,task);
  }
  const saved=await send(post,{action:"read",id,recoverKen:true});
  assert.equal(saved.name,"Private company");
  assert.equal(saved.tasks[0].id,task);
  assert.equal(saved.tasks[0].output,options.reply);
  assert.equal(calls.length,1);
  assert.equal(s.active("a").spent,4);
});

for(const action of ["read","visit","resume"]) {
  test("invalidated Ken delivery on "+action+" preserves the receipt and requires fresh confirmation",async t=>{
    const {body,post,s,options,f,ai,calls}=await setup(t);
    const {id,revision}=body;
    const cookie=await f.login("a");
    const web=command=>f.call("/opc",cookie,{account:"a",historyGeneration:0,...command});
    const {profile}=await (await web({action:"read",id})).json();
    const other=await send(post,{action:"create",version:1,profile:{...profile,approved:true,name:"Studio"}});
    await send(post,{action:"memorySave",id,item:{key:"",revision:0,title:"Details",kind:"note",
      note:"Original source",location:"",approved:true,companyIds:[id,other.id],workIds:[]}});
    const read={action:"read",id};
    const initial=await send(post,read);
    const original={...body,memoryRevision:initial.ken.memoryRevision};
    options.pending=true;
    assert.equal((await post(original,0)).status,409);
    const {request,task}=s.get("SELECT request,task FROM ai_ken_plans WHERE owner='a'");
    const {memoryRevision}=await (await web({action:"read",id:other.id})).json();
    assert.equal((await web({action:"revoke",id:other.id,confirm:other.id,revision:other.revision,memoryRevision})).status,200);
    const held=await send(post,{...read,recoverKen:true});
    assert.equal(held.revision,revision);
    assert.equal(held.ken,undefined);
    const recovery=action==="resume"
      ? {action,id,revision:(await send(post,{action:"pause",id,revision})).revision}
      : {action,id,...(action==="read" && {recoverKen:true})};
    options.pending=false;
    await ai.reconcile("a",request);
    const receipt=()=>f.settings.commercial.ken.receipt("a",id,task,request);
    const paid=receipt();
    assert.equal(paid.providerCostMicros,4);
    const refreshed=await send(post,recovery);
    assert.deepEqual(refreshed.tasks,[]);
    assert.ok(refreshed.revision>revision);
    assert.ok(refreshed.ken);
    assert.notEqual(refreshed.ken.memoryRevision,original.memoryRevision);
    const repeated=await send(post,{...read,recoverKen:true});
    assert.equal(repeated.revision,refreshed.revision);
    assert.equal(repeated.ken.memoryRevision,refreshed.ken.memoryRevision);
    assert.equal((await post(original,0)).status,409);
    assert.equal((await post({...original,revision:refreshed.revision},0)).status,409);
    assert.deepEqual(receipt(),paid);
    assert.equal(s.active("a").spent,4);
    assert.equal(s.active("a").pending,0);
    assert.equal(calls.length,1);
    const fresh={...body,revision:refreshed.revision,memoryRevision:refreshed.ken.memoryRevision};
    const answer=await send(post,fresh);
    assert.equal(answer.tasks.length,1);
    assert.notEqual(answer.tasks[0].id,task);
    assert.equal((await post(fresh,0)).status,409);
    assert.deepEqual(receipt(),paid);
    assert.equal(s.active("a").spent,8);
    assert.equal(calls.length,2);
  });
}
