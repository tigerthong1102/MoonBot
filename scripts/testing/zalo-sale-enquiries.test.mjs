import {afterEach,beforeEach,expect,it,onTestFinished,vi} from "vitest";
import {shopFixture} from "./zalo-shop-fixture.mjs";

beforeEach(()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
});
afterEach(()=>{vi.unstubAllEnvs();});
async function setup(desk=true,products=[{name:"Cơm gà",price:45000,limit:5}]){
  const pending=shopFixture({shop:{products,fee:15000},zaloInboxDesk:desk});
  onTestFinished(async()=>{
    const {f}=await pending;
    await f.close();
  });
  const fixture=await pending;
  await fixture.activate();
  return {...fixture,delivered:()=>deliverOrder(fixture)};
}
it.each(["2 cơm gà ship 23 Lê Lợi hết nhiêu?","2 com ga giao 23 le loi het bn"])(
  "quotes the delivery total without creating or reserving an order · %s",async query=>{
    const {hook,event,command,bot,f}=await setup();
    await hook(event("ask",query));
    await vi.waitFor(()=>expect(bot.sent.at(-1)?.text).toContain("Tổng 105.000 ₫"));
    expect(bot.sent.at(-1).text).toContain("chưa lên đơn");
    expect(bot.sent.at(-1).text).not.toContain("23 Lê Lợi");
    expect((await command("sync")).orders).toEqual([]);
    expect(f.generations).toHaveLength(0);
  });
it.each([[true,"Chốt DH001-1"],[false,"Confirm DH001-1"]])("flags a confirmation after a price-only reply without selling · desk %s",async(desk,confirmation)=>{
  const {hook,event,command,f}=await setup(desk);
  const customer="buyer";
  await hook(event(customer,"2 cơm gà giao 12 Lê Lợi hết nhiêu"));
  expect((await command("sync")).orders).toEqual([]);
  expect((await command("attention")).count).toBe(0);
  const message=event(customer,confirmation);
  await hook(message);
  await hook(message);
  const {orders,tickets}=await command("sync");
  expect(orders).toEqual([]);
  expect(tickets).toHaveLength(1);
  expect(tickets[0].messages.filter(m=>m.from==="customer").map(m=>m.text)).toEqual([confirmation]);
  expect((await command("attention")).count).toBe(1);
  expect(f.generations).toHaveLength(0);
});
it.each(["Bí đỏ","Súp bí đỏ"])("distinguishes %s from spilled food in quotes, purchases and availability requests",async name=>{
  const {hook,event,command,bot}=await setup(true,[{name,price:27000,limit:5}]);
  for(const [i,item] of [name,name==="Bí đỏ"?"bi do":"sup bi do"].entries()){
    for(const q of ["Giá "+item,item+" còn không?"]){
      await hook(event("ask"+i+q.length,q));
      expect(bot.sent.at(-1).text,q).not.toMatch(/phản ánh|kiểm tra|Chốt DH/);
    }
    await hook(event("get"+i,"1 "+item+" tự lấy"));
    expect(bot.sent.at(-1).text,item).toContain("Chốt DH");
  }
  const state=await command("sync");
  expect(state.orders).toHaveLength(2);
  expect(state.tickets).toHaveLength(0);
  await hook(event("spill","Hộp "+name+" bị đổ"));
  expect(bot.sent.at(-1).text).toContain("phản ánh");
});
it("serves unaccented weighed products without overlooking a real spill",async()=>{
  const {hook,event,command,bot}=await setup(true,[{name:"Bí đỏ",unit:"kg",price:45000,limit:6}]);
  for(const [i,q] of ["1kg bi do tu lay","minh dat 1 kg bi do tu lay","hoi gia bi do"].entries()){
    await hook(event("buy"+i,q));
    expect(bot.sent.at(-1).text,q).toContain("45.000");
  }
  const row=await command("sync");
  expect(row.orders).toHaveLength(2);
  expect(row.tickets).toHaveLength(0);
});
it("uses the same live catalog for English price enquiries, without reserving anything",async()=>{
  const {hook,event,command,bot,f}=await setup();
  for(const [q,answer] of [["Price for 3 cơm gà","135,000 VND"],["How much is cơm gà?","45,000 VND"],
    ["What is the price of 6 cơm gà?","Not enough in stock"]]){
    await hook(event("shopper",q));
    expect(bot.sent.at(-1).text,q).toContain(answer);
    expect(bot.sent.at(-1).text).not.toMatch(/Chốt|Tiền hàng|Phí giao| ₫/);
  }
  expect(await command("sync")).toMatchObject({orders:[],tickets:[]});
  expect(f.generations).toHaveLength(0);
});
it.each([true,false])("prices each alternative for the requested quantity without opening an order (desk=%s)",async desk=>{
  const {hook,event,command,bot,f}=await setup(desk,[
    {name:"Cơm gà",price:45000,limit:5},{name:"Cơm chay",price:35000,limit:2},{name:"Cơm sườn",price:50000,limit:1},
  ]);
  for(const [question,amounts] of [
    ["Price for 2 cơm",["90,000 VND","70,000 VND","Not enough in stock"]],
    ["Giá 2 phần cơm?",["90.000 ₫","70.000 ₫","không đủ số lượng"]],
  ]){
    await hook(event("buyer",question));
    const text=bot.sent.at(-1).text;
    for(const [i,name] of ["Cơm gà","Cơm chay","Cơm sườn"].entries())
      expect(text.split("\n").find(line=>line.includes(name))).toContain(amounts[i]);
    expect(text).not.toMatch(/Which item|Bạn muốn hỏi|Chốt DH|160[.,]000/);
  }
  expect(await command("sync")).toMatchObject({orders:[],tickets:[]});
  expect(f.generations).toHaveLength(0);
  await hook(event("buyer","2 cơm gà tự lấy"));
  expect((await command("sync")).orders).toMatchObject([{id:"DH001",phase:"quote",total:90000}]);
});

