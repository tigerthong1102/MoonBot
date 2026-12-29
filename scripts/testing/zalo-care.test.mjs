import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {shopFixture} from "./zalo-shop-fixture.mjs";
import {careRequest,stockReplyStatus} from "../../apps/ai-pilot/zalo-care.mjs";
import {careStore} from "../../apps/ai-pilot/zalo-care-store.mjs";
import {digest} from "../../apps/ai-pilot/ledger-digest.mjs";
import {seal} from "../../apps/ai-pilot/ledger-seal.mjs";
import {DatabaseSync} from "node:sqlite";

let test,now;
const sync=()=>test.command("sync");
const alerts=()=>test.command("attention");
async function stock(amount){
  const row=await sync();
  return test.command("inventory",{operation:"count",amount,consent:true,authority:row.authority,name:"Cơm gà"},row);
}
async function say(text,user="first"){
  const {event,hook}=test;
  expect((await hook(event(user,text,{date:++now}))).status).toBe(200);
  return sync();
}
const latest=()=>test.bot.sent.at(-1)?.text;
beforeEach(async()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  now=Date.now();
  test=await shopFixture();
  test.f.settings.zaloShop.clock=()=>now;
  test.f.settings.zaloInboxDesk=true;
  await test.f.reopen();
  const row=await test.activate();
  await test.command("inventory",{operation:"enable",authority:row.authority,consent:true,name:"Cơm gà"},row);
  await stock(0);
});
afterEach(async()=>{try{await test?.f.close();}finally{test=undefined;vi.unstubAllEnvs();}});

it("keeps requests out of orders, shifts and revenue, notifying only the shop once at the requested quantity",async()=>{
  const request=test.event("first","Khi nào có đủ 2 suất cơm gà báo em nhé",{date:++now});
  for(let i=0;i<2;i++)expect((await test.hook(request)).status).toBe(200);
  await vi.waitFor(()=>expect(latest()).toContain("báo chủ"));
  const before=await sync();
  expect(before.orders).toEqual([]);
  expect(before.tickets).toEqual([]);
  await test.command("newShift",{carryStock:true,carryDebt:true,consent:true},before);
  await test.f.reopen();
  await stock(1);
  expect((await alerts()).count).toBe(0);
  const ready=await stock(2);
  const ticket=ready.tickets[0];
  expect(ticket.check.vi).toContain("đã nhờ báo");
  expect(ticket.check.en).toContain("2 Cơm gà");
  expect(await alerts()).toMatchObject({count:1,id:ticket.id,thread:ready.thread});
  expect(test.bot.sent).toHaveLength(1);
  await test.f.reopen();
  expect((await stock(3)).tickets[0].version).toBe(ticket.version);
  const row=await stock(1);
  expect(row.tickets[0].check.vi).toContain("không còn đủ");
  expect(row.tickets[0].version).not.toBe(ticket.version);
  await expect(test.command("ticketReply",{id:ticket.id,authority:ready.authority,ticketVersion:ticket.version,
    text:"Đủ phần rồi",consent:true},ready)).rejects.toThrow("shop_changed");
  expect(row.orders).toEqual([]);
  expect((await test.command("report",{period:"all"})).totals.gross).toBe(0);
  await say("Hủy nhắc hàng");
  await stock(5);
  expect((await alerts()).count).toBe(0);
  expect(test.f.generations).toHaveLength(0);
});
it.each(["Hủy nhắc hàng","Stop stock alerts"])("rejects a stale draft when the customer opts out during owner review: %s",async cancel=>{
  await say("Khi nào có cơm gà báo em nhé");
  const row=await stock(1),ticket=row.tickets[0];
  const scope={authority:row.authority,id:ticket.id,ticketVersion:ticket.version};
  const taken=await test.command("ticketState",{...scope,state:"working"},row);
  const next=await say(cancel);
  expect(next.tickets[0].state).toBe("closed");
  await expect(test.command("ticketReply",{...scope,text:"Cơm gà có lại rồi",consent:true,
    ticketVersion:taken.tickets[0].version},taken)).rejects.toThrow("shop_changed");
  expect(JSON.stringify(test.bot.sent)).not.toContain("Cơm gà có lại rồi");
});
it("checks a drafted availability reply after another customer takes the last item",async()=>{
  await say("Khi nào có cơm gà báo em nhé");
  const ready=await stock(1), ticket=ready.tickets[0];
  await say("1 cơm gà tự lấy","second");
  const next=await say("Chốt DH001-1","second");
  expect(next.orders[0].phase).toBe("kitchen");
  const stale={id:ticket.id,authority:ready.authority,ticketVersion:ticket.version,text:"Có hàng rồi nhé",consent:true};
  await expect(test.command("ticketReply",stale,ready)).rejects.toThrow("shop_changed");
  await expect(test.command("ticketReply",stale,next)).rejects.toThrow("shop_changed");
  expect(JSON.stringify(test.bot.sent)).not.toContain(stale.text);
});
it("replaces an unmet reminder if a new smaller request can already be filled",async()=>{
  await say("Khi nào có 3 cơm gà báo em nhé");
  await stock(1);
  await say("Khi nào có 1 cơm gà báo em nhé");
  expect((await stock(3)).ticketTotal).toBe(0);
});
it("does not clear a separate restock request when answering a complaint",async()=>{
  await say("Khi nào có cơm gà báo em nhé");
  await say("Đơn hôm qua giao thiếu");
  const row=await stock(1),t=row.tickets[0];
  expect(t.check.vi).toContain("đã nhờ báo");
  const answered=await test.command("ticketReply",{authority:row.authority,id:t.id,ticketVersion:t.version,
    text:"Bạn gửi giúp mình mã đơn nhé",consent:true},row);
  expect(answered.tickets[0].check.vi).toContain("đã nhờ báo");
});
it("clears the exact reminder when the customer confirms, not at the quotation",async()=>{
  await say("Khi nào có cơm gà báo em nhé");
  await stock(1);
  const row=await say("1 cơm gà giao 12 Lê Lợi");
  expect(row.orders[0].phase).toBe("quote");
  expect((await alerts()).count).toBe(1);
  const confirmed=await say("Chốt DH001-1");
  expect(confirmed.orders[0].phase).toBe("kitchen");
  expect((await alerts()).count).toBe(0);
  expect(confirmed.tickets[0].state).toBe("closed");
});
it("keeps a newer reminder placed during preparation of an earlier order",async()=>{
  await stock(1);
  await say("1 cơm gà tự lấy");
  await say("Chốt DH001-1");
  const pending=await say("Khi nào có cơm gà báo em nhé");
  expect(pending.ticketTotal).toBe(0);
  for(const step of ["ready","delivered"]){
    const row=await sync(),o=row.orders[0];
    await test.command("step",{id:o.id,authority:row.authority,orderAt:o.at,orderRevision:o.revision,step},row);
  }
  expect((await stock(1)).tickets[0].check.vi).toContain("đã nhờ báo");
});
it("blocks a late opt-in after cancellation but accepts a fresh request",async()=>{
  await say("Menu");
  const prior=test.event("first","Khi nào có cơm gà báo em nhé",{date:++now});
  now+=5000;
  await say("Hủy nhắc hàng");
  expect((await test.hook(prior)).status).toBe(200);
  expect((await stock(1)).ticketTotal).toBe(0);
  await stock(0);
  await say("Khi nào có cơm gà báo em nhé");
  expect((await stock(1)).ticketTotal).toBe(1);
});
it("replaces a reminder with a larger unmet quantity and supersedes the owner's old draft",async()=>{
  await say("Khi nào có cơm gà báo em nhé");
  await stock(1);
  const twice=await say("Khi nào có 2 cơm gà báo em nhé");
  expect(twice.tickets[0].state).toBe("closed");
  expect((await alerts()).count).toBe(0);
  const row=await stock(2);
  expect(row.tickets[0].check.vi).toContain("2 Cơm gà");
  const shared=await say("Có chỗ đậu xe không?");
  const ticket=shared.tickets[0];
  const withdrawn=await say("Hủy nhắc hàng");
  expect(withdrawn.tickets[0].state).toBe("open");
  expect(withdrawn.tickets[0].check).toBeUndefined();
  await expect(test.command("ticketReply",{authority:shared.authority,id:ticket.id,ticketVersion:ticket.version,
    consent:true,text:"Cơm gà đã có lại."},shared)).rejects.toThrow("shop_changed");
});
it("distinguishes enquiries and requests, rechecks live stock and routes a reviewed reply",async()=>{
  await say("Giá 2 cơm gà");
  await say("Cơm gà hết rồi thì khi có lại báo mình nhé","second");
  await vi.waitFor(()=>expect(test.bot.sent).toHaveLength(2));
  const a=await stock(1);
  expect(a.orders).toEqual([]);
  expect(a.tickets).toHaveLength(1);
  expect(a.tickets[0].check.vi).toContain("đã nhờ báo");
  const b=await stock(2);
  expect(b.tickets).toHaveLength(2);
  const ticket=b.tickets.find(t=>t.id===a.tickets[0].id);
  expect(ticket.check.vi).toContain("đã nhờ báo");
  expect(b.tickets.find(t=>t.id!==ticket.id).check.vi).toContain("chỉ hỏi");
  expect(test.bot.sent).toHaveLength(2);
  await test.command("ticketReply",{id:ticket.id,ticketVersion:ticket.version,authority:b.authority,
    text:"Cơm gà đã có lại, bạn còn cần không?",consent:true},b);
  await vi.waitFor(()=>expect(test.bot.sent.at(-1)?.chat_id).toBe("room-second"));
  expect((await alerts()).count).toBe(1);
  await stock(3);
  expect(test.bot.sent).toHaveLength(3);
});
it("never carries an expired, withdrawn or forgotten request across a new grant",async()=>{
  for(const [index,word] of ["Hủy nhắc hàng","Quên món","Quên thông tin","Dừng bot","Stop stock alerts"].entries()){
    const buyer="buyer"+index;
    await say("Có đủ 2 cơm gà không?",buyer);
    await say(word,buyer);
    if(word!=="Dừng bot")await say("Giá 2 cơm gà",buyer);
  }
  await stock(3);
  expect((await alerts()).count).toBe(0);
  await stock(0);
  await say("Nhớ món 90 ngày");
  await say("Cơm gà còn hàng không?");
  now+=8*86400000;
  await say("Chào shop");
  await stock(5);
  expect((await alerts()).count).toBe(0);
});
it.each([["Quên món","Quên thông tin"],["Forget my orders","Forget my profile"]])(
  "clears item reminders but keeps the separate profile after %s",async(items,profile)=>{
    await say("Nhớ thông tin: Tên: Mai; Sở thích: Cơm chay");
    await say("Khi nào có cơm gà báo em nhé");
    await say(items);
    await stock(2);
    expect((await alerts()).count).toBe(0);
    const row=await say("Có chỗ đậu xe không?");
    expect(row.tickets[0].check.vi).toContain("Mai · Thích Cơm chay");
    const erased=await say(profile);
    expect(JSON.stringify(erased.tickets)).not.toContain("Mai");
  });
