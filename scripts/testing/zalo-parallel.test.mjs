import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { shopSettings } from "../../apps/ai-pilot/zalo-shop.mjs";
import { shopFixture } from "./zalo-shop-fixture.mjs";

let fixture;
beforeEach(()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
});
afterEach(async()=>{await fixture?.f.close();fixture=undefined;vi.unstubAllEnvs();});

async function shop(limit=30,perSecond=20) {
  fixture=await shopFixture({limit});
  const {f,activate,hook,event}=fixture;
  Object.assign(f.settings.zaloShop,{parallel:4,perSecond});
  await f.reopen();
  await activate();
  const original=f.behavior.zalo;
  const send=(i,text="1 cơm gà tự lấy")=>hook(event("customer-"+i,text)).then(r=>expect(r.status).toBe(200));
  const burst=count=>Promise.all(Array.from({length:count},(_,i)=>send(i)));
  return {...fixture,original,burst,send};
}
test("requires a bounded operator rate before parallel delivery",()=>{
  const env={STARTUPBOT_ZALO_SELF_SERVICE_LIMIT:"50",STARTUPBOT_ZALO_STORE_KEY:Buffer.alloc(32,10).toString("base64")};
  for(const [parallel,rate] of [["0","1"],["17","9"],["2",undefined],["3","1.5"],["1","0"]])
    expect(()=>shopSettings({...env,STARTUPBOT_ZALO_MAX_IN_FLIGHT:parallel,STARTUPBOT_ZALO_SENDS_PER_SECOND:rate})).toThrow();
  expect(shopSettings({...env,STARTUPBOT_ZALO_MAX_IN_FLIGHT:"4",STARTUPBOT_ZALO_SENDS_PER_SECOND:"15"}))
    .toMatchObject({parallel:4,perSecond:15});
});
test("independent buyers overlap, missing receipts freeze later work across restart",async()=>{
  const {f,original,burst,command,bot,send}=await shop();
  // Hold dispatch until all eight HTTP requests have committed. They may span
  // separate ingress batches, and a batch in flight cannot admit more sends.
  bot.lose=true;
  await send("barrier","Menu");
  bot.lose=false;
  const barrier=await command("sync");
  expect(barrier.queue).toMatchObject({unknown:1});
  expect(bot.sent.map(m=>m.chat_id)).toEqual(["room-customer-barrier"]);
  const gate=Promise.withResolvers(),started=[];
  f.behavior.zalo=async(url,body,init)=>{
    if(!url.pathname.endsWith("/sendMessage"))return original(url,body,init);
    started.push(body.chat_id);
    await gate.promise;
    const result=await original(url,body,init);
    if(started[0]===body.chat_id)throw Error("receipt lost");
    return result;
  };
  try {
    await burst(8);
    const ready=await command("sync");
    expect(ready.queue).toMatchObject({unknown:1,pending:8});
    expect(started).toHaveLength(0);
    await command("resolve",{consent:true,verdict:"received",id:barrier.held.id},ready);
    await vi.waitFor(()=>expect(new Set(started).size).toBe(4),{timeout:5000});
    expect((await command("sync")).queue).toMatchObject({sending:4,pending:4});
  } finally {gate.resolve();}
  await vi.waitFor(async()=>expect((await command("sync")).queue).toMatchObject({sent:3,unknown:1,pending:4}));
  await f.reopen();
  expect((await command("sync")).queue).toMatchObject({sent:3,unknown:1,pending:4});
  expect(bot.sent).toHaveLength(5);
  expect(bot.sent.slice(1).map(m=>m.chat_id).sort()).toEqual([...started].sort());
  expect(new Set(started).size).toBe(4);
},15000);
test("two messages from one buyer cannot pass one another",async()=>{
  const {f,original,send,bot}=await shop();
  const gate=Promise.withResolvers(),started=[];
  f.behavior.zalo=async(url,body,init)=>{
    if(url.pathname.endsWith("/sendMessage")){started.push(body.chat_id);await gate.promise;}
    return original(url,body,init);
  };
  try {
    await send(0,"1 cơm gà");
    await Promise.all([send(0,"25 Lê Lợi, Quận 1"),send(1)]);
    expect(started.filter(x=>x==="room-customer-0")).toHaveLength(1);
  } finally {gate.resolve();}
  await vi.waitFor(()=>expect(bot.sent.filter(x=>x.chat_id==="room-customer-0")).toHaveLength(2));
  expect(bot.sent[0].text).toContain("địa chỉ");
  expect(bot.sent.find(x=>x.text.includes("60.000"))?.chat_id).toBe("room-customer-0");
},15000);
test("reservations respect a partially filled daily allowance",async()=>{
  const {burst,bot,command}=await shop(2);
  await burst(8);
  await vi.waitFor(async()=>expect((await command("sync")).queue).toMatchObject({sent:2,pending:6}));
  expect(bot.sent).toHaveLength(2);
},15000);
test("the sender wakes after its rolling second and never exceeds the ceiling",async()=>{
  const {burst,f,original}=await shop(10,2);
  const times=[];
  f.behavior.zalo=(url,...args)=>{
    if(url.pathname.endsWith("/sendMessage"))times.push(Date.now());
    return original(url,...args);
  };
  await burst(3);
  await vi.waitFor(()=>expect(times.length).toBe(3),{timeout:5000});
  expect(times[2]-times[0]).toBeGreaterThanOrEqual(990);
},15000);
