import {termsVersion} from "../../apps/ai-pilot/zalo-authorization.js";
import { randomUUID } from "node:crypto";
import { it,expect,beforeEach,afterEach,vi } from "vitest";
import { shopFixture } from "./zalo-shop-fixture.mjs";

let fixture;
beforeEach(()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
});
afterEach(async()=>{try {await fixture?.f.close();} finally {fixture=undefined;vi.unstubAllEnvs();}});
async function open(cfg) {fixture=await shopFixture(cfg);return fixture;}

it("binds a merchant's explicit consent to a single session, bot and verified HTTPS callback",async()=>{
  const {f,call,command,activate,bot,hook,event,cookie}=await open();
  const another=await f.login("alice");
  expect((await call({action:"sync",account:"bob"})).status).toBe(409);
  expect((await call({action:"sync",account:"bob"},await f.login("bob"))).status).toBe(404);
  expect((await call({action:"sync",historyGeneration:1})).status).toBe(409);
  const response=await f.call("/send",cookie,{id:randomUUID(),thread:randomUUID(),account:"alice",prompt:"Hãy cài đặt StartupBot vào Zalo",save:true});
  expect(await response.text()).toContain("https://mobile.example.test/mobile#zalo");
  const begin=await command("begin");
  expect(begin).toMatchObject({accountId:"17",state:"candidate",accountName:"Bếp Mây"});
  expect(JSON.stringify(begin)).not.toContain("synthetic-only");
  const body={id:begin.id,accountId:begin.accountId,action:"activate",termsVersion,consent:true,automation:true};
  expect((await call(body,another)).status).toBe(409);
  expect((await call({...body,termsVersion:"old"})).status).toBe(409);
  expect((await call({...body,termsVersion:undefined})).status).toBe(409);
  expect((await call({...body,consent:false})).status).toBe(409);
  expect((await call({...body,automation:false})).status).toBe(409);
  expect(bot.calls).not.toContain("setWebhook");
  bot.url="https://existing.example.test/a";
  expect((await call(body)).status).toBe(409);
  expect((await command("begin")).state).toBe("webhook-managed");
  bot.url="";
  bot.verified=false;
  let row=await activate();
  expect(row.phase).toBe("repair");
  expect((await hook(event("bob","2 cơm gà"),"fake")).status).toBe(403);
  await hook(event("bob","2 cơm gà"));
  expect(bot.sent).toHaveLength(0);
  bot.verified=true;
  row=await command("reconnect",{consent:true},row);
  expect(row.phase).toBe("active");
  expect(JSON.stringify(row)).not.toContain(bot.secret);
  expect(bot.calls.filter(x=>x==="setWebhook")).toHaveLength(1);
  row=await command("pause",{},row);
  await hook(event("one","2 cơm gà"));
  expect((await command("sync")).orders).toEqual([]);
  bot.url="https://foreign.example.test/a";
  await expect(command("disconnect",{consent:true},row)).rejects.toThrow("shop_managed");
  expect(bot.calls).not.toContain("deleteWebhook");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","0");
  expect((await call({action:"sync"})).status).toBe(404);
});

it("uses a protected token only for the expected bot and rejects an invalid price list",async()=>{
  const {command,call,activate,bot}=await open({token:undefined,shop:undefined});
  expect((await command("sync")).method).toBe("token");
  expect((await command("begin",{token:"bad"})).state).toBe("invalid-token");
  bot.id="18";
  await expect(command("begin",{token:"17:synthetic-only"})).rejects.toThrow("shop_mismatch");
  bot.id="17";
  const c=await command("begin",{token:"17:synthetic-only"});
  const bad={fee:0,products:[{name:"Bánh",price:0,limit:4}]};
  expect((await call({action:"activate",termsVersion,consent:true,automation:true,id:c.id,accountId:c.accountId,shop:bad})).status).toBe(400);
  expect((await activate(c)).phase).toBe("active");
});

it("keeps opt-in QR sessions private and rechecks the expected bot before activation",async()=>{
  const {command,activate}=await open({token:undefined,qrAllowed:true});
  const first=await command("begin",{useQr:true});
  expect(first.state).toBe("pending");
  expect(JSON.stringify(first)).not.toContain("secret-fixture");
  const c=await command("check",{id:first.id});
  expect(c.state).toBe("candidate");
  expect((await activate(c)).phase).toBe("active");
});

