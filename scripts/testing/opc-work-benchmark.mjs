import assert from "node:assert/strict";
import {cpus,arch,platform} from "node:os";
import {setTimeout as delay} from "node:timers/promises";
import {runPlan} from "../../apps/ai-pilot/opc-plan.js";
import {startMobileFixture} from "./mobile-chat-fixture.mjs";

const profile={version:1,approved:true,name:"Studio",customer:"Mai",question:"Giá?",consent:true,
  cash:"2026-01,VND,0,123\n2026-01-02,A1,in,123",cashSource:"Sổ quỹ",goal:"Giữ khách",
  product:"Thiết kế",source:"Bảng giá",audience:"Cửa hàng",locale:"vi",template:"agency",stage:"existing"};
const required = {brief:"Giữ khách",sales:"Mai",cash:"123 VND",marketing:"Cửa hàng",week:"Ngày 5"};
const account="synthetic";
const f=await startMobileFixture();
try {
  f.settings.opcOwners=[account];
  const cookie=await f.login(account);
  const call=async body=>{
    const response=await f.call("/opc",cookie,{account,...body});
    const data=await response.json();
    if (!response.ok) throw Error(data.error.code);
    return data;
  };
  let version=0;
  async function sample(serial,issuerDelayMs) {
    const {id}=await call({action:"create",version,profile});
    const plan=await call({action:"plan",id,revision:1,confirm:id,kinds:Object.keys(required),limitMicros:0});
    let live=0,peak=0;
    f.behavior.beforeMe=async()=>{
      peak=Math.max(peak,++live);
      if (issuerDelayMs) await delay(issuerDelayMs);
      live--;
    };
    const cpu=process.cpuUsage(),start=performance.now();
    let failure=null;
    try {
      await runPlan(plan,{step:call,current:()=>true,progress:()=>{},device:{hardwareConcurrency:serial?1:8}});
    } catch(error){ failure=error.message }
    const ms=performance.now()-start;
    const {user,system}=process.cpuUsage(cpu);
    delete f.behavior.beforeMe;
    const result=await call({id,action:"read"});
    assert.equal(result.tasks.length,5-result.remaining.length);
    assert.equal(new Set(result.tasks.map(t=>t.kind)).size,result.tasks.length);
    for(const task of result.tasks) {
      assert(task.output.includes(required[task.kind]));
      assert.equal(task.status,"review");
      assert.equal(task.providerCostMicros,0);
    }
    version=(await call({action:"delete",id,revision:result.revision,confirm:id})).version;
    return {ms,cpuMs:(user+system)/1000,peak,completed:result.tasks.length,limit:plan.workLimit,failure};
  }
  const metrics=[];
  for(const issuerDelayMs of [0,15]){
    const groups=[[],[]];
    for(let i=0;i<12;i++)for(const mode of i%2?[1,0]:[0,1])groups[mode].push(await sample(mode===0,issuerDelayMs));
    for(const [mode,samples] of groups.entries()){
      const sorted=samples.map(x=>x.ms).sort((a,b)=>a-b);
      metrics.push({mode:mode?"adaptive":"serial",issuerDelayMs,p50:sorted[5],p95:sorted[11],
        maxOverlappingIssuerChecks:Math.max(...samples.map(s=>s.peak)),completed:samples.reduce((a,x)=>a+x.completed,0),samples});
    }
  }
  assert.equal(f.generations.length,0);
  console.log(JSON.stringify({platform:platform(),arch:arch(),cpu:cpus()[0].model,node:process.version,
    scope:"Synthetic loopback, one company per batch, step requests only. Issuer waits may overlap. SQLite writes serialize. No human decisions.",
    providerCalls:f.generations.length,peakProcessRssKiB:process.resourceUsage().maxRSS,metrics},null,2));
  if(metrics.some(m=>m.completed!==60))process.exitCode=1;
}finally{await f.close()}
