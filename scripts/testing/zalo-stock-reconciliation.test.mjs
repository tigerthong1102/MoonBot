import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {mobileZaloConnection} from "../../apps/ai-pilot/mobile-zalo-connection.mjs";
import {orderText} from "../../apps/ai-pilot/zalo-share-ui.js";
import {shopFixture} from "./zalo-shop-fixture.mjs";
import {stockReplyStatus} from "../../apps/ai-pilot/zalo-care.mjs";

const chicken="Cơm gà",vegan="Cơm chay";
const q="Khi nào có đủ 2 suất cơm gà báo em nhé";
let test,now;
const sync=()=>test.command("sync");
async function count(name,amount){
  const row=await sync();
  return test.command("inventory",{operation:"count",amount,name,authority:row.authority,consent:true},row);
}
async function say(text,user="first"){
  expect((await test.hook(test.event(user,text,{date:++now}))).status).toBe(200);
  return sync();
}
async function reply(text){
  const row=await sync(),ticket=row.tickets[0];
  return test.command("ticketReply",{id:ticket.id,ticketVersion:ticket.version,authority:row.authority,text,consent:true},row);
}
const messages=()=>test.bot.sent.filter(m=>m.chat_id==="room-first").map(m=>m.text);

describe("stock checks for a returning customer",()=>{
  beforeEach(async()=>{
    vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
    vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
    now=Date.now();
    test=await shopFixture();
    test.f.settings.zaloShop.clock=()=>now;
    test.f.settings.zaloInboxDesk=true;
    await test.f.reopen();
    const row=await test.activate();
    await test.command("inventory",{operation:"enable",authority:row.authority,consent:true,name:chicken},row);
    await count(chicken,0);
  });
  afterEach(async()=>{try{await test?.f.close();}finally{test=undefined;vi.unstubAllEnvs();}});

  it.each(["recount","correction"])("retains the shop's denial after delivery until a matching %s",async mode=>{
    await say(q);
    const original=(await count(chicken,2)).tickets[0];
    const answer="Dạ bên chị hết cơm gà rồi em nhé.";
    await reply(answer);
    await vi.waitFor(()=>expect(messages()).toContain(answer));
    await test.f.reopen();
    now+=4000;
    await count(vegan,2);
    const next=await say(q);
    expect(next.tickets[0]).toMatchObject({id:original.id,state:"open"});
    expect(next.tickets[0].check.vi).toContain(chicken);
    expect(await test.command("attention")).toMatchObject({count:1});
    expect(messages().at(-1)).toBe(answer);
    expect(next.orders).toHaveLength(0);
    await say(q,"second");
    await vi.waitFor(()=>expect(test.bot.sent.some(m=>m.chat_id==="room-second" && m.text.includes("Hiện có đủ 2"))).toBe(true));
    if(mode==="recount")await count(chicken,2);
    else{
      const correction="Dạ cơm gà có đủ 2 suất rồi.";
      await reply(correction);
      await vi.waitFor(()=>expect(messages()).toContain(correction));
      now+=16*60_000;
    }
    await say(q);
    await vi.waitFor(()=>expect(messages().at(-1)).toContain("Hiện có đủ 2 Cơm gà"));
  });
  it.each(["sold","stopped","cancelledDraft"])("rechecks a shop correction · %s",async mode=>{
    await say(q);
    await count(chicken,2);
    await reply("Cơm gà hết rồi, khi nào có lại chị báo.");
    await vi.waitFor(()=>expect(messages().at(-1)).toContain("hết rồi"));
    const row=await say(q);
    const ticket=row.tickets[0];
    expect(ticket.state).toBe("open");
    const correction="Cơm gà có đủ 2 suất rồi.";
    if(mode==="cancelledDraft"){
      await say("Hủy nhắc hàng");
      await expect(test.command("ticketReply",{id:ticket.id,authority:row.authority,ticketVersion:ticket.version,
        text:correction,consent:true},row)).rejects.toThrow("shop_changed");
      return;
    }
    test.bot.lose=true;
    await say("Menu","blocker");
    test.bot.lose=false;
    await vi.waitFor(async()=>expect((await sync()).held).toBeTruthy());
    await reply(correction);
    if(mode==="stopped")await say("Hủy nhắc hàng");
    else await count(chicken,0);
    const blocked=await sync();
    await test.command("resolve",{id:blocked.held.id,verdict:"received",consent:true},blocked);
    await vi.waitFor(async()=>expect((await sync()).queue.pending??0).toBe(0));
    expect(messages()).not.toContain(correction);
    if(mode==="stopped")expect((await test.command("attention")).count).toBe(0);
  });
  it("keeps a denial across a late stop, inventory toggles and an unrelated reply",async()=>{
    const old=test.event("first","Hủy nhắc hàng",{date:++now});
    now+=3000;
    await say(q);
    await count(chicken,2);
    await reply("Dạ, hết rồi.");
    await vi.waitFor(()=>expect(messages()).toContain("Dạ, hết rồi."));
    for(const operation of ["disable","enable"]){
      const row=await sync();
      await test.command("inventory",{operation,consent:true,name:chicken,authority:row.authority},row);
    }
    await test.hook(old);
    await say("Có chỗ đậu xe không?");
    await reply("Có rồi nhé.");
    await vi.waitFor(()=>expect(messages()).toContain("Có rồi nhé."));
    expect((await say(q)).tickets[0].state).toBe("open");
    expect(messages().filter(t=>t.includes("Hiện có đủ"))).toHaveLength(0);
  });
  it("rechecks both products in one correction to two stock questions",async()=>{
    await count(vegan,0);
    await say(q);
    await say(q.replace("gà","chay"));
    await count(chicken,2);
    await count(vegan,2);
    const denial="Cơm gà và cơm chay đều hết rồi.";
    await reply(denial);
    await vi.waitFor(()=>expect(messages()).toContain(denial));
    await say("Có đủ 2 suất cơm gà không?");
    await say("Có đủ 2 suất cơm chay không?");
    test.bot.lose=true;
    await say("Menu","blocker");
    test.bot.lose=false;
    await vi.waitFor(async()=>expect((await sync()).held).toBeTruthy());
    const answer="Cơm gà và cơm chay đều có rồi.";
    await reply(answer);
    await count(chicken,0);
    const blocked=await sync();
    await test.command("resolve",{id:blocked.held.id,verdict:"received",consent:true},blocked);
    await vi.waitFor(async()=>expect((await sync()).queue.pending??0).toBe(0));
    expect(messages()).not.toContain(answer);
    expect((await sync()).tickets[0].state).toBe("open");
  });
  it.each(["Còn cơm gà không?","Cơm gà còn không?"])("checks a declined product again for %s",async text=>{
    await say(text);
    await count(chicken,2);
    await reply("Cơm gà đã hết.");
    await vi.waitFor(()=>expect(messages().at(-1)).toContain("đã hết"));
    const next=await say(text);
    expect(next.tickets[0].state).toBe("open");
    expect(messages().at(-1)).toContain("đã hết");
  });
  it("does not settle a larger shortage by confirming a smaller amount",async()=>{
    await say(q);
    await count(chicken,2);
    await reply("Cơm gà không đủ 2 suất.");
    await say(q.replace("2 suất","1 suất"));
    await reply("Cơm gà có đủ 1 suất rồi.");
    await vi.waitFor(()=>expect(messages().at(-1)).toContain("1 suất rồi"));
    expect((await say(q)).tickets[0].state).toBe("open");
    expect(messages().some(t=>t.includes("Hiện có đủ 2"))).toBe(false);
  });
  it.each(["recount","quantity","more"])("validates an owner correction even after %s",async mode=>{
    await say(q);
    await count(chicken,2);
    await reply("Cơm gà đã hết.");
    await say(mode==="recount"?q:"Cơm gà còn bao nhiêu?");
    if(mode==="recount")await count(chicken,2);
    test.bot.lose=true;
    await say("Menu","blocker");
    test.bot.lose=false;
    await vi.waitFor(async()=>expect((await sync()).held).toBeTruthy());
    const answer="Cơm gà còn 2 suất.";
    await reply(answer);
    await count(chicken,mode==="more"?3:1);
    const blocked=await sync();
    await test.command("resolve",{id:blocked.held.id,verdict:"received",consent:true},blocked);
    await vi.waitFor(async()=>expect((await sync()).queue.pending??0).toBe(0));
    expect(messages()).not.toContain(answer);
    expect((await sync()).tickets[0].state).toBe("open");
  });
  async function reportShortage(){
    await say(q);
    await count(chicken,2);
    await reply("Cơm gà hết rồi.");
    await vi.waitFor(()=>expect(messages()).toContain("Cơm gà hết rồi."));
    now+=12000;
  }
  it("does not suggest a customer's disputed item, while keeping the rest of their preferences",async()=>{
    await count(vegan,4);
    await say("Nhớ thông tin: Sở thích: Cơm gà, Cơm chay");
    await reportShortage();
    await say("Gợi ý theo sở thích");
    await vi.waitFor(()=>expect(messages().at(-1)).toContain(vegan));
    expect(messages().at(-1)).not.toContain(chicken);
  });
  it("checks preferences against stock again after a blocked send",async()=>{
    await count(chicken,2);
    await say("Nhớ thông tin: Sở thích: Cơm gà");
    await block();
    await say("Gợi ý theo sở thích");
    await count(chicken,0);
    await release();
    expect(messages().at(-1)).toContain("Chưa có món");
    expect(messages().at(-1)).not.toContain(chicken);
  });
  it("holds a disputed order without preventing another buyer from getting a quote",async()=>{
    await reportShortage();
    const order=(await say("2 cơm gà tự lấy")).orders[0];
    expect(order).toMatchObject({phase:"review",hold:expect.stringContaining("tồn kho")});
    expect((await say("Chốt "+order.id+"-"+order.revision)).orders[0].phase).toBe("review");
    expect((await say("2 cơm gà tự lấy","second")).orders[0].phase).toBe("quote");
    expect(messages().some(t=>t.includes("Đã nhận đơn"))).toBe(false);
  });
  async function buyChicken(){
    await count(chicken,2);
    const draft=(await say("2 cơm gà tự lấy")).orders[0];
    let row=await say("Chốt "+draft.id+"-"+draft.revision);
    for(const step of ["ready","delivered"]){
      const o=row.orders[0];
      row=await test.command("step",{id:o.id,authority:row.authority,orderAt:o.at,orderRevision:o.revision,step},row);
    }
    expect(row.orders[0].phase).toBe("done");
  }
  it.each(["Gợi ý món quen","Suggest my usual"])("rechecks a repeat suggestion after a blocked send · %s",async question=>{
    await buyChicken();
    await count(chicken,2);
    await block();
    await say(question);
    await count(chicken,0);
    await release();
    expect(messages().at(-1)).toMatch(/không còn bán đủ|unavailable/);
    expect(messages().some(t=>/Muốn đặt lại|to reorder/.test(t))).toBe(false);
  });
  it.each(["correction","recount"])("withdraws a disputed slip on web and mobile until %s",async mode=>{
    await say(q);
    await count(chicken,2);
    const quote=(await say("2 cơm gà tự lấy")).orders[0];
    const code="Chốt "+quote.id+"-"+quote.revision;
    expect(orderText(quote)).toContain(code);
    await reply("Cơm gà hết rồi.");
    await vi.waitFor(()=>expect(messages().at(-1)).toContain("hết rồi"));
    await test.f.reopen();
    const {slot,thread,orders}=await sync();
    const mobile=async()=> (await mobileZaloConnection({action:"desk",binding:"b".repeat(64),slot,thread},
      async({binding:_binding,...body})=>(await test.call(body)).json())).desk.orders.find(o=>o.id===quote.id);
    expect(orders[0]).toMatchObject({hold:expect.stringContaining("tồn kho"),canResume:false,question:""});
    expect(orderText(orders[0])).toBe("");
    expect(await mobile()).toMatchObject({hold:true});
    if(mode==="correction")await reply("Dạ cơm gà có đủ 2 suất rồi.");
    else await count(chicken,2);
    expect(orderText((await sync()).orders[0])).toContain(code);
    expect(await mobile()).toMatchObject({hold:false});
    expect((await say(code)).orders[0].phase).toBe("kitchen");
  });
  it("rejects edits that reissue a disputed code but accepts a replacement and an independent buyer",async()=>{
    await say(q);
    await count(chicken,2);
    await count(vegan,3);
    const quote=(await say("2 cơm gà tự lấy")).orders[0];
    await reply("Cơm gà hết rồi.");
    await vi.waitFor(()=>expect(messages().at(-1)).toContain("hết rồi"));
    const row=await sync();
    const edit=name=>test.command("edit",{id:quote.id,orderAt:quote.at,orderRevision:quote.revision,authority:row.authority,
      items:[{name,count:1}],address:"",pickup:true,instruction:"",paid:0,consent:true},row);
    await expect(edit(chicken)).rejects.toThrow("shop_changed");
    const next=(await edit(vegan)).orders[0];
    expect(orderText(next)).toContain("Chốt "+quote.id+"-"+(quote.revision+1));
    const other=(await say("2 cơm gà tự lấy","second")).orders[0];
    expect(orderText(other)).toContain("Chốt "+other.id);
  });
  it("removes a pending confirmation prompt when the shop reports a shortage",async()=>{
    await say(q);
    await count(chicken,2);
    await block();
    const order=(await say("2 cơm gà tự lấy")).orders[0];
    expect(order.phase).toBe("quote");
    await say("Kiểm tra đơn");
    await reply("Cơm gà còn 2 suất, nhưng đã bán một suất.");
    await say("Kiểm tra đơn");
    await release();
    expect(messages().at(-1)).toContain("kiểm tra tồn kho");
    expect(messages().some(t=>t.includes("Chốt "+order.id))).toBe(false);
    expect((await say("Chốt "+order.id+"-"+order.revision)).orders[0].phase).toBe("review");
  });
  it("withholds a disputed repeat basket until inventory is reconciled",async()=>{
    await buyChicken();
    await reportShortage();
    expect((await say("Như cũ")).orders).toHaveLength(1);
    await count(chicken,2);
    expect((await say("Như cũ")).orders[0].phase).toBe("missing");
  });
  async function block(){
    test.bot.lose=true;
    await say("Menu","blocker");
    test.bot.lose=false;
    await vi.waitFor(async()=>expect((await sync()).held).toBeTruthy());
  }
  async function release(){
    const row=await sync();
    await test.command("resolve",{id:row.held.id,verdict:"received",consent:true},row);
    await vi.waitFor(async()=>{
      const {queue}=await sync();
      expect((queue.pending??0)+(queue.sending??0)).toBe(0);
    });
    return sync();
  }
  it.each([
    ["Cơm gà còn bao nhiêu?",2,0,"hiện còn 0"],
    ["Có đủ 2 suất cơm gà không?",3,2,"hiện còn 2"],
    ["Có đủ 2 suất cơm gà không?",2,1,"Chưa đủ số lượng"],
    ["Còn cơm gà không?",2,0,"đã hết"],
    ["Cơm gà còn bao nhiêu?",0,3,"hiện còn 3"],
    ["Có đủ 2 suất cơm gà không?",2,2,"hiện còn 2"],
  ])("refreshes a queued direct question %s when count changes from %i to %i",async(text,before,after,expected)=>{
    await count(chicken,before);
    await block();
    await say(text);
    await count(chicken,after);
    const row=await release();
    expect(messages()).toEqual([expect.stringContaining(expected)]);
    expect(row.orders).toHaveLength(0);
    expect(test.f.generations).toHaveLength(0);
  });
  it("answers a repeated count enquiry once per customer after a restart",async()=>{
    await count(chicken,2);
    await block();
    const text="Cơm gà còn bao nhiêu?";
    await say(text);
    await say(text,"second");
    await count(chicken,1);
    await say(text);
    await test.f.reopen();
    await release();
    for(const peer of ["first","second"]){
      const sent=test.bot.sent.filter(m=>m.chat_id==="room-"+peer).map(m=>m.text);
      expect(sent).toEqual([expect.stringContaining("hiện còn 1")]);
    }
  });
  it("returns an expired stock question to the shop instead of answering late",async()=>{
    await count(chicken,2);
    await block();
    const text="Co du 2 suat com ga khong?";
    await say(text);
    now+=16*60_000;
    const row=await release();
    expect(messages()).toHaveLength(0);
    expect(row.tickets[0].messages.some(m=>m.text===text)).toBe(true);
    expect((await test.command("attention")).count).toBe(1);
  });
  it("recovers a queued stock question when its product is no longer listed",async()=>{
    await count(chicken,2);
    await block();
    const text="Cơm gà còn bao nhiêu?";
    await say(text);
    const current=await sync();
    await test.command("inventory",{operation:"disable",authority:current.authority,consent:true,name:chicken},current);
    await test.command("importCatalog",{products:test.shop.products.slice(1),consent:true},await sync());
    const row=await release();
    expect(messages()).toHaveLength(0);
    expect(row.tickets[0].state).toBe("open");
    expect(row.tickets[0].messages.some(m=>m.text===text)).toBe(true);
  });
  it.each([true,false])("keeps a new enquiry when cancelling a lost receipt · new consent %s",async renew=>{
    await count(chicken,2);
    test.bot.lose=true;
    const text="Cơm gà còn bao nhiêu?";
    await say(text);
    test.bot.lose=false;
    await vi.waitFor(async()=>expect((await sync()).held).toBeTruthy());
    if(renew){
      await test.hook(test.rawEvent("first","Dừng bot",{date:++now}));
      now+=1500;
    }
    await count(chicken,1);
    const row=await say(text);
    await test.command("resolve",{id:row.held.id,verdict:"cancel",consent:true},row);
    await vi.waitFor(()=>expect(messages().at(-1)).toContain("hiện còn 1"));
    expect(messages()).toHaveLength(2);
  });
  it("checks the latest requested threshold even if both original answers were identical",async()=>{
    await count(chicken,2);
    await block();
    await say("Có đủ 3 suất cơm gà không?");
    await say("Có đủ 4 suất cơm gà không?");
    await count(chicken,3);
    await release();
    expect(messages()).toEqual([expect.stringContaining("Chưa đủ số lượng bạn hỏi. Cơm gà hiện còn 3")]);
  });
  it("does not treat an answer about parking as a stock confirmation",async()=>{
    await say(q);
    await say("Có chỗ đậu xe không?");
    await count(chicken,2);
    await block();
    await reply("Có rồi.");
    await say(q);
    await release();
    expect(messages()).toContain("Có rồi.");
    expect(messages().filter(t=>t.includes("Hiện có đủ 2"))).toHaveLength(1);
  });
  it("retires the original one-item request after a sale even if the owner reported two available",async()=>{
    await say("Khi nào có cơm gà báo em nhé");
    await count(chicken,2);
    await block();
    await reply("Cơm gà còn 2 suất.");
    await say("1 cơm gà tự lấy");
    await say("Chốt DH001-1");
    const row=await release();
    expect(messages()).not.toContain("Cơm gà còn 2 suất.");
    expect(row.orders).toHaveLength(1);
    expect(row.ticketOpen).toBe(0);
  });
  it("does not repeat the stock part of an owner's mixed reply",async()=>{
    await say(q);
    await say("Đơn hôm qua giao thiếu");
    await count(chicken,2);
    await block();
    const text="Để tôi kiểm tra. Cơm gà có rồi.";
    await reply(text);
    await say(q);
    await release();
    expect(messages().filter(t=>t.includes("Hiện có đủ") || t===text)).toEqual([text]);
  });
  it.each(["Cơm gà có sẵn 1 suất thôi.","Cơm gà có rồi nhưng chỉ đủ 1 suất.","Cơm gà có rồi, chỉ còn một suất.",
      "Cơm gà có rồi nhưng còn một suất thôi.","Cơm gà có rồi, có người đặt hết rồi.","Cơm gà còn 2 suất, một suất đã bán."])
    ("keeps a larger request pending after the shop says %s",async text=>{
      await say(q);
      await count(chicken,2);
      await reply("Cơm gà hết rồi.");
      await say(q);
      await reply(text);
      await vi.waitFor(()=>expect(messages()).toContain(text));
      expect((await say(q)).tickets[0].state).toBe("open");
      expect(messages().some(t=>t.includes("Hiện có đủ 2"))).toBe(false);
    });
  it("links an immediate unnamed correction to the same stock-only question",async()=>{
    await say(q);
    await count(chicken,2);
    await reply("Cơm gà hết rồi.");
    await vi.waitFor(()=>expect(messages()).toContain("Cơm gà hết rồi."));
    await reply("Dạ, có đủ 2 suất rồi.");
    await vi.waitFor(()=>expect(messages()).toContain("Dạ, có đủ 2 suất rồi."));
    await say(q);
    await vi.waitFor(()=>expect(messages().at(-1)).toContain("Hiện có đủ 2"));
  });
  it.each([[true,""],[false,""],[true," Có rồi nhé."]])("uses the count in a correction after a smaller enquiry · sold %s · %s",async(sold,extra)=>{
    await say(q);
    await count(chicken,2);
    await reply("Cơm gà hết rồi.");
    await say("Còn cơm gà không?");
    await block();
    const correction="Cơm gà có đủ 2 suất rồi."+extra;
    await reply(correction);
    if(sold)await count(chicken,1);
    const row=await release();
    if(sold){
      expect(messages()).not.toContain(correction);
      expect(row.tickets[0].state).toBe("open");
    }else{
      expect(messages()).toContain(correction);
      await say(q);
      await vi.waitFor(()=>expect(messages().at(-1)).toContain("Hiện có đủ 2"));
    }
  });
  it("keeps explicit consent across a direct question and delayed earlier stop",async()=>{
    await say("Menu");
    const stop=test.event("first","Hủy nhắc hàng",{date:++now});
    now+=2000;
    await say(q);
    await count(chicken,2);
    await reply("Cơm gà hết rồi.");
    await say(q);
    await say("Cơm gà còn bao nhiêu?");
    await test.hook(stop);
    const ticket=(await sync()).tickets[0];
    expect(ticket.state).toBe("open");
    expect(ticket.check.vi).toContain("Khách cần 2");
    expect((await say("Hủy nhắc hàng")).tickets[0].state).toBe("closed");
  });
  it("holds a direct inventory enquiry after a delivered stock denial",async()=>{
    await say(q);
    await count(chicken,2);
    await reply("Cơm gà không đủ 2 suất.");
    await vi.waitFor(()=>expect(messages().at(-1)).toContain("không đủ"));
    const row=await say("Có đủ 2 suất cơm gà không?");
    expect(row.tickets[0].state).toBe("open");
    expect(messages().at(-1)).toContain("không đủ");
    expect(row.tickets[0].check.vi).toContain("Khách cần 2");
    expect(row.tickets[0].check.vi).not.toContain("báo hết");
    expect(row.tickets[0].check.en).toContain("shortage");
    expect(row.tickets[0].check.en).not.toContain("sold out");
  });
});