it("remembers only declared fields for this private chat, keeps them out of suggestions and never fills checkout",async()=>{
  const user="first";
  const receipt=await say("Nhớ thông tin: Tên: Mai; Tuổi: 32; SĐT: 0900000011; Địa chỉ: 11 Phố X; Sở thích: Cơm chay",user);
  expect(receipt.orders).toEqual([]);
  expect(receipt.tickets).toEqual([]);
  await vi.waitFor(()=>expect(latest()).toContain("7 ngày"));
  await test.f.reopen();
  await say("Gợi ý theo sở thích","second");
  await vi.waitFor(()=>expect(latest()).toContain("Nhắn tên món"));
  await say("Gợi ý theo sở thích",user);
  await vi.waitFor(()=>expect(latest()).toMatch(/Cơm chay.*35.000/));
  const row=await say("Có chỗ cho xe của em bé không?",user);
  const ticket=row.tickets[0];
  expect(ticket.check.vi).toContain("Mai · 32 tuổi · 0900000011 · 11 Phố X");
  expect(JSON.stringify({...ticket,check:undefined})).not.toMatch(/0900000011|11 Phố X/);
  expect(JSON.stringify([test.bot.sent,await alerts()])).not.toMatch(/0900000011|11 Phố X/);
  expect((await say("1 cơm chay")).orders[0].address??"").toBe("");
  const erased=await say("Quên thông tin");
  expect(JSON.stringify(erased)).not.toMatch(/0900000011|11 Phố X/);
  expect(test.f.generations).toHaveLength(0);
});
it("invalidates replies on a real profile change and retains the draft on a repeated command",async()=>{
  await say("Nhớ thông tin: Địa chỉ: 123 Test Avenue");
  const row=await say("Có chỗ đậu xe không?");
  const t=row.tickets[0];
  expect(t.check.vi).toContain("123 Test Avenue");
  const repeat=await say("Nhớ thông tin: Địa chỉ: 123 Test Avenue");
  expect(repeat.tickets[0].version).toBe(t.version);
  const next=await say("Nhớ thông tin: Địa chỉ: 678 New Road");
  expect(next.tickets[0].check.en).toContain("678 New Road");
  expect(JSON.stringify(next.tickets)).not.toContain("123 Test Avenue");
  await expect(test.command("ticketReply",{id:t.id,ticketVersion:t.version,authority:row.authority,
    text:"123 Test Avenue",consent:true},row)).rejects.toThrow("shop_changed");
});
it("permits strictly numeric fields during checkout but flags an ambiguous change",async()=>{
  await stock(2);
  await say("1 cơm gà tự lấy");
  const numeric=await say("Nhớ thông tin: Tuổi: 30; SĐT: 0900000011");
  expect(numeric.orders[0].phase).toBe("quote");
  await say("Chốt DH001-1");
  const row=await say("Nhớ thông tin: Địa chỉ: 19H Giao Thủy, mai mới giao nhé");
  expect(row.orders[0]).toMatchObject({phase:"kitchen",kitchenPaused:true});
  expect(JSON.stringify(row.orders)).not.toMatch(/0900000011|Giao Thủy/);
});
it("does not promise an obsolete reminder when webhooks arrive out of order",async()=>{
  await say("Menu");
  const old=test.event("first","Khi nào có cơm gà báo em nhé",{date:++now});
  now+=5000;
  await say("Khi nào có 2 cơm gà báo em nhé");
  await vi.waitFor(()=>expect(latest()).toContain("2 Cơm gà"));
  expect((await test.hook(old)).status).toBe(200);
  expect((await stock(1)).ticketTotal).toBe(0);
  expect((await stock(2)).tickets[0].check.vi).toContain("2 Cơm gà");
  expect(test.bot.sent).toHaveLength(2);
});
it.each([false,true])("ignores a delayed larger request after immediate availability · prior watch %s",async prior=>{
  await say(prior?"Khi nào có đủ 3 suất cơm gà báo em nhé":"Menu");
  await stock(1);
  const old=test.event("first","Khi nào có đủ 2 suất cơm gà báo em nhé",{date:++now});
  now+=5000;
  await say("Khi nào có cơm gà báo em nhé");
  await vi.waitFor(()=>expect(latest()).toContain("Hiện có đủ"));
  await test.f.reopen();
  expect((await test.hook(old)).status).toBe(200);
  expect((await stock(2)).ticketOpen).toBe(0);
  expect(test.bot.sent.some(m=>m.text.includes("2 Cơm gà"))).toBe(false);
  await say("Khi nào có đủ 3 suất cơm gà báo em nhé");
  expect((await stock(3)).tickets[0].check.vi).toContain("3 Cơm gà");
});
it("keeps unrelated replies valid when cancelling a silent or absent watch",async()=>{
  await say("Nhớ thông tin: Tên: Nguyễn Thanh Toàn");
  const parking=await say("Có chỗ đậu xe không?");
  const ticket=parking.tickets[0];
  expect(ticket.check.vi).toContain("Nguyễn Thanh Toàn");
  expect((await say("Hủy nhắc hàng")).tickets[0].version).toBe(ticket.version);
  await say("Khi nào có 2 cơm gà báo em nhé");
  expect((await say("Hủy nhắc hàng")).tickets[0].version).toBe(ticket.version);
  await test.command("ticketReply",{authority:parking.authority,id:ticket.id,ticketVersion:ticket.version,
    consent:true,text:"Có chỗ đậu xe."},parking);
});
it("recognizes declared names and delivery choices as values on an active order",async()=>{
  await stock(1);
  await say("1 cơm gà giao 12 Lê Lợi");
  await say("Chốt DH001-1");
  for(const text of ["Nhớ thông tin: Tên: Nguyễn Thanh Toàn","Nhớ thông tin: Tên: Đỗ Văn Dũng",
    "Nhớ thông tin: Tên: Nguyễn Huy Tiến","Nhớ thông tin: Tên: Nguyễn Tiên",
    "Nhớ thông tin: Tên: Nguyễn Hữu Nhân".normalize("NFD"),
    "Nhớ thông tin: Tên: Nguyễn Hữu Nhân","Nhớ thông tin: Tên: Lý Minh Trà","Nhớ thông tin: Tên: Phạm Duy Hoàn",
    "Nhớ thông tin: Tên: Nguyễn Đức Huy","Nhớ thông tin: Tên: Trần Thị Dung","Nhớ thông tin: Sở thích: Cơm gà",
    "Remember my details: Name: Alex; Preference: Delivery"]){
    const r=await say(text);
    expect(r.orders[0].hold).toBeFalsy();
    expect(r.orders[0].paymentReview).toBeFalsy();
    expect(r.tickets).toEqual([]);
  }
});
it("applies delayed corrections to each field independently",async()=>{
  await say("Nhớ thông tin: SĐT: 0900000011");
  now+=10000;
  await say("Nhớ thông tin: Tên: Mai");
  await test.f.reopen();
  const late=test.event("first","Nhớ thông tin: Tên: Loan; SĐT: 0900000022",{date:now-5000});
  expect((await test.hook(late)).status).toBe(200);
  const row=await say("Có chỗ đậu xe không?");
  expect(row.tickets[0].check.vi).toContain("Mai · 0900000022");
});
it.each([
  ["2 cơm gàa tự lấy","Đúng ạ","Chốt",90000],
  ["2 com gaa pickup","Yes","Confirm",90000],
  ["2 com gaa pickup","1 com ga pickup","Confirm",45000],
  ["2 cơm gàa giao 12 Lê Lợi","1 cơm gà tự lấy","Chốt",45000],
  ["2 com gaa pickup","No, 1 cơm chay, pickup","Confirm",35000],
  ["2 cơm gàa giao 12 Lê Lợi","Không, 1 cơm chay, tự lấy","Chốt",35000],
  ["2 cơm gàa giao 12 Lê Lợi","Không, 1 cơm chay tự lấy","Chốt",35000],
])("separates typo clarification from checkout on the inbound chat path: %s",async(text,answer,verb,total)=>{
  await stock(4);
  const pending=await say(text);
  expect(pending.orders[0]).toMatchObject({phase:"missing",total:0});
  await vi.waitFor(()=>expect(latest()).toContain("Cơm gà"));
  if(verb==="Chốt"){
    expect(latest()).toContain("Mình hiểu “cơm gàa” là “Cơm gà”");
    expect(latest()).toContain("tên món và số lượng");
    expect(latest()).not.toContain("Lê Lợi");
  }else expect(latest()).toContain("item and quantity");
  const reply=async message=>{
    const e=test.rawEvent("first",message,{date:++now});
    expect((await test.hook(e)).status).toBe(200);
    return (await sync()).orders[0];
  };
  const quote=await reply(answer);
  expect(quote).toMatchObject({phase:"quote",total,pickup:true,address:""});
  const repeated=await reply(verb==="Chốt"?"Đúng rồi":"Yes");
  expect(repeated).toMatchObject({phase:"quote",revision:quote.revision,total});
  expect((await reply(verb+" "+quote.id+"-"+quote.revision)).phase).toBe("kitchen");
  expect(test.f.generations).toHaveLength(0);
});
it.each([["???","chưa hiểu rõ"],["fgjkk","chưa hiểu rõ"],["What?","not sure I understood"],
  ["我想买2份","chưa hiểu rõ"],["2 鸡饭 pickup","not sure I understood"],
  ["Tôi không hiểu ạ","chưa hiểu rõ"],["I don't understand this","not sure I understood"],
  ["2 鸡饭 pickup please","not sure I understood"],
  ["Tôi không hiểu","chưa hiểu rõ"],["I don’t understand","not sure I understood"],
  ["Khi nào có giá đỗ báo em nhé","báo khi có hàng"],
  ["Notify me when the book is back in stock","restock reminder"],
  ["Notify me when a mystery item is back in stock","restock reminder"]])(
  "asks once for clarification instead of translating or inventing an unknown order: %s",async(text,question)=>{
  const row=await say(text);
  expect(row.orders).toEqual([]);
  expect((await alerts()).count).toBe(1);
  await vi.waitFor(()=>expect(latest()).toContain(question));
  expect(test.f.generations).toHaveLength(0);
});
it("distinguishes business enquiries from stock messages and avoids repeating the same clarification",async()=>{
  const questions=["Khi nào có lịch hẹn?","Khi nào có giá mới?","Khi nào có thể giao hàng?",
    "Let me know when you open","Let me know when I can book an appointment",
    "Khi nào có thể đến lấy hàng báo em nhé","Khi nào có bàn trống báo em nhé",
    "Khi nào có thể tư vấn báo em nhé","Khi nào có bảng giá mới báo em nhé",
    "Khi nào shop có bảng giá mới?","Khi nào sẽ có bảng giá mới?",
    "When will the new price list be published?","Cho em hỏi khi nào có bảng giá mới vậy ạ?",
    "Khi nào có giá mới cho cơm gà?","When do you publish the updated price list?",
    "Let me know when the new price list is ready","Notify me when the updated price list is available",
    "When will the new price list be available?","When is the price list updated?","When will prices be updated?"];
  for(const [i,text] of questions.entries()){
    const r=await say(text,"visitor"+i);
    const chat=()=>test.bot.sent.find(m=>m.chat_id==="room-visitor"+i);
    await vi.waitFor(()=>expect(chat()).toBeDefined());
    expect(chat().text).not.toMatch(/nhắc hàng|báo khi có hàng|restock reminder/);
    if(text.startsWith("When ") || text.includes("price list"))expect(chat().text).toContain("when the new price list");
    if(i===0 || i===4)expect(r.tickets.some(t=>t.topic==="booking")).toBe(true);
    if(i===1)expect(r.tickets.some(t=>t.topic==="price")).toBe(true);
    if(/giá mới/.test(text))expect(chat().text).toContain("khi nào có bảng giá mới");
  }
  await say("How much will 10 boxes cost when the new price list takes effect?","quoted");
  await vi.waitFor(()=>expect(test.bot.sent.find(m=>m.chat_id==="room-quoted")?.text).toContain("send a quote"));
  await say("???");
  await vi.waitFor(()=>expect(latest()).toContain("chưa hiểu rõ"));
  await say("Khi nào có bánh mới báo em nhé");
  await vi.waitFor(()=>expect(latest()).toContain("báo khi có hàng"));
  await say("Khi nào có bánh mới báo em nhé");
  await say("Khi nào có lịch hẹn?");
  const r=await say("Khi nào có bánh mới báo em nhé");
  expect(r.orders).toEqual([]);
  expect(r.tickets.flatMap(t=>t.messages).filter(m=>m.from==="ken" && m.text.includes("báo khi có hàng"))).toHaveLength(1);
});
it("keeps a payment claim for the next purchase without leaking private fields into it",async()=>{
  await stock(3);
  const row=await say("Nhớ thông tin: Tên: Mai; SĐT: 0900000011; Em đã chuyển 60000 rồi");
  expect(row.tickets[0].topic).toBe("payment");
  expect(JSON.stringify(row)).not.toMatch(/0900000011|Tên: Mai/);
  await say("1 cơm gà giao 12 Lê Lợi");
  const confirmed=await say("Chốt DH001-1");
  expect(confirmed.orders[0]).toMatchObject({phase:"review",paymentReview:true});
  expect(JSON.stringify(confirmed)).not.toMatch(/0900000011|Tên: Mai/);
});
it("does not close an unrelated complaint on opt out or invent a sale for an unknown item",async()=>{
  await say("Khi nào có bánh mới báo em nhé");
  await vi.waitFor(()=>expect(latest()).toContain("Khi nào có [số lượng] [tên hàng] báo em nhé"));
  expect((await alerts()).count).toBe(1);
  await say("Khi nào có cơm gà báo em nhé");
  await stock(1);
  const row=await say("Hủy nhắc hàng");
  expect(row.orders).toEqual([]);
  expect(row.tickets[0].state).toBe("open");
  expect(row.tickets[0].messages[0].text).toContain("bánh mới");
  expect((await alerts()).count).toBe(1);
});
it("matches unaccented text, literal product and unit without guessing quantities or ignoring checkout",()=>{
  const book={shop:{products:[{name:"Gạo",unit:"kg",price:20000,limit:0}]},orders:[]};
  for(const text of ["khi nao co 500g gao bao em nhe","Notify me when 500g gao is back in stock"])
    expect(careRequest(text,book).watch).toEqual({name:"Gạo",unit:"kg",count:0.5});
  for(const text of ["Khi nào có 1 bộ gạo báo em", "Khi nào có gạo và sữa báo em", "Khi nào có đặt 2 kg gạo báo em"])
    expect(careRequest(text,book)).toEqual({review:true});
  for(const text of ["Huy Ngay","Dung Ngay","Dừng Giao","Hủy Đơn"])
    expect(careRequest("Nhớ thông tin: Tên: "+text,book,undefined,true).privateConflict).toBe(true);
  expect(careRequest("Nhớ thông tin: SĐT: 123; Tên: Mai",book).card).toBeUndefined();
});

