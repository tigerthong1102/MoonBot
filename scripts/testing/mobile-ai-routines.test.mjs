import {randomUUID} from "node:crypto";
import {beforeEach,afterEach,it,expect,vi} from "vitest";
import {Ledger} from "../../apps/ai-pilot/ledger.mjs";
import {mobileAiRoutines} from "../../apps/ai-pilot/mobile-ai-routines.mjs";
import {mobileScheduleIssuer} from "../../apps/ai-pilot/mobile-schedule-issuer.mjs";
import {drainAiRoutines} from "../../apps/ai-pilot/mobile-ai-routine-drain.mjs";
import {router} from "../../apps/ai-pilot/router.mjs";
import {startMobileFixture} from "./mobile-chat-fixture.mjs";
let f,peer,alice,body,calls,worker,other,beforeKey,fail,supplierMicros,monotonic;
beforeEach(async()=>{
  f=await startMobileFixture(); alice=await f.login("alice"); f.grant("alice");
  peer=new Ledger(f.file); calls=0;beforeKey=null;fail=false;supplierMicros=100;monotonic=()=>performance.now();
  const http=async(url,init)=>{
    if(url.endsWith("/keys")) {await beforeKey?.();return Response.json({key:"fake",data:{hash:"fixture"}});}
    if(url.includes("/generation?id=")) return Response.json({data:{id:new URL(url).searchParams.get("id"),total_cost:0.0001}});
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");calls++;
    if(fail) throw Error("lost reply");
    expect(JSON.parse(init.body).messages).toEqual([{role:"user",content:"fixture prompt"}]);
    return Response.json({id:"gen-"+randomUUID(),choices:[{finish_reason:"stop",message:{content:"fixture result"}}],usage:{cost:supplierMicros/1e6}});
  };
  [worker,other]=[f.ledger,peer].map(db=>mobileAiRoutines(db,router(db,f.settings,http),()=>f.config,mobileScheduleIssuer(f.settings.accountOrigin,f.http),()=>monotonic()));
  body={account:"alice",id:randomUUID(),prompt:"fixture prompt",time:"09:00",timeZone:"Asia/Ho_Chi_Minh",runs:1};
});
afterEach(async()=>{peer.db.close();await f.close();});
async function enable(){
 const quote=await (await f.call("/ai-routines/quote",alice,body)).json();
 const data={...body,...quote,consent:"schedule-managed-ai"};
 expect((await f.call("/ai-routines/enable",alice,data)).status).toBe(200);
 f.ledger.db.prepare("UPDATE ai_schedules SET nextAt=? WHERE owner=? AND id=?").run(Date.now()-100,"alice",body.id);
}
it("blocks new schedules and rechecks the chat kill switch before provider dispatch",async()=>{
 const quote=await (await f.call("/ai-routines/quote",alice,body)).json();
 f.config.disabledMobileSkills=["chat"]; f.save();
 expect((await f.call("/ai-routines/quote",alice,body)).status).toBe(409);
 expect((await f.call("/ai-routines/enable",alice,{...body,...quote,consent:"schedule-managed-ai"})).status).toBe(409);
 expect(other.listing("alice").schedules).toHaveLength(0);
 f.config.disabledMobileSkills=[]; f.save();
 await enable();
 beforeKey=()=>{f.config.disabledMobileSkills=["chat"]; f.save();};
 await worker.tick();
 expect(calls).toBe(0);
 expect(peer.db.prepare("SELECT state,cost FROM requests").get()).toMatchObject({state:"retryable",cost:0});
});
it("drains full batches immediately and stops when the queue is empty",async()=>{
  let remaining=35, calls=0;
  const source={tick:async()=>{calls++;return remaining-- > 0;}};
  let batches=0;
  while(await drainAiRoutines(source,()=>false)) batches++;
  expect(batches).toBe(2);
  expect(calls).toBe(36);
  expect(await drainAiRoutines(source,()=>true)).toBe(false);
  expect(calls).toBe(36);
});
it("rejects padded zones and quarantines older malformed rows without blocking other schedules",async()=>{
  expect((await f.call("/ai-routines/quote",alice,{...body,timeZone:" UTC "})).status).toBe(400);
  await enable();
  f.ledger.db.prepare("UPDATE ai_schedules SET timeZone=' UTC ' WHERE owner=? AND id=?").run("alice",body.id);
  expect(await worker.tick()).toBe(true);
  expect(other.listing("alice").schedules[0].active).toBe(0);
  const id=randomUUID(),next={...body,id};
  const quote=await (await f.call("/ai-routines/quote",alice,next)).json();
  expect((await f.call("/ai-routines/enable",alice,{...next,...quote,consent:"schedule-managed-ai"})).status).toBe(200);
  f.ledger.db.prepare("UPDATE ai_schedules SET nextAt=? WHERE owner=? AND id=?").run(Date.now()-100,"alice",id);
  expect(await worker.tick()).toBe(true);
  expect(calls).toBe(1);
});
it("claims an eligible first-use trial atomically with a scheduled reservation",async()=>{
  const bob=await f.login("bob");
  f.config.mobileTrial={creditMicros:30000,days:2,maxAccounts:2};f.save();
  const next={...body,account:"bob",id:randomUUID()};
  const quote=await (await f.call("/ai-routines/quote",bob,next)).json();
  expect((await f.call("/ai-routines/enable",bob,{...next,...quote,consent:"schedule-managed-ai"})).status).toBe(200);
  expect(peer.db.prepare("SELECT 1 FROM users WHERE id='bob'").get()).toBeUndefined();
  f.ledger.db.prepare("UPDATE ai_schedules SET nextAt=? WHERE owner='bob'").run(Date.now()-100);
  await worker.tick();
  expect(calls).toBe(1);
  expect(peer.db.prepare("SELECT count(*) n FROM orders WHERE owner='bob' AND sku='mobile_trial'").get().n).toBe(1);
  expect(other.listing("bob").runs[0].status).toBe("completed");
});
it("rolls back the trial when the scheduled reservation cannot be funded",async()=>{
  const bob=await f.login("bob");
  f.config.mobileTrial={creditMicros:1,days:2,maxAccounts:2};f.save();
  const next={...body,account:"bob",id:randomUUID()};
  const quote=await (await f.call("/ai-routines/quote",bob,next)).json();
  expect((await f.call("/ai-routines/enable",bob,{...next,...quote,consent:"schedule-managed-ai"})).status).toBe(200);
  f.ledger.db.prepare("UPDATE ai_schedules SET nextAt=? WHERE owner='bob'").run(Date.now()-100);
  await worker.tick();
  expect(calls).toBe(0);
  expect(peer.db.prepare("SELECT count(*) n FROM orders WHERE owner='bob' AND sku='mobile_trial'").get().n).toBe(0);
  expect(peer.db.prepare("SELECT 1 FROM users WHERE id='bob'").get()).toBeUndefined();
});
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
it("rejects a stale enable when a different session is revoked during issuer verification",async()=>{
  const second=await f.login("alice"), third=await f.login("alice");
  const sessions=(await (await f.call("/sessions",third,{account:"alice"})).json()).sessions;
  const target=sessions.find(row=>row.current).id;
  const quote=await (await f.call("/ai-routines/quote",alice,body)).json();
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  f.behavior.beforeMe=()=>{f.behavior.beforeMe=null;entered.resolve();return release.promise;};
  const pending=f.call("/ai-routines/enable",alice,{...body,...quote,consent:"schedule-managed-ai"});
  await entered.promise;
  try {expect((await f.call("/sessions/revoke",second,{account:"alice",sessionId:target})).status).toBe(200);}
  finally {release.resolve();}
  expect((await pending).status).toBe(401);
  expect(other.listing("alice").schedules).toHaveLength(0);
});
it("stops scheduled spending when the owner signs out or revokes sessions",async()=>{
  await enable();
  expect((await f.call("/sessions/logout-all",alice,{account:"alice"})).status).toBe(200);
  await worker.tick();
  expect(calls).toBe(0);
  expect(other.listing("alice").schedules[0].active).toBe(0);
});
it("does not dispatch when the issuer session is revoked outside the gateway",async()=>{
  await enable();
  f.tokens.clear();
  await worker.tick();
  expect(calls).toBe(0);
  expect(other.listing("alice").runs[0].status).toBe("skipped");
  expect(peer.db.prepare("SELECT count(*) n FROM requests").get().n).toBe(0);
});
it("rechecks issuer revocation after key provisioning and releases the hold",async()=>{
  await enable();
  beforeKey=()=>f.tokens.clear();
  await worker.tick();
  expect(calls).toBe(0);
  expect(peer.db.prepare("SELECT state,cost FROM requests").get()).toMatchObject({state:"retryable",cost:0});
});
it("fences an older scheduler that tries to dispatch without issuer verification",async()=>{
  await enable();
  const id=randomUUID();
  peer.db.prepare("INSERT INTO ai_schedule_runs VALUES (?,?,?,?,?,?,'reserved',NULL,NULL,NULL)").run("alice",id,body.id,1,Date.now(),Date.now());
  expect(()=>peer.db.prepare("UPDATE ai_schedule_runs SET status='dispatched' WHERE owner=? AND id=?").run("alice",id)).toThrow("issuer verification required");
  expect(peer.db.prepare("SELECT status FROM ai_schedule_runs WHERE owner=? AND id=?").get("alice",id).status).toBe("reserved");
});
it("does not dispatch with a stale issuer check after the process pauses",async()=>{
  await enable();
  let ticks=0; monotonic=()=>ticks++ === 0 ? 0 : 6000;
  await worker.tick();
  expect(calls).toBe(0);
  expect(peer.db.prepare("SELECT state,cost FROM requests").get()).toMatchObject({state:"retryable",cost:0});
});
it("does not dispatch after system sleep even if the monotonic clock stopped",async()=>{
  await enable();
  let now=Date.now(),ticks=0;
  const clock=vi.spyOn(Date,"now").mockImplementation(()=>now);
  monotonic=()=>{ if (ticks++) now+=6000; return 0; };
  try {
    await worker.tick();
    expect(calls).toBe(0);
    expect(peer.db.prepare("SELECT state,cost FROM requests").get()).toMatchObject({state:"retryable",cost:0});
  } finally { clock.mockRestore(); }
});
it.each(["issuer unavailable","legacy grant without proof"])("skips scheduled dispatch with %s", async reason=>{
  await enable();
  if (reason==="issuer unavailable") f.behavior.authOffline=true;
  else peer.db.prepare("UPDATE ai_schedules SET issuerProof=NULL WHERE owner=? AND id=?").run("alice",body.id);
  expect(await worker.tick()).toBe(true);
  expect(calls).toBe(0);
  expect(peer.db.prepare("SELECT status FROM ai_schedule_runs WHERE owner=? AND routine=?").all("alice",body.id))
    .toEqual([{status:"skipped"}]);
  expect(peer.db.prepare("SELECT count(*) AS n FROM requests WHERE owner=?").get("alice").n).toBe(0);
});
it("discloses the issuer session expiry in the quote and rejects a shorter replacement session",async()=>{
  f.behavior.scheduleExpiry=Date.now()+2*86400000;
  const quote=await (await f.call("/ai-routines/quote",alice,body)).json();
  expect(quote.expires).toBe(f.behavior.scheduleExpiry);
  f.behavior.scheduleExpiry-=86400000;
  expect((await f.call("/ai-routines/enable",alice,{...body,...quote,consent:"schedule-managed-ai"})).status).toBe(503);
  expect(other.listing("alice").schedules).toHaveLength(0);
});
it.each([true,false])("scopes remote revocation to the issuing session (target issuer=%s)",async issuing=>{
  const otherSession=await f.login("alice");
  const sessions=(await (await f.call("/sessions",otherSession,{account:"alice"})).json()).sessions;
  const target=sessions.find(row=>row.current!==issuing).id;
  await enable();
  expect((await f.call("/sessions/revoke",alice,{account:"alice",sessionId:target})).status).toBe(200);
  await worker.tick();
  expect(calls).toBe(issuing ? 0 : 1);
  if (issuing) expect(other.listing("alice").schedules[0].active).toBe(0);
  expect((await f.call("/ai-routines/list",issuing ? otherSession : alice,{account:"alice"})).status).toBe(200);
});
it("does not dispatch a reserved run after logout-all during provisioning",async()=>{
  await enable();
  beforeKey=async()=>expect((await f.call("/sessions/logout-all",alice,{account:"alice"})).status).toBe(200);
  await worker.tick();
  expect(calls).toBe(0);
  expect(peer.db.prepare("SELECT state,cost FROM requests").get()).toMatchObject({state:"retryable",cost:0});
});
it("stops schedules on sign-out",async()=>{
  await enable();
  expect((await f.call("/logout",alice,{})).status).toBe(200);
  await worker.tick();
  expect(calls).toBe(0);
  expect(other.listing("alice").schedules[0].active).toBe(0);
});
it("does not cancel a new schedule when retrying an unconfirmed sign-out",async()=>{
  const second=await f.login("alice");
  await enable();
  f.behavior.authOffline=true;
  expect((await f.call("/logout",alice,{})).status).toBe(503);
  expect(other.listing("alice").schedules[0].active).toBe(0);
  f.behavior.authOffline=false;
  const next={...body,id:randomUUID()};
  const quote=await (await f.call("/ai-routines/quote",second,next)).json();
  expect((await f.call("/ai-routines/enable",second,{...next,...quote,consent:"schedule-managed-ai"})).status).toBe(200);
  expect((await f.call("/logout",alice,{})).status).toBe(200);
  expect(other.listing("alice").schedules.find(row=>row.id===next.id).active).toBe(1);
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
  f.ledger.db.prepare("UPDATE ai_schedules SET nextAt=?").run(Date.now()-100);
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
  f.ledger.settle=()=>{throw Error("simulated crash after recording provider generation and output");};
  await worker.tick();expect(other.listing("alice").runs[0].output).toBeNull();
  peer.db.exec("UPDATE ai_schedule_runs SET reconcileAt=0");
  const restarted=new Ledger(f.file);
  try {
    const transport=async(url)=>{
      expect(url).toContain("/generation?id=");
      return Response.json({data:{id:new URL(url).searchParams.get("id"),total_cost:0.0001}});
    };
    const after=mobileAiRoutines(restarted,router(restarted,f.settings,transport),()=>f.config,mobileScheduleIssuer(f.settings.accountOrigin,f.http));
    await after.tick();expect(after.listing("alice").runs).toMatchObject([{status:"completed",output:"fixture result"}]);
    expect(calls).toBe(1);
  } finally {restarted.db.close();}
});
it("caps wallet debits while recording full supplier overage against the global budget",async()=>{
  await enable();const cap=worker.listing("alice").schedules[0].cap;
  supplierMicros=cap+10000;const before=f.ledger.summary("alice").purchased;await worker.tick();
  expect(f.ledger.summary("alice")).toMatchObject({purchased:before-cap,usage:{cost:cap},recent:[{cost:cap}]});
  expect(peer.db.prepare("SELECT cap,supplierCost FROM managed_routine_charges").get()).toMatchObject({cap,supplierCost:supplierMicros});
  expect(peer.db.prepare("SELECT cost FROM requests").get().cost).toBe(supplierMicros);
  expect(peer.db.prepare("SELECT micros FROM managed_daily_cost").get().micros).toBe(supplierMicros);
});
it("uses the persisted wallet cap for reconciliation after reopening the ledger",async()=>{
  await enable();const cap=worker.listing("alice").schedules[0].cap, before=f.ledger.summary("alice").purchased;
  f.ledger.settle=()=>{throw Error("fixture crash");};await worker.tick();
  const request=peer.db.prepare("SELECT id,generation FROM requests").get();
  const restarted=new Ledger(f.file);
  try {
    const settlement=router(restarted,f.settings,async()=>Response.json({data:{id:request.generation,total_cost:(cap+10000)/1e6}}));
    await settlement.reconcile("alice",request.id);await settlement.reconcile("alice",request.id);
    expect(restarted.summary("alice").purchased).toBe(before-cap);
    expect(restarted.db.prepare("SELECT micros FROM managed_daily_cost").get().micros).toBeGreaterThan(cap);
  } finally {restarted.db.close();}
});
it("records an expired preparation as skipped without marking a dispatch",async()=>{
  await enable();beforeKey=()=>{
    peer.db.exec("UPDATE inference_attempts SET expires=1");peer.recoverPreparing();
  };
  await worker.tick();expect(calls).toBe(0);expect(other.listing("alice").runs[0].status).toBe("skipped");
});
it("skips a previous local day when resuming and preserves the next run allowance",async()=>{
  await enable();peer.db.exec("UPDATE ai_schedules SET nextAt=1");
  await worker.tick();const state=other.listing("alice");expect(calls).toBe(0);
  expect(state.runs).toEqual([]);expect(state.schedules[0].remaining).toBe(1);
});
it("recovers an existing intent and refuses a second active grant after repricing",async()=>{
  await enable();
  const old=await (await f.call("/ai-routines/receipt",alice,{account:"alice",id:body.id})).json();
  f.config.maxOutputUsdPerMillion/=2; f.save();
  const quote=await (await f.call("/ai-routines/quote",alice,body)).json();
  expect(quote.perRunMicros).toBeLessThan(old.schedule.cap);
  expect((await f.call("/ai-routines/enable",alice,{...body,id:randomUUID(),...quote,consent:"schedule-managed-ai"})).status).toBe(409);
  expect(worker.listing("alice").schedules).toHaveLength(1);
});
it("binds the exact 31-day expiry to an owner quote and rejects forged or stale approval",async()=>{
 const quote=await (await f.call("/ai-routines/quote",alice,body)).json();
 expect(quote.expires-Date.now()).toBeLessThanOrEqual(31*86400000);
 const grant={...body,...quote,consent:"schedule-managed-ai"};
 expect((await f.call("/ai-routines/enable",alice,{...grant,expires:quote.expires+86400000})).status).toBe(409);
 expect((await f.call("/ai-routines/enable",alice,{...grant,prompt:"different"})).status).toBe(409);
 expect((await f.call("/ai-routines/enable",alice,{...grant,nextAt:quote.nextAt+60000})).status).toBe(409);
 peer.db.exec("UPDATE ai_schedule_quotes SET validUntil=0");
 expect((await f.call("/ai-routines/enable",alice,grant)).status).toBe(409);
});
it("requires fresh confirmation when the quoted first scheduled minute has passed", async()=>{
 const first=(Math.floor(Date.now()/60000)+1)*60000;
 const clock=vi.spyOn(Date,"now").mockReturnValue(first-1000);
 try {
   const input={...body,time:new Date(first).toISOString().slice(11,16),timeZone:"UTC"};
   const quote=await (await f.call("/ai-routines/quote",alice,input)).json();
   expect(quote.nextAt).toBe(first);
   clock.mockReturnValue(first+1);
   const consent={...input,...quote,consent:"schedule-managed-ai"};
   expect((await f.call("/ai-routines/enable",alice,consent)).status).toBe(409);
   expect(worker.listing("alice").schedules).toEqual([]);
   const revised=await (await f.call("/ai-routines/quote",alice,input)).json();
   expect(revised.nextAt).toBe(first+86400000);
   expect((await f.call("/ai-routines/enable",alice,{...consent,...revised})).status).toBe(200);
   expect(worker.listing("alice").schedules[0].expires).toBe(revised.expires);
 } finally {clock.mockRestore();}
});