it("routes real-shaped events to three isolated clients, kitchen and driver, without AI calls",async()=>{
  const {f,command,activate,bot,hook,event,cookie}=await open();
  const account="alice",email="alice@example.test",bearer=randomUUID();
  f.tokens.set(bearer,{id:account,email,emailVerified:true});
  const login=await f.call("/login",null,{client:"desktop-account",account,email},{headers:{authorization:"Bearer "+bearer}});
  const desktop=login.headers.get("set-cookie").split(";")[0];
  await f.call("/code",null,{email});
  const phone=(await (await f.call("/login",null,{client:"companion",desktopDrafts:"deny",email,otp:"12345678"})).json()).token;
  const native=(path,body)=>fetch(f.url+path,{method:body?"POST":"GET",headers:{authorization:"Bearer "+phone,
    "content-type":"application/json"},body:body && JSON.stringify(body)}).then(r=>r.json());
  const nativeShop=extra=>native("/api/zalo-shop",{account,historyGeneration:0,action:"sync",...extra});
  let row=await activate();
  for (const role of ["kitchen","driver"]) {
    const invite=await command("invite",{role},row);
    await hook(event(role,invite.code));
    row=await command("sync");
    expect(row.binding.candidate).toBe(role.slice(-6));
    await expect(command("approveRole",{role,consent:true},invite)).rejects.toThrow("shop_changed");
    row=await command("approveRole",{role,consent:true},row);
  }
  const {thread}=row;
  await hook(event("customer","ignore",{chat:{id:"abcd",chat_type:"GROUP"}}));
  await hook(event("customer","ignore",{from:{id:"bot",is_bot:true}}));
  await hook(event("customer","ignore",{date:Date.now()-3600000}));
  const order=event("customer","2 cơm gà");
  await Promise.all([hook(order),hook(order),hook(order)]);
  expect(bot.sent).toHaveLength(1);
  expect(bot.sent[0].text).toContain("địa chỉ");
  expect((await hook({...order,message:{...order.message,text:"4 cơm gà"}})).status).toBe(409);
  await hook(event("customer","12 Lê Lợi, Quận 1"));
  expect(bot.sent.at(-1).text).toContain("105.000 ₫");
  await hook(event("customer","Chốt DH001-2"));
  expect(bot.sent.filter(m=>m.chat_id==="room-kitchen")).toEqual([{chat_id:"room-kitchen",text:expect.stringContaining("2 × Cơm gà")}]);
  expect(bot.sent.find(m=>m.chat_id==="room-kitchen").text).not.toContain("Lê Lợi");
  expect((await nativeShop()).orders[0].phase).toBe("kitchen");
  await hook(event("driver","Xong DH001"));
  expect((await command("sync")).orders[0].phase).toBe("kitchen");
  await hook(event("kitchen","Xong DH001"));
  expect(bot.sent.find(m=>m.chat_id==="room-driver").text).toContain("Thu hộ 105.000 ₫");
  await hook(event("driver","Đã giao DH001"));
  const snap=await nativeShop();
  expect(snap.orders[0]).toMatchObject({phase:"done",total:105000});
  const paid=await nativeShop({action:"payment",id:"DH001",orderRevision:snap.orders[0].revision,amount:105000,
    thread,revision:snap.revision,consent:true});
  expect(paid.orders[0].settled).toBe(105000);
  const load=async c=>(await (await f.call("/sync",c,{account,thread})).json()).turns;
  const turns=await load(cookie);
  expect(await load(desktop)).toEqual(turns);
  await native("/api/bots");
  const {messages}=await native("/api/threads/"+thread+"/messages");
  expect(messages.map(m=>m.text)).toEqual(turns.flatMap(t=>[t.prompt,t.answer]));
  expect(JSON.stringify(messages)).not.toContain("/startupbot");
  expect((await f.call("/send",cookie,{id:randomUUID(),account,thread,prompt:"Please summarize",save:true})).status).toBe(409);
  expect(f.generations).toHaveLength(0);
  expect(f.behavior.keyCalls).toBe(0);
  expect((await command("disconnect",{consent:true},paid)).phase).toBe("off");
  expect(bot.calls).toContain("deleteWebhook");
  for (const table of ["zalo_shop_outbox","zalo_shop_incoming","zalo_shops"]) expect(f.ledger.db.prepare("SELECT count(*) n FROM "+table).get().n).toBe(0);
});