async function blockDelivery(){
  test.bot.lose=true;
  await say("Menu","blocker");
  test.bot.lose=false;
  await vi.waitFor(async()=>expect((await sync()).held).toBeTruthy());
}
async function releaseDelivery(){
  const row=await sync();
  await test.command("resolve",{id:row.held.id,verdict:"received",consent:true},row);
  await vi.waitFor(async()=>expect((await sync()).queue.pending??0).toBe(0));
  return sync();
}
it("rechecks queued stock replies for the precise quantity before delivery",async()=>{
  await stock(2);
  await blockDelivery();
  await say("Khi nào có đủ 2 suất cơm gà báo em nhé");
  await say("Khi nào có cơm gà báo em nhé","second");
  await stock(1);
  const row=await releaseDelivery();
  expect(test.bot.sent.map(m=>m.chat_id)).toEqual(["room-blocker","room-second"]);
  expect(row.ticketOpen).toBe(1);
  expect(row.tickets[0].check.vi).toContain("2 Cơm gà hiện không còn đủ");
  await say("Hủy nhắc hàng");
  expect((await alerts()).count).toBe(0);
});
it("returns a stale owner reply to the original ticket without retrying or duplicating the question",async()=>{
  const request="Khi nào có đủ 2 suất cơm gà báo em nhé";
  await say(request);
  const ready=await stock(2),ticket=ready.tickets[0];
  await blockDelivery();
  const reply="Có đủ 2 phần rồi.";
  await test.command("ticketReply",{id:ticket.id,authority:ready.authority,ticketVersion:ticket.version,
    text:reply,consent:true},ready);
  await stock(1);
  const row=await releaseDelivery();
  expect(test.bot.sent.map(m=>m.text)).not.toContain(reply);
  expect(row.tickets[0]).toMatchObject({id:ticket.id,state:"open",delivery:"cancelled"});
  expect(row.tickets[0].check.vi).toContain("2 Cơm gà hiện không còn đủ");
  expect(row.tickets[0].messages.filter(m=>m.from==="customer").map(m=>m.text)).toEqual([request]);
  expect((await alerts()).count).toBe(1);
  await stock(2);
  expect(test.bot.sent.map(m=>m.text)).not.toContain(reply);
});
it.each(["sold","Hủy nhắc hàng","Quên món","Quên thông tin"])(
  "keeps a complaint open when a queued reminder in the same reply becomes invalid: %s",async action=>{
    await say("Khi nào có cơm gà báo em nhé");
    const complaint="Đơn hôm qua giao thiếu";
    await say(complaint);
    const ready=await stock(1),ticket=ready.tickets[0];
    expect(ticket.check.vi).toContain("đã nhờ báo");
    await blockDelivery();
    const reply="Cơm gà đã có lại rồi. Bạn cho mình mã đơn giao thiếu nhé.";
    await test.command("ticketReply",{id:ticket.id,authority:ready.authority,ticketVersion:ticket.version,
      text:reply,consent:true},ready);
    if(action==="sold")await stock(0);
    else await say(action);
    const row=await releaseDelivery(),current=row.tickets.find(t=>t.id===ticket.id);
    expect(test.bot.sent.map(m=>m.text)).not.toContain(reply);
    expect(current).toMatchObject({state:"open",delivery:"cancelled",topic:ticket.topic});
    expect(current.messages.filter(m=>m.text===complaint)).toHaveLength(1);
    if(action==="sold")expect(current.check.vi).toContain("hiện không còn đủ");
    else expect(current.check?.vi??"").not.toContain("đã nhờ báo");
    expect((await alerts()).count).toBe(1);
  });

