import {it,expect,vi} from "vitest";
import {startMobileFixture} from "./mobile-chat-fixture.mjs";
import {capacity,workAdmission} from "../../apps/ai-pilot/opc-work.mjs";
import {clientLimit,runPlan} from "../../apps/ai-pilot/opc-plan.js";

const kinds=["brief","sales","cash","marketing","week"];
const profile={version:1,approved:true,name:"Store",customer:"Mai",question:"How much?",consent:true,
  cash:"2026-01,VND,0,123\n2026-01-02,A1,in,123",cashSource:"Statement",goal:"Retention",
  product:"Trial",source:"List",audience:"Students",locale:"en",template:"saas",stage:"existing"};

async function fixture(test) {
  const f = await startMobileFixture();
  try{
    f.settings.opcOwners=["alice","bob"];
    let cookie=await f.login("alice");
    const call=(action,params={})=>f.call("/opc",cookie,{account:"alice",action,...params});
    const {id}=await (await call("create",{version:0,profile})).json();
    const plan={id,revision:1,confirm:id,kinds,limitMicros:0};
    const read=async()=> (await call("read",{id})).json();
    await test({id,plan,call,read,f,restart:async()=>{await f.reopen();cookie=await f.login("alice");}});
    expect(f.generations).toEqual([]);
  } finally {await f.close()}
}

it("enforces selected scope and zero cost, resumes unfinished work and fences canceled writes",async()=>{
  await fixture(async({call,plan,id,read,restart,f})=>{
    for(const invalid of [{limitMicros:1},{limitMicros:null},{confirm:"no"},{kinds:[]},
      {kinds:["brief","brief"]},{kinds:["send"]}])
      expect((await call("plan",{...plan,...invalid})).status).toBe(400);
    const data=await (await call("plan",plan)).json();
    expect(data.remaining).toEqual(kinds);
    const job={id,kind:"brief",plan:data.plan.id};
    expect((await f.call("/opc",await f.login("bob"),{...job,account:"bob",action:"work"})).status).toBe(404);
    const first=await (await call("work",job)).json();
    expect(await (await call("work",job)).json()).toEqual(first);
    await restart();
    expect((await read()).remaining).toEqual(kinds.slice(1));
    f.behavior.authOffline=true;
    expect((await call("work",{...job,kind:"cash"})).status).toBe(503);
    f.behavior.authOffline=false;
    expect((await read()).tasks).toHaveLength(1);
    f.settings.opcOwners=[];
    expect((await call("work",{...job,kind:"cash"})).status).toBe(403);
    expect((await call("cancelPlan",job)).status).toBe(200);
    f.settings.opcOwners=["alice"];
    expect((await call("work",{...job,kind:"cash"})).status).toBe(409);
    const result=await read();
    expect(result.tasks).toHaveLength(1);
    expect(result.plan).toBeUndefined();
  });
});

it("invalidates dispatched plans after pause, resume, edits or revocation",async()=>{
  await fixture(async({id,call,plan,read})=>{
    for(const action of ["pause","replace","revoke"]){
      const data=await (await call("plan",{...plan,revision:(await read()).revision})).json();
      const response=await call(action,{id,revision:data.revision,confirm:id,profile:{...profile,goal:"New"}});
      expect(response.status).toBe(200);
      if(action==="pause")expect((await call("resume",{id,revision:(await read()).revision})).status).toBe(200);
      expect((await call("work",{id,plan:data.plan.id,kind:"cash"})).status).toBe(409);
      expect((await read()).tasks).toEqual([]);
    }
  });
});

it("persists five selected results under a single company and requires five separate decisions",async()=>{
  await fixture(async({call,plan,read})=>{
    const data=await (await call("plan",plan)).json();
    expect((await call("plan",{...plan,revision:data.revision})).status).toBe(409);
    const progress=[];
    await runPlan({...data,workLimit:1},{current:()=>true,device:{},progress:n=>progress.push(n),
      step:async body=>(await call("work",body)).json()});
    const result=await read();
    expect(result.remaining).toEqual([]);
    expect(new Set(result.tasks.map(t=>t.kind))).toEqual(new Set(kinds));
    expect(result.tasks.every(t=>t.plan===data.plan.id && t.status==="review" && t.providerCostMicros===0)).toBe(true);
    expect(progress).toEqual([0,1,2,3,4,5]);
  });
});

