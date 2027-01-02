import assert from "node:assert/strict";
import {randomBytes,randomUUID} from "node:crypto";
import test from "node:test";
import {kenPlanning} from "../../apps/ai-pilot/commercial/ken.mjs";
import {Fault} from "../../apps/ai-pilot/fault.mjs";
import {createCompanyGateway} from "../../apps/ai-pilot/opc-gateway.mjs";
import {startMobileFixture} from "../../scripts/testing/mobile-chat-fixture.mjs";
import {authorize,vault} from "./auth.mjs";
import {fixtureBindings} from "./session-fixture.mjs";

const profile={version:1,approved:true,locale:"en",stage:"existing",template:"agency",name:"QA",
  goal:"Launch",product:"Design",audience:"Shops",source:"Brief",consent:false};

async function setup(t) {
  const fixture=await startMobileFixture();
  t.after(()=>fixture.close());
  const {ledger}=fixture,{db}=ledger;
  ledger.issue("alice");
  kenPlanning({db});
  const settings={accountOrigin:"https://startupbot-accounts.startupbot-pilot-038904.workers.dev",businessProfiles:"verified-owners"};
  const gateway=createCompanyGateway(ledger,settings,Fault,{me:async()=>({id:"alice"})});
  const send=async (body,status=200)=>{
    const result=await gateway.companyProfile({account:"alice",token:"fixture"},{historyGeneration:0,...body});
    assert.equal(result.status,status,body.action+" "+result.error);
    return result.data ?? result.error;
  };
  return {db,gateway,send,settings};
}

test("Settings protects shared memory while any linked company has held or undelivered Ken work",async t=>{
  const {db,gateway,send,settings}=await setup(t);
  const {id}=await send({action:"create",profile,version:0});
  const {id:other}=await send({action:"create",profile:{...profile,name:"Studio"},version:1});
  const item={key:"",revision:0,title:"Launch",kind:"note",location:"",note:"Budget",approved:true,companyIds:[id,other],workIds:[]};
  const saved=await send({action:"memorySave",id,item});
  const busy=async()=>{
    assert.equal((await send({action:"read",id:other})).editAvailable,false);
    assert.equal(await send({action:"rename",id:other,revision:1,name:"Later"},409),"opc_locked");
    for (const command of [
      {action:"memorySave",id:other,item:{...item,companyIds:[other]}},
      {action:"memorySave",id,item},
      {action:"memorySave",id,item:{...saved,companyIds:[id],note:"Changed"}},
      {action:"memoryDelete",id,key:saved.key,revision:saved.revision},
      {action:"memoryPart",id:other,upload:randomUUID(),part:0,data:"YWJj"},
    ]) assert.equal(await send(command,409),"opc_busy");
    assert.deepEqual((await send({action:"memoryList",id})).items,[saved]);
  };
  const expires=Date.now()+60000;
  db.prepare("INSERT INTO mobile_sessions VALUES(?,?,?,?)").run("test","alice",Buffer.from("fixture"),expires);
  db.prepare("INSERT INTO opc_deliveries VALUES(?,?,?,?,?,?,?)").run("alice",other,"test","task","request",expires,Buffer.from("fixture"));
  await busy();
  await send({action:"memorySave",id,item:{...item,companyIds:[id],title:"Independent"}});
  db.prepare("UPDATE opc_deliveries SET expires=? WHERE company=?").run(Date.now()-1,other);
  gateway.sweep();
  assert.equal((await send({action:"read",id:other})).editAvailable,true);
  settings.commercial={ken:{held:(owner,company)=>owner==="alice" && company===other}};
  assert.equal((await send({action:"read",id:other})).editAvailable,false);
  assert.equal(await send({action:"memoryDelete",id,key:saved.key,revision:saved.revision},409),"opc_busy");
  delete settings.commercial;
  await send({action:"rename",id:other,revision:1,name:"Updated"});
  db.prepare("INSERT INTO requests(id,owner,fingerprint,state,created) VALUES(?,?,?,?,?)")
    .run("paid","alice","test","held",Date.now());
  db.prepare("INSERT INTO ai_ken_plans VALUES(?,?,?,?,?,?)").run("alice",other,2,"period","task","paid");
  assert.equal(await send({action:"memoryDelete",id,key:saved.key,revision:saved.revision},409),"opc_busy");
  db.prepare("UPDATE requests SET state='settled',cost=0 WHERE owner=? AND id=?").run("alice","paid");
  await send({action:"memoryDelete",id,key:saved.key,revision:saved.revision});
});

test("browser accepts multilingual create and replace with a valid large ledger and preserves both 413 boundaries",async t=>{
  const {gateway}=await setup(t);
  const origin="https://app.startupbot.ai",sid=randomUUID();
  const env={MUTATE:{limit:()=>({success:true})},WORKSPACES:fixtureBindings(),WEB_SECRET:randomBytes(32).toString("base64"),
    MOBILE_HISTORY:{company:(...args)=>gateway.companyProfile(...args)},
    ACCOUNTS:{fetch:async()=>Response.json({user:{id:"alice",emailVerified:true,email:"alice@example.test"}})}};
  const session=await vault(env,new Request(origin)).set(new Response(),"__Host-sb-web",{token:"fixture",id:sid,userId:"alice"},900);
  const cookie=session.headers.get("set-cookie").split(";")[0];
  const post=body=>authorize(new Request(origin+"/api/web/business-profiles",{
    headers:{cookie,"x-startupbot-session":sid,origin,"content-type":"application/json"},method:"POST",body:JSON.stringify(body),
  }),env);
  const {scope,historyGeneration}=await (await post({action:"discover"})).json();
  const cash=["2026-12,USD,250,0",...Array.from({length:250},(_,i)=>
    "2026-12-03,"+String(i).padStart(64,"a")+",subscription,1.00")].join("\n");
  const large={...profile,locale:"zh",cash,template:"custom"};
  for (const [key,length] of Object.entries({name:100,goal:300,source:200,product:300,audience:200,priority:300,
    blocker:300,customer:120,question:500,quote:200,brand:200,performance:300,businessLabel:100,cashSource:200}))
    large[key]="文".repeat(length);
  const create={action:"create",scope,historyGeneration,version:0,profile:large};
  assert.ok(Buffer.byteLength(JSON.stringify(create))>32768);
  const created=await post(create);
  assert.equal(created.status,200);
  const {id,revision}=await created.json();
  const replaced=await post({action:"replace",scope,historyGeneration,id,revision,profile:{...large,name:"新公司"}});
  assert.equal(replaced.status,200);
  assert.equal((await replaced.json()).profile.cash,cash);
  for (const size of [65536,131072]) {
    const response=await post({...create,profile:{...large,cash:"x".repeat(size)}});
    assert.equal(response.status,413);
    assert.equal((await response.json()).error,"request_too_large");
  }
  assert.equal((await post({action:"read",id,scope,historyGeneration,extra:"x".repeat(32768)})).status,413);
});