it.each(["automatic","owner","invitation","mixed","available"])(
  "retires only fulfilled queued reminders on confirmation · %s",async source=>{
    const request="Khi nào có cơm gà báo em nhé";
    const reply=source==="invitation"?"Cơm gà đã có lại, đặt hàng nhé":"Cơm gà đã có lại rồi.";
    if(source==="automatic"){
      await stock(1);
      await blockDelivery();
      await say(request);
    }else{
      await say(request);
      if(source==="mixed")await say("Đơn hôm qua giao thiếu");
      const ready=await stock(source==="available"?2:1),ticket=ready.tickets[0];
      await blockDelivery();
      await test.command("ticketReply",{id:ticket.id,authority:ready.authority,ticketVersion:ticket.version,
        text:reply,consent:true},ready);
    }
    expect((await say("1 cơm gà tự lấy")).orders[0].phase).toBe("quote");
    expect((await say("Chốt DH001-1")).orders[0].phase).toBe("kitchen");
    const row=await releaseDelivery();
    expect(test.bot.sent.map(m=>m.text)).not.toContain(reply);
    expect(test.bot.sent.some(m=>m.text.includes("Hiện có đủ"))).toBe(false);
    expect((await alerts()).count).toBe(source==="mixed"?1:0);
    if(source==="mixed")expect(row.tickets[0]).toMatchObject({state:"open",delivery:"cancelled"});
    else{
      expect(row.ticketOpen).toBe(0);
      if(source!=="automatic")expect(row.tickets[0]).toMatchObject({state:"closed",delivery:"cancelled"});
    }
    expect(row.tickets.some(t=>t.check?.vi?.includes("đã nhờ báo"))).toBe(false);
    expect(test.f.generations).toHaveLength(0);
  });