it("holds ambiguous delivery across a restart and never retries it",async()=>{
  const {f,bot,event,hook,activate,command}=await open({limit:2});
  await activate();
  bot.lose=true;
  const first=event("one","Menu");
  await hook(first);
  await hook(event("two","2 cơm gà"));
  expect(bot.sent).toHaveLength(1);
  bot.lose=false;
  await f.reopen();
  await hook(first);
  const row=await command("sync");
  expect(row.held.role).toBe("customer");
  expect(bot.sent).toHaveLength(1);
  await command("resolve",{consent:true,verdict:"received",id:row.held.id},row);
  await hook(event("three","Menu"));
  const after=await command("sync");
  expect(after.queue).toMatchObject({pending:1,sent:1,resolved:1});
  expect(after.used).toBe(2);
  expect(bot.sent.map(m=>m.chat_id)).toEqual(["room-one","room-two"]);
});

it("accepts 100 concurrent customers and their duplicate events with zero model usage",async()=>{
  const {f,bot,event,hook,activate,command}=await open();
  await activate();
  const batch=Array.from({length:100},(_,i)=>event("guest"+i,"1 cơm gà tự lấy"));
  const replies=await Promise.all(batch.map(item=>hook(item)));
  replies.push(...await Promise.all(batch.map(item=>hook(item))));
  expect(replies.every(r=>r.status===200)).toBe(true);
  const row=await command("sync");
  expect(row.orders).toHaveLength(100);
  expect(row.orders.every(o=>o.phase==="quote" && o.total===45000)).toBe(true);
  expect(new Set(row.orders.map(o=>o.id)).size).toBe(100);
  expect(bot.sent).toHaveLength(100);
  const confirmations=bot.sent.map(m=>event(m.chat_id.slice(5),m.text.match(/Chốt DH\d+-\d+/)[0]));
  await Promise.all(confirmations.map(item=>hook(item)));
  const done=await command("sync");
  expect(done.orders.filter(o=>o.phase==="kitchen")).toHaveLength(100);
  expect(done.orders.reduce((total,o)=>total+o.total,0)).toBe(4500000);
  expect(bot.sent).toHaveLength(200);
  expect(f.generations).toHaveLength(0);
  expect(f.behavior.keyCalls).toBe(0);
},90000);

it("allows unrelated traffic during a sale but never overwrites a revised order",async()=>{
  const {activate,hook,event,command,call,shop,bot}=await open();
  await activate();
  await hook(event("one","1 cơm gà tự lấy"));
  await hook(event("one","Chốt DH001-1"));
  const first=await command("sync");
  const scope=row=>({authority:row.authority,id:"DH001",orderAt:row.orders.find(o=>o.id==="DH001").at,
    orderRevision:row.orders.find(o=>o.id==="DH001").revision});
  await hook(event("other","Menu"));
  const ready=await command("step",{step:"ready",...scope(first)},first);
  await expect(command("step",{step:"delivered",...scope(first)},first)).rejects.toThrow("shop_changed");
  const delivered=await command("step",{step:"delivered",...scope(ready)},ready);
  expect(delivered.orders[0].phase).toBe("done");
  const row=await command("sync");
  await expect(command("newShift",{shop,consent:true},row)).rejects.toThrow("shop_unfinished");
  const paid=await command("payment",{...scope(row),amount:45000,consent:true},row);
  expect((await command("newShift",{shop,consent:true},paid)).orders).toHaveLength(0);
  await hook(event("one","1 cơm gà tự lấy"));
  const latest=await command("sync");
  expect(latest.orders[0].id).toBe("DH002");
  await hook(event("one","Chốt DH001-1"));
  expect((await command("sync")).orders[0].phase).toBe("quote");
  expect((await call({action:"step",step:"ready",...scope(first),thread:first.thread,revision:first.revision})).status).toBe(409);
  expect(bot.sent.filter(m=>m.chat_id==="room-driver")).toHaveLength(0);
});

