import {afterEach,beforeEach,expect,it,vi} from "vitest";
import * as X from "xlsx";
import {businessPeriod,zaloFinanceCommand} from "../../shared/zalo-command.mjs";
import {open,seal} from "../../apps/ai-pilot/mobile-sessions.mjs";
import {exportLedger} from "../../apps/ai-pilot/zalo-books.js";
import {shopFixture} from "./zalo-shop-fixture.mjs";

const time=s=>Date.parse(s+"+07:00");
let test,now;
beforeEach(()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  now=time("2025-12-31T23:59:00");
});
afterEach(async()=>{
  try {await test?.f.close();} finally {test=undefined;vi.unstubAllEnvs();}
});
async function fixture(shop) {
  test=await shopFixture(shop?{shop}:{});
  test.f.settings.zaloShop.clock=()=>now;
  await test.f.reopen();
  await test.activate();
  return test;
}
async function complete() {
  const {hook,event,command}=test;
  for(const text of ["2 cơm gà tự lấy","Chốt DH001-1"])
    expect((await hook(event("buyer",text,{date:++now}))).status).toBe(200);
  let row=await command("sync");
  expect(row.orders[0]).toMatchObject({phase:"kitchen",total:90000});
  for(const step of ["ready","delivered"])
    row=await command("step",{id:"DH001",authority:row.authority,orderAt:row.orders[0].at,orderRevision:row.orders[0].revision,step},row);
  expect(row.orders[0]).toMatchObject({phase:"done",total:90000});
  return command("sync");
}
it("recognises only reporting requests and validates Vietnamese calendar boundaries",()=>{
  now=time("2026-01-01T00:00:00");
  for(const [text,period] of [
    ["Ken, tổng kết doanh thu, công nợ tháng 12/2025","2025-12"],["Doanh thu hôm nay","2026-01-01"],
    ["Công nợ tháng trước","2025-12"],["Doanh thu năm ngoái","2025"],["Công nợ năm 2025","2025"],
    ["Hôm qua doanh thu bao nhiêu?","2025-12-31"],["Ken ơi, doanh thu ngày 29/2/2024","2024-02-29"],
    ["Doanh thu 2025-02-12","2025-02-12"],["Công nợ ngày 29/02/2025","invalid"],["Doanh thu năm 2027","invalid"],
  ]) expect(zaloFinanceCommand(text,now)?.period,text).toBe(period);
  expect(zaloFinanceCommand("Xuất sổ Zalo năm 2025 ra Excel",now)).toEqual({period:"2025",format:"xlsx"});
  for(const s of ["Đừng xuất công nợ","Gửi doanh thu cho khách","Doanh thu hôm nay và tháng trước","Doanh thu\nxoá sổ"])
    expect(zaloFinanceCommand(s,now)).toBeUndefined();
  expect(businessPeriod("2025",now).end).toBe(now);
  expect(businessPeriod("2025-13",now)).toBeUndefined();
});
it("carries debt across shifts, calendar years, restarts and disconnect without recognising a second sale",async()=>{
  const {f,command,shop,cookie,call}=await fixture();
  const sale=await complete();
  await command("newShift",{shop,consent:true,carryDebt:true},sale);
  const dec=await command("statement",{period:"2025-12"});
  expect(dec.totals).toMatchObject({goods:90000,unsettled:90000,issued:90000,received:0,opening:0});
  const [{book,orders}]=dec.accounts;
  expect(await command("statement",{period:dec.period,watermark:dec.watermark})).toEqual({unchanged:true});
  const payment={book,version:orders[0].version,id:"DH001",amount:40000,consent:true};
  now=time("2026-01-01T00:00:00");
  await expect(command("collect",{...payment,period:"2025"})).rejects.toThrow("shop_changed");
  for(const bad of [{consent:false},{amount:0},{amount:9.1},{amount:90001},{book:crypto.randomUUID()}])
    expect((await call({action:"collect",...payment,...bad})).status).toBe(409);
  const jan=await command("collect",{...payment,period:"2026-01-01"});
  expect(jan.watermark).not.toEqual(dec.watermark);
  expect(jan.totals).toMatchObject({goods:0,received:40000,recovered:40000,unsettled:50000,opening:90000,net:40000});
  expect(jan.accounts[0].orders[0]).toMatchObject({age:1,due:50000,settled:40000});
  await expect(command("collect",payment)).rejects.toThrow("shop_changed");
  now=time("2026-02-10T09:00:00");
  await f.reopen();
  await command("disconnect",{consent:true},await command("sync"));
  await f.reopen();
  const past=await command("report",{period:"2025"});
  expect(past.totals).toEqual(dec.totals);
  expect(past.accounts[0].orders[0]).toMatchObject({due:90000,settled:0});
  expect(JSON.stringify(past)).not.toMatch(/buyer|room-|synthetic|sender|secret|thread|address/);
  const excel=X.read(exportLedger(X,past,"xlsx"),{type:"array"});
  expect(excel.Sheets["Ca da chot"].F2.v).toBe(0);
  expect(excel.Sheets["Ca da chot"].G2.v).toBe(90000);
  expect(excel.Sheets["Doi soat"].B2.v).toBe("Năm 2025");
  const end=await command("collect",{...payment,version:jan.accounts[0].orders[0].version,amount:50000,period:"2026"});
  expect(end.totals).toMatchObject({opening:90000,finished:0,received:90000,recovered:90000,unsettled:0});
  expect(end.accounts[0].orders).toHaveLength(0);
  expect((await command("report",{period:"2026-01"})).totals).toEqual(jan.totals);
  expect((await command("overview")).totals).toMatchObject({gross:90000,verified:90000,unsettled:0});
  const res=await f.call("/send",cookie,{id:crypto.randomUUID(),thread:crypto.randomUUID(),account:"alice",prompt:"Ken, tổng kết doanh thu, công nợ tháng 12/2025",save:true});
  const reply=await res.text();
  expect(reply).toContain("90.000 ₫");
  expect(reply).toContain("#zalo-books-2025-12");
  expect(f.generations).toHaveLength(0);
},60000);
it("keeps the active balance and statement consistent after a partial receipt, then settles the exact remainder",async()=>{
  const {command}=await fixture();
  const stale=await complete();
  const {accounts:[{book,orders}]}=await command("statement");
  await command("collect",{book,id:"DH001",amount:10000,version:orders[0].version,consent:true});
  const row=await command("sync");
  expect(row.orders[0].settled).toBe(10000);
  const pay=(r,amount)=>command("payment",{id:"DH001",orderRevision:r.orders[0].revision,amount,consent:true},r);
  await expect(pay(stale,90000)).rejects.toThrow();
  await expect(pay(row,90000)).rejects.toThrow();
  await pay(row,80000);
  expect((await command("report")).totals).toMatchObject({received:90000,net:90000,verified:90000,unsettled:0});
},60000);
it("migrates pre-ledger shifts once and retains no customer addresses in financial records",async()=>{
  const {command,f}=await fixture();
  await complete();
  const db=f.ledger.db,key=f.settings.zaloShop.key;
  const r=db.prepare("SELECT * FROM zalo_shops").get();
  const context=type=>JSON.stringify(["zalo-shop-v1",r.owner,r.slot,r.bot,r.endpoint,type]);
  const data=JSON.parse(open(key,context("data"),r.data));
  db.prepare("DELETE FROM zalo_ledgers WHERE book=?").run(data.ledgerId);
  delete data.ledgerId;
  const content=seal(key,context("shift:old"),JSON.stringify(data.book.orders.map(o=>({...o,id:"DH000",settled:90000,address:"Đường Thử"}))));
  db.prepare("INSERT INTO zalo_shift_books VALUES(?,?,?,?)").run(r.endpoint,"old",now-86400000,content);
  db.prepare("UPDATE zalo_shops SET data=?").run(seal(key,context("data"),JSON.stringify(data)));
  await f.reopen();
  now+=45*86400000;
  await f.reopen();
  const r2=await command("report");
  expect(r2.totals).toMatchObject({finished:2,gross:180000,verified:90000,unsettled:90000});
  expect(r2.accounts[0].legacy).toBe(true);
  expect(JSON.stringify(r2)).not.toContain("Đường Thử");
  expect(f.ledger.db.prepare("SELECT count(*) n FROM zalo_shift_books").get().n).toBe(0);
},60000);
it("answers price, fee and stock questions without creating review orders or invoking AI",async()=>{
  const {hook,event,command,bot,f}=await fixture({fee:15000,products:[
    {name:"Cơm chiên",price:52000,unit:"suất",limit:9},{name:"Trà đào",price:18000,unit:"ly",limit:7}]});
  for(const [text,expected] of [["Cơm chiên còn bao nhiêu suất?","9 suất"],["Có đủ 10 suất cơm chiên không?","9 suất"],
    ["Trà đào còn hàng không?","7 ly"],["Giá một ly trà đào là bao nhiêu?","18.000"],
    ["Cho hỏi phí giao bao nhiêu?","15.000"],["Cơm chiên giá bao nhiêu một suất?","52.000"]]) {
    const count=bot.sent.length;
    await hook(event("guest"+count,text,{date:++now}));
    expect(bot.sent[count]?.text,text).toContain(expected);
  }
  expect((await command("sync")).orders).toHaveLength(0);
  expect(f.generations).toHaveLength(0);
},60000);
it("allows verified offline cancellation and deposit refund only after disconnection, with no duplicate or outbound message",async()=>{
  const {command,hook,event,bot,f}=await fixture();
  await hook(event("buyer","2 cơm gà tự lấy",{date:++now}));
  const row=await command("sync");
  await command("edit",{id:"DH001",orderRevision:row.orders[0].revision,consent:true,
    items:[{name:"Cơm gà",count:2}],address:"",pickup:true,instruction:"",paid:30000},row);
  const {accounts:[{book,orders:[o]}]}=await command("report");
  const b={book,version:o.version,id:"DH001",amount:30000,consent:true,resolution:"cancel"};
  await expect(command("reconcileOffline",b)).rejects.toThrow("shop_changed");
  await command("disconnect",{consent:true},await command("sync"));
  await f.reopen();
  const count=bot.sent.length;
  expect((await command("statement")).accounts[0].offline).toHaveLength(1);
  const cancelled=await command("reconcileOffline",b);
  expect(cancelled.totals).toMatchObject({refund:30000,advances:0,received:30000,returned:0});
  const refund={...b,version:cancelled.accounts[0].offline[0].version,resolution:"refund"};
  await expect(command("reconcileOffline",{...refund,amount:1})).rejects.toThrow("shop_changed");
  const r=await command("reconcileOffline",refund);
  expect(r.totals).toMatchObject({refund:0,advances:0,returned:30000,net:0});
  expect(r.accounts[0].offline).toBeUndefined();
  await expect(command("reconcileOffline",refund)).rejects.toThrow("shop_changed");
  expect(bot.sent).toHaveLength(count);
},60000);