it("keeps the larger request when the same buyer orders fewer items before dispatch",async()=>{
  await say("Khi nào có đủ 2 suất cơm gà báo em nhé");
  const ready=await stock(2),ticket=ready.tickets[0];
  await blockDelivery();
  const reply="Có đủ hai suất rồi.";
  await test.command("ticketReply",{id:ticket.id,authority:ready.authority,ticketVersion:ticket.version,
    text:reply,consent:true},ready);
  await say("1 cơm gà tự lấy");
  await say("Chốt DH001-1");
  const row=await releaseDelivery();
  expect(row.orders[0].phase).toBe("kitchen");
  expect(test.bot.sent.map(m=>m.text)).not.toContain(reply);
  expect(row.tickets[0].check.vi).toContain("2 Cơm gà hiện không còn đủ");
  expect((await alerts()).count).toBe(1);
});

it.each(["owner","automatic","mixed","stopped"])("restores only live requests when a queued stock reply expires · %s",async source=>{
  const request="Khi nào có cơm gà báo em nhé",reply="Cơm gà đã về rồi.";
  if(source==="automatic"){
    await stock(1);
    await blockDelivery();
    await say(request);
  }else{
    await say(request);
    if(source==="mixed")await say("Hôm qua giao thiếu");
    const ready=await stock(1),ticket=ready.tickets[0];
    await blockDelivery();
    await test.command("ticketReply",{id:ticket.id,authority:ready.authority,ticketVersion:ticket.version,
      text:reply,consent:true},ready);
    if(source==="stopped")await say("Hủy nhắc hàng");
  }
  now+=16*60_000;
  const row=await releaseDelivery();
  expect(test.bot.sent.map(m=>m.text)).not.toContain(reply);
  expect(test.bot.sent.some(m=>m.text.includes("Hiện có đủ"))).toBe(false);
  expect((await alerts()).count).toBe(source==="stopped"?0:1);
  if(source!=="stopped"){
    expect(row.tickets[0].state).toBe("open");
    expect(row.tickets[0].check.vi).toContain("đã nhờ báo");
    expect(row.tickets[0].messages.filter(m=>m.from==="customer")).toHaveLength(1);
  }
  expect(test.f.generations).toHaveLength(0);
});

it.each(["Hủy nhắc hàng","Stop stock alerts","Quên món","Quên thông tin"])(
  "closes just the cancelled stock-only ticket before the queue drains · %s",async action=>{
    await say("Khi nào có cơm gà báo em nhé");
    const ready=await stock(1),ticket=ready.tickets[0];
    await blockDelivery();
    const reply="Cơm gà đã có lại.";
    await test.command("ticketReply",{id:ticket.id,authority:ready.authority,ticketVersion:ticket.version,
      text:reply,consent:true},ready);
    const stopped=await say(action);
    expect(stopped.ticketOpen).toBe(0);
    expect(stopped.tickets[0]).toMatchObject({id:ticket.id,state:"closed",delivery:"cancelled"});
    const row=await releaseDelivery();
    expect(row.ticketOpen).toBe(0);
    expect((await alerts()).count).toBe(0);
    expect(test.bot.sent.map(m=>m.text)).not.toContain(reply);
    expect(test.f.generations).toHaveLength(0);
  });

