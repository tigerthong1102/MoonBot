import assert from "node:assert/strict";
import {Ledger} from "../ledger.mjs";
import {startMobileFixture} from "../../../scripts/testing/mobile-chat-fixture.mjs";
import {mobileSessions} from "../mobile-sessions.mjs";
import {inferenceFixture} from "./inference-fixture.mjs";
import {consumption,bindIssuer} from "./consumption.mjs";

export async function setup(t,goal="Validate calendars",locale="en",{openLedger}={}) {
  const f=await startMobileFixture({openLedger});
  const {s,ai,calls,options}=inferenceFixture();
  t.after(async()=>{await f.close();s.db.close();});
  bindIssuer(s,f.settings.accountOrigin);
  f.settings.commercial=consumption(s,ai,["a","b","c"]);
  const email="a@example.test";
  await f.call("/code",null,{email});
  const {token}=await (await f.call("/login",null,{email,otp:"12345678",client:"companion"})).json();
  const post=(body,generation)=>fetch(f.url+"/api/opc",{method:"POST",headers:{authorization:"Bearer "+token,
    "content-type":"application/json",...(generation===undefined?{}:{"x-startupbot-history-generation":String(generation)})},
    body:JSON.stringify({account:"a",...body})});
  const profile={version:1,approved:true,name:"Private company",stage:"new",template:"saas",goal,
    product:"Private product",audience:"Private audience",source:"Internal",locale,consent:false};
  const result=await post({action:"create",version:0,profile});
  const record=await result.json();
  assert.equal(result.status,200,JSON.stringify(record));
  assert.equal(record.locale,locale);
  const {id,revision,ken}=record;
  const body={action:"kenPlan",id,revision,confirm:id,model:ken.models[0],period:ken.period,limit:ken.limit};
  const session=mobileSessions(f.ledger.db).read({headers:{authorization:"Bearer "+token}},true);
  const today=()=>fetch(f.url+"/api/today?since=0",{headers:{authorization:"Bearer "+token}}).then(r=>r.json());
  return {body,post,s,calls,options,f,ai,session,today};
}

export function setupClaim(t,goal,locale) {
  return setup(t,goal,locale,{openLedger:()=>new Ledger(":memory:")});
}

export async function checkClaim(t,question,reply,status) {
  const {body,post,options,calls}=await setupClaim(t,"Compare incoming orders.");
  options.reply=reply;
  const [task]=(await (await post({...body,action:"kenAsk",question})).json()).tasks;
  assert.equal(task.status,status);
  assert.equal(calls.length,1);
  assert.equal(task.providerCostMicros,4);
}
