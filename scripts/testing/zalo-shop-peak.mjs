// Usage: node --experimental-strip-types scripts/testing/zalo-shop-peak.mjs
// Local HTTP, synthetic accounts and mock Zalo only. No real recipients or keys.
import { Agent, request } from "node:http";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { shopFixture } from "./zalo-shop-fixture.mjs";
import { termsVersion } from "../../apps/ai-pilot/zalo-authorization.js";

process.env.STARTUPBOT_ZALO_OFFICIAL_PILOT="1";
process.env.STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT="1";
const count=1000;
const shop={products:[{name:"Cơm gà",price:45000,limit:count}],fee:15000};
const {f,activate,bot,event,hook,command}=await shopFixture({shop,limit:2100});
const selfService=process.argv.includes("--self-service");
if(process.argv.includes("--inbox"))f.settings.zaloInboxDesk=true;
if (selfService) {
  f.settings.zaloShop.shops=[];
  f.settings.zaloShop.selfServiceLimit=2100;
  await f.reopen();
} else if (f.settings.zaloInboxDesk) await f.reopen();
const start=performance.now(),elapsed=()=>Math.round(performance.now()-start);
let incoming=0;
f.server.on("request",req=>{
  if(req.url.startsWith("/hooks/zalo-shop/") && ++incoming%200===0)console.log("webhooks",incoming,elapsed(),"ms");
});
// The pilot listens on loopback behind HTTPS. Submit the whole burst now,
// with 32 upstream sockets like a proxy pool. --raw also stresses TCP accept.
const pool=new Agent({maxSockets:32,keepAlive:false});
const raw=process.argv.includes("--raw"),tls=process.argv.includes("--edge");
let edge;
console.log("simultaneous events",count,"HTTP sockets",tls?"HTTPS, unpooled to HAProxy, upstream max 32":raw?"unpooled":pool.maxSockets);
async function post(item){
  if(edge)return edge.post(item);
  if(raw){
    const response=await hook(item);
    await response.arrayBuffer();
    return response.status;
  }
  return new Promise((resolve,reject)=>{
    const req=request(f.url+new URL(bot.url).pathname,{agent:pool,method:"POST",headers:{
      "content-type":"application/json","x-bot-api-secret-token":bot.secret}},res=>{
      res.on("error",reject).on("end",()=>resolve(res.statusCode));
      res.resume();
    });
    req.on("error",reject).end(JSON.stringify(item));
  });
}
async function burst(stage,messages){
  const t=performance.now();
  const results=await Promise.allSettled(messages.map(async item=>{
    assert.equal(await post(item),200);
    return Math.round(performance.now()-t);
  }));
  const failed=results.filter(r=>r.status==="rejected");
  const latencies=results.filter(r=>r.status==="fulfilled").map(r=>r.value).sort((a,b)=>a-b);
  console.log(stage, JSON.stringify({successful:latencies.length,failed:failed.length,firstError:failed[0]?.reason?.cause?.code ?? failed[0]?.reason?.code,
    medianMs:latencies[Math.floor(latencies.length*.5)],p95Ms:latencies[Math.ceil(latencies.length*.95)-1],maxMs:latencies.at(-1),sent:bot.sent.length}));
  assert.equal(failed.length,0);
}
try{
  if (selfService) {
    assert.equal((await command("sync")).method,"token");
    const {id,accountId}=await command("begin",{token:"17:synthetic-only"});
    assert.ok(id);
    assert.equal(accountId,"17");
    assert.equal(bot.url,"");
    const active=await command("activate",{id,accountId,consent:true,termsVersion,shop,automation:true});
    assert.equal(active.slot,"self");
    assert.equal(active.phase,"active");
    assert.equal(bot.calls.filter(c=>c==="setWebhook").length,1);
    console.log("Self-service verified, no preconfigured owner or token");
  } else await activate();
  if(tls)edge=await (await import("./zalo-shop-edge.mjs")).startEdge(f,bot);
  incoming=0;
  const batch=Array.from({length:count},(_,i)=>event("c"+i,"1 cơm gà tự lấy"));
  await burst("quote",batch);
  await burst("duplicate",batch);
  const quoted=await command("sync");
  assert.equal(quoted.orders.length,count);
  assert.ok(quoted.orders.every(o=>o.phase==="quote" && o.total===45000 && o.fee===0));
  assert.equal(new Set(quoted.orders.map(o=>o.id)).size,count);
  assert.equal(bot.sent.length,count);
  const expected=new Map(bot.sent.map(m=>[m.chat_id,m.text.match(/Chốt (DH\d+)-\d+/)[1]]));
  assert.equal(expected.size,count);
  assert.equal(new Set(expected.values()).size,count);
  await burst("confirm",bot.sent.map(m=>event(m.chat_id.slice(5),m.text.match(/Chốt DH\d+-\d+/)[0])));
  const done=await command("sync");
  assert.equal(done.orders.length,count);
  assert.ok(done.orders.every(o=>o.phase==="kitchen" && o.total===45000 && o.items[0]?.count===1));
  assert.equal(done.orders.reduce((sum,o)=>sum+o.total,0),45000000);
  assert.equal(bot.sent.length,count*2);
  for(const m of bot.sent.slice(count)) {
    assert.equal(m.text.match(/Đã nhận đơn (DH\d+)/)?.[1],expected.get(m.chat_id));
    assert.ok(expected.delete(m.chat_id));
  }
  assert.equal(expected.size,0);
  assert.equal(done.queue.sent,count*2);
  assert.equal(done.queue.pending??0,0);
  assert.equal(done.queue.unknown??0,0);
  await burst("inventory",[event("c1000","Cơm gà còn bao nhiêu?")]);
  assert.match(bot.sent.at(-1).text,/hiện còn 0 phần/);
  await burst("overflow",[event("c1000","1 cơm gà tự lấy")]);
  assert.equal((await command("sync")).orders.length,count);
  assert.equal(bot.sent.length,count*2+2);
  assert.equal(bot.sent.at(-1).chat_id,"room-c1000");
  assert.match(bot.sent.at(-1).text,/chưa xác nhận đơn mới/);
  const audit=await command("audit",{},done);
  assert.equal(audit.turns[0].prompt,"Cần xử lý ngoài ca");
  const ticket=(await command("sync")).tickets[0];
  assert.equal(ticket.topic,"capacity");
  assert.equal(ticket.id,audit.turns[0].answer);
  assert.equal(ticket.messages[0].text,"1 cơm gà tự lấy");
  assert.equal((await command("attention")).count,1);
  assert.ok(!JSON.stringify(audit.turns[0]).includes("cơm gà"));
  await burst("pickup question",[event("c1000","Mình có thể đến lấy lúc 5 giờ không?")]);
  await burst("acknowledgement",[event("c1001","Cảm ơn!")]);
  const afterQuestion=await command("sync");
  assert.equal(afterQuestion.tickets.length,1);
  assert.equal(afterQuestion.tickets[0].id,ticket.id);
  assert.equal(afterQuestion.tickets[0].topic,"capacity");
  assert.equal(afterQuestion.tickets[0].messages.at(-1).text,"Mình có thể đến lấy lúc 5 giờ không?");
  assert.equal(bot.sent.length,count*2+2);
  console.log("all events processed",elapsed(),"ms");
  await f.reopen();
  const restored=await command("sync");
  assert.equal(restored.orders.length,count);
  assert.equal(restored.queue.sent,count*2+2);
  assert.equal(bot.sent.length,count*2+2);
  const report=await command("report",{period:"all"});
  const rows=report.accounts[0].orders;
  assert.equal(new Set(rows.map(o=>o.id)).size,count);
  assert.equal(rows.reduce((sum,o)=>sum+o.total,0),45000000);
  assert.equal(report.totals.gross,0);
  assert.equal(report.totals.net,0);
  assert.equal(report.totals.unsettled,0);
  assert.equal(report.totals.finished,0);
  console.log("restart verified",rows.length,"open orders, revenue 0, net 0, debt 0");
  const {exportLedger}=await import("../../apps/ai-pilot/zalo-books.js");
  const X=await import("xlsx");
  const bytes=exportLedger(X,report,"xlsx");
  const book=X.read(bytes,{type:"array"});
  const cells=name=>X.utils.sheet_to_json(book.Sheets[name],{header:1}).slice(1);
  const details=cells("Chi tiet don"),items=cells("Mat hang");
  assert.equal(details.length,count);
  assert.equal(items.length,count);
  assert.equal(new Set(details.map(o=>o[1])).size,count);
  assert.equal(new Set(details.map(o=>o[11])).size,count);
  assert.ok(details.every((o,i)=>o[2]==="Đang chuẩn bị" && o[3]===45000 && o[4]===0 &&
    o[1]===items[i][1] && items[i][4]===1 && items[i][5]===45000 && items[i][6]===o[3]));
  console.log("Excel verified",details.length,"orders matched to",items.length,"line items");
  if (process.env.STARTUPBOT_ZALO_QA_DIR) {
    const {writeFileSync}=await import("node:fs");
    const {join}=await import("node:path");
    writeFileSync(join(process.env.STARTUPBOT_ZALO_QA_DIR,"don-gia-lap-1000.xlsx"),new Uint8Array(bytes),{flag:"wx",mode:0o600});
  }
  assert.equal(f.generations.length,0);
  assert.equal(f.behavior.keyCalls,0);
  console.log("PASS",elapsed(),"ms · 1000 orders, 1000 duplicate events, 1000 matching confirmations, 45000000 VND ordered, no unsold stock, no AI, no extra order");
} finally {await edge?.close();pool.destroy();await f.close();}