it.each([0,20000])("requires independent payment review after disconnect with %i already verified",async(previous)=>{
  const {f,command,event,hook,bot}=await fixture();
  await hook(event("buyer","2 cơm gà tự lấy",{date:++now}));
  if(previous){
    const row=await command("sync");
    await command("edit",{id:"DH001",orderRevision:row.orders[0].revision,consent:true,
      items:[{name:"Cơm gà",count:2}],address:"",pickup:true,instruction:"",paid:previous},row);
  }
  for(const text of ["Đã chuyển khoản cọc 30.000","Hủy đơn"])await hook(event("buyer",text,{date:++now}));
  await command("disconnect",{consent:true},await command("sync"));
  await f.reopen();
  const count=bot.sent.length;
  const {accounts:[{book,offline:[o]}]}=await command("statement");
  expect(o).toMatchObject({phase:"cancelled",paymentReview:true,paid:previous});
  const b={book,id:o.id,version:o.version,consent:true,amount:previous};
  for(const resolution of ["refund","cancel","delivered","verify"])
    await expect(command("reconcileOffline",{...b,resolution})).rejects.toThrow("shop_changed");
  const verified={...b,resolution:"verify",verifiedAmount:30000};
  const checked=await command("reconcileOffline",verified);
  expect(checked.totals).toMatchObject({received:30000,gross:0,refund:30000});
  await expect(command("reconcileOffline",verified)).rejects.toThrow("shop_changed");
  const r=await command("reconcileOffline",{...b,version:checked.accounts[0].offline[0].version,resolution:"refund",amount:30000});
  expect(r.totals).toMatchObject({returned:30000,refund:0,net:0});
  expect(r.accounts[0].offline).toBeUndefined();
  expect(bot.sent).toHaveLength(count);
},60000);