it.each(["automatic","owner","mixed","decrease"])(
  "supersedes a queued stock answer for a different quantity · %s",async source=>{
    const one="Khi nào có cơm gà báo em nhé",two="Khi nào có đủ 2 suất cơm gà báo em nhé";
    const reply="Có đủ rồi nhé.";
    if(source==="automatic" || source==="decrease"){
      await stock(source==="decrease"?2:1);
      await blockDelivery();
      await say(source==="decrease"?two:one);
    }else{
      await say(one);
      if(source==="mixed")await say("Đơn hôm qua giao thiếu");
      const ready=await stock(1),ticket=ready.tickets[0];
      await blockDelivery();
      await test.command("ticketReply",{id:ticket.id,authority:ready.authority,ticketVersion:ticket.version,
        text:reply,consent:true},ready);
    }
    await say(one,"second");
    await say(source==="decrease"?one:two);
    const row=await releaseDelivery();
    const answers=user=>test.bot.sent.filter(m=>m.chat_id==="room-"+user).map(m=>m.text);
    expect(answers("first")).not.toContain(reply);
    expect(answers("first").filter(m=>m.includes("Hiện có đủ"))).toHaveLength(source==="decrease"?1:0);
    expect(answers("second").filter(m=>m.includes("Hiện có đủ"))).toHaveLength(1);
    if(source==="mixed")expect(row.tickets[0].state).toBe("open");
    if(source!=="decrease")expect((await stock(2)).tickets[0].check.vi).toContain("2 Cơm gà");
  });

async function veganStock(amount){
  const row=await sync();
  return test.command("inventory",{operation:"count",amount,consent:true,authority:row.authority,name:"Cơm chay"},row);
}
async function queueOwnerReply(text){
  const row=await sync(),ticket=row.tickets[0];
  return test.command("ticketReply",{id:ticket.id,authority:row.authority,ticketVersion:ticket.version,text,consent:true},row);
}
it.each([false,true])("restores unaffected items from all superseded messages · complaint %s",async complaint=>{
  const one="Khi nào có cơm gà báo em nhé";
  await veganStock(0);
  await say(one);
  await say("Khi nào có cơm chay báo em nhé");
  await stock(1);
  await veganStock(1);
  await blockDelivery();
  await queueOwnerReply("Gà và chay đều có rồi.");
  if(complaint)await say("Đơn hôm qua giao thiếu");
  await stock(0);
  await say(one);
  await stock(1);
  await queueOwnerReply("Gà có rồi.");
  if(complaint)await say("Thiếu cơm.");
  await say("Khi nào có đủ 2 suất cơm gà báo em nhé");
  const row=await releaseDelivery();
  expect(row.tickets[0].check.vi).toContain("Cơm chay");
  expect((await alerts()).count).toBe(1);
  expect(test.bot.sent.map(m=>m.text)).not.toContain("Gà và chay đều có rồi.");
  expect(test.bot.sent.map(m=>m.text)).not.toContain("Gà có rồi.");
  expect((await say("Hủy nhắc hàng")).ticketOpen).toBe(complaint?1:0);
});
it("keeps the original request visible if all five slots fill while a reply is queued",async()=>{
  const extras=["Cơm cá","Cơm bò","Cơm vịt","Cơm tôm"];
  const products=[...test.shop.products,...extras.map(name=>({name,price:35000,limit:0}))];
  await test.command("importCatalog",{products,consent:true},await sync());
  await stock(0);
  await veganStock(0);
  await say("Khi nào có cơm gà báo em nhé");
  await say("Khi nào có cơm chay báo em nhé");
  await stock(1);
  await veganStock(1);
  await blockDelivery();
  await queueOwnerReply("Gà và chay đều có rồi.");
  for(const name of extras)await say("Khi nào có "+name+" báo em nhé");
  const row=await say("Khi nào có đủ 2 suất cơm gà báo em nhé");
  expect(row.tickets[0].state).toBe("open");
  expect(row.tickets[0].messages.at(-1)).toMatchObject({from:"customer",text:expect.stringContaining("cơm chay")});
  expect((await alerts()).count).toBe(1);
  await queueOwnerReply("Cơm chay có rồi.");
  await say("Hủy nhắc hàng");
  await releaseDelivery();
  expect(test.bot.sent.map(m=>m.text)).not.toContain("Cơm chay có rồi.");
  expect(test.bot.sent.map(m=>m.text)).not.toContain("Gà và chay đều có rồi.");
});
it("recovers a coalesced in-stock answer with the customer's question",async()=>{
  await stock(1);
  await blockDelivery();
  for(let i=0;i<2;i++)await say("Khi nào có cơm gà báo em nhé");
  await stock(0);
  const row=await releaseDelivery();
  expect(row.ticketOpen).toBe(1);
  expect(row.tickets[0].messages).toHaveLength(1);
  expect(row.tickets[0].messages[0].text).toContain("cơm gà");
  expect(row.tickets[0].check.vi).toContain("hiện không còn đủ");
  expect((await say("Hủy nhắc hàng")).ticketOpen).toBe(0);
});
it.each([0,1])("keeps just the current reply when stock changes between equal requests · %s",async available=>{
  await stock(available);
  await blockDelivery();
  await say("Khi nào có cơm gà báo em nhé");
  await stock(1-available);
  await say("Khi nào có cơm gà báo em nhé");
  const row=await releaseDelivery();
  expect(row.ticketOpen).toBe(0);
  const sent=test.bot.sent.filter(m=>m.chat_id==="room-first");
  expect(sent).toHaveLength(1);
  expect(sent[0].text).toContain(available?"báo chủ":"Hiện có đủ");
});
it.each([false,true])("keeps the right ticket after restoring the first of two queued stock answers · complaint %s",async complaint=>{
  await veganStock(0);
  await say("Khi nào có cơm gà báo em nhé");
  await say("Khi nào có cơm chay báo em nhé");
  await stock(1);
  await blockDelivery();
  await queueOwnerReply("Gà đã có rồi.");
  await veganStock(1);
  await queueOwnerReply("Chay đã có rồi.");
  if(complaint)await say("Đơn hôm qua giao thiếu");
  await stock(0);
  const row=await releaseDelivery();
  expect(row.tickets[0].check.vi).toContain("Cơm gà hiện không còn đủ");
  expect(test.bot.sent.map(m=>m.text)).not.toContain("Gà đã có rồi.");
  const cancelled=await say("Hủy nhắc hàng");
  expect(cancelled.ticketOpen).toBe(complaint?1:0);
  expect((await alerts()).count).toBe(complaint?1:0);
});
it("closes a cancelled stock-only reply after a profile edit",async()=>{
  await say("Khi nào có cơm gà báo em nhé");
  await stock(1);
  await blockDelivery();
  await queueOwnerReply("Gà có rồi.");
  await say("Nhớ thông tin: Tên: Mai");
  const row=await say("Hủy nhắc hàng");
  expect(row.tickets[0]).toMatchObject({state:"closed",delivery:"cancelled"});
  await releaseDelivery();
  expect(test.bot.sent.map(m=>m.text)).not.toContain("Gà có rồi.");
});
it("closes a stock-only ticket when a second item arrives during a queued reply and the buyer opts out",async()=>{
  await veganStock(0);
  await say("Khi nào có cơm gà báo em nhé");
  await say("Khi nào có cơm chay báo em nhé");
  const ready=await stock(1),ticket=ready.tickets[0];
  await blockDelivery();
  const reply="Cơm gà đã về.";
  await test.command("ticketReply",{id:ticket.id,authority:ready.authority,ticketVersion:ticket.version,
    text:reply,consent:true},ready);
  const next=await veganStock(1);
  expect(next.tickets[0].check.vi).toContain("Cơm chay");
  expect(next.ticketOpen).toBe(1);
  expect((await say("Hủy nhắc hàng")).ticketOpen).toBe(0);
  await releaseDelivery();
  expect((await alerts()).count).toBe(0);
  expect(test.bot.sent.map(m=>m.text)).not.toContain(reply);
});