async function deliverOrder({hook,event,command}){
  for(const text of ["1 cơm gà tự lấy","Chốt DH001-1"])
    expect((await hook(event("buyer",text))).status).toBe(200);
  for(const [phase,step] of [["kitchen","ready"],["shipping","delivered"]]){
    const row=await command("sync"),o=row.orders[0];
    expect(o).toMatchObject({id:"DH001",phase,hold:""});
    await command("step",{step,id:o.id,authority:row.authority,orderAt:o.at,orderRevision:o.revision},row);
  }
  const s=await command("sync");
  expect(s.orders).toMatchObject([{id:"DH001",phase:"done",total:45000}]);
  return s;
}

it.each(["Xin báo giá 6 cuốn Sổ tay, chưa đặt hàng","xin bao gia 6 cuon so tay chua dat hang",
  "Mình chỉ hỏi giá 6 cuốn Sổ tay, chưa mua","Khách chỉ hỏi giá 6 cuốn Sổ tay, chưa mua","cho em hoi gia 6 cuon so tay khong dat dau"])(
  "answers a price-only request without reserving items or creating work: %s",async text=>{
    const {bot,f,hook,event,command}=await setup(true,[{name:"Sổ tay",unit:"cuốn",price:28000,limit:6}]);
    const e=event("buyer",text);
    for(const message of [e,e])expect((await hook(message)).status).toBe(200);
    expect(bot.sent).toHaveLength(1);
    expect(bot.sent[0].text).toContain("168.000 ₫");
    expect(bot.sent[0].text).not.toMatch(/Chốt DH/);
    expect(await command("sync")).toMatchObject({orders:[],tickets:[]});
    expect(f.generations).toHaveLength(0);
  },
);

it.each([
  ["Áo thun","Vàng nhé"],
  ["Trà tắc","Đá nhé!"],
  ["Trà tắc","Đá nhé!".normalize("NFD")],
  ["Áo thun","vang nhe"],
  ["Trà tắc","da nhe"],
  ["Áo thun","vang shop nhe"],
  ["Trà tắc","da shop nhe"],
  ["Trà tắc","da chị nha 👍"],
])("holds a possible change after confirmation · %s · %s",async(name,note)=>{
  const {hook,event,command,f}=await setup(true,[{name,price:20000,limit:3}]);
  for(const text of ["1 "+name+" tự lấy","Chốt DH001-1","Dạ nhé!","Vâng ạ."])
    expect((await hook(event("buyer",text))).status).toBe(200);
  expect((await command("sync")).orders).toMatchObject([{phase:"kitchen",hold:""}]);
  expect((await hook(event("buyer",note))).status).toBe(200);
  const row=await command("sync"),order=row.orders[0];
  expect(order.hold).toBeTruthy();
  await expect(command("step",{step:"ready",id:order.id,authority:row.authority,orderAt:order.at,orderRevision:order.revision},row)).rejects.toThrow();
  expect(f.generations).toHaveLength(0);
});

it("accepts stems on a florist price list, separately from bunches",async()=>{
  const {bot,hook,event,command}=await setup(true,[{name:"Hoa hồng",unit:"cành",price:12000,limit:10}]);
  await hook(event("buyer","3 canh hoa hong tu lay"));
  expect(bot.sent.at(-1).text).toContain("36.000 ₫");
  expect((await command("sync")).orders).toMatchObject([{phase:"quote",total:36000}]);
  await hook(event("other","3 bo hoa hong tu lay"));
  expect((await command("sync")).orders.filter(o=>o.phase==="quote")).toHaveLength(1);
});

