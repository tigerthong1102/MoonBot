import {randomUUID} from "node:crypto";
import {beforeEach,afterEach,it,expect} from "vitest";
import {Ledger} from "../../apps/ai-pilot/ledger.mjs";
import {mobileAiRoutines} from "../../apps/ai-pilot/mobile-ai-routines.mjs";
import {router} from "../../apps/ai-pilot/router.mjs";
import {startMobileFixture} from "./mobile-chat-fixture.mjs";
let f,peer,alice,body,calls,worker,other,beforeKey,fail;
beforeEach(async()=>{
  f=await startMobileFixture(); alice=await f.login("alice"); f.grant("alice");
  peer=new Ledger(f.file); calls=0;beforeKey=null;fail=false;
  const http=async(url,init)=>{
    if(url.endsWith("/keys")) {await beforeKey?.();return Response.json({key:"fake",data:{hash:"fixture"}});}
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");calls++;
    if(fail) throw Error("lost reply");
    expect(JSON.parse(init.body).messages).toEqual([{role:"user",content:"fixture prompt"}]);
    return Response.json({id:"gen-"+randomUUID(),choices:[{finish_reason:"stop",message:{content:"fixture result"}}],usage:{cost:0.0001}});
  };
  [worker,other]=[f.ledger,peer].map(db=>mobileAiRoutines(db,router(db,f.settings,http),()=>f.config));
  body={account:"alice",id:randomUUID(),prompt:"fixture prompt",time:"09:00",timeZone:"Asia/Ho_Chi_Minh",runs:1};
});
afterEach(async()=>{peer.db.close();await f.close();});
async function enable(){
 const quote=await (await f.call("/ai-routines/quote",alice,body)).json();
 const data={...body,...quote,consent:"schedule-managed-ai"};
 expect((await f.call("/ai-routines/enable",alice,data)).status).toBe(200);
 f.ledger.db.prepare("UPDATE ai_schedules SET nextAt=? WHERE owner=? AND id=?").run(Date.now()-100,"alice",body.id);
}
it("requires explicit finite consent and rejects another account",async()=>{
 expect((await f.call("/ai-routines/enable",alice,body)).status).toBe(409);
 expect((await f.call("/ai-routines/list",alice,{account:"bob"})).status).toBe(409);
 await enable();
 expect(other.listing("bob")).toEqual({schedules:[],runs:[]});
});
it("admits one due occurrence across two gateways, includes its actual output only after settlement",async()=>{
 await enable();await Promise.all([worker.tick(),other.tick()]);
 expect(calls).toBe(1);expect(other.listing("alice").runs).toMatchObject([{status:"completed",output:"fixture result"}]);
 expect((await (await f.call("/today",alice,{account:"alice",since:0})).json()).aiRoutineRuns).toHaveLength(1);
});
it("releases the hold when a peer revokes the grant during key provisioning",async()=>{
 await enable();beforeKey=()=>peer.tx(()=>other.edit("alice","revoke",{id:body.id,version:1}));
 await worker.tick();expect(calls).toBe(0);
 expect(peer.db.prepare("SELECT state,cost FROM requests").get()).toMatchObject({state:"retryable",cost:0});
});
it("preserves the hold after loss of a dispatched reply and never repeats that occurrence",async()=>{
 await enable();fail=true;await worker.tick();await other.tick();
 expect(calls).toBe(1);expect(other.listing("alice").runs[0].status).toBe("unconfirmed");
 expect(peer.db.prepare("SELECT state FROM requests").get().state).toBe("held");
});
it("honors the shared managed ceiling before either of two owners can overcommit",async()=>{
  await enable();
  const bob=await f.login("bob"); f.grant("bob");
  const next={...body,account:"bob",id:randomUUID()};
  const quote=await (await f.call("/ai-routines/quote",bob,next)).json();
  await f.call("/ai-routines/enable",bob,{...next,...quote,consent:"schedule-managed-ai"});
  f.ledger.db.exec("UPDATE ai_schedules SET nextAt=1");
  f.config.managedLimits.dailyMicros=quote.perRunMicros;
  let release,entered;
  const started=new Promise(resolve=>{entered=resolve;});
  beforeKey=()=>new Promise(resolve=>{release=resolve;entered();});
  const first=worker.tick();await started;await other.tick();release();await first;
  expect(calls).toBe(1);expect(peer.db.prepare("SELECT count(*) n FROM requests").get().n).toBe(1);
});
it("expires permission before dispatch and releases the hold",async()=>{
  await enable();beforeKey=()=>peer.db.prepare("UPDATE ai_schedules SET expires=1").run();
  await worker.tick();expect(calls).toBe(0);
  expect(peer.db.prepare("SELECT cost FROM requests").get().cost).toBe(0);
});
it("withholds staged output until reconciliation and reads it after a process restart",async()=>{
  await enable();
  const original=f.ledger.settle.bind(f.ledger);
  f.ledger.settle=()=>{throw Error("simulated crash after recording provider generation and output");};
  await worker.tick();expect(other.listing("alice").runs[0].output).toBeNull();
  const request=peer.db.prepare("SELECT id,generation FROM requests").get();
  original("alice",request.id,request.generation,100);
  const restarted=new Ledger(f.file);
  try {
    const after=mobileAiRoutines(restarted,router(restarted,f.settings,()=>{throw Error("unexpected re-dispatch");}),()=>f.config);
    await after.tick();expect(after.listing("alice").runs).toMatchObject([{status:"completed",output:"fixture result"}]);
    expect(calls).toBe(1);
  } finally {restarted.db.close();}
});