it("limits resource use across companies, and frees issuer slots after rejection",async()=>{
  expect(capacity(8,128*1024**2,0)).toBe(0);
  expect(capacity(8,128*1024**2,0,1024**3)).toBe(1);
  expect(capacity(8,1024**3,0,128*1024**2)).toBe(0);
  expect(capacity(8,1024**3,10)).toBe(1);
  expect(capacity(8,1024**3,0)).toBe(5);
  expect(clientLimit(5,{hardwareConcurrency:8,connection:{saveData:true}})).toBe(1);
  expect(clientLimit(5,{hardwareConcurrency:8,deviceMemory:2})).toBe(1);
  const admit=workAdmission(()=>1);
  const gate=Promise.withResolvers();
  const group=Array.from({length:4},(_,i)=>admit(String(i),()=>gate.promise));
  for(const owner of ["0","4"])await expect(admit(owner,()=>1)).rejects.toMatchObject({message:"opc_busy",status:429});
  gate.resolve(true);
  await Promise.all(group);
  await expect(admit("0",()=>Promise.reject(new Error("issuer")))).rejects.toThrow("issuer");
  expect(await admit("0",()=>2)).toBe(2);
});

it("overlaps five independent requests, stops new work on interruption and never retries uncertain results",async()=>{
  const data={id:"company",plan:{id:"plan",kinds},remaining:kinds,workLimit:5};
  const gate=Promise.withResolvers();
  const step=vi.fn(async body=>{await gate.promise;return body});
  const settings={step,progress:vi.fn(),current:()=>true,device:{hardwareConcurrency:8}};
  const run=runPlan(data,settings);
  expect(step).toHaveBeenCalledTimes(5);
  gate.resolve();
  await run;
  const fail=vi.fn(async()=>{throw new Error("uncertain")});
  await expect(runPlan({...data,workLimit:1},{...settings,step:fail})).rejects.toThrow("uncertain");
  expect(fail).toHaveBeenCalledTimes(1);
  let open=true;
  const close=vi.fn(async body=>{open=false;return body});
  await runPlan({...data,workLimit:1},{...settings,current:()=>open,step:close});
  expect(close).toHaveBeenCalledTimes(1);
});

vi.mock("node:os",async original=>({...await original(),freemem:()=>1024**3,availableParallelism:()=>8,loadavg:()=>[0,0,0]}));

it("limits overlapping authorizations and cancels queued writes even after all five started",async()=>{
  await fixture(async({call,plan,read,f,id})=>{
    const data=await (await call("plan",plan)).json();
    const gate=Promise.withResolvers();
    let pending=0;
    f.behavior.beforeMe=()=>{pending++;return gate.promise};
    const active=kinds.map(kind=>call("work",{id,plan:data.plan.id,kind}));
    try {
      await vi.waitFor(()=>expect(pending).toBe(5));
      delete f.behavior.beforeMe;
      const busy=await call("work",{id,plan:data.plan.id,kind:"cash"});
      expect(busy.status).toBe(429);
      expect((await busy.json()).error.code).toBe("opc_busy");
      expect((await call("cancelPlan",{id,plan:data.plan.id})).status).toBe(200);
    } finally {gate.resolve()}
    expect((await Promise.all(active)).map(r=>r.status)).toEqual([409,409,409,409,409]);
    expect((await read()).tasks).toEqual([]);
  });
});

it("accounts for manual and scheduled work that finishes before a plan request",async()=>{
  await fixture(async({id,plan,read,call})=>{
    const scheduled=await (await call("schedule",{id,revision:1,confirm:id,time:new Date(Date.now()+120000).toISOString().slice(11,16),timeZone:"UTC"})).json();
    const data=await (await call("plan",{...plan,kinds:["week","brief"],revision:scheduled.revision})).json();
    expect((await call("draft",{id,revision:data.revision,kind:"week"})).status).toBe(200);
    const now=vi.spyOn(Date,"now").mockReturnValue(scheduled.schedule.nextAt);
    try {
      expect((await call("visit",{id})).status).toBe(200);
      const saved=await read();
      expect(saved.remaining).toEqual([]);
      expect(saved.tasks).toMatchObject([{kind:"brief",plan:data.plan.id,origin:"schedule"},
        {kind:"week",plan:data.plan.id,origin:"manual"}]);
      for (const kind of ["brief","week"])
        expect((await call("work",{id,kind,plan:data.plan.id})).status).toBe(200);
      expect((await read()).revision).toBe(saved.revision);
    } finally {now.mockRestore()}
  });
});