it("invalidates only the affected buyer's old reply when they order, edit and cancel",async()=>{
  const {bot,f,hook,event,command}=await setup();
  for(const who of ["buyer","friend"])await hook(event(who,"Cho hỏi, 2 cơm gà giảm giá được không?"));
  const before=await command("sync");
  const [friend,old]=before.tickets;
  for(const text of ["2 cơm gà tự lấy","đổi thành 1","hủy đơn"])await hook(event("buyer",text));
  await f.reopen();
  const stale={authority:before.authority,consent:true,id:old.id,ticketVersion:old.version,text:"Hai phần đang chuẩn bị"};
  await expect(command("ticketReply",stale,before)).rejects.toThrow("shop_changed");
  expect(bot.sent.some(m=>m.text===stale.text)).toBe(false);
  const after=await command("sync");
  const current=after.tickets.find(t=>t.id===old.id);
  expect(current.messages.at(-1)).toMatchObject({from:"customer",text:"hủy đơn"});
  expect(after.orders).toMatchObject([{phase:"cancelled"}]);
  expect(after.tickets.find(t=>t.id===friend.id)).toEqual(friend);
  await command("ticketReply",{...stale,id:friend.id,ticketVersion:friend.version,text:"Để mình kiểm tra."},before);
  expect(bot.sent.at(-1).chat_id).toBe("room-friend");
});

it.each([
  ["hủy đơn","2 cơm gà tự lấy","Hai phần đang chuẩn bị"],
  ["đổi thành 1","2 cơm gà tự lấy","Hai phần đang chuẩn bị"],
  ["hủy đơn","2 cơm gà giao 12 Lê Lợi","Hai phần sẽ tới lúc 12h, tổng 105.000đ."],
])("withdraws only the affected queued inbox reply after %s · %s",async(change,request,stale)=>{
  const {hook,event,command,bot,f}=await setup("manual");
  for(const buyer of ["buyer","friend"])await hook(event(buyer,"Cho hỏi, 2 cơm gà giảm giá được không?"));
  await hook(event("buyer",request));
  await f.reopen();
  bot.lose=true;
  await hook(event("other","Menu"));
  bot.lose=false;
  const before=await command("sync");
  const buyer=before.tickets.find(t=>t.messages.length===2),friend=before.tickets.find(t=>t.id!==buyer.id);
  const fresh="Để mình kiểm tra.";
  for(const [ticket,text] of [[buyer,stale],[friend,fresh]]){
    await command("ticketReply",{authority:before.authority,consent:true,id:ticket.id,ticketVersion:ticket.version,text},before);
  }
  expect((await command("sync")).queue.pending).toBe(2);
  await hook(event("buyer",change));
  await f.reopen();
  const row=await command("sync");
  expect(row.tickets.find(t=>t.id===buyer.id)).toMatchObject({state:"open",delivery:"cancelled"});
  expect(row.tickets.find(t=>t.id===friend.id)).toMatchObject({state:"waiting",delivery:"pending"});
  const n=bot.sent.length;
  await command("resolve",{id:row.held.id,verdict:"received",consent:true},row);
  await vi.waitFor(()=>expect(bot.sent.slice(n).some(m=>m.chat_id==="room-buyer")).toBe(true));
  expect(bot.sent.slice(n)).toMatchObject([{chat_id:"room-friend",text:fresh},
    {chat_id:"room-buyer",text:expect.stringMatching(change==="hủy đơn"?/Đã hủy/:/45\.000/)}]);
  expect(bot.sent.some(m=>m.text===stale)).toBe(false);
  expect(f.generations).toHaveLength(0);
});

it.each(["refund","collect","payment"])("invalidates only the affected drafts and queued replies on live %s",async action=>{
  const {hook,event,command,bot,f,delivered}=await setup("manual");
  if(action==="refund"){
    for(const text of ["2 cơm gà tự lấy, đã chuyển khoản cọc 30.000 đồng","Hủy đơn"])await hook(event("buyer",text));
    const row=await command("sync");
    await command("payment",{id:"DH001",orderRevision:row.orders[0].revision,amount:30000,consent:true},row);
  }else await delivered();
  const question=action==="refund"?"Mình cần hoàn tiền đơn DH001":"Đã chuyển khoản cho đơn DH001 tự lấy rồi";
  await hook(event("buyer",question));
  await hook(event("friend","Xin hỏi còn chỗ để xe không?"));
  bot.lose=true;
  await hook(event("blocker","Menu"));
  bot.lose=false;
  const row=await command("sync"),target=row.tickets.find(t=>t.messages[0].text===question);
  const reply={authority:row.authority,consent:true,id:target.id,ticketVersion:target.version,
    text:action==="refund"?"Cửa hàng chưa hoàn tiền.":"Cửa hàng chưa nhận được tiền."};
  await command("ticketReply",reply,row);
  const before=await command("sync"),old=before.tickets.find(t=>t.id===target.id);
  const other=before.tickets.find(t=>t.id!==target.id),sent=bot.sent.length;
  expect(old.delivery).toBe("pending");
  if(action==="collect"){
    const {accounts:[{book,orders}]}=await command("statement");
    await command("collect",{book,id:"DH001",amount:10000,version:orders[0].version,consent:true});
  }else{
    await command(action,{id:"DH001",orderRevision:before.orders[0].revision,amount:action==="refund"?30000:45000,consent:true},before);
  }
  await f.reopen();
  const after=await command("sync");
  expect(after.tickets.find(t=>t.id===old.id)).toMatchObject({version:old.version+1,state:"open",delivery:"cancelled",messages:old.messages});
  expect(after.tickets.find(t=>t.id===other.id)).toEqual(other);
  await expect(command("ticketReply",{...reply,ticketVersion:old.version},after)).rejects.toThrow("shop_changed");
  await command("resolve",{id:after.held.id,consent:true,verdict:"received"},after);
  expect((await command("sync")).queue.pending??0).toBe(0);
  expect(bot.sent).toHaveLength(sent);
  expect(f.generations).toHaveLength(0);
});