it("enforces history revocation, sender binding, changed roles and callback invalidation",async()=>{
  const {f,cookie,hook,event,bot,activate,command}=await open();
  const row=await activate();
  const invite=await command("invite",{role:"kitchen"},row);
  await hook(event("cook",invite.code));
  const paired=await command("approveRole",{role:"kitchen",consent:true},await command("sync"));
  expect(paired.roles).toEqual(["kitchen"]);
  await hook(event("a","2 cơm gà tự lấy"));
  await hook(event("a","Chốt DH001-1"));
  await hook(event("cook","Xong DH001",{chat:{chat_type:"PRIVATE",id:"wrong"}}));
  const fresh=await command("sync");
  expect(fresh.orders[0].phase).toBe("kitchen");
  expect((await f.call("/delete",cookie,{thread:row.thread,account:"alice"})).status).toBe(409);
  expect((await f.call("/history/erase",cookie,{account:"alice",historyGeneration:0,confirm:"erase-standalone-history"})).status).toBe(200);
  const count=bot.sent.length;
  expect((await hook(event("cook","Xong DH001"))).status).toBe(403);
  expect(bot.sent).toHaveLength(count);
  expect(f.ledger.db.prepare("SELECT count(*) n FROM zalo_shops").get().n).toBe(0);
});

it("exposes the desktop connection only for an eligible signed-in account and never exports credentials",async()=>{
  const {nativeAccount}=await import("../../electron/native-mobile-account.mjs");
  const {f,hook,event,activate}=await open();
  const origin=f.settings.mobileOrigin,urls=[];
  const app=nativeAccount(origin,()=>{},(url,init)=>fetch(f.url+url.slice(origin.length),init),url=>urls.push(url),f.settings.accountOrigin);
  try {
    expect(await app.run("code",{email:"alice@example.test"})).toEqual({ok:true});
    expect(await app.run("login",{otp:"12345678",save:true})).toEqual({ok:true});
    const view=await app.run("read");
    expect(view.zaloShop).toBe(true);
    const scope={threadId:view.id,viewId:view.viewId};
    expect(await app.run("zaloShop",{...scope,viewId:randomUUID()})).toHaveProperty("error");
    expect(urls).toEqual([]);
    expect(await app.run("zaloShop",scope)).toEqual({ok:true});
    expect(await app.run("send",{...scope,text:"Hãy cài đặt StartupBot vào Zalo",consent:true})).toEqual({ok:true});
    expect(await app.run("send",{...scope,text:"Xuất sổ Zalo ra Excel",consent:true})).toEqual({ok:true});
    expect(await app.run("send",{...scope,text:"Ken, xuất sổ Zalo tháng 12/2025 ra PDF",consent:true})).toEqual({ok:true});
    expect(await app.run("send",{...scope,text:"Xuất sổ Zalo ra XML",consent:true})).toEqual({ok:true});
    expect(urls).toEqual([origin+"/mobile#zalo",origin+"/mobile#zalo",origin+"/mobile#zalo-export-xlsx",
      origin+"/mobile#zalo-books-2025-12-export-pdf",origin+"/mobile#zalo-export-xml"]);
    expect(await app.run("send",{...scope,text:"Xuất sổ Zalo ra XLM",consent:true})).toEqual({ok:true});
    expect(urls.at(-1)).toBe(origin+"/mobile#zalo-export-xlm");
    const {thread}=await activate();
    await hook(event("a","2 cơm gà"));
    const sale=await app.run("read",{threadId:thread});
    expect(sale.zaloThread).toBe(thread);
    expect(sale.messages.at(-1).text).toContain("địa chỉ");
    expect(JSON.stringify(sale)).not.toContain("synthetic-only");
    expect(f.generations).toHaveLength(0);
  } finally {app.dispose();}
});

async function linkRole(role) {
  const {command,hook,event}=fixture;
  const invite=await command("invite",{role},await command("sync"));
  await hook(event(role,invite.code));
  return command("approveRole",{role,consent:true},await command("sync"));
}

