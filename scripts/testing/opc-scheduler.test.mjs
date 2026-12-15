import { afterEach,beforeEach,expect,it } from "vitest";
import { startMobileFixture } from "./mobile-chat-fixture.mjs";
import { companySchedules } from "../../apps/ai-pilot/opc-scheduler.mjs";
import { companyStore } from "../../apps/ai-pilot/opc.mjs";
import { mobileScheduleIssuer } from "../../apps/ai-pilot/mobile-schedule-issuer.mjs";

let f,alice,id,issuer;
const profile={version:1,locale:"vi",approved:true,stage:"existing",template:"agency",name:"Studio",goal:"Chăm sóc khách",consent:false,source:"CRM",product:"App",audience:"Shops"};
const call=async(action,body={})=>f.call("/opc",alice,{account:"alice",id,action,...body});
const read=async()=> (await call("read")).json();
const due=(at=Date.now()-1000)=>f.ledger.db.prepare("UPDATE opc_companies SET state=json_set(state,'$.schedule.nextAt',?) WHERE id=?").run(at,id);
function worker(check=issuer,admit=()=>true) {
  return companySchedules(f.ledger,companyStore(f.ledger.db),check,admit,
    owner=>f.ledger.db.prepare("SELECT generation FROM ai_schedule_generations WHERE owner=?").get(owner)?.generation ?? 0);
}
beforeEach(async()=>{
  f=await startMobileFixture();
  f.settings.opcOwners=["alice"];
  alice=await f.login("alice");
  issuer=mobileScheduleIssuer(f.settings.accountOrigin,f.http);
  id=(await (await call("create",{profile,version:0})).json()).id;
  const response=await call("schedule",{revision:1,confirm:id,hosted:true,time:"08:00",timeZone:"America/New_York"});
  expect(response.status).toBe(200);
  expect(await response.text()).not.toContain("proof");
});
afterEach(async()=>f.close());

it("claims once across two workers without a visit, suppresses unchanged inputs and handles a new day",async()=>{
  due(1);
  expect((await (await call("visit")).json()).tasks).toEqual([]);
  await Promise.all([worker().tick(),worker().tick()]);
  const first=await read();
  expect(first.tasks[0].occurrence).toEqual({schedule:first.schedule.id,due:1});
  expect(first.checks).toHaveLength(1);
  due(2);
  await worker().tick();
  const second=await read();
  expect(second.tasks).toEqual(first.tasks);
  expect(second.checks[0].status).toBe("unchanged");
  await call("replace",{revision:second.revision,profile:{...profile,goal:"New"},clearTasks:true});
  due(3);
  await worker().tick();
  const last=await read();
  expect(last.tasks[0].occurrence.due).toBe(3);
  expect(last.tasks[0].output).toContain("New");
  expect(last.checks).toHaveLength(3);
  expect(f.generations).toEqual([]);
});

it("rejects delayed authorization after cancellation",async()=>{
  due();
  const gate=Promise.withResolvers();
  const active=worker({check:()=>gate.promise}).tick();
  expect((await call("unschedule",{revision:2})).status).toBe(200);
  gate.resolve(true);
  await active;
  expect((await read()).tasks).toEqual([]);
  expect(f.ledger.db.prepare("SELECT count(*) n FROM opc_authorizations").get().n).toBe(0);
});

it("blocks stale input and revoked sessions, even after a restart",async()=>{
  f.ledger.db.prepare("UPDATE opc_companies SET state=json_set(state,'$.profile.updatedAt',1) WHERE id=?").run(id);
  due();
  await f.reopen();
  alice=await f.login("alice");
  await expect.poll(async()=> (await read()).checks?.[0]?.status).toBe("stale");
  expect((await read()).tasks).toEqual([]);
  due();
  await f.call("/sessions/logout-all",alice,{account:"alice"});
  await worker().tick();
  alice=await f.login("alice");
  expect((await read()).schedule).toMatchObject({inactive:true,time:"08:00"});
});
it("allows a weekly occurrence and refuses an invalid weekday",async()=>{
  const input={revision:2,hosted:true,confirm:id,time:"12:30",timeZone:"UTC"};
  expect((await call("schedule",{...input,weekday:7})).status).toBe(400);
  const plan=await (await call("schedule",{...input,weekday:0})).json();
  expect(new Date(plan.schedule.nextAt).getUTCDay()).toBe(0);
});