it.each([
  ["Xin hoàn tiền cho đơn mình đặt hôm qua DH001","support"],
  ["Xin hoàn tiền đơn hôm qua DH001 cho 2 cơm gà","support"],
  ["Đã CK đơn cũ DH001 cho 2 cơm gà","payment"],
  ["Order number DH001 has already been paid","payment"],
  ["Đã CK đơn DH001, mình đã đặt 2 cơm gà hôm qua","payment"],
  ["Mình đã đặt 2 cơm gà hôm qua, đã chuyển khoản rồi","payment"],
  ["Mình đã đặt 2 cơm gà tuần trước, đã thanh toán rồi","payment"],
  ["Mình cần hoàn tiền, đặt 2 cơm gà hôm qua DH001","support"],
  ["Mình cần hoàn tiền đơn DH001, đặt 2 cơm gà lúc 12h hôm qua","support"],
  ["Đã CK đơn DH001, đặt 2 cơm gà giao 12 Lê Lợi hôm qua","payment"],
  ["Mình đã thanh toán đơn đặt tuần trước rồi","payment"],
  ["I already paid for 2 cơm gà last week","payment"],
  ["Đã CK đơn DH001, không đặt thêm 2 cơm gà tự lấy","payment"],
  ["Đã CK đơn DH001, cho mình hỏi giá 2 cơm gà","payment"],
  ["Đã CK đơn DH001, đặt cho mình cơm gà tự lấy","payment"],
  ["Đã CK đơn DH001, cho mình 2 món ngoài bảng giá tự lấy","payment"],
  ["I already paid for DH001, I ordered 2 cơm gà yesterday","payment"],
  ["Đã CK đơn DH001, đặt chỗ cho 2 người tối nay","payment"],
  ["Đã CK đơn DH001, đặt cho mình","payment"],
  ["Đã chuyển khoản cho đơn DH001 tự lấy rồi","payment"],
  ["Đã CK đơn tự lấy DH001 rồi","payment"],["I already paid for pickup order DH001","payment"],
  ["Đã thanh toán đơn DH001: 1 cơm gà","payment"],["Xin hủy đơn đã đặt DH001","support"],
  ["hoàn tiền đơn DH001","support"],["Đã cọc 20k đơn DH001","payment"],
  ["mình đã nhận hoàn tiền cọc đơn DH001 rồi","support"],["xin hủy đơn vừa rồi","support"],
  ["chuyển rồi nha","payment"],["coc 20k don DH001","payment"],["deposit for DH001","payment"],
])("keeps after-sales requests out of the next shift: %s",async(text,topic)=>{
  const {hook,event,command,f,delivered}=await setup();
  const old=await delivered(),e=event("buyer",text);
  for(const message of [e,e])expect((await hook(message)).status).toBe(200);
  const s=await command("sync");
  expect(s.orders).toEqual(old.orders);
  expect(s.tickets).toMatchObject([{topic,state:"open"}]);
  expect((await command("report",{period:"all"})).totals).toMatchObject({gross:45000,received:0,unsettled:45000});
  await expect(command("newShift",{consent:true,shop:s.shop},s)).rejects.toThrow("shop_unfinished");
  const next=await command("newShift",{consent:true,shop:s.shop,carryDebt:true},s);
  expect(next.orders).toHaveLength(0);
  expect((await command("report",{period:"all"})).totals).toMatchObject({gross:45000,received:0,unsettled:45000});
  expect(f.generations).toHaveLength(0);
});

