import {trades} from "../zalo-vn-scenarios.mjs";
import fs from "node:fs";
import assert from "node:assert/strict";
import {resolve} from "node:path";
const dir=resolve(process.argv[2])+"/";
const json=f=>JSON.parse(fs.readFileSync(dir+f));
const {publisher,web}=json("private.json"),loaded=json("wrangler.json");
const base=new URL(process.argv[3]);
assert.equal(base.protocol,"https:");
assert.equal(base.href,base.origin+"/");
assert.ok(/^startupbot-zalo-verify-[a-f0-9]{8}$/.test(loaded.name));
assert.ok(base.hostname.startsWith(loaded.name+".")&&base.hostname.endsWith(".workers.dev"));
assert.ok(!base.port&&base.hostname.split(".").length===4);
assert.ok(Number(loaded.vars.UNTIL)>Date.now());
const request=(start,count,identity=publisher)=>fetch(base.origin+"/v1/exercise",{method:"POST",headers:{authorization:"Bearer "+identity.auth,"user-agent":"StartupBot-Codex-QA/1.0"},body:JSON.stringify({start,count}),redirect:"error",signal:AbortSignal.timeout(15000)});
const get=async(start,count)=>{
 const r=await request(start,count);
 assert.equal(r.status,200);
 return r.json();
};
assert.equal((await request(1,1,web)).status,403);
assert.equal((await request(1,11)).status,400);
const initial=await get(1,0);
const expected={finished:0,goods:0,fees:0,gross:0,received:0,unsettled:0};
const max=1000;
for(let n=1;n<=max;n++){
  const goods=trades[(n-1)%trades.length][5],fees=n%3===1?0:17000;
  expected.finished++;expected.goods+=goods;expected.fees+=fees;expected.gross+=goods+fees;
  expected[n%2===0?"received":"unsettled"]+=goods+fees;
}
if(process.argv[4]==="--inspect"){
  for(const k of Object.keys(expected))assert.equal(initial.totals[k],expected[k],k);
  console.log(JSON.stringify({verified:expected,at:new Date()}));
  process.exit(0);
}
assert.equal(process.argv.length,4);
const run=async()=>{
 let index=0,added=0;
 const t=performance.now();
 await Promise.all(Array.from({length:4},async()=>{
    while(index<max){
      const start=index+1;index+=10;
      const data=await get(start,10);
      added+=data.added;
    }
 }));
 const ms=Math.round(performance.now()-t);
 const {totals}=await get(1,0);
 for(const k of Object.keys(expected))assert.equal(totals[k],expected[k],k);
 return {added,ms};
};
const first=await run(),duplicate=await run();
assert.equal(first.added+initial.totals.finished,max);
assert.equal(duplicate.added,0);
console.log(JSON.stringify({initial:initial.totals.finished,first,duplicate,expected,at:new Date()},null,2));