it("redacts contact details on upgrade without changing timestamps, receipts or the merchant ledger",async()=>{
  const {f,command}=await fixture();
  await complete();
  const db=f.ledger.db,key=f.settings.zaloShop.key;
  const shop=db.prepare("SELECT * FROM zalo_shops").get();
  const context=JSON.stringify(["zalo-shop-v1",shop.owner,shop.slot,shop.bot,shop.endpoint,"data"]);
  const data=JSON.parse(open(key,context,shop.data));
  delete data.privateActivity;
  db.prepare("UPDATE zalo_shops SET data=? WHERE endpoint=?").run(seal(key,context,JSON.stringify(data)),shop.endpoint);
  const turn=db.prepare("SELECT id,created FROM mobile_turns WHERE thread=? AND state='zalo_shop' ORDER BY created DESC LIMIT 1").get(shop.thread);
  db.prepare("UPDATE mobile_turns SET prompt=?,answer=? WHERE id=?").run("Khách 1 · 12 Lê Lợi","DH001 · Giao đến 12 Lê Lợi",turn.id);
  const audit=()=>command("audit",{},shop);
  const before=await audit(),report=await command("report");
  expect(report.totals.gross).toBe(90000);
  expect(before.receipts.some(r=>r.status==="sent" && r.receipt)).toBe(true);
  expect(JSON.stringify(before.turns)).toContain("Lê Lợi");
  await f.reopen();
  const after=await audit();
  expect(after.turns.find(t=>t.id===turn.id)?.created).toBe(turn.created);
  expect(JSON.stringify(after.turns)).not.toContain("Lê Lợi");
  expect(after.receipts).toEqual(before.receipts);
  expect((await command("report")).totals).toEqual(report.totals);
  const revision=(await command("sync")).revision;
  await f.reopen();
  expect((await command("sync")).revision).toBe(revision);
},60000);