it.each([
  ["Cơm gà","Dạ bên chị hết cơm gà rồi em nhé.","review"],
  ["Cơm gà","Cơm gà, cơm chay đều hết rồi.","review"],
  ["Cơm gà","Cơm gà, cơm chay đều có rồi.","confirmed"],
  ["Cơm gà","Cơm chay, có rồi.",undefined],
  ["Cơm gà","Hết cơm chay rồi, cơm gà có rồi.","confirmed"],
  ["Cơm gà","Cơm gà có rồi. Không có chỗ đậu xe.","confirmed"],
  ["Cơm gà","Cơm gà hết 45.000 đồng.",undefined],
  ["Bia","Bia không cồn có rồi.",undefined],
  ["Bia không cồn","Bia không cồn có rồi.","confirmed"],
  ["Cà phê","Dạ cà phê đã hết rồi ạ.","review"],
  ["Trà không đường","Dạ trà không đường có hàng rồi ạ.","confirmed"],
  ["Cơm gà","Cơm gà đã hết nên không nhận thêm đơn.","review"],
  ["Cơm gà","Cơm gà có rồi, đúng không?",undefined],
  ["Cơm chay","Nếu cơm gà và cơm chay có rồi, mình sẽ báo.",undefined],
  ["Coffee","Coffee is sold out and not available until Friday.","review"],
  ["Tea","If coffee and tea are in stock, I will let you know.",undefined],
])("identifies the stock clause for %s in %s",(name,text,expected)=>{
  const item={name,explicit:true,count:1};
  const products=[...new Set([name,"Cơm gà","Cơm chay","Bia không cồn","Bia","Tea","Coffee"])].map(name=>({name}));
  expect(stockReplyStatus(text,"",item,products)).toBe(expected);
});

