import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {shopFixture} from "./zalo-shop-fixture.mjs";

let test,now;
const day=86400000;
beforeEach(async()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  now=Date.now();
  test=await shopFixture();
  test.f.settings.zaloShop.clock=()=>now;
  test.f.settings.zaloInboxDesk=true;
  await test.f.reopen();
  await test.activate();
});
afterEach(async()=>{try{await test?.f.close();}finally{test=undefined;vi.unstubAllEnvs();}});

async function say(text,buyer="buyer"){
  const {event,hook,command}=test;
  expect((await hook(event(buyer,text,{date:++now}))).status).toBe(200);
  return command("sync");
}
async function complete(text="2 cơm gà tự lấy"){
  const draft=await say(text);
  const {id,revision}=draft.orders[0];
  let row=await say("Chốt "+id+"-"+revision);
  for(const step of ["ready","delivered"]){
    const o=row.orders[0];
    row=await test.command("step",{id,authority:row.authority,orderAt:o.at,orderRevision:o.revision,step},row);
  }
  expect(row.orders[0].phase).toBe("done");
}
const latest=(buyer="buyer")=>test.bot.sent.filter(t=>t.chat_id==="room-"+buyer).at(-1)?.text;
it("coalesces repeated greetings to the same regular without consuming extra replies",async()=>{
  await complete("1 cơm gà tự lấy");
  await complete("1 cơm gà tự lấy");
  const before=test.bot.sent.length;
  for(const text of ["hello","hello","hello"])await say(text);
  expect(test.bot.sent.length-before).toBe(1);
  expect(test.f.generations).toHaveLength(0);
  now+=11000;
  await say("hello");
  expect(test.bot.sent.length-before).toBe(2);
});
async function shift(patch={}){
  let row;
  await vi.waitFor(async()=>{
    row=await test.command("sync");
    expect((row.queue.pending??0)+(row.queue.sending??0)).toBe(0);
  });
  const products=test.shop.products.map((p,i)=>i?p:{...p,...patch});
  return test.command("newShift",{shop:{...test.shop,products},carryDebt:true,consent:true},row);
}

it("uses the customer's language for consent before accepting an English repeat request",async()=>{
  for(const text of ["The usual","Same as last time","Remember my orders for 90 days","Repeat my last order","Suggest my usual","Order 1 kg of rice"]){
    const id="user"+text.length+test.bot.sent.length;
    await test.hook(test.rawEvent(id,text,{date:++now}));
    await vi.waitFor(()=>expect(latest(id)).toContain("Reply “I agree"));
  }
});
it("includes the current product unit and fractional quantity in both languages",async()=>{
  await shift({name:"Gạo",price:19000,unit:"kg"});
  await complete("1,5 kg gạo tự lấy");
  await shift({name:"Gạo",price:20000,unit:"kg"});
  await say("Gợi ý");
  await vi.waitFor(()=>expect(latest()).toContain("1,5 kg × Gạo"));
  const row=await say("The usual pickup");
  await vi.waitFor(()=>expect(latest()).toContain("1.5 kg × Gạo"));
  expect(row.orders[0].total).toBe(30000);
});
it("suggests frequent completed baskets across shifts without committing or copying the previous address or funds",async()=>{
  await complete("2 cơm gà giao 12 Lê Lợi, Quận 1");
  await complete();
  await complete("1 cơm chay tự lấy");
  await shift({price:50000});
  await test.f.reopen();
  const row=await say("Chào shop");
  expect(row.orders).toHaveLength(0);
  await vi.waitFor(()=>expect(latest()).toContain("100.000 ₫"));
  expect(latest()).toContain("Bạn hay mua 2 × Cơm gà");
  expect(latest()).not.toMatch(/Lê Lợi|Quận 1/);
  await say("What did I order last time?");
  await vi.waitFor(()=>expect(latest()).toContain("1 × Cơm chay"));
  expect(latest()).toContain("35,000 VND");
  const other=await say("Như cũ","different");
  expect(other.orders).toHaveLength(0);
  await vi.waitFor(()=>expect(latest("different")).toContain("chưa có đơn"));
  const next=await say("Cho mình như cũ tự lấy");
  expect(next.orders).toMatchObject([{id:"DH004",phase:"quote",total:100000,paid:0,address:"",pickup:true}]);
  expect((await say("Như cũ")).orders).toHaveLength(1);
  const totals=(await test.command("report",{period:"all"})).totals;
  expect(totals.received).toBe(0);
  expect(test.f.generations).toHaveLength(0);
},30000);

