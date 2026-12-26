import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {shopFixture} from "./zalo-shop-fixture.mjs";
import {kenInput,casesForKen} from "./zalo-ken-cases.mjs";

// Model outputs are untrusted observations. Never pass them to commands or payments.
const file=process.argv[2];
if(file==="--input"){console.log(kenInput());process.exit(0);}
const jobs=casesForKen(),expected=jobs.map(j=>j.expected);
const keys=["goods","fees","gross","received","unsettled","refund"];
function score(rows) {
  assert.equal(rows.length,expected.length);
  const diffs=[];
  const totals=Object.fromEntries(keys.map(k=>[k,0]));
  for(const [i,r] of rows.entries()) {
    assert.ok(Array.isArray(r)&&r.length===9&&r[0]===i+1&&Number.isFinite(r[2])&&r[2]>=0);
    keys.forEach((k,n)=>{
      assert.ok(Number.isSafeInteger(r[n+3])&&r[n+3]>=0);
      totals[k]+=r[n+3];
    });
    const fields=["id","status","quantity",...keys].filter((_,j)=>r[j]!==expected[i][j]);
    if(fields.length)diffs.push({id:r[0],fields});
  }
  return {pass:expected.length-diffs.length,total:rows.length,totals,diffs};
}
async function check([id,name,price,unit,message,state,paid]){
  const shop={products:[{name,price,unit,limit:500}],fee:17000};
  const {f,activate,hook,event,command,bot}=await shopFixture({shop});
  try {
    await activate();
    async function send(text) {
      const payload=event("buyer",text);
      assert.equal((await hook(payload)).status,200);
      const calls=bot.sent.length;
      assert.equal((await hook(payload)).status,200);
      assert.equal(bot.sent.length,calls);
    }
    for(const text of message.split(" → "))await send(text);
    let row=await command("sync");
    const current=()=>row.orders[0];
    const scope=()=>({id:current().id,orderAt:current().at,orderRevision:current().revision,authority:row.authority});
    if(paid&&state!=="giao xong"){
      row=await command("edit",{...scope(),items:current().items.map(({name,count})=>({name,count})),pickup:true,address:"",instruction:"",paid,consent:true},row);
    }
    if(state.startsWith("đã hủy")) {
      await send("hủy đơn");
      row=await command("sync");
    }
    if(state==="giao xong"||state.startsWith("đã chốt")){
      await send("Chốt "+current().id+"-"+current().revision);
      row=await command("sync");
    }
    if(state==="giao xong"){
      for(const step of ["ready","delivered"])row=await command("step",{...scope(),step},row);
      if(paid){
        const {accounts:[{book,orders}]}=await command("statement");
        const payment={book,id:current().id,amount:paid,version:orders[0].version,consent:true};
        await command("collect",payment);
        await assert.rejects(command("collect",payment),/shop_changed/);
      }
    }
    await f.reopen();
    const {totals}=await command("report",{period:"all"});
    assert.equal(f.generations.length,0);
    const {orders}=await command("sync");
    assert.ok(orders.length<=1);
    const o=orders[0];
    const info=!o&&bot.sent.at(-1)?.text.match(/(\d+) suất Cơm chiên × ([\d.]+) ₫ · Tiền hàng ([\d.]+) ₫/u);
    if(info){
      assert.equal(Number(info[2].replaceAll(".","")),price);
      assert.equal(Number(info[3].replaceAll(".","")),Number(info[1])*price);
    }
    const status=info?"info":o?.hold?"review":({missing:"ask",kitchen:"open",cancelled:"refund"})[o?.phase]??o?.phase??"unknown";
    if(status==="quote")assert.equal(o.total,o.items[0].count*price+o.fee);
    return [id,status,info?Number(info[1]):o?.items[0]?.count??0,...keys.map(k=>totals[k])];
  } finally {await f.close();}
}
process.env.STARTUPBOT_ZALO_OFFICIAL_PILOT=process.env.STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT="1";
const actual=[];
for(const j of jobs)actual.push(await check(j.sample));
const engine=score(actual);
const model=file?score(JSON.parse(readFileSync(file,"utf8")).rows):undefined;
console.log(JSON.stringify({expected:score(expected).totals,engine,model},null,2));
if(engine.diffs.length||model?.diffs.length)process.exitCode=1;
