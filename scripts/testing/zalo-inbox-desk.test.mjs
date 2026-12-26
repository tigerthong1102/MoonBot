import {it,expect,beforeEach,afterEach,vi} from "vitest";
import {termsVersion} from "../../apps/ai-pilot/zalo-authorization.js";
import {shopFixture} from "./zalo-shop-fixture.mjs";

let fixture;
beforeEach(()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
});
afterEach(async()=>{try{await fixture?.f.close();}finally{fixture=undefined;vi.unstubAllEnvs();}});
async function open(mode=true){
  fixture=await shopFixture({shop:undefined});
  const {f,command}=fixture;
  f.settings.zaloInboxDesk=mode;
  await f.reopen();
  const {id,accountId}=await command("begin");
  await command("activate",{id,accountId,termsVersion,consent:true,automation:false,inboxOnly:true});
  return fixture;
}
const scope=(row,t)=>({id:t.id,ticketVersion:t.version,thread:row.thread,revision:row.revision,authority:row.authority});

it("routes replies only to the consenting customer and rejects stale device actions",async()=>{
  const {command,call,bot,hook,event,rawEvent,f}=await open();
  const input=event("alice1","Đã chuyển khoản 375.000 đồng");
  for(const e of [input,input,event("bob2","Can I book a consultation?")])expect((await hook(e)).status).toBe(200);
  await vi.waitFor(()=>expect(bot.sent).toHaveLength(2));
  const r=await command("sync"),t=r.tickets.find(t=>t.topic==="payment");
  expect(r.ticketTotal).toBe(2);
  expect(r.tickets).toHaveLength(2);
  expect(JSON.stringify(r.tickets)).not.toContain("alice1");
  expect(bot.sent.find(e=>e.chat_id==="room-alice1").text).toContain("chưa xác nhận");
  expect(bot.sent.find(e=>e.chat_id==="room-bob2").text).toMatch(/^\[Automated\] What date/);
  expect(r.orders).toHaveLength(0);
  expect((await command("report",{period:"all"})).totals.gross).toBe(0);
  const work={action:"ticketState",state:"working",...scope(r,t)};
  expect((await call({...work,authority:99})).status).toBe(409);
  expect((await call(work)).status).toBe(200);
  expect((await call({...work,state:"closed"})).status).toBe(409);
  const send={...work,action:"ticketReply",ticketVersion:t.version+1,text:"Cần kiểm tra.",recipient:"room-bob2"};
  expect((await call(send)).status).toBe(409);
  expect((await call({...send,consent:true})).status).toBe(200);
  await vi.waitFor(()=>expect(bot.sent).toHaveLength(3));
  expect(bot.sent.at(-1).chat_id).toBe("room-alice1");
  expect((await call({...send,consent:true})).status).toBe(409);
  await hook(rawEvent("alice1","Dừng bot"));
  expect((await command("sync")).ticketTotal).toBe(1);
  expect((await call({...send,ticketVersion:3,consent:true})).status).toBe(409);
  expect(f.generations).toHaveLength(0);
});
it("opens a manual inbox without auto-sending and preserves its encrypted conversations across restarts",async()=>{
  const {command,bot,hook,event,rawEvent,f}=await open("manual");
  await hook(rawEvent("guest","Hello"));
  await vi.waitFor(()=>expect(bot.sent[0]?.text).toMatch(/^\[Automated\] Hi/));
  expect((await command("sync")).ticketTotal).toBe(0);
  await hook(rawEvent("guest","I agree"));
  await vi.waitFor(()=>expect(bot.sent).toHaveLength(2));
  await hook(event("other","Yêu cầu bí mật"));
  const r=await command("sync"),t=r.tickets[0];
  expect(t.messages).toHaveLength(1);
  await command("ticketState",{...scope(r,t),state:"closed"},r);
  await hook(rawEvent("other","Có báo giá chưa?"));
  await f.reopen();
  const current=await command("sync");
  expect(current.tickets[0]).toMatchObject({id:t.id,version:3,state:"open",topic:"price"});
  expect(bot.sent).toHaveLength(2);
  expect(Buffer.from(f.ledger.db.prepare("SELECT content FROM zalo_tickets").get().content).toString()).not.toContain("Yêu cầu bí mật");
});
it("pages concurrent inbox messages without leaking identifiers or duplicating tickets",async()=>{
  const {command,hook,event,bot}=await open("manual");
  const requests=Array.from({length:68},(_,i)=>event("peer-"+i,"Xin tư vấn "+i));
  for(const r of await Promise.all(requests.map(e=>hook(e))))expect(r.status).toBe(200);
  const initial=await command("sync");
  const flag=await command("attention");
  expect(flag).toMatchObject({count:68,kind:"question",id:initial.tickets[0].id});
  expect(initial).toMatchObject({ticketTotal:68,ticketPages:3,ticketOpen:68,ticketPage:0});
  const ids=new Set();
  for(let ticketPage=0;ticketPage<3;ticketPage++){
    const r=await command("sync",{ticketPage,changePage:true},initial);
    expect(r.ticketPage).toBe(ticketPage);
    for(const t of r.tickets)ids.add(t.id);
  }
  expect(ids.size).toBe(68);
  expect(bot.sent).toHaveLength(0);
});
