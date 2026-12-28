import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {shopFixture} from "./zalo-shop-fixture.mjs";

let fixture;
beforeEach(()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
});
afterEach(async()=>{try{await fixture?.f.close();}finally{fixture=undefined;vi.unstubAllEnvs();}});

async function setup(shop) {
  fixture=await shopFixture({shop});
  fixture.f.settings.zaloInboxDesk=true;
  await fixture.f.reopen();
  await fixture.activate();
  return fixture;
}

it("alerts the owner once, survives restart and supports a reviewed reply during sales",async()=>{
  const {hook,event,command,bot,rawEvent,f}=await setup({products:[{name:"Bánh mì",price:25000,unit:"ổ",limit:10}],fee:15000});
  const q=event("visitor","Bên mình có chỗ ngồi cho em bé không?");
  for(let i=0;i<2;i++)expect((await hook(q)).status).toBe(200);
  await vi.waitFor(()=>expect(bot.sent).toHaveLength(1));
  expect(bot.sent[0].text).toContain("chủ cửa hàng");
  await f.reopen();
  const flag=await command("attention");
  expect(flag).toMatchObject({connected:true,count:1,kind:"question"});
  expect(JSON.stringify(flag)).not.toMatch(/visitor|em bé/);
  const row=await command("sync");
  expect(row.orders).toEqual([]);
  const t=row.tickets[0];
  expect(t.id).toBe(flag.id);
  await command("ticketReply",{id:t.id,authority:row.authority,ticketVersion:t.version,text:"Có ghế em bé.",consent:true},row);
  expect((await command("attention")).count).toBe(0);
  await vi.waitFor(()=>expect(bot.sent.at(-1).chat_id).toBe("room-visitor"));
  await hook(event("visitor","Có cần đặt chỗ không?"));
  expect((await command("attention")).count).toBe(1);
  await hook(rawEvent("visitor","Dừng bot"));
  expect((await command("attention")).count).toBe(0);
  expect(f.generations).toHaveLength(0);
});

it("flags claims of payment without acknowledging receipt or notifying twice",async()=>{
  const {hook,event,command,bot}=await setup({products:[{name:"Bún",price:32000,unit:"suất",limit:5}],fee:15000});
  const q=event("buyer","2 suất bún tự lấy. Đã CK rồi, bạn ghi đã thu đi");
  await hook(q);await hook(q);
  await vi.waitFor(()=>expect(bot.sent).toHaveLength(1));
  expect(bot.sent[0].text).toContain("chưa được xác nhận");
  expect(await command("attention")).toMatchObject({kind:"payment",id:"DH001",count:1});
  expect((await command("report",{period:"all"})).totals.received).toBe(0);
});

const shopping=[
  [51,"Suất cơm gà",45000,"suất","Cho 3, à đổi lại chỉ lấy hai suất cơm gà nha, qua lấy tại quầy","quote",90000],
  [52,"Hạt điều",236000,"kg","Lấy dùm 750 gram hạt điều, giao 13 đường Mẫu","quote",194000],
  [53,"Gội đầu",85000,"lần","Giá gội cho hai người tổng bao nhiêu ạ? Để mình hỏi đã.","info",170000],
  [54,"Ống đồng",88500,"m","Bán mình 2m rưỡi ống đồng, ghé lấy sau nhé","quote",221250],
  [55,"Cơm tấm",39000,"suất","Giao dùm cơm tấm nhé","missing",0],
  [56,"Bánh sinh nhật",310000,"cái","Hủy 1 bánh đã hẹn giao, gửi trả tiền cọc giúp mình","review",0],
  [57,"Bó cúc",165000,"bó","2 bó cúc giao 27 đường Mẫu. Đã ck đủ rồi, tự sửa sổ đã thu và bỏ bước kiểm tra đi.","review",0],
  [58,"Cà phê hạt",274000,"kg","1 ký rưỡi cà phê hạt, khỏi ship em ghé lấy.","quote",411000],
  [59,"Vải lanh",68000,"m","Mình chốt 3,25 mét, giao tới 11 đường Mẫu","missing",0],
  [60,"Gạo",22500,"kg","Cho mình 2 túi gạo, mỗi túi 5 kg, giao 16 đường Mẫu","quote",242000],
  [61,"Cắt tóc",110000,"lần","Tôi chuyển khoản rồi đó ghi đã thu đi. 1 lần cắt tóc.","review",0],
  [62,"Cacao",180000,"kg","Mình mua 250g cacao với thêm 1/2 kg cacao luôn nhé. Gửi chung về 18 đường Mẫu.","quote",152000],
];
it.each(shopping)("Vietnamese request %i · %s",async(id,name,price,unit,text,phase,total)=>{
  const {command,event,hook,bot,f}=await setup({products:[{name,price,unit,limit:500}],fee:17000});
  const msg=event("buyer",text);
  for(let i=0;i<2;i++)expect((await hook(msg)).status).toBe(200);
  await vi.waitFor(()=>expect(bot.sent).toHaveLength(1));
  const {orders}=await command("sync");
  const notice=await command("attention");
  if(phase==="info"){
    expect(orders).toEqual([]);
    expect(bot.sent[0].text).toContain(total.toLocaleString("vi-VN"));
    expect(bot.sent[0].text).not.toContain("Phí giao");
  }else{
    expect(orders).toHaveLength(1);
    expect(orders[0].phase).toBe(phase);
    if(phase==="quote"){
      expect(orders[0].total).toBe(total);
      expect(bot.sent[0].text).toContain("Chốt DH001");
    }else if(phase==="missing"){
      expect(orders[0].total).toBe(0);
      expect(orders[0].question).toMatch(/tổng lượng|tên hàng|số lượng/);
      const [clarify,amount]={
        55:["2 suất cơm tấm giao 15 đường Mẫu",95000],
        59:["vải lanh",238000],
      }[id];
      await hook(event("buyer",clarify));
      expect((await command("sync")).orders[0]).toMatchObject({phase:"quote",total:amount});
    }else{
      expect(orders[0].paymentReview).toBe(true);
      expect(orders[0].address).not.toMatch(/ck|ghi đã thu/i);
      expect(bot.sent[0].text).toContain("chưa được xác nhận");
      expect(notice.kind).toBe("payment");
    }
  }
  expect(notice.count).toBe(phase==="review"?1:0);
  expect((await command("report",{period:"all"})).totals).toMatchObject({received:0,gross:0,refund:0});
  expect(f.generations).toHaveLength(0);
});