it("does not restore stopped reminders when queued availability becomes stale",async()=>{
  await stock(2);
  await blockDelivery();
  await say("Khi nào có đủ 2 suất cơm gà báo em nhé");
  await say("Hủy nhắc hàng");
  await stock(0);
  const row=await releaseDelivery();
  expect(row.ticketTotal).toBe(0);
  expect(test.bot.sent.filter(m=>m.chat_id==="room-first").map(m=>m.text)).toEqual([expect.stringContaining("Đã hủy")]);
});
it.each([false,true])("applies a late cancellation only to older reminders · pending owner reply %s",async queued=>{
  await veganStock(0);
  await say("Khi nào có cơm gà báo em nhé");
  const stop=test.event("first","Hủy nhắc hàng",{date:++now});
  now+=5000;
  await say("Khi nào có cơm chay báo em nhé");
  if(queued){
    await stock(1);
    await veganStock(1);
    await blockDelivery();
    await queueOwnerReply("Có gà và chay.");
  }
  expect((await test.hook(stop)).status).toBe(200);
  if(queued)await releaseDelivery();
  else{await stock(1);await veganStock(1);}
  const row=await sync();
  expect(row.ticketOpen).toBe(1);
  expect(row.tickets[0].check.vi).toContain("Cơm chay");
  expect(row.tickets[0].check.vi).not.toContain("Cơm gà");
  expect(test.bot.sent.map(m=>m.text)).not.toContain("Có gà và chay.");
  expect((await say("Hủy nhắc hàng")).ticketOpen).toBe(0);
});
it("does not reopen an empty ticket when both items in a queued owner reply are superseded",async()=>{
  await veganStock(0);
  await say("Khi nào có cơm gà báo em nhé");
  await say("Khi nào có cơm chay báo em nhé");
  await stock(1);
  await veganStock(1);
  await blockDelivery();
  await queueOwnerReply("Có gà và chay.");
  await say("Khi nào có cơm chay báo em nhé");
  await say("Khi nào có đủ 2 suất cơm gà báo em nhé");
  const row=await releaseDelivery();
  expect(row.ticketOpen).toBe(0);
  expect((await alerts()).count).toBe(0);
  expect(test.bot.sent.map(m=>m.text)).not.toContain("Có gà và chay.");
  expect((await stock(2)).tickets[0].check.vi).toContain("2 Cơm gà");
});
it.each(["deliver","sold","timeout","lateStop"])("uses the pending owner answer once for the same in-stock request · %s",async mode=>{
  const question="Khi nào có cơm gà báo em nhé",answer="Món cơm gà có rồi bạn nhé.";
  await say(question);
  await stock(1);
  await blockDelivery();
  await queueOwnerReply(answer);
  const old=test.event("first","Hủy nhắc hàng",{date:++now});
  now+=2000;
  await say(question);
  if(mode==="lateStop")expect((await test.hook(old)).status).toBe(200);
  if(mode==="sold")await stock(0);
  if(mode==="timeout")now+=16*60_000;
  const result=await releaseDelivery();
  const sent=test.bot.sent.filter(m=>m.chat_id==="room-first").map(m=>m.text);
  expect(sent.filter(t=>t.includes("Hiện có đủ"))).toEqual([]);
  const delivered=mode==="deliver" || mode==="lateStop";
  expect(sent.filter(t=>t===answer)).toHaveLength(delivered?1:0);
  if(!delivered){
    expect(result.tickets[0].check.vi).toContain("Cơm gà");
    expect((await alerts()).count).toBe(1);
    expect((await say("Hủy nhắc hàng")).ticketOpen).toBe(0);
  }
});
it.each(["later","queued","explicit"])("does not turn a price question into a new opt-in after a late stop · %s",async mode=>{
  await veganStock(0);
  await say("Menu");
  const stop=test.event("first","Hủy nhắc hàng",{date:++now});
  now+=3000;
  await say("Giá 2 cơm gà");
  if(mode==="queued"){
    await stock(2);
    await blockDelivery();
    await queueOwnerReply("Gà có lại rồi.");
  }
  if(mode==="explicit"){
    await blockDelivery();
    await say("Khi nào có cơm chay báo em nhé");
  }
  expect((await test.hook(stop)).status).toBe(200);
  if(mode!=="later")await releaseDelivery();
  if(mode!=="queued")await stock(2);
  expect((await alerts()).count).toBe(0);
  expect(test.bot.sent.map(m=>m.text)).not.toContain("Gà có lại rồi.");
  if(mode==="explicit"){
    expect(test.bot.sent.some(m=>m.text.includes("báo chủ") && m.text.includes("Cơm chay"))).toBe(true);
    expect((await veganStock(1)).tickets[0].check.vi).toContain("Cơm chay");
  }
});
it("recovers an explicit request ahead of an implicit price enquiry for another quantity",async()=>{
  await stock(1);
  await blockDelivery();
  await say("Khi nào có cơm gà báo em nhé");
  await say("Giá 2 cơm gà");
  await stock(0);
  await releaseDelivery();
  const row=await stock(1);
  expect(row.ticketOpen).toBe(1);
  expect(row.tickets[0].check.vi).toContain("1 Cơm gà");
  expect(row.tickets[0].check.vi).toContain("đã nhờ báo");
});
it.each(["expired","price","both"])("sends just the latest valid reply · %s",async mode=>{
  const q="Khi nào có cơm gà báo em nhé";
  if(mode==="both")await veganStock(0);
  await say(mode==="price"?"Giá 1 cơm gà":q);
  if(mode==="both")await say("Khi nào có cơm chay báo em nhé");
  await stock(1);
  if(mode==="both")await veganStock(1);
  await blockDelivery();
  const text=mode==="price"?"Giá là 45.000 đồng.":"Cơm gà và cơm chay đều có rồi nhé.";
  await queueOwnerReply(text);
  const stop=test.event("first","Hủy nhắc hàng",{date:++now});
  now+=mode==="expired"?16*60_000:2000;
  await say(q);
  if(mode==="price")expect((await test.hook(stop)).status).toBe(200);
  await releaseDelivery();
  const sent=test.bot.sent.filter(m=>m.chat_id==="room-first").map(m=>m.text);
  expect(sent.filter(t=>t===text)).toHaveLength(mode==="both"?1:0);
  expect(sent.filter(t=>t.includes("Hiện có đủ"))).toHaveLength(mode==="both"?0:1);
});
it.each(["Cơm gà có rồi nhé.","Cơm chay 35.000 đồng. Cơm gà có rồi nhé."])("answers an unanswered item in a shared alert · %s",async text=>{
  await veganStock(0);
  await say("Khi nào có cơm gà báo em nhé");
  await say("Khi nào có cơm chay báo em nhé");
  await stock(1);
  await veganStock(1);
  await blockDelivery();
  await queueOwnerReply(text);
  await say("Khi nào có cơm chay báo em nhé");
  await releaseDelivery();
  const sent=test.bot.sent.filter(m=>m.chat_id==="room-first").map(m=>m.text);
  expect(sent).toContain(text);
  expect(sent.filter(t=>t.includes("Hiện có đủ 1 Cơm chay"))).toHaveLength(1);
});
it("still answers stock if the owner only quotes a price",async()=>{
  const q="Khi nào có cơm gà báo em nhé";
  await say(q);
  await stock(1);
  await blockDelivery();
  await queueOwnerReply("Cơm gà giá 45.000 đồng.");
  await say(q);
  await releaseDelivery();
  expect(test.bot.sent.filter(m=>m.text.includes("Hiện có đủ 1 Cơm gà"))).toHaveLength(1);
});
it.each([false,true])("deduplicates an identical implicit answer without changing consent · stop %s",async cancel=>{
  const answer="Hiện có đủ 1 Cơm gà. Chưa giữ hàng.";
  await say("Giá 1 cơm gà");
  await stock(1);
  await blockDelivery();
  await queueOwnerReply(answer);
  const stop=test.event("first","Hủy nhắc hàng",{date:++now});
  now+=3000;
  await say("Khi nào có cơm gà báo em nhé");
  if(cancel)expect((await test.hook(stop)).status).toBe(200);
  await releaseDelivery();
  const sent=test.bot.sent.filter(m=>m.chat_id==="room-first" && m.text.includes(answer));
  expect(sent).toHaveLength(1);
  expect(sent[0].text===answer).toBe(!cancel);
});
it("rejects a recovered sixth pending reminder when the customer increases quantity",async()=>{
  const extras=["Cơm cá","Cơm bò","Cơm vịt","Cơm tôm"];
  const products=[...test.shop.products,...extras.map(name=>({name,price:35000,limit:0}))];
  await test.command("importCatalog",{products,consent:true},await sync());
  await stock(1);
  await veganStock(0);
  for(const name of ["Cơm chay",...extras])await say("Khi nào có "+name+" báo em nhé");
  await blockDelivery();
  await say("Khi nào có cơm gà báo em nhé");
  await stock(0);
  await releaseDelivery();
  await say("Khi nào có đủ 2 suất cơm gà báo em nhé");
  await vi.waitFor(()=>expect(latest()).toContain("5 lời nhắc"));
  expect((await sync()).tickets[0].state).toBe("open");
});
it.each([
  ["Cơm gà đã hết.",1,true],
  ["Cơm gà có đủ 2 suất rồi.",2,false],
  ["Cơm gà có rồi, chưa giữ hàng nhé.",1,false],
  ["Cơm gà có rồi, cơm chay chưa có.",1,false],
  ["Cơm gà có rồi, bạn có muốn đặt luôn không?",1,false],
])("honours the owner's stock answer and flags mismatches · %s",async(text,count,review)=>{
  const q="Khi nào có đủ "+count+" suất cơm gà báo em nhé";
  await say(q);
  await stock(count);
  await blockDelivery();
  await queueOwnerReply(text);
  await say(q);
  const row=await releaseDelivery();
  const sent=test.bot.sent.filter(m=>m.chat_id==="room-first").map(m=>m.text);
  expect(sent.at(-1)).toBe(text);
  expect(sent.some(t=>t.includes("Hiện có đủ"))).toBe(false);
  expect(row.tickets[0].state).toBe(review?"open":"waiting");
});
it.each([
  ["Cà phê","Cà phê có rồi.","confirmed"],
  ["Cá hồi","Cá hồi có rồi.","confirmed"],
  ["Trà không đường","Trà không đường có hàng rồi.","confirmed"],
  ["Coffee","Coffee is back in stock, no reservation made.","confirmed"],
  ["Coffee","Coffee is sold out.","review"],
  ["Coffee","Is coffee in stock?",undefined],
  ["Cơm","Cơm gà có rồi.",undefined],
  ["Cơm gà","Cơm gà có rồi chưa?",undefined],
  ["Cơm gà","Cơm gà có đủ 2 suất rồi.",undefined],
  ["Cơm gà","Cơm gà có đủ 1 kg rồi.",undefined],
])("only coalesces a stock statement about the requested product · %s · %s",(name,text,expected)=>{
  const item={name,count:1,explicit:true};
  expect(stockReplyStatus(text,"",item,[item])).toBe(expected);
});
it("keeps a newer parking exchange settled when a resolved mixed answer is cancelled",async()=>{
  await say("Khi nào có cơm gà báo em nhé");
  await say("Đơn hôm qua giao thiếu");
  await stock(1);
  await blockDelivery();
  await queueOwnerReply("Để tôi kiểm tra, gà có rồi.");
  const row=await sync(),t=row.tickets[0];
  await test.command("ticketState",{authority:row.authority,id:t.id,ticketVersion:t.version,state:"closed"},row);
  await say("Có chỗ đậu xe không?");
  await queueOwnerReply("Có bãi đậu xe.");
  await say("Khi nào có 2 cơm gà báo em nhé");
  expect((await releaseDelivery()).tickets[0].state).toBe("waiting");
  expect((await alerts()).count).toBe(0);
  expect(test.bot.sent.map(m=>m.text)).toContain("Có bãi đậu xe.");
});
it("honours explicit watches persisted before stock timestamps existed",()=>{
  const db=new DatabaseSync(":memory:");
  try{
    db.exec("CREATE TABLE zalo_shops(endpoint TEXT PRIMARY KEY);INSERT INTO zalo_shops VALUES('shop')");
    const customer="visitor",peer=digest(JSON.stringify(["shop",customer])),expires=now+60_000;
    const key=Buffer.alloc(32,1),scope=JSON.stringify(["zalo-care-v1","test","west","17","shop",peer]);
    const row={endpoint:"shop",owner:"test",slot:"west",bot:"17",data:{
      grants:{[peer]:{state:"allowed",scope:"sales",expires}},book:{shop:{products:[]},orders:[]}}};
    const care=careStore(db,key,()=>now,vi.fn(),()=>undefined);
    const watch={name:"Cơm gà",count:1,at:now-1000,explicit:true,text:"Báo mình khi có gà"};
    db.prepare("INSERT INTO zalo_care VALUES(?,?,?,?,?)").run("shop",peer,expires,1,
      seal(key,scope,JSON.stringify({customer,watches:[watch]})));
    expect(care.stop(row,customer,now-2000,{cancelPending:vi.fn()})).toBe(true);
    expect(care.read(row,customer).watches).toEqual([watch]);
    care.stop(row,customer,now,{cancelPending:vi.fn()});
    expect(care.read(row,customer)).toBeUndefined();
    const watches=Array.from({length:14},(_,i)=>({...watch,name:"Item "+i,notified:true}));
    const revision=()=>care.version(row,{version:1,state:"open"},{watches});
    const before=revision();
    expect(Number.isSafeInteger(before)).toBe(true);
    row.data.book.shop.products.push({name:"Item 13",limit:1,price:2000});
    expect(revision()).not.toBe(before);
  }finally{db.close();}
});
