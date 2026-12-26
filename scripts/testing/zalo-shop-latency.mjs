// Synthetic provider only. The test rate is not a Zalo allowance. Run with Node and arguments <parallel> <mock latency ms>.
import {performance} from "node:perf_hooks";
import {setTimeout as delay} from "node:timers/promises";

import assert from "node:assert/strict";
import {Agent,request} from "node:http";
process.env.STARTUPBOT_ZALO_OFFICIAL_PILOT=process.env.STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT="1";
const {shopFixture}=await import("./zalo-shop-fixture.mjs");
const shop={products:[{name:"Cơm gà",price:45000,limit:1000}],fee:0};

const parallel=Number(process.argv[2]||1);
assert.ok(Number.isInteger(parallel)&&parallel>=1&&parallel<=16);
const {f,activate,event,bot,command}=await shopFixture({shop,limit:2100});
const wait=Number(process.argv[3]||50), times=[],received=[],agent=new Agent({maxSockets:32,keepAlive:true});
let active=0,peak=0,start;
try {
Object.assign(f.settings.zaloShop,{parallel,perSecond:240});
await f.reopen();
await activate();
const inner=f.behavior.zalo;
f.behavior.zalo=async(url,...args)=>{
 if(!url.pathname.endsWith('/sendMessage'))return inner(url,...args);
 active++;peak=Math.max(peak,active);await delay(wait);active--;
 const result=await inner(url,...args);
 times.push(performance.now()-start);return result;
};
const input=Array.from({length:1000},(_,i)=>event("customer-"+i,"1 cơm gà tự lấy"));
const endpoint=f.url+new URL(bot.url).pathname;
start=performance.now();
await Promise.all(input.map(payload=>new Promise((yes,no)=>{
 const req=request(endpoint,{agent,method:"POST",headers:{"content-type":"application/json","x-bot-api-secret-token":bot.secret}}, res=>{
 res.resume();res.on("end",()=>{if(res.statusCode!==200)return no(Error("status "+res.statusCode));received.push(performance.now()-start);yes()});
 });req.on("error",no);req.end(JSON.stringify(payload));
})));
assert.equal(received.length,1000);
while(times.length<1000 && performance.now()-start<150000)await delay(25);
assert.ok(peak<=parallel);
const row=await command("sync");
assert.equal(row.orders.length,1000);assert.equal(row.queue.sent,1000);assert.equal(times.length,1000);assert.equal(new Set(bot.sent.map(v=>v.chat_id)).size,1000);
assert.equal(f.generations.length,0);assert.ok(bot.sent.every(m=>m.text.includes("45.000")));
const stats=items=>[1,500,950,990,1000].map(i=>Math.round(items[i-1]));
console.log(JSON.stringify({count:times.length,wait,parallel,peak,percentiles:["first","p50","p95","p99","last"],models:f.generations.length,accepted:stats(received),receipts:stats(times)}));
}finally{agent.destroy();await f.close();}