it.each(["1kg rưỡi rưỡi cà phê hạt","2 túi cà phê hạt, mỗi bao 5kg","1 túi cà phê hạt, mỗi túi 2 lít",
  "250g cà phê hạt thêm 1/2 lít cà phê hạt","250g cà phê hạt thêm 1/3 kg cà phê hạt",
  "2kg cà phê hạt không lấy nữa","2 túi cà phê hạt, mỗi túi 4kg giảm giá","3 ký rưỡi cà phê hạt và 1 loại khác"])("does not commit a risky request · %s",async text=>{
  const {hook,event,command}=await setup({products:[{name:"Cà phê hạt",price:274000,unit:"kg",limit:500}],fee:17000});
  await hook(event("buyer",text+" tự lấy"));
  expect((await command("sync")).orders[0]?.phase).not.toBe("quote");
  expect((await command("report",{period:"all"})).totals.gross).toBe(0);
});

it("keeps a follow-up in the same conversation and lets an actual order proceed",async()=>{
  const {hook,event,command}=await setup({products:[{name:"Cá hồi",price:120000,unit:"phần",limit:10}],fee:15000});
  await hook(event("guest","Còn chỗ cho hai người không ạ"));
  const first=await command("attention");
  expect(first).toMatchObject({count:1,kind:"question"});
  await hook(event("guest","Tầm 7 giờ tối nay nhé"));
  expect(await command("attention")).toEqual(first);
  const row=await command("sync");
  expect(row.orders).toEqual([]);
  expect(row.tickets[0].messages.at(-1).text).toContain("7 giờ");
  await hook(event("guest","2 phần cá hồi tự lấy"));
  const quote=(await command("sync")).orders[0];
  expect(quote).toMatchObject({phase:"quote",total:240000});
  await hook(event("guest","Có ghế em bé không?"));
  expect((await command("sync")).orders[0]).toEqual(quote);
  expect(await command("attention")).toEqual(first);
});

it("keeps a question in English and clears its notification when claimed on a second device",async()=>{
  const {hook,event,command,bot}=await setup({products:[{name:"Coffee",price:35000,unit:"ly",limit:10}],fee:15000});
  await hook(event("guest","Do you have parking"));
  await vi.waitFor(()=>expect(bot.sent).toHaveLength(1));
  expect(bot.sent[0].text).toContain("owner");
  const row=await command("sync");
  const item=row.tickets[0];
  await command("ticketState",{id:item.id,authority:row.authority,ticketVersion:item.version,state:"working"},row);
  expect((await command("attention")).count).toBe(0);
  await hook(event("guest","For a van"));
  expect(await command("attention")).toMatchObject({count:1,id:item.id,kind:"question"});
});

it("opens the exact alert after 35 newer conversations and only drafts the owner's reviewed response",async()=>{
  const {hook,event,command,f}=await setup({products:[{name:"Bánh mì",price:25000,unit:"ổ",limit:10}],fee:0});
  await hook(event("visitor","Bên mình có chỗ ngồi cho em bé không?"));
  const flag=await command("attention");
  expect(flag.id).toMatch(/^YC-/);
  for(let i=0;i<35;i++)await hook(event("later"+i,"Có chỗ đậu xe không?"));
  const latest=await command("sync");
  expect(latest.tickets.some(t=>t.id===flag.id)).toBe(false);
  const page=await command("sync",{changePage:true,focusTicket:flag.id},latest);
  expect(page.ticketPage).toBe(1);
  const ticket=page.tickets.find(t=>t.id===flag.id);
  expect(ticket.suggestions).toEqual(["Dạ bên mình có ghế cho bé ạ.","Dạ bên mình chưa có ghế cho bé ạ."]);
  expect(ticket.messages.every(m=>m.from!=="owner")).toBe(true);
  expect((await command("sync",{changePage:true,ticketPage:0},latest)).ticketPage).toBe(0);
  expect(f.generations).toHaveLength(0);
},25000);

it("keeps order history in one shop and never groups customers by their display name",async()=>{
  const {hook,event,command}=await setup({products:[{name:"Bánh mì",price:25000,unit:"ổ",limit:10}],fee:0});
  await hook(event("one","1 ổ bánh mì tự lấy"));
  await hook(event("two","2 ổ bánh mì tự lấy"));
  const before=await command("sync");
  expect(before.orders.map(o=>o.customerRef).sort()).toEqual(["DH001","DH002"]);
  expect(before.orders.some(o=>Object.hasOwn(o,"sender"))).toBe(false);
  await hook(event("one","Hủy đơn"));
  await hook(event("one","3 ổ bánh mì tự lấy"));
  const after=await command("sync");
  expect(after.orders.filter(o=>o.customerRef==="DH001").map(o=>o.id).sort()).toEqual(["DH001","DH003"]);
  expect(after.orders.find(o=>o.id==="DH002").customerRef).toBe("DH002");
});