it.each([{limit:1},{name:"Cơm sườn"},{unit:"kg"}])("does not recreate an unavailable or changed product %o",async patch=>{
  await complete();
  await shift(patch);
  const r=await say("Như cũ");
  expect(r.orders).toEqual([]);
  await vi.waitFor(()=>expect(latest()).toContain("không còn bán đủ"));
});

it("forgets default preferences on expiry and never learns from a cancelled quote",async()=>{
  await say("1 cơm gà tự lấy");
  await say("Hủy đơn");
  expect((await say("Như cũ")).orders).toHaveLength(1);
  await complete();
  await shift();
  now+=8*day;
  expect((await say("Như cũ")).orders).toHaveLength(0);
  await vi.waitFor(()=>expect(latest()).toContain("chưa có đơn"));
});

it.each(["Quên món","Dừng bot"])("supports an explicit 90 day preference and clears it with %s",async stop=>{
  await complete();
  await say("Nhớ món 90 ngày");
  await shift();
  now+=14*day;
  await say("Gợi ý");
  await vi.waitFor(()=>expect(latest()).toContain("90.000 ₫"));
  await say(stop);
  await test.f.reopen();
  const row=await say("Như cũ");
  expect(row.orders).toHaveLength(0);
  await vi.waitFor(()=>expect(latest()).toContain("chưa có đơn"));
  expect(test.f.generations).toHaveLength(0);
});

it("does not extend opt-in on each visit or reuse a previous address for delivery",async()=>{
  await complete("2 cơm gà giao 12 Lê Lợi, Quận 1");
  await say("Remember my orders for 90 days");
  await shift();
  now+=80*day;
  const repeat=await say("Như lần trước");
  expect(repeat.orders[0]).toMatchObject({phase:"missing",address:"",fee:15000,paid:0});
  expect(repeat.orders[0].question).not.toContain("Lê Lợi");
  await say("Hủy đơn");
  now+=11*day;
  await say("The usual");
  await vi.waitFor(()=>expect(latest()).toContain("don’t have a completed order"));
});

it("rejects an invalid replacement catalog and does not treat a question or negation as a reorder",async()=>{
  await complete();
  await expect(shift({price:0})).rejects.toThrow("invalid_shop");
  await shift();
  const row=await say("Không lấy như cũ, đã chuyển khoản rồi?");
  expect(row.orders).toHaveLength(0);
  expect(row.tickets[0].topic).toBe("payment");
  expect(test.f.generations).toHaveLength(0);
});

it("does not mistake an opt-out for an instruction or rebuild deleted suggestions in the same shift",async()=>{
  await complete();
  await say("Nhớ món 90 ngày");
  await say("Quên món");
  const row=await say("Như cũ");
  expect(row.orders).toHaveLength(1);
  expect(row.orders[0].phase).toBe("done");
  await vi.waitFor(()=>expect(latest()).toContain("chưa có đơn"));
});

it("reuses quantities but still needs a fresh confirmation before preparing a repeat order",async()=>{
  await complete();
  await shift();
  const r=await say("Cho mình đặt như cũ nhé");
  expect(r.orders[0]).toMatchObject({phase:"missing",address:"",items:[{count:2,price:45000}]});
  const p=await say("Tự lấy");
  expect(p.orders[0]).toMatchObject({phase:"quote",pickup:true,total:90000});
  const o=p.orders[0];
  const next=await say("Chốt "+o.id+"-"+o.revision);
  expect(next.orders[0].phase).toBe("kitchen");
  expect(next.orders).toHaveLength(1);
  expect(test.f.generations).toHaveLength(0);
});