it("keeps customer orders, duplicate webhooks, phone slip previews, collection, reports and export off the model",async()=>{
  const {f,bot,command,cookie,hook,event,rawEvent}=await fixture();
  expect((await hook(rawEvent("visitor","Hello",{date:++now}))).status).toBe(200);
  await vi.waitFor(()=>expect(bot.sent[0]?.text).toMatch(/^The shop uses .*I agree.*\n— Ken$/u));
  const menu=event("buyer","Menu",{date:++now});
  for(let i=0;i<10;i++)expect((await hook(menu)).status).toBe(200);
  await vi.waitFor(()=>expect(bot.sent.filter(x=>x.chat_id==="room-buyer")).toHaveLength(1));
  expect(bot.sent.at(-1).text).toMatch(/45.000.*\n— Ken$/su);
  const sale=await complete();
  for(let i=0;i<10;i++)expect((await command("sync")).orders).toHaveLength(1);
  await vi.waitFor(async()=>expect((await command("sync")).queue.pending??0).toBe(0));
  const count=bot.sent.length;
  for(const [prompt,link] of [
    ["Ken ơi, hôm nay Zalo bán được bao nhiêu, còn nợ bao nhiêu?","#zalo-books-2025-12-31"],
    ["How much have I collected on Zalo this month?","#zalo-books-2025-12"],
    ["Gửi phiếu DH001 cho bếp","#zalo-slip-DH001-kitchen"],
    ["Share Zalo slip DH001 to customer","#zalo-slip-DH001-customer"],
  ]){
    const language=/^(How|Share)/.test(prompt)?"en":"vi";
    const res=await f.call("/send",cookie,{id:crypto.randomUUID(),thread:crypto.randomUUID(),account:"alice",prompt,language,save:true});
    const result=await res.text();
    expect(result,prompt).toContain(link);
    if(language==="en")expect(result).not.toMatch(/đơn|khách|trong kỳ|đã thu/i);
    if(link.includes("books"))expect(result).toContain(language==="en"?"Closing receivables 90,000":"Còn phải thu cuối kỳ 90.000");
  }
  expect(bot.sent).toHaveLength(count);
  await command("newShift",{shop:test.shop,consent:true,carryDebt:true},sale);
  const [{book,orders}]=(await command("statement",{period:"all"})).accounts;
  const paid=await command("collect",{book,id:"DH001",version:orders[0].version,amount:35000,period:"all",consent:true});
  expect(paid.totals).toMatchObject({gross:90000,received:35000,unsettled:55000});
  const report=await command("report",{period:"all"});
  expect(X.read(exportLedger(X,report,"xlsx"),{type:"array"}).SheetNames).toContain("Doi soat");
  expect(f.generations).toEqual([]);
},60000);

it("answers one accounting period only, without mistaking instructions for lookups",()=>{
  for(const [question,period] of [
    ["Ken ơi, Zalo hôm nay bán được bao nhiêu, đã thu bao nhiêu và còn nợ bao nhiêu?","2025-12-31"],
    ["Zalo tháng trước thu về bao nhiêu tiền?","2025-11"],
    ["Hôm qua khách còn nợ bao nhiêu trên Zalo?","2025-12-30"],
    ["Zalo doanh thu tháng này","2025-12"],
    ["How much did I sell on Zalo last year?","2024"],
  ])expect(zaloFinanceCommand(question,now)?.period,question).toBe(period);
  for(const q of ["Hôm nay bán được bao nhiêu, nhắn khách đòi nợ","Zalo hôm qua và hôm nay thu được bao nhiêu",
    "How much did I sell on Zalo today and send it to Mai?","Hôm nay thu về bao nhiêu Zalo rồi chuyển hết cho bếp"])
    expect(zaloFinanceCommand(q,now),q).toBeUndefined();
});