it.each([true,"manual"])("keeps payment follow-ups out of sales and permits normal settlement, desk %s",async desk=>{
  const {bot,f,hook,event,command,delivered}=await setup(desk);
  const old=await delivered(),before=bot.sent.length;
  const claim="Mình đã ck đơn DH001 rồi ạ",e=event("buyer",claim);
  for(const report of [e,e])expect((await hook(report)).status).toBe(200);
  await f.reopen();
  const row=await command("sync");
  expect(row.orders).toEqual(old.orders);
  expect(row.tickets).toMatchObject([{topic:"payment",state:"open"}]);
  const t=row.tickets[0];
  expect(t.messages.filter(m=>m.from==="customer").map(m=>m.text)).toEqual([claim]);
  expect(await command("attention")).toMatchObject({kind:"question",topic:"payment",id:t.id,count:1});
  expect((await command("report",{period:"all"})).totals).toMatchObject({unsettled:45000,received:0});
  expect(bot.sent).toHaveLength(before+Number(desk===true));
  if(desk===true)expect(bot.sent.at(-1).text).toMatch(/chưa xác nhận tiền/);
  const o=row.orders[0];
  await command("payment",{amount:45000,consent:true,id:o.id,orderRevision:o.revision,completedOnly:true,orderAt:o.at},row);
  const settled=await command("sync");
  const next=await command("newShift",{consent:true,shop:settled.shop},settled);
  expect(next.orders).toHaveLength(0);
  expect((await command("report",{period:"all"})).totals).toMatchObject({finished:1,gross:45000,received:45000,unsettled:0});
  expect(bot.sent.some(m=>m.text.includes("Đã hủy"))).toBe(false);
  expect(f.generations).toHaveLength(0);
});

it.each([
  "Đã CK đơn DH001, đặt cho mình 2 cơm gà tự lấy",
  "Đã CK đơn DH001 đặt cho mình 2 cơm gà tự lấy",
  "Đã CK đơn DH001, cho mình 2 cơm gà tự lấy",
  "Đã CK đơn DH001, đặt thêm 2 cơm gà giao 12 Lê Lợi trước 12h",
  "Đã CK đơn DH001, đặt thêm 2 cơm gà không hành",
  "Đã CK đơn DH001, đặt cho mình 2 cơm gà lúc 12h",
  "Đã CK đơn DH001, đặt cho mình 2 cơm gà giao lúc 12h",
  "I paid for DH001. Please order 2 cơm gà pickup at 12:30",
  "Đã CK đơn DH001, cho em 2 phần cơm gà giao tới nhà",
  "Đã CK đơn DH001, đặt thêm 2cơm gà tự lấy nhé",
  "Đã CK đơn DH001, mình đổi sang 2 cơm gà tự lấy",
  "Mình cần hoàn tiền đơn DH001 đặt 2 cơm gà tự lấy",
  "Da ck don DH001 roi dat cho minh hai phan com ga tu lay",
  "Đã chuyển khoản cho đơn DH001. Mình đặt thêm 2 cơm gà giao 12 Lê Lợi",
  "Xin hoàn tiền đơn mình đã đặt hôm qua DH001, đặt cho em 1 cơm gà tự lấy nhé",
  "Order number DH001 has already been paid. Please order 2 cơm gà pickup",
  "I paid for DH001, I'd like to order 2 cơm gà pickup",
  "Mình đã CK đơn DH001, đặt 2 cơm gà tự lấy",
  "Mình cần hoàn tiền đơn DH001, đặt 2 cơm gà tự lấy",
  "Xin hoàn tiền đơn DH001, đặt 2 cơm gà tự lấy",
  "I want to return my previous order and buy 2 cơm gà pickup",
  "I paid for DH001, please order 2 cơm gà pickup",
])("keeps an explicit new purchase with an after-sales request for order review · %s",async text=>{
  const {hook,event,command,f,delivered}=await setup();
  const previous=await delivered();
  await hook(event("buyer",text));
  const s=await command("sync");
  expect(s.orders).toHaveLength(2);
  expect(s.orders.find(o=>o.id==="DH001")).toEqual(previous.orders[0]);
  expect(s.orders.find(o=>o.id==="DH002")).toMatchObject({phase:"review"});
  expect(s.tickets).toHaveLength(0);
  expect((await command("report",{period:"all"})).totals).toMatchObject({gross:45000,received:0,unsettled:45000});
  expect(f.generations).toHaveLength(0);
});

it.each([
  ["1 Return Ticket giao 12 Lê Lợi",15000,100000],
  ["1 Return Ticket tự lấy nhé",0,85000],
])("keeps the delivery terms for a support-like product · %s",async(text,fee,total)=>{
  const {hook,event,command,f}=await setup(true,[{name:"Return Ticket",price:85000,limit:2}]);
  await hook(event("buyer",text));
  expect(await command("sync")).toMatchObject({tickets:[],orders:[{phase:"quote",total,fee,pickup:fee===0,
    address:fee?"12 Lê Lợi":"",items:[{name:"Return Ticket",count:1}]}]});
  expect(f.generations).toHaveLength(0);
});