it.each(["Pickup","Pick up","PICK-UP, please!"])("quotes an English repeat on %s and requires a new confirmation",async reply=>{
  await complete("2 cơm gà giao 12 Lê Lợi, Quận 1");
  await shift({price:50000});
  const [draft]=(await say("The usual")).orders;
  expect(draft).toMatchObject({phase:"missing",address:"",pickup:false});
  expect(draft.question).toMatch(/pickup/i);
  await test.f.reopen();
  const row=await say(reply);
  expect(row.orders).toHaveLength(1);
  const [quote]=row.orders;
  expect(quote).toMatchObject({id:draft.id,phase:"quote",pickup:true,address:"",fee:0,total:100000,paid:0,hold:""});
  expect(quote.revision).toBeGreaterThan(draft.revision);
  const code="Confirm "+quote.id+"-"+quote.revision;
  expect(quote.question).toContain(code);
  expect(quote.question).toContain("100,000 VND");
  expect(quote.question).not.toMatch(/Lê Lợi|Chốt|Tự lấy|Phí giao/);
  await vi.waitFor(()=>expect(latest()).toContain(code));
  expect((await say("Confirm "+draft.id+"-"+draft.revision)).orders[0].phase).toBe("quote");
  let current=await say(code);
  expect(current.orders[0].phase).toBe("kitchen");
  await vi.waitFor(()=>expect(latest()).toContain("Order "+quote.id+" confirmed · 100,000 VND"));
  for(const [step,message] of [["ready","is ready for pickup"],["delivered","is complete"]]){
    const o=current.orders[0];
    current=await test.command("step",{id:o.id,authority:current.authority,orderAt:o.at,orderRevision:o.revision,step},current);
    await vi.waitFor(()=>expect(latest()).toContain(message));
  }
  expect(current.orders[0].phase).toBe("done");
  expect(test.f.generations).toHaveLength(0);
});

it.each(["No pickup","Pick up?","Pickup or delivery","Pickup, I already paid"])("never infers pickup from %s",async reply=>{
  await complete();
  await shift();
  await say("The usual");
  const [draft]=(await say(reply)).orders;
  expect(draft.pickup).toBe(false);
  expect(draft.phase).not.toBe("quote");
  expect(test.f.generations).toHaveLength(0);
});

it("keeps delivery on an English repeat and charges the fee only once",async()=>{
  await complete();
  await shift();
  await say("The usual");
  const [o]=(await say("12 Lê Lợi, Quận 1")).orders;
  expect(o).toMatchObject({phase:"quote",pickup:false,fee:15000,total:105000});
  expect(o.question).toContain("Delivery 15,000 VND · Total 105,000 VND");
  expect(o.question).toContain("Confirm "+o.id+"-"+o.revision);
  expect(test.f.generations).toHaveLength(0);
});

it("honors an authenticated deletion from before a shift boundary without replaying old sales",async()=>{
  await complete();
  await say("Nhớ món 90 ngày");
  const delayed=test.rawEvent("buyer","Quên món",{date:++now});
  const order=test.event("buyer","1 cơm gà tự lấy",{date:++now});
  now+=500;
  await shift();
  for(const message of [order,delayed])expect((await test.hook(message)).status).toBe(200);
  expect((await say("Như cũ")).orders).toHaveLength(0);
  await vi.waitFor(()=>expect(latest()).toContain("chưa có đơn"));
});

it("lets a returning buyer forget personal suggestions after pairing as a staff member",async()=>{
  await complete();
  await say("Nhớ món 90 ngày");
  await shift();
  const invite=await test.command("invite",{role:"kitchen"},await test.command("sync"));
  await say(invite.code);
  await test.command("approveRole",{role:"kitchen",consent:true},await test.command("sync"));
  await say("Quên món");
  await test.command("removeRole",{role:"kitchen",consent:true},await test.command("sync"));
  expect((await say("Như cũ")).orders).toHaveLength(0);
  await vi.waitFor(()=>expect(latest()).toContain("chưa có đơn"));
});