it("retires the schedule and private output while a restarted worker settles staged usage exactly once",async()=>{
 await enable();
 f.ledger.settle=()=>{throw Error("simulated crash");};
 await worker.tick();
 f.settings.accountDeletionReview=true;
 const {receipt}=await (await f.call("/account-deletion/start",alice,{account:"alice"})).json();
 const result=await f.call("/account-deletion/confirm",alice,{account:"alice",receipt,otp:"12345678",confirm:"erase-personal-gateway-data-and-request-account-review"});
 expect(result.status).toBe(202);
 expect(other.listing("alice").schedules).toEqual([]);
 expect(peer.db.prepare("SELECT output FROM ai_schedule_runs").get().output).toBeNull();
 peer.db.exec("UPDATE ai_schedule_runs SET reconcileAt=0");
 const restarted=new Ledger(f.file);
 try {
   const tick=mobileAiRoutines(restarted,router(restarted,f.settings,async()=>Response.json({data:{id:restarted.db.prepare("SELECT generation FROM requests").get().generation,total_cost:0.0001}})),()=>f.config);
   await tick.tick();await tick.tick();
   expect(restarted.db.prepare("SELECT spent FROM grants").get().spent).toBe(100);
   expect(restarted.db.prepare("SELECT secret FROM users").get().secret).toBeNull();
   expect(tick.listing("alice")).toEqual({schedules:[],runs:[]});
   expect(()=>restarted.issue("alice")).toThrow();
   expect(calls).toBe(1);
 } finally {restarted.db.close()}
});