it("holds a distinct cancellation with the same timestamp as confirmation",async()=>{
  const {activate,hook,event,command}=await open();
  await activate();
  await linkRole("kitchen");
  await hook(event("one","2 cơm gà tự lấy"));
  const confirm=event("one","Chốt DH001-1");
  await hook(confirm);
  await hook(event("one","Hủy đơn",{date:confirm.message.date}));
  await hook(event("kitchen","Xong DH001"));
  const row=await command("sync");
  expect(row.orders[0].hold).toContain("trùng thời điểm");
  expect(row.orders[0].phase).toBe("kitchen");
  expect(row.messages.some(n=>n.order==="DH001" && n.text==="Hủy đơn")).toBe(true);
});

it("requires a real handoff receipt and rejects out-of-order delivery confirmations",async()=>{
  const {activate,hook,event,command,bot}=await open();
  await activate();
  await linkRole("kitchen");
  await linkRole("driver");
  await hook(event("one","2 cơm gà giao 12 Lê Lợi"));
  await hook(event("one","Chốt DH001-1"));
  const now=Date.now();
  await hook(event("kitchen","Xong DH001",{date:now+7000}));
  await hook(event("driver","Đã giao DH001",{date:now+1000}));
  expect((await command("sync")).orders[0].phase).toBe("shipping");
  expect(bot.sent.filter(m=>m.text.includes("hoàn tất"))).toHaveLength(0);
  await hook(event("driver","Đã giao DH001",{date:now+8000}));
  expect((await command("sync")).orders[0].phase).toBe("done");
});

it("preserves the kitchen ticket during an exhausted quota and never accepts a staff response to an unsent ticket",async()=>{
  const {activate,hook,event,command,bot}=await open({limit:1});
  await activate();
  await linkRole("kitchen");
  await hook(event("one","2 cơm gà tự lấy"));
  await hook(event("one","Chốt DH001-1"));
  expect((await command("sync")).queue.pending).toBe(2);
  await hook(event("one","Gói riêng giúp mình"));
  const held=await command("sync");
  expect(held.queue.deferred).toBe(2);
  const resumed=await command("step",{id:"DH001",step:"resume",orderRevision:held.orders[0].revision,consent:true},held);
  expect(resumed.queue.pending).toBe(2);
  await hook(event("kitchen","Xong DH001"));
  expect((await command("sync")).orders[0].phase).toBe("kitchen");
  expect(bot.sent).toHaveLength(1);
});

it("releases exactly one kitchen ticket after review without resending an unrelated unknown delivery",async()=>{
  const {activate,hook,event,command,bot}=await open();
  await activate();
  await linkRole("kitchen");
  await hook(event("one","2 cơm gà tự lấy"));
  bot.lose=true;
  await hook(event("other","Menu"));
  bot.lose=false;
  await hook(event("one","Chốt DH001-1"));
  await hook(event("one","Gói riêng giúp mình"));
  const blocked=await command("sync");
  const reviewed=await command("resolve",{id:blocked.held.id,consent:true,verdict:"received"},blocked);
  expect(bot.sent.filter(m=>m.chat_id==="room-kitchen")).toHaveLength(0);
  await command("step",{id:"DH001",step:"resume",orderRevision:reviewed.orders[0].revision,consent:true},reviewed);
  expect(bot.sent.filter(m=>m.chat_id==="room-kitchen")).toHaveLength(1);
  expect(bot.sent.filter(m=>m.chat_id==="room-other")).toHaveLength(1);
});

it("adds an item mid-shift without discarding a review and ignores client-supplied prices",async()=>{
  const {activate,hook,event,command,bot}=await open();
  await activate();
  await hook(event("one","2 bánh mì tự lấy"));
  const review=await command("sync");
  expect(review.orders[0].phase).toBe("review");
  const product={name:"Bánh mì",price:23000,limit:100};
  const updated=await command("addProduct",{product,consent:true},review);
  await expect(command("addProduct",{product,consent:true},updated)).rejects.toThrow("invalid_shop");
  const row=await command("edit",{id:"DH001",orderRevision:review.orders[0].revision,consent:true,items:[{name:"Bánh mì",count:2,price:1}],
    pickup:true,address:"",instruction:""},updated);
  expect(row.orders[0]).toMatchObject({phase:"quote",total:46000});
  expect(bot.sent.at(-1).text).toContain("46.000 ₫");
});