it.each([true,false])("keeps occurrence attribution separate when refreshing an approved source (accepted=%s)",async accepted=>{
  due();
  await worker().tick();
  const prior=await read();
  if (accepted) await call("accept",{revision:prior.revision,task:prior.tasks[0].id});
  f.ledger.db.prepare("UPDATE opc_companies SET state=json_set(state,'$.profile.updatedAt',1) WHERE id=?").run(id);
  const next=await (await call("verify",{confirm:id,revision:prior.revision+Number(accepted)})).json();
  if (!accepted) expect(next.tasks[0].occurrence).toBeUndefined();
  due();
  await worker().tick();
  const current=await read();
  expect(current.tasks).toHaveLength(1);
  expect(current.tasks[0].id).not.toBe(prior.tasks[0].id);
  expect(current.checks[0].status).toBe(accepted?"prepared":"unchanged");
  expect(current.pastOutcomes.total).toBe(1);
});
it("preserves paused settings without dispatch authority on logout",async()=>{
  await call("pause",{revision:2});
  expect((await f.call("/logout",alice,{})).ok).toBe(true);
  alice=await f.login("alice");
  expect((await read()).schedule).toMatchObject({inactive:true,time:"08:00"});
});
it("never enrolls a local database for a hosted job",()=>{
  const local=companyStore(f.ledger.db,{localOnly:true});
  expect(()=>f.ledger.tx(()=>local("alice",{action:"read",id},{hosted:true}))).toThrow("opc_invalid");
});

it.each([true,false])("ignores an expired worker response (%s) after another worker takes over",async valid=>{
  due();
  const a=Promise.withResolvers(),b=Promise.withResolvers();
  const first=worker({check:()=>a.promise}).tick();
  const {retry}=f.ledger.db.prepare("SELECT retry FROM opc_authorizations").get();
  await expect.poll(()=>Date.now()).toBeGreaterThan(retry-60000);
  f.ledger.db.exec("UPDATE opc_authorizations SET retry=0");
  const second=worker({check:()=>b.promise}).tick();
  a.resolve(valid);
  await first;
  const before=await read();
  expect(before.schedule.hosted).toBe(true);
  expect(before.tasks).toEqual([]);
  b.resolve(true);
  await second;
  expect((await read()).tasks).toHaveLength(1);
});

it("keeps the original hosted schedule running when a different device logs out",async()=>{
  const second=await f.login("alice");
  expect((await f.call("/logout",second,{})).ok).toBe(true);
  due();
  await worker().tick();
  expect((await read()).tasks).toHaveLength(1);
});
it("requires new approval after the issuing session signs out during a check",async()=>{
  due();
  const gate=Promise.withResolvers();
  const tick=worker({check:()=>gate.promise}).tick();
  expect((await f.call("/logout",alice,{})).ok).toBe(true);
  gate.resolve(true);
  await tick;
  alice=await f.login("alice");
  const state=await read();
  expect(state.tasks).toEqual([]);
  expect(state.schedule).toMatchObject({inactive:true,time:"08:00",timeZone:"America/New_York"});
  expect(f.ledger.db.prepare("SELECT count(*) n FROM opc_authorizations").get().n).toBe(0);
  expect((await call("schedule",{revision:state.revision,confirm:id,hosted:true,time:"08:00",timeZone:"America/New_York"})).ok).toBe(true);
  due();
  await worker().tick();
  expect((await read()).tasks).toHaveLength(1);
});

it("keeps the approved account check running after the last device signs out",async()=>{
  expect((await call("schedule",{revision:2,confirm:id,hosted:true,afterLogout:true,time:"08:00",timeZone:"UTC"})).ok).toBe(true);
  expect((await f.call("/logout",alice,{})).ok).toBe(true);
  due();
  await worker().tick();
  alice=await f.login("alice");
  expect((await read()).tasks).toHaveLength(1);
});
