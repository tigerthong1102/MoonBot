// Opt-in isolated shift. Exercise the real order service with a synthetic Bot API.
import assert from "node:assert/strict";
import {setTimeout as delay} from "node:timers/promises";
import {shopFixture} from "./zalo-shop-fixture.mjs";

process.env.STARTUPBOT_ZALO_OFFICIAL_PILOT="1";
process.env.STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT="1";
const shop={products:[{name:"Cơm gà",price:45000,limit:750},{name:"Cơm chay",price:35000,limit:1250}],fee:15000};
const {f,activate,bot,event,hook,command}=await shopFixture({shop,limit:8000});
const orders=Array.from({length:1000},(_,i)=>{
  const [text,due]=[["2 cơm gà",105000],["3 cơm chay",120000],["1 cơm gà và 1 cơm chay",95000],["1 cơm chay",50000]][i%4];
  return {guest:"guest"+i,text,due,address:(i+1)+" Lê Lợi, Quận 1"};
});
const start=Date.now();
const amount=n=>n.toLocaleString("vi-VN")+" ₫";
const dbCount=()=>f.ledger.db.prepare("SELECT count(*) n FROM zalo_shop_outbox WHERE status='sent'").get().n;
async function stage(name,make,perOrder){
  const offset=bot.sent.length;
  for(let at=0;at<orders.length;at+=24){
    const group=orders.slice(at,at+24);
    await Promise.all(group.map(async item=>{
      const response=await hook(make(item));
      assert.equal(response.status,200);
      await response.arrayBuffer();
    }));
  }
  // Wait for durable receipts, never repeat a request when the outcome is unknown.
  const expected=orders.length*perOrder,deadline=Date.now()+120000;
  while(dbCount()<offset+expected && Date.now()<deadline)await delay(50);
  const batch=bot.sent.slice(offset);
  console.log(name,"replies",batch.length,"receipts",dbCount(),"elapsedMs",Date.now()-start);
  assert.equal(batch.length,expected);
  assert.equal(dbCount(),offset+expected);
  return batch;
}
function checkCustomers(batch,phrase) {
  const messages=batch.filter(m=>m.chat_id.startsWith("room-guest"));
  const byChat=new Map(messages.map(m=>[m.chat_id,m.text]));
  assert.equal(messages.length,orders.length);
  for(const o of orders){
    const text=byChat.get("room-"+o.guest);
    assert.ok(text?.includes(phrase));
    assert.equal(text.match(/DH\d+/)?.[0],o.id);
  }
}
function staffTickets(batch,role){
  const tickets=batch.filter(m=>m.chat_id==="room-"+role);
  const byOrder=new Map(tickets.map(m=>[m.text.match(/DH\d+/)?.[0],m.text]));
  assert.equal(tickets.length,orders.length);
  assert.equal(byOrder.size,orders.length);
  return byOrder;
}
try{
  let s=await activate();
  for(const role of ["kitchen","driver"]){
    const invitation=await command("invite",{role},s);
    assert.equal((await hook(event(role,invitation.code))).status,200);
    s=await command("approveRole",{role,consent:true},await command("sync"));
  }
  const quotes=await stage("quote",o=>event(o.guest,o.text+" giao "+o.address),1);
  const byChat=new Map(quotes.map(m=>[m.chat_id,m.text]));
  for(const o of orders){
    const quote=byChat.get("room-"+o.guest);
    assert.ok(quote?.includes("Tổng "+amount(o.due)) && quote.includes(o.address));
    const match=quote.match(/Chốt (DH\d+)-\d+/);
    o.confirm=match[0];o.id=match[1];
  }
  assert.equal(new Set(orders.map(o=>o.id)).size,1000);
  const accepted=await stage("confirm",o=>event(o.guest,o.confirm),2);
  checkCustomers(accepted,"Đã nhận đơn");
  const kitchen=staffTickets(accepted,"kitchen");
  for(const o of orders)assert.doesNotMatch(kitchen.get(o.id),/Lê Lợi|Thu hộ/);
  const ready=await stage("ready",o=>event("kitchen","Xong "+o.id),2);
  checkCustomers(ready,"đã chuẩn bị xong");
  const driver=staffTickets(ready,"driver");
  for(const o of orders){
    const ticket=driver.get(o.id);
    assert.ok(ticket.includes("Thu hộ "+amount(o.due)) && ticket.includes(" · "+o.address));
  }
  assert.equal((await command("report")).totals.cod,92500000);
  const onRoad=await stage("dispatch",o=>event("driver","Đang giao "+o.id),1);
  checkCustomers(onRoad,"đang trên đường giao");
  const delivered=await stage("deliver",o=>event("driver","Đã giao "+o.id),1);
  checkCustomers(delivered,"Đã hoàn tất đơn");
  const before=await command("report");
  assert.equal(before.totals.unsettled,92500000);
  assert.equal(before.totals.verified,0);
  assert.equal(before.totals.cod,0);
  const row=await command("sync"),first=row.orders.find(o=>o.id===orders[0].id);
  const payment={id:first.id,amount:105000,orderRevision:first.revision,consent:true};
  await command("payment",payment,row);
  await assert.rejects(command("payment",payment,row),/shop_changed/);
  await command("newShift",{shop,consent:true,carryDebt:true},await command("sync"));
  await f.reopen();
  const report=await command("report",{period:"all"});
  const {finished,goods,fees,gross,verified,unsettled,cod,net}=report.totals;
  assert.deepEqual({finished,goods,fees,gross,verified,unsettled,cod,net},
    {finished:1000,goods:77500000,fees:15000000,gross:92500000,verified:105000,unsettled:92395000,cod:0,net:105000});
  assert.equal(report.accounts[0].orders.filter(o=>o.due>0).length,999);
  assert.equal(report.accounts[0].closed[0].count,1000);
  assert.doesNotMatch(JSON.stringify(report),/Lê Lợi|room-guest/);
  assert.equal(bot.sent.length,7000);
  assert.equal(f.generations.length,0);
  assert.equal(f.behavior.keyCalls,0);
  if(process.env.STARTUPBOT_ZALO_QA_DIR)await writeExports(report,process.env.STARTUPBOT_ZALO_QA_DIR);
  console.log("PASS 1000 deliveries, 7000 receipts, closed shift, restart, no AI",JSON.stringify(report.totals));
}finally{await f.close();}

async function writeExports(report,dir){
  const {createRequire}=await import("node:module");
  const {writeFileSync}=await import("node:fs");
  const {join}=await import("node:path");
  const {exportLedger}=await import("../../apps/ai-pilot/zalo-books.js");
  const {exportXml}=await import("../../apps/ai-pilot/zalo-xml.js");
  const {exportPdf}=await import("../../apps/ai-pilot/zalo-pdf.js");
  const load=createRequire(import.meta.url);
  const save=(ext,data)=>writeFileSync(join(dir,"ca-giao-hang-gia-lap-1000."+ext),new Uint8Array(data),{flag:"wx",mode:0o600});
  for(const kind of ["xlsx","txt","docx"])save(kind,exportLedger(load("xlsx"),report,kind));
  save("xml",exportXml(report));
  const {sampleGlyph}=await import("./zalo-print-fixture.mjs");
  save("pdf",await exportPdf(load("pdf-lib"),report,sampleGlyph));
  console.log("Saved five synthetic shift exports");
}