it("lets a signed-in phone connect without a PC, never invents prices and enables sales only after catalog approval",async()=>{
  const {f,bot,rawEvent,hook,shop}=await open({shop:undefined});
  const email="alice@example.test";
  await f.call("/code",null,{email});
  const {token}=await (await f.call("/login",null,{email,otp:"12345678",client:"companion",desktopDrafts:"deny"})).json();
  const phone=(url,body)=>fetch(f.url+"/api/"+url,{method:body?"POST":"GET",headers:{authorization:"Bearer "+token,
    "content-type":"application/json"},body:body && JSON.stringify(body)});
  const {bots}=await (await phone("bots")).json(),{threadId,id}=bots[0];
  const send=await phone("bots/"+id+"/messages",{threadId,sendId:randomUUID(),text:"Ken ơi, cài Zalo vào giúp mình nhé"});
  expect(send.status).toBe(200);
  const history=await (await phone("threads/"+threadId+"/messages")).json();
  const answer=history.messages.at(-1).text;
  expect(answer).toContain("https://mobile.example.test/mobile#zalo");
  expect(answer).not.toContain("synthetic-only");
  const call=(action,extra={})=>phone("zalo-shop",{account:"alice",historyGeneration:0,action,...extra});
  const run=async(action,extra)=>{const r=await call(action,extra);expect(r.status).toBe(200);return r.json();};
  const c=await run("begin");
  expect(bot.calls).not.toContain("setWebhook");
  const accept={id:c.id,accountId:c.accountId,consent:true,termsVersion,automation:false,inboxOnly:true};
  expect((await call("activate",{...accept,consent:false})).status).toBe(409);
  const active=await run("activate",accept);
  expect(active.shop).toMatchObject({automatic:false,products:[]});
  await hook(rawEvent("buyer","Đồng ý cho bot xử lý đơn: 2 cơm gà tự lấy"));
  const inbox=await run("sync");
  expect(inbox.orders).toEqual([]);
  expect(inbox.tickets[0].messages[0].text).toBe("2 cơm gà tự lấy");
  expect((await run("overview")).accounts[0].inboxOnly).toBe(true);
  expect((await run("audit",{thread:active.thread})).inboxOnly).toBe(true);
  expect(bot.sent).toHaveLength(0);
  const setup={thread:active.thread,revision:active.revision,authority:active.authority,termsVersion,shop,consent:true,automation:true};
  expect((await call("startSales",{...setup,automation:false})).status).toBe(409);
  await run("startSales",setup);
  expect((await run("overview")).accounts[0].inboxOnly).toBe(false);
  await hook(rawEvent("buyer","2 cơm gà tự lấy"));
  expect((await run("sync")).orders[0]).toMatchObject({phase:"quote",total:90000});
  expect(f.generations).toHaveLength(0);
  expect(bot.calls.filter(x=>x==="setWebhook")).toHaveLength(1);
},60000);

it("keeps valid burst neighbours when an event ID is reused with different text",async()=>{
  const {f,bot,event,hook,activate,command}=await open();
  await activate();
  const prior=event("original","1 cơm gà tự lấy");
  await hook(prior);
  const changed=structuredClone(prior);
  changed.message.text="Đồng ý cho bot xử lý đơn: 3 cơm gà tự lấy";
  const responses=await Promise.all([event("left","2 cơm gà tự lấy"),changed,event("right","3 cơm gà tự lấy"),prior].map(e=>hook(e)));
  expect(responses.map(r=>r.status)).toEqual([200,409,200,200]);
  expect(bot.sent.map(m=>m.chat_id).sort()).toEqual(["room-left","room-original","room-right"]);
  await f.reopen();
  const row=await command("sync");
  expect(row.orders.map(o=>o.total).sort((a,b)=>a-b)).toEqual([45000,90000,135000]);
  expect(row.queue).toEqual({sent:3});
  expect(bot.sent).toHaveLength(3);
},30000);