it.each([
  ["1 Return Ticket pickup","Return Ticket"],["1 Return Ticket tự lấy","Return Ticket"],
  ["1 Vé Đồi trà Mộc Châu tự lấy","Vé Đồi trà Mộc Châu"],["1 Vé Đồi trà Mộc Châu pickup","Vé Đồi trà Mộc Châu"],
])("quotes a product named like a support request · %s",async(text,name)=>{
  const {hook,event,command,bot,f}=await setup(true,[{name,price:85000,limit:2}]);
  await hook(event("buyer",text));
  expect(await command("sync")).toMatchObject({tickets:[],orders:[{phase:"quote",total:85000,pickup:true,
    items:[{name,count:1}]}]});
  expect(bot.sent[0].text).toContain("DH001-1");
  expect(f.generations).toHaveLength(0);
});

it.each(["Return Ticket Pickup","Vé Đồi trà Mộc Châu"])("keeps the complete support-like SKU and asks how to receive it · %s",async name=>{
  const {hook,event,command,bot,f}=await setup(true,[{name,price:85000,limit:2}]);
  await hook(event("buyer","1 "+name));
  expect(await command("sync")).toMatchObject({tickets:[],orders:[{phase:"missing",pickup:false,items:[{name,count:1}]}]});
  expect(bot.sent[0].text).not.toContain("DH001-1");
  await hook(event("buyer","pickup"));
  expect(await command("sync")).toMatchObject({tickets:[],orders:[{phase:"quote",pickup:true,total:85000}]});
  expect(f.generations).toHaveLength(0);
});

it("does not confuse an accented cup with a customer deposit",async()=>{
  const {hook,event,command}=await setup(true,[{name:"Nước cam",price:15000,limit:5,unit:"cốc"}]);
  await hook(event("buyer","2 cốc nước cam tự lấy"));
  expect((await command("sync")).orders).toMatchObject([{phase:"quote",total:30000}]);
});

it("never matches an order by the payment reference supplied by a different customer",async()=>{
  const {command,hook,event,bot,delivered}=await setup();
  const old=await delivered();
  await hook(event("other","Đã chuyển khoản cho DH001"));
  await hook(event("buyer","Đã chuyển khoản rồi"));
  const row=await command("sync");
  expect(row.orders).toEqual(old.orders);
  expect(row.tickets.map(t=>t.topic)).toEqual(["payment","payment"]);
  expect(bot.sent.slice(-2).map(m=>m.chat_id)).toEqual(["room-other","room-buyer"]);
  for(const m of bot.sent.slice(-2))expect(m.text).not.toMatch(/DH001|45.000|Cơm gà/);
  expect((await command("report",{period:"all"})).totals).toMatchObject({unsettled:45000,received:0});
  await hook(event("buyer","1 cơm gà tự lấy"));
  await hook(event("buyer","Đã CK cho DH002"));
  expect((await command("sync")).orders[0]).toMatchObject({id:"DH002",paymentReview:true,phase:"review"});
});