it("preserves spending approved by a different session during an unconfirmed logout",async()=>{
  const second=await f.login("alice");
  await enable();
  f.behavior.authOffline=true;
  expect((await f.call("/logout",second,{})).status).toBe(503);
  expect(other.listing("alice").schedules[0].active).toBe(1);
  f.behavior.authOffline=false;
  expect((await f.call("/logout",second,{})).ok).toBe(true);
  await worker.tick();
  expect(calls).toBe(1);
});

it.each(["logout","stop","logout-all","revoke"])("honors an account schedule after ordinary logout only (%s)",async action=>{
  const quote=await (await f.call("/ai-routines/quote",alice,{...body,afterLogout:true})).json();
  const enable={...body,...quote,consent:"schedule-managed-ai-account"};
  expect((await f.call("/ai-routines/enable",alice,enable)).ok).toBe(true);
  const target=(await (await f.call("/sessions",alice,{account:"alice"})).json()).sessions.find(row=>row.current).id;
  if(action==="revoke") expect((await f.call("/sessions/revoke",alice,{account:"alice",sessionId:target})).ok).toBe(true);
  else if(action==="logout-all") expect((await f.call("/sessions/logout-all",alice,{account:"alice"})).ok).toBe(true);
  else {
    expect((await f.call("/logout",alice,{})).ok).toBe(true);
    expect((await f.call("/ai-routines/list",alice,{account:"alice"})).status).toBe(401);
    if(action==="stop") {
      const fresh=await f.login("alice");
      expect((await f.call("/ai-routines/revoke",fresh,{account:"alice",id:body.id,version:1})).ok).toBe(true);
    }
  }
  peer.db.prepare("UPDATE ai_schedules SET nextAt=? WHERE owner=? AND id=?").run(Date.now()-100,"alice",body.id);
  await worker.tick();
  await worker.tick();
  expect(calls).toBe(action==="logout"?1:0);
});
it.each([undefined,"schedule-managed-ai"])("rejects an account quote without matching consent (%s)",async consent=>{
  const response=await f.call("/ai-routines/quote",alice,{...body,afterLogout:true});
  expect(response.status).toBe(200);
  const quote=await response.json();
  expect((await f.call("/ai-routines/enable",alice,{...body,...quote,consent})).status).toBe(409);
  expect(other.listing("alice").schedules).toHaveLength(0);
  expect(calls).toBe(0);
});
it("cannot upgrade a legacy quote to spending after logout",async()=>{
  const quote=await (await f.call("/ai-routines/quote",alice,body)).json();
  expect((await f.call("/ai-routines/enable",alice,{...body,...quote,consent:"schedule-managed-ai-account"})).status).toBe(409);
});