it("keeps a cancelled customer's reported deposit pending until the owner checks the bank",async()=>{
  const {activate,hook,event,command,shop}=await open();
  await activate();
  for(const text of ["2 cơm gà tự lấy","Đã chuyển khoản cọc 30.000","Hủy đơn"])
    expect((await hook(event("buyer",text))).status).toBe(200);
  const row=await command("sync"),o=row.orders[0];
  expect(o).toMatchObject({phase:"cancelled",paymentReview:true});
  expect(await command("attention")).toMatchObject({kind:"payment",count:1});
  await expect(command("newShift",{shop,consent:true},row)).rejects.toThrow();
  const verified=await command("payment",{id:o.id,authority:row.authority,orderAt:o.at,orderRevision:o.revision,amount:30000,consent:true},row);
  expect(verified.orders[0]).toMatchObject({paid:30000,paymentReview:false});
  expect(await command("attention")).toMatchObject({kind:"refund",count:1});
  expect((await command("report",{period:"all"})).totals).toMatchObject({gross:0,refund:30000});
},60000);

it.each(["DH001","status-DH001"])("cancels both order and status replies when %s has an uncertain receipt",async ref=>{
  const {activate,hook,event,command,bot}=await open();
  await activate();
  bot.lose=ref==="DH001";
  await hook(event("buyer","1 cơm gà giao 12 Lê Lợi"));
  bot.lose=ref==="status-DH001";
  await hook(event("buyer","Xem đơn"));
  bot.lose=false;
  if(ref==="status-DH001")await hook(event("buyer","Chốt DH001-1"));
  await hook(event("other","2 cơm gà tự lấy"));
  const row=await command("sync");
  expect(row.held.orderId).toBe(ref);
  expect(row.queue).toMatchObject({unknown:1,pending:2});
  const start=bot.sent.length;
  await command("resolve",{id:row.held.id,verdict:"cancel",consent:true},row);
  await vi.waitFor(()=>expect(bot.sent.at(-1).chat_id).toBe("room-other"),{timeout:5000});
  expect(bot.sent.slice(start).map(m=>m.chat_id)).toEqual(["room-other"]);
  expect(bot.sent.at(-1).text).toContain("DH002-1");
  expect((await command("sync")).queue.cancelled).toBe(2);
},60000);

it("resolving an uncertain menu message does not discard other customers' questions",async()=>{
  const {activate,hook,event,command,bot}=await open();
  await activate();
  bot.lose=true;
  await hook(event("one","menu"));
  await vi.waitFor(async()=>expect((await command("sync")).held).toBeTruthy(),{timeout:5000});
  for(const id of ["two","three"])await hook(event(id,"menu"));
  const row=await command("sync");
  expect(row.queue.pending).toBe(2);
  bot.lose=false;
  await command("resolve",{id:row.held.id,verdict:"cancel",consent:true},row);
  await vi.waitFor(()=>expect(bot.sent.map(m=>m.chat_id)).toEqual(["room-one","room-two","room-three"]),{timeout:5000});
},60000);

it("scrubs an order made just before the original permission expires without renewing contact",async()=>{
  const {f,activate,hook,event,rawEvent,command}=await open();
  let now=Date.now();
  f.settings.zaloShop.clock=()=>now;
  await f.reopen();await activate();
  await hook(event("buyer","menu",{date:now}));
  now+=7*86400000-1000;
  await hook(rawEvent("buyer","2 cơm gà giao 12 Lê Lợi",{date:now}));
  await hook(rawEvent("buyer","Chốt DH001-1",{date:++now}));
  expect((await command("sync")).orders[0].phase).toBe("kitchen");
  now+=999;
  const current=await command("sync");
  expect(current.orders[0]).toMatchObject({contactExpired:true,address:"",phase:"kitchen"});
  expect(JSON.stringify(current.orders)).not.toContain("Lê Lợi");
  expect(current.messages.filter(n=>n.order==="DH001")).toHaveLength(0);
  expect(JSON.stringify(await command("audit",{},current))).not.toContain("Lê Lợi");
  const copies=f.ledger.db.prepare("SELECT length(content) bytes,receipt,contact FROM zalo_shop_outbox").all();
  expect(copies.length).toBeGreaterThan(1);
  for(const copy of copies)expect(copy).toMatchObject({bytes:0,receipt:null,contact:null});
  expect(JSON.stringify(f.ledger.db.prepare("SELECT prompt,answer FROM mobile_turns WHERE state='zalo_shop'").all())).not.toContain("Lê Lợi");
},60000);

