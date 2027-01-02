import {test} from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {authorize,vault} from "./auth.mjs";
import {fixtureBindings} from "./session-fixture.mjs";

const origin="https://app.startupbot.ai";
test("business registration stays in the verified browser account and current history",async()=>{
  let owner="owner-a",calls=0;
  const env={MUTATE:{limit:()=>({success:true})},WORKSPACES:fixtureBindings(),WEB_SECRET:randomBytes(32).toString("base64"),
    MOBILE_HISTORY:{company(identity,body){
      calls++;
      assert.deepEqual(identity,{account:"owner-a",token:"session-fixture"});
      if (body.action==="discover") return {status:200,data:{opc:"pilot",historyGeneration:8}};
      assert.deepEqual(body,{action:"registrationRead",id:"only-one",historyGeneration:8});
      return {status:200,data:{id:"only-one",registration:null,revision:1}};
    }},
    ACCOUNTS:{fetch:async()=>Response.json({user:{id:owner,emailVerified:true,email:"owner@example.test"}})}};
  async function session(temporary=false){
    const sid=crypto.randomUUID();
    const res=await vault(env,new Request(origin)).set(new Response(),"__Host-sb-web",{token:"session-fixture",id:sid,userId:owner,temporary},900);
    const cookie=res.headers.get("set-cookie").split(";")[0];
    return (body,id=sid,from=origin)=>authorize(new Request(origin+"/api/web/business-profiles",{
      headers:{cookie,"x-startupbot-session":id,origin:from,"content-type":"application/json"},
      method:"POST",body:JSON.stringify(body),
    }),env);
  }
  const post=await session();
  const query={action:"discover"};
  const res=await post(query);
  assert.equal(res.status,200);
  assert.match(res.headers.get("cache-control"),/no-store/);
  const {scope,historyGeneration,opc}=await res.json();
  assert.equal(opc,"pilot");
  assert.equal(historyGeneration,8);
  assert.match(scope,/^[0-9a-f]{64}$/);
  const read={action:"registrationRead",id:"only-one",scope,historyGeneration};
  assert.equal((await post(read)).status,200);
  assert.equal((await post({...read,scope:"other"})).status,409);
  assert.equal((await post({...read,owner:"other"})).status,400);
  assert.equal((await post({...read,action:"visit"})).status,400);
  assert.equal((await post({...read,historyGeneration:undefined})).status,400);
  assert.equal((await post(read,"wrong")).status,401);
  assert.equal((await post(read,undefined,"https://untrusted.invalid")).ok,false);
  assert.equal((await (await session(true))(query)).status,403);
  assert.equal(calls,2);
  env.MOBILE_HISTORY.company=()=>{throw new Error("offline");};
  const outage=await post(read);
  assert.equal(outage.status,503);
  assert.equal((await outage.json()).error,"opc_unavailable");
  env.MOBILE_HISTORY.company=()=>{owner="owner-b";return {status:200,data:{id:"only-one"}};};
  assert.equal((await post(read)).status,401);
});

test("verified Settings owners can discover, save and export through the owned gateway",async t=>{
  const {startMobileFixture}=await import("../../scripts/testing/mobile-chat-fixture.mjs");
  const {createCompanyGateway}=await import("../../apps/ai-pilot/opc-gateway.mjs");
  const {Fault}=await import("../../apps/ai-pilot/fault.mjs");
  const fixture=await startMobileFixture();
  t.after(()=>fixture.close());
  const accountOrigin="https://startupbot-accounts.startupbot-pilot-038904.workers.dev";
  const settings={accountOrigin,businessProfiles:"verified-owners"};
  const accounts={async me(token,options){
    assert.equal(token,"test-session");
    assert.equal(options.requireVerifiedEmail,true);
    return {id:"alice"};
  }};
  const gateway=createCompanyGateway(fixture.ledger,settings,Fault,accounts);
  const env={MUTATE:{limit:()=>({success:true})},WORKSPACES:fixtureBindings(),WEB_SECRET:randomBytes(32).toString("base64"),
    MOBILE_HISTORY:{company:(...args)=>gateway.companyProfile(...args)},
    ACCOUNTS:{fetch:async()=>Response.json({user:{id:"alice",emailVerified:true,email:"alice@example.test"}})}};
  const sid=crypto.randomUUID();
  const res=await vault(env,new Request(origin)).set(new Response(),"__Host-sb-web",{token:"test-session",id:sid,userId:"alice",temporary:false},900);
  const cookie=res.headers.get("set-cookie").split(";")[0];
  const post=body=>authorize(new Request(origin+"/api/web/business-profiles",{
    headers:{cookie,"x-startupbot-session":sid,origin,"content-type":"application/json"},method:"POST",body:JSON.stringify(body),
  }),env);
  const discovery=await post({action:"discover"});
  assert.equal(discovery.status,200);
  const {scope,historyGeneration,opc}=await discovery.json();
  assert.equal(opc,"profiles");
  const request=body=>post({scope,historyGeneration,...body});
  const profile={version:1,approved:true,locale:"en",stage:"existing",template:"agency",name:"QA",
    goal:"First launch",product:"Design",audience:"Shops",source:"Brief",consent:false};
  const created=await request({action:"create",profile,version:0});
  assert.equal(created.status,200);
  const {id}=await created.json();
  assert.ok(id);
  const saved=await request({action:"read",id});
  assert.equal((await saved.json()).profile.name,"QA");
  const transfer=await request({action:"export",id});
  assert.equal(transfer.status,200);
  const data=await transfer.json();
  assert.equal(data.profile.name,"QA");
  assert.deepEqual(data.tasks,[]);
  assert.ok(Array.isArray(data.history));
  assert.equal((await request({action:"export",id,historyGeneration:historyGeneration+1})).status,409);
  assert.equal((await request({action:"draft",id,kind:"brief"})).status,400);
});