it("keeps standalone past payments separate without losing a cancellation in the same message",async()=>{
  const {command,event,hook,delivered}=await setup();
  await delivered();
  await hook(event("buyer","1 com ga tu lay"));
  await hook(event("buyer","Mình đã CK đơn DH001 rồi ạ"));
  expect((await command("sync")).orders[0]).toMatchObject({id:"DH002",phase:"quote"});
  await hook(event("buyer","Mình đã CK đơn DH001, hủy đơn này giúp mình!"));
  await hook(event("buyer","Chốt DH002-1"));
  expect((await command("sync")).orders[0]).toMatchObject({id:"DH002",phase:"review",paymentReview:true});
});
it("keeps a confirmed order active after thanks but stops on an English payment claim",async()=>{
  const {command,event,hook,bot}=await setup();
  for(const text of ["1 cơm gà pickup","Confirm DH001-1"])await hook(event("buyer",text));
  const before=await command("sync"),n=bot.sent.length;
  for(const text of ["da","vang","Dạ shop nhé","Vâng chị nha","Thanks!","Dạ cảm ơn shop nhé 👍","👍🏽"])await hook(event("buyer",text));
  expect((await command("sync")).orders).toEqual(before.orders);
  expect(bot.sent).toHaveLength(n);
  await hook(event("buyer","Thanks, I already paid for DH001"));
  expect((await command("sync")).orders[0]).toMatchObject({phase:"kitchen",paymentReview:true});
});
it("guides the buyer after a wrong confirmation without revealing either order",async()=>{
  const {command,event,hook,bot}=await setup();
  await hook(event("buyer","1 cơm gà tự lấy"));
  await hook(event("other","2 cơm gà giao 12 Lê Lợi"));
  await hook(event("buyer","Chốt DH002-1"));
  expect(bot.sent.at(-1).text).toContain("Mã chưa khớp");
  expect(bot.sent.at(-1).text).not.toMatch(/DH00|Lê Lợi/);
  expect((await command("sync")).orders.map(o=>o.phase)).toEqual(["quote","quote"]);
});
it("does not send an outdated status snapshot after cancellation",async()=>{
  const {command,event,hook,bot}=await setup();
  await hook(event("buyer","1 cơm gà giao 12 Lê Lợi"));
  bot.lose=true;
  await hook(event("other","Menu"));
  bot.lose=false;
  const start=bot.sent.length;
  await hook(event("buyer","Xem đơn"));
  await hook(event("buyer","Hủy đơn"));
  const row=await command("sync");
  await command("resolve",{id:row.held.id,consent:true,verdict:"received"},row);
  const sent=bot.sent.slice(start).map(m=>m.text).join("\n");
  expect(sent).toMatch(/hủy/i);
  expect(sent).not.toMatch(/Lê Lợi|DH001-1/);
});
it("never splits an ambiguous catalog bundle into two more expensive lines on pickup",async()=>{
  const {command,event,hook,f}=await setup(true,[{name:"Cơm gà",price:45000,limit:10},
    {name:"Cơm gà và 1 trà tắc",price:50000,limit:3},{name:"Trà tắc",price:15000,limit:5}]);
  const s=await command("sync");
  await command("inventory",{authority:s.authority,consent:true,operation:"enable"},s);
  const initial=(await command("sync")).inventory.rows.map(p=>p.available);
  for(const text of ["Hello","1 Cơm gà và 1 trà tắc pickup","Confirm DH001-1"])await hook(event("buyer",text));
  const after=await command("sync");
  expect(after.orders[0]).toMatchObject({phase:"review"});
  expect(after.inventory.rows.map(p=>p.available)).toEqual(initial);
  expect(f.generations).toHaveLength(0);
});
it.each([["kg","500g"],["lít","500ml"],["m","50cm"]])("gives a unit rate for fractional %s stock without inventing an order quantity",async(unit,amount)=>{
  const name=unit==="kg"?"Xoài cát":unit==="lít"?"Sữa tươi":"Vải lanh";
  const {event,hook,bot,command,f}=await setup(true,[{name,unit,price:65000,limit:1.5}]);
  await hook(event("buyer","1 "+unit+" "+name+" tự lấy"));
  await hook(event("buyer","Chốt DH001-1"));
  const quote=async text=>{
    const n=bot.sent.length;
    expect((await hook(event("other",text))).status).toBe(200);
    expect(bot.sent).toHaveLength(n+1);
    return bot.sent[n].text;
  };
  const price=await quote("Giá "+name+"?");
  expect(price).toContain("65.000 ₫/"+unit);
  expect(price).toContain("0,5 "+unit);
  expect(await quote("Giá 1 "+unit+" "+name+"?")).toMatch(/không đủ/);
  expect(await quote("Giá "+amount+" "+name+"?")).toContain("32.500 ₫");
  const row=await command("sync");
  expect(row.orders).toMatchObject([{phase:"kitchen",total:65000}]);
  expect(row.tickets).toHaveLength(0);
  expect(f.generations).toHaveLength(0);
});

it.each([
  "Mình đã CK tiền cơm gà rồi ạ","Mình đã ck cả tiền ship rồi nhé",
  "Mình đã CK 45.000đ cho cơm gà rồi","Đã ck luôn ship nhé",
])("keeps a payment note about delivered goods or fees out of a new order · %s",async text=>{
  const {hook,event,command,bot,delivered}=await setup();
  const previous=await delivered();
  await hook(event("buyer",text));
  const row=await command("sync");
  expect(row.orders).toEqual(previous.orders);
  expect(row.tickets).toMatchObject([{topic:"payment",state:"open",messages:[{from:"customer",text},{from:"ken"}]}]);
  expect(bot.sent.at(-1).text).toContain("chưa xác nhận tiền");
  expect((await command("report",{period:"all"})).totals).toMatchObject({received:0,unsettled:45000});
  await command("newShift",{consent:true,carryDebt:true,shop:row.shop},row);
});

it("still holds a new purchase that includes a payment claim for the owner to check",async()=>{
  const {hook,event,command,delivered}=await setup();
  const previous=await delivered();
  await hook(event("buyer","2 cơm gà đã CK rồi ạ"));
  const row=await command("sync");
  expect(row.orders[1]).toEqual(previous.orders[0]);
  expect(row.orders[0]).toMatchObject({id:"DH002",phase:"review",paymentReview:true});
  expect((await command("report",{period:"all"})).totals).toMatchObject({received:0,unsettled:45000});
});