it("erases a local credential after a provider handoff only on a second explicit choice",async()=>{
  const {activate,command,bot}=await open();
  const active=await activate();
  await expect(command("disconnect",{localOnly:true,consent:true},active)).rejects.toThrow();
  bot.url="https://foreign.example.test/managed";
  await expect(command("disconnect",{consent:true},active)).rejects.toThrow("shop_managed");
  const pending=await command("sync");
  expect(pending.phase).toBe("disconnecting");
  expect(await command("disconnect",{localOnly:true,consent:true},pending)).toMatchObject({phase:"off",localOnly:true});
  expect(bot.calls).not.toContain("deleteWebhook");
  expect((await command("sync")).phase).toBe("off");
},60000);

it("reconciles a real deposit before the first quote and closes only after refund",async()=>{
  const {activate,hook,event,command,shop}=await open();
  await activate();
  for(const text of ["2 cơm gà tự lấy, đã chuyển khoản cọc 30.000 đồng","Hủy đơn"])
    expect((await hook(event("buyer",text))).status).toBe(200);
  const row=await command("sync"),o=row.orders[0];
  expect(o).toMatchObject({phase:"cancelled",total:0,paymentReview:true});
  const claim={id:o.id,orderRevision:o.revision,amount:30000,consent:true};
  await expect(command("payment",{...claim,amount:1e9+1},row)).rejects.toThrow();
  const paid=await command("payment",claim,row);
  await expect(command("newShift",{shop,consent:true},paid)).rejects.toThrow();
  const returned=await command("refund",{...claim,orderRevision:paid.orders[0].revision},paid);
  expect((await command("report",{period:"all"})).totals).toMatchObject({net:0,gross:0,returned:30000,received:30000});
  expect((await command("newShift",{shop,consent:true},returned)).orders).toEqual([]);
},60000);

it("withdrawal clears customer and staff payloads but retains a delivery barrier and unrelated replies",async()=>{
  const {activate,hook,event,rawEvent,command,bot,f}=await open();
  await activate();
  await linkRole("kitchen");
  await hook(event("other","menu"));
  await hook(event("buyer","2 cơm gà giao 12 Lê Lợi"));
  await hook(event("buyer","Chốt DH001-1"));
  expect(bot.sent.some(m=>m.chat_id==="room-kitchen")).toBe(true);
  bot.lose=true;
  await hook(event("buyer","menu"));
  if(!(await command("sync")).held)await hook(event("third","menu"));
  await vi.waitFor(async()=>expect((await command("sync")).held).toBeTruthy());
  const count=bot.sent.length;
  await hook(rawEvent("buyer","Dừng bot"));
  const rows=f.ledger.db.prepare("SELECT orderId,role,status,length(content) bytes,receipt,contact FROM zalo_shop_outbox").all();
  expect(rows.some(r=>r.orderId==="DH001" && r.role==="kitchen")).toBe(true);
  for(const row of rows.filter(r=>r.orderId==="DH001"))expect(row).toMatchObject({bytes:0,receipt:null,contact:null});
  expect(rows.some(r=>r.orderId==="-" && r.status==="sent" && r.bytes>0)).toBe(true);
  expect((await command("sync")).held).toBeTruthy();
  expect(bot.sent).toHaveLength(count);
},60000);

it("holds kitchen instructions after a street, a district, or an address supplied later",async()=>{
  const {activate,hook,event,command,bot}=await open();
  await activate();
  await linkRole("kitchen");
  for(const [i,address] of ["12 Lê Lợi làm chín kỹ","12 Lê Lợi, phường 3 làm chín kỹ","12 Lê Lợi, Phường 3 nấu riêng"].entries()){
    const buyer="buyer-"+i;
    if(i===2)await hook(event(buyer,"2 cơm gà"));
    await hook(event(buyer,(i===2?"":"2 cơm gà giao ")+address));
    const [order]=(await command("sync")).orders;
    expect(order.phase,address).toBe("review");
    expect(order.address).toBe("");
    await hook(event(buyer,"Chốt "+order.id+"-"+order.revision));
  }
  expect(bot.sent.some(m=>m.chat_id==="room-kitchen")).toBe(false);
  await hook(event("ordinary","2 cơm gà giao 12 Lê Lợi, Phường 3, Quận 1"));
  expect((await command("sync")).orders[0]).toMatchObject({phase:"quote",total:105000});
},60000);