it.each([
  ...["có rồi","về rồi","có hàng rồi","có lại rồi","có đủ rồi","sẵn hàng","còn hàng","có sẵn"]
    .map(phrase=>["Cơm gà",phrase,"nhưng chỉ còn một suất."]),
  ...["is in stock","is available","is back in stock"].map(phrase=>["Coffee",phrase,"but only 1 left."]),
])("keeps the shortage after %s %s %s",(name,phrase,limit)=>{
  const item={name,count:2,explicit:true};
  expect(stockReplyStatus([name,phrase,limit].join(" "),"",item,[item])).toBe("review");
  expect(stockReplyStatus([name,phrase].join(" "),"",item,[item])).toBe("confirmed");
});

it.each([
  ["Coffee","Coffee and tea are available."],
  ["Cơm gà","Cả cơm gà và cơm chay đều có rồi nhé."],
])("recognizes a shared predicate with a single tracked item · %s",(name,text)=>{
  const item={name,count:1,explicit:true};
  expect(stockReplyStatus(text,"",item,[item])).toBe("confirmed");
});

it.each([
  ["Cơm chay","Cả cơm gà và cơm chay đều hết rồi nhé.","review"],
  ["Tea","Coffee and tea are sold out.","review"],
  ["Cơm gà","Nếu khách hủy, cơm gà có đủ 2 suất.",undefined],
  ["Cơm gà","Cơm gà có rồi, còn đúng một suất thôi.","review"],
  ["Cơm gà","Cơm gà có rồi, còn 1 suất thôi.","review"],
  ["Cơm gà","Cơm gà có rồi, nhưng khách đặt hết rồi.","review"],
  ["Cơm gà","Cơm gà còn 2 suất, nhưng một suất đã có khách đặt.","review"],
  ["Cơm gà","Cơm gà còn 2 suất rồi, không bán nữa.","review"],
  ["Cơm gà","Cơm chay chỉ còn 2 suất.",undefined],
  ["Cơm gà","Cơm gà không chỉ có 2 suất.",undefined],
  ["Coffee","Coffee is available, but just 1 left.","review"],
  ["Cơm gà","Cơm gà có rồi, nhưng cơm chay đã đặt hết.","confirmed"],
  ["Coffee","Coffee is available, but tea is sold out.","confirmed"],
  ["Cơm gà","Cơm gà có 1 suất thôi.","review"],
  ["Cơm gà","Cơm gà ngày mai chỉ còn 2 suất.",undefined],
  ["Cơm gà","Cơm gà chỉ có 2 suất, nhưng một suất khách đã đặt.","review"],
  ["Cơm gà","Cơm gà còn 2 suất rồi.","confirmed"],
  ["Cơm gà","Cơm gà còn đủ 2 suất.","confirmed"],
  ["Cơm gà","Dạ bạn, cơm gà có đủ 2 suất rồi.","confirmed"],
  ["Cơm gà","Dạ bạn cơm gà có đủ 2 suất rồi.".normalize("NFD"),"confirmed"],
  ["Cơm gà","Đã bán hết rồi.","review"],
  ["Cơm gà","Cơm gà có rồi, còn cơm chay hết rồi.","confirmed"],
  ["Cơm gà","Cơm gà còn 2 suất, nhưng đã bán một suất.","review"],
  ["Coffee","Coffee is in stock, sold by the cup.","confirmed"],
  ["Coffee","Coffee is in stock, sold by weight.","confirmed"],
  ["Coffee","Coffee is in stock, but sold by mistake.","review"],
  ["Coffee","Coffee is in stock, but one already sold by the cup.","review"],
  ["Coffee","Coffee is in stock, but one already sold by phone.","review"],
  ["Coffee","Coffee is in stock, but one already sold separately.","review"],
  ["Coffee","Coffee is available and sold individually.","confirmed"],
  ["Coffee","Coffee is in stock, but all are reserved.","review"],
  ["Coffee","Coffee is in stock, but one is already reserved.","review"],
  ["Coffee","Coffee is in stock, but not enough for two.","review"],
  ["Cơm gà","Cơm gà có rồi nhưng còn một suất thôi.","review"],
  ["Cơm gà","Cơm gà có rồi, có người đặt hết rồi.","review"],
  ["Cơm gà","Cơm gà còn 2 suất, một suất đã bán.","review"],
  ["Cơm gà","Cơm gà còn hàng, mà chỉ còn một suất.","review"],
  ["Cơm gà","Món cơm gà có rồi bạn nhé.","confirmed"],
  ["Cơm gà","Cơm gà có rồi nhưng đang chờ kiểm tra.",undefined],
  ["Tea","Tea is in stock, but only 1 left.","review"],
  ["Tea","If the other customer cancels, Tea is available.",undefined],
  ["Tea","Coffee and tea are available.","confirmed"],
  ["Cơm chay","Cơm chay về ngày mai.",undefined],
  ["Cơm chay","Cơm chay có rồi, chưa đủ.","review"],
  ["Cơm chay","Dạ, hết rồi.","review"],
  ["Cơm chay","Dạ, có rồi, nhưng chưa đủ 2 suất.","review"],
  ["Cơm chay","Cơm chay hết rồi, khi nào có lại chị báo.","review"],
  ["Cơm chay","Cơm chay không đủ 2 suất.","review"],
  ["Cơm chay","Cơm gà, có rồi.",undefined],
])("preserves context when only one product is tracked · %s · %s",(name,text,expected)=>{
  const item={name,count:2,explicit:true};
  expect(stockReplyStatus(text,"",item,[item])).toBe(expected);
});