it("ignores ordinary thanks after delivery and still recognizes a new purchase",async()=>{
  const {hook,event,command,bot,delivered}=await setup();
  const previous=await delivered(),sent=bot.sent.length;
  for(const text of ["da","vang","Cảm ơn shop!","Thanks!","👍","OK ạ","Dạ cảm ơn nhiều nhé 👍🏽"])
    await hook(event("buyer",text));
  const row=await command("sync");
  expect(row.orders).toEqual(previous.orders);
  expect(row.tickets).toHaveLength(0);
  expect(bot.sent).toHaveLength(sent);
  await hook(event("buyer","2 cơm gà tự lấy"));
  expect((await command("sync")).orders[0]).toMatchObject({id:"DH002",phase:"quote",total:90000});
});

it("keeps the quote intact and suppresses repeated greetings or menu requests",async()=>{
  const {hook,event,command,bot}=await setup();
  await hook(event("buyer","1 cơm gà tự lấy"));
  const first=await command("sync");
  for(const text of ["Bảng giá","Price list","Hi","Menu","Xin chào","Hello"]){
    const count=bot.sent.length;
    await hook(event("buyer",text));await hook(event("buyer",text));
    expect(bot.sent,text).toHaveLength(count+1);
    expect(bot.sent.at(-1).text).toContain("Cơm gà");
    const {orders,tickets}=await command("sync");
    expect(orders).toEqual(first.orders);
    expect(tickets).toHaveLength(0);
  }
  await hook(event("buyer","Chốt DH001-1"));
  expect((await command("sync")).orders).toMatchObject([{phase:"kitchen",total:45000}]);
});

it("does not hold a quote for a same-time menu request but still holds an ambiguous cancellation",async()=>{
  const {hook,event,command}=await setup();
  const start=event("buyer","1 cơm gà tự lấy");
  await hook(start);
  const {date}=start.message;
  for(const text of ["Hi","Menu","Hello","Bảng giá"])await hook(event("buyer",text,{date}));
  expect((await command("sync")).orders).toMatchObject([{phase:"quote",revision:1,hold:""}]);
  await hook(event("buyer","Hủy đơn",{date}));
  expect((await command("sync")).orders).toMatchObject([{phase:"review",hold:expect.stringContaining("trùng thời điểm")}]);
});

it("keeps all rate lines without quoting an assumed kilogram when one quantity is missing",async()=>{
  const {hook,event,command,bot}=await setup(true,[
    {name:"Xoài cát",price:65000,unit:"kg",limit:0.5},
    {name:"Sữa tươi",price:25000,unit:"lít",limit:2},
  ]);
  for(const text of ["Giá 1 lít sữa tươi và xoài cát?","Giá xoài cát và 1 lít sữa tươi?"]){
    await hook(event("buyer",text));
    const response=bot.sent.at(-1)?.text;
    expect(response).toContain("Xoài cát 65.000 ₫/kg");
    expect(response).toContain("0,5 kg");
    expect(response).toContain("1 lít Sữa tươi × 25.000 ₫");
    expect(response).not.toMatch(/Tiền hàng|90\.000|57\.500/);
  }
  await hook(event("buyer","Giá 1 lít sữa tươi và 500g xoài cát?"));
  expect(bot.sent.at(-1).text).toContain("Tiền hàng 57.500 ₫");
  expect((await command("sync")).orders).toHaveLength(0);
});

it.each(["1 cơm gà pickup","1 cơm gà, pick up","1 cơm gà pick-up, please!"])("follows the English price list through pickup and confirmation · %s",async text=>{
  const {hook,event,command,bot}=await setup(true,[{name:"Cơm gà",price:45000,unit:"suất",limit:3}]);
  await hook(event("buyer","Hello"));
  expect(bot.sent[0].text).toContain("Cơm gà 45,000 VND/portion");
  expect(bot.sent[0].text).toMatch(/pickup/i);
  await hook(event("buyer",text));
  const row=await command("sync");
  expect(row.orders).toMatchObject([{phase:"quote",id:"DH001",total:45000,fee:0,pickup:true,address:"",replyLanguage:"en"}]);
  expect(row.messages.find(m=>m.to==="inbound").text).toBe(text);
  expect(bot.sent.at(-1).text).toContain("1 portion × Cơm gà · Pickup · Total 45,000 VND");
  expect(bot.sent.at(-1).text).toContain("Confirm DH001-1");
  await hook(event("buyer","Confirm DH001-1"));
  expect(bot.sent.at(-1).text).toContain("Order DH001 confirmed · 45,000 VND");
  expect((await command("sync")).orders).toMatchObject([{phase:"kitchen",total:45000}]);
});
