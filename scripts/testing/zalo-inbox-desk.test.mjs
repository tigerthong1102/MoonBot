import {it,expect,beforeEach,afterEach,vi} from "vitest";
import {termsVersion} from "../../apps/ai-pilot/zalo-authorization.js";
import {digest} from "../../apps/ai-pilot/ledger-digest.mjs";
import {shopEvents} from "../../apps/ai-pilot/zalo-shop-events.mjs";
import {syncOrderTicket,updateTicket} from "../../apps/ai-pilot/zalo-tickets.mjs";
import {newOrderBook} from "../../shared/zalo-orders.ts";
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

it.each(["owner","staff"])("keeps a closed parking enquiry and its queued acknowledgement intact during %s fulfillment",actor=>{
  const kitchen={sender:"cook",chat:"prep"},driver={sender:"driver",chat:"road"};
  const book=newOrderBook();
  const row={phase:"active",endpoint:"shop",data:{roles:{kitchen,driver},authority:1,book}};
  const pending=new Set();
  let ticket,now=100;
  const store={save:vi.fn(),publish:vi.fn(),record:vi.fn(),acknowledged:()=>true,
    enqueue:(_row,id)=>pending.add(id),cancelPending:(_row,id)=>pending.delete(id),
    releasePending:vi.fn(),cancelRole:vi.fn(),inventory:{delivered:vi.fn()},
    favorites:{request:vi.fn(),completed:vi.fn()},inbox:{care:{handled:vi.fn(),fulfill:vi.fn(),
      read:vi.fn(),version:(_row,item)=>item.version},find:()=>ticket,byId:()=>ticket,put:(_row,item)=>{ticket=item;}}};
  const events=shopEvents(store,()=>now,true);
  const send=(text,person={sender:"buyer",chat:"room"})=>events.inbound(row,{
    senderId:person.sender,conversationId:person.chat,timestamp:++now,messageId:String(now),text});
  send("Đồng ý cho bot xử lý đơn: 1 cơm gà giao 12 Lê Lợi");
  send("Chốt DH001-1");
  const order=book.orders[0];
  expect(order.phase).toBe("kitchen");
  expect(store.inbox.care.fulfill).toHaveBeenCalledWith(row,order.sender,order.items,store.cancelPending);
  send("Có chỗ đậu xe không?");
  expect(ticket.messages.at(-1).from).toBe("ken");
  updateTicket(store,row,{action:"ticketState",id:ticket.id,ticketVersion:ticket.version,authority:1,state:"closed"},now);
  const closed=structuredClone(ticket);
  for(const [step,person,text] of [["ready",kitchen,"Xong"],["dispatch",driver,"Đang giao"],["delivered",driver,"Đã giao"]]){
    if(actor==="staff")expect(send(text+" DH001",person)).toBe(true);
    else events.act(row,{action:"step",id:order.id,orderRevision:order.revision,step});
    expect(ticket).toEqual(closed);
    expect(pending.has(ticket.id)).toBe(true);
  }
  expect(order.phase).toBe("done");
  expect(book.notes.at(-1).text).toContain("Cảm ơn");
});

it.each([
  ["payment","message","Có chỗ đậu xe không?","Có chỗ đậu xe ạ.",false],
  ["resume","message","Có chỗ đậu xe không?","Có chỗ đậu xe ạ.",false],
  ["collect","message","Có ghế cho em bé không?","Có ghế em bé ạ.",false],
  ["cancel","message","Có chỗ đậu xe không?","Có chỗ đậu xe ạ.",false],
  ["payment","payment","Khách đã trả DH002 chưa?","Để mình kiểm tra thanh toán DH002.",false],
  ["refund","support","Hoàn tiền DH002 đến đâu rồi?","Đang kiểm tra.",false],
  ["payment","payment","Đã nhận tiền DH001 chưa?","Để mình kiểm tra DH001.",true],
  ["refund","support","Xin hoàn tiền DH001","Đang kiểm tra.",true],
  ["payment","payment","Đã CK rồi ạ.","Đang kiểm tra.",true],
  ["collect","message","Đơn này sao rồi?","Cửa hàng chưa nhận được tiền.",true],
  ["cancel","message","Đơn này sao rồi?","Đang chuẩn bị ạ.",true],
])("guards only relevant pending replies on %s · %s · %s",(change,topic,question,text,cancel)=>{
  const sender=JSON.stringify(["buyer","room"]);
  const ticket={id:"YC-test",state:"waiting",version:2,topic,messages:[{from:"customer",text:question},{from:"owner",text}]};
  const book=newOrderBook();
  const order={sender,id:"DH001",revision:1,total:45000,items:[],phase:change==="refund"?"cancelled":
    ["payment","collect"].includes(change)?"done":"kitchen",paid:change==="refund"?45000:0,hold:change==="resume"?"Check":""};
  book.orders.push(order);
  const row={phase:"active",endpoint:"shop",data:{roles:{},book}};
  const pending=new Set([ticket.id]);
  const store={save:vi.fn(),record:vi.fn(),publish:vi.fn(),enqueue:vi.fn(),releasePending:vi.fn(),
    canResume:vi.fn((current,item)=>current===row && item===order && !!item.hold),
    favorites:{completed:vi.fn()},inventory:{delivered:vi.fn()},
    cancelPending:(_row,id,affected)=>(!affected || affected({text})) && pending.delete(id),
    inbox:{care:{clear:vi.fn(),restock:vi.fn()},find:()=>ticket,put:vi.fn()}};
  if(change==="collect")syncOrderTicket(store,row,order,[],100);
  else shopEvents(store,()=>100,true).act(row,{id:order.id,orderRevision:1,consent:true,amount:45000,
    action:["resume","cancel"].includes(change)?"step":change,step:change});
  if(change==="resume")expect(store.canResume).toHaveBeenCalledWith(row,order);
  expect(pending.has(ticket.id)).toBe(!cancel);
  expect(ticket.state).toBe(cancel?"open":"waiting");
  if(cancel)expect(ticket.version).toBe(3);
});

it.each([false,true])("withdraws a stale refund reply after the customer asks about parking, parking reply queued: %s",async answerParking=>{
  fixture=await shopFixture();
  const {command,bot,hook,event,f}=fixture;
  f.settings.zaloInboxDesk="manual";
  await f.reopen();
  await fixture.activate();
  const send=async text=>expect((await hook(event("buyer",text))).status).toBe(200);
  const record=async action=>{
    const row=await command("sync"),order=row.orders[0];
    await command(action,{id:order.id,orderRevision:order.revision,amount:30000,consent:true},row);
  };
  const reply=async text=>{
    const row=await command("sync");
    await command("ticketReply",{...scope(row,row.tickets[0]),text,consent:true},row);
  };
  await send("2 cơm gà tự lấy, đã chuyển khoản cọc 30.000 đồng");
  await send("Hủy đơn");
  await record("payment");
  await send("Mình cần hoàn tiền đơn DH001");
  bot.lose=true;
  await hook(event("blocker","Menu"));
  bot.lose=false;
  const sent=bot.sent.length,stale="Cửa hàng chưa hoàn tiền.",parking="Có chỗ đậu xe ạ.";
  await reply(stale);
  await send("Có chỗ đậu xe không?");
  if(answerParking)await reply(parking);
  const before=await command("sync");
  expect(before.tickets).toMatchObject([{topic:"message",delivery:"pending"}]);
  expect(before.queue.pending).toBe(answerParking?2:1);
  await f.reopen();
  await record("refund");
  const after=await command("sync");
  expect(after.orders[0].refunded).toBe(true);
  expect(after.queue.pending??0).toBe(answerParking?1:0);
  await command("resolve",{id:after.held.id,verdict:"received",consent:true},after);
  if(answerParking)await vi.waitFor(()=>expect(bot.sent.at(-1)?.text).toBe(parking));
  expect(bot.sent.slice(sent)).toMatchObject(answerParking?[{chat_id:"room-buyer",text:parking}]:[]);
  expect(f.generations).toHaveLength(0);
});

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
  expect(bot.sent.find(e=>e.chat_id==="room-bob2").text).toMatch(/^What date/);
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
  expect(bot.sent.at(-1)).toMatchObject({chat_id:"room-alice1",text:send.text});
  expect((await call({...send,consent:true})).status).toBe(409);
  await hook(rawEvent("alice1","Dừng bot"));
  expect((await command("sync")).ticketTotal).toBe(1);
  expect((await call({...send,ticketVersion:3,consent:true})).status).toBe(409);
  expect(f.generations).toHaveLength(0);
});
it.each([
  [true,"Nhớ thông tin: Tên: Mai; Địa chỉ: 123 Test Avenue","Quên thông tin"],
  [true,"Remember my details: Name: Alex; Preference: Delivery.","Forget my profile"],
  ["manual","Remember my details: Name: Alex; Preference: Home delivery","Forget my profile"],
  [true,"Remember my details: Name: Mai; Address: 123 Test Avenue","Forget my profile"],
  ["manual","Nhớ thông tin: Tên: Mai; Địa chỉ: 123 Test Avenue","Quên thông tin"],
])("keeps profile instructions out of inbox-only tickets and sharing in %s: %s",async(mode,text,forget)=>{
  const {command,hook,event,bot,f}=await open(mode);
  await hook(event("guest",text));
  if(mode===true)await vi.waitFor(()=>expect(bot.sent[0]?.text).toMatch(/chưa lưu hồ sơ|does not save profiles/));
  else expect(bot.sent).toHaveLength(0);
  expect((await command("sync")).tickets).toEqual([]);
  await hook(event("guest",forget));
  await f.reopen();
  expect((await command("sync")).tickets).toEqual([]);
  expect(JSON.stringify(bot.sent)).not.toContain("Test Avenue");
  expect(f.ledger.db.prepare("SELECT count(*) AS n FROM zalo_care").get().n).toBe(0);
});
it.each([true,"manual"])("preserves a redacted payment warning from an inbox-only profile command in %s mode",async mode=>{
  const {command,hook,event,bot}=await open(mode);
  const text="Nhớ thông tin: Tên: Mai; Em đã chuyển khoản 85.000 rồi.";
  await hook(event("guest",text));
  const inbox=await command("sync");
  expect(inbox.tickets[0].topic).toBe("payment");
  expect(JSON.stringify([inbox,bot.sent])).not.toMatch(/Tên: Mai|85\.000/);
  await command("startSales",{shop:fixture.shop,termsVersion,consent:true,automation:true},inbox);
  await hook(event("guest","1 cơm gà giao 12 Lê Lợi"));
  await hook(event("guest","Chốt DH001-1"));
  expect((await command("sync")).orders[0]).toMatchObject({phase:"review",paymentReview:true});
});
it("opens a manual inbox without auto-sending and preserves its encrypted conversations across restarts",async()=>{
  const {command,bot,hook,event,rawEvent,f}=await open("manual");
  await hook(rawEvent("guest","Hello"));
  await vi.waitFor(()=>expect(bot.sent[0]?.text).toMatch(/^Hi/));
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
  const {id,version}=initial.tickets[0];
  const other=await command("sync",{ticketPage:1,changePage:true,draftIds:[id,"YC-none"]},initial);
  expect(other.tickets.some(t=>t.id===id)).toBe(false);
  expect(other.draftVersions).toEqual({[id]:version});
  expect(bot.sent).toHaveLength(0);
});

it.each([true,"manual"])("flags a full shift in the owner inbox and respects automatic replies in mode %s",mode=>{
  const row={endpoint:"shop",data:{roles:{},book:{shop:{automatic:true,products:[{name:"Cơm gà",price:45000},{name:"Gia vị",price:3000},{name:"Giá",price:1000},{name:"Giá đỗ",price:2000}]},notes:[],orders:Array.from({length:1000},()=>({phase:"done",items:[]}))}}};
  let ticket;
  const store={save:vi.fn(),enqueue:vi.fn(),publish:vi.fn(),cancelPending:vi.fn(),atLimit:vi.fn(()=>false),
    favorites:{request:vi.fn()},inbox:{find:()=>ticket,put:(_row,item)=>{ticket=item;}}};
  const events=shopEvents(store,()=>100,mode);
  for(let i=0;i<2;i++)events.inbound(row,{senderId:"a",conversationId:"private",timestamp:100+i,
    text:"Đồng ý cho bot xử lý đơn: Please deliver 1 bowl to 12 River Road"});
  expect(row.data.book.orders).toHaveLength(1000);
  expect(ticket).toMatchObject({topic:"capacity",state:"open"});
  expect(store.publish).toHaveBeenLastCalledWith(row,"Cần xử lý ngoài ca",ticket.id);
  expect(store.enqueue).toHaveBeenCalledTimes(mode===true?1:0);
  if(mode===true){
    const [target,text]=store.enqueue.mock.calls[0].slice(3,5);
    expect(target).toBe("private");
    expect(text).toContain("has not been confirmed");
  }
  ticket=undefined;
  store.enqueue.mockClear();
  let at=200;
  const send=text=>events.inbound(row,{senderId:"b",conversationId:"second",timestamp:++at,
    text:"Đồng ý cho bot xử lý đơn: "+text});
  send("Cho mình đặt 2 cơm gà tự lấy nhé?");
  expect(ticket.topic).toBe("capacity");
  const id=ticket.id;
  for(const text of ["1 giá tự lấy","Cho mình đặt 2 gia vị tự lấy","1 giá đỗ giao 12 Gia Long","1 gia do giao 12 Gia Long","Cho minh dat 2 gia do tu lay","1 cơm gà giao 12 Gia Long","Cho mình đặt 2 cơm gà giao 12 Lê Lợi, phường Gia Định","Mình có thể đến lấy lúc 5 giờ không?"]){
    send(text);
    expect(ticket).toMatchObject({id,topic:"capacity",state:"open"});
  }
  expect(store.publish).toHaveBeenLastCalledWith(row,"Cần xử lý ngoài ca",id);
  expect(store.enqueue).toHaveBeenCalledTimes(mode===true?1:0);
  if(mode===true)expect(store.enqueue.mock.calls[0][4]).toContain("chưa xác nhận");
  store.favorites.request.mockReturnValueOnce({items:[{name:"Cơm gà",count:2,price:45000}]});
  send("Như cũ");
  expect(ticket).toMatchObject({id,topic:"capacity"});
  expect(row.data.book.orders).toHaveLength(1000);
  const sprouts=row.data.book.shop.products.find(p=>p.name==="Giá");
  for(const [unit,inputs] of [["kg",["500g","500 g","0,5 kg","một kg","1 kg rưỡi"]],["túi",["2 túi","hai tui"]]]){
    sprouts.unit=unit;
    for(const amount of inputs){
      send(amount+" giá tự lấy");
      expect(ticket).toMatchObject({id,topic:"capacity"});
    }
  }
  send("Cửa hàng có chỗ ngồi cho em bé không?");
  expect(ticket).toMatchObject({id,topic:"message"});
  ticket.state="closed";
  for(const text of ["Cảm ơn!","Dạ, cảm ơn shop!","Okay!","Dạ vâng.","👍"])send(text);
  expect(ticket.state).toBe("closed");
  for(const text of ["Giao đến 12 Lê Lợi giá thế nào ạ?","Nếu giao đến 12 Lê Lợi thì giá sao shop?",
      "2 cơm gà giao 12 Gia Long giá thế nào?","2 com ga giao 12 Le Loi gia sao?",
      "1 gia do giao 12 Gia Long giá thế nào?","1 giá đỗ giao 12 Gia Long gia sao?",
      "Giao đến 12 Lê Lợi giá bao nhiêu?","1 giá đỗ giao 12 Gia Long giá bao nhiêu?", "Báo giá giúp mình?"]){
    send(text);
    expect(ticket).toMatchObject({id,topic:"price"});
  }
  send("Có thể thanh toán?");
  expect(ticket).toMatchObject({id,topic:"payment"});
  send("Tôi muốn hoàn tiền");
  expect(ticket).toMatchObject({id,topic:"support"});
  expect(row.data.book.orders).toHaveLength(1000);
  expect(store.enqueue).toHaveBeenCalledTimes(mode===true?5:0);
  ticket=undefined;
  send("Thank you.");
  expect(ticket).toBeUndefined();
  expect(store.enqueue).toHaveBeenCalledTimes(mode===true?5:0);
  store.atLimit.mockReturnValue(true);
  send("Giao thiếu 2 hộp, hoàn tiền ngay");
  expect(ticket).toMatchObject({topic:"support",state:"open"});
  expect(store.enqueue).toHaveBeenCalledTimes(mode===true?5:0);
});

it("uses details the customer already supplied without inventing a price, booking or payment",async()=>{
  const {command,bot,hook,event}=await open();
  const cases=[
    ["Mình hỏi báo giá in 35 áo đồng phục, 20 áo M và 15 áo L. Cho mình hỏi giá và thời gian làm, chưa đặt hàng, chưa thanh toán.","price",/chủ cửa hàng.*báo giá/i],
    ["Mình muốn hẹn tư vấn thiết kế vào 14 giờ ngày 30/12/2026. Mình chỉ hỏi xem có lịch trống không, chưa chốt nhé.","booking",/kiểm tra.*lịch.*chưa.*xác nhận/i],
    ["Báo giá năm bộ đồng phục","price",/chủ cửa hàng.*báo giá/i],
    ["Quote for 40 boxes","price",/^.*quote/i],
    ["Xin báo giá áo thun","price",/số lượng/i],
    ["Báo giá giúp mình","price",/sản phẩm.*số lượng/i],
    ["Tôi muốn đặt lịch cắt tóc lúc 9h30","booking",/ngày nào/i],
    ["Mai còn lịch trống không?","booking",/mấy giờ/i],
    ["Tôi đã chuyển khoản rồi, xin báo giá thêm 2 bộ","payment",/chưa xác nhận tiền/i],
    ["Can I get a quote for 25 shirts? I haven't paid yet.","price",/^.*owner.*quote/i],
    ["Can I book a consultation tomorrow at 3 pm?","booking",/^.*availability.*not confirmed/i],
    ["Is there an appointment on Friday?","booking",/What time/],
    ["Please book a table at 18:45","booking",/Which date/],
    ["Xin báo giá in A4?","price",/số lượng/i],
    ["Báo giá áo size 42?","price",/số lượng/i],
    ["Báo giá áo cỡ 42?","price",/số lượng/i],
    ["Báo giá 2 áo cỡ 42?","price",/chủ cửa hàng.*báo giá/i],
    ["Báo giá giày size 42,5?","price",/số lượng/i],
    ["Xin báo giá in 100tờ A4?","price",/chủ cửa hàng.*báo giá/i],
    ["Báo giá 2quyển sổ?","price",/chủ cửa hàng.*báo giá/i],
    ["Báo giá 500g cà phê?","price",/chủ cửa hàng.*báo giá/i],
    ["Xin báo giá 2m vải?","price",/chủ cửa hàng.*báo giá/i],
    ["Quote for A4 menus?","price",/quantity/i],
    ["Can you quote for printed menus?","price",/quantity/i],
  ];
  for(const [i,[input,category,expected]] of cases.entries()){
    const who="case"+i;
    expect((await hook(event(who,input))).status).toBe(200);
    await vi.waitFor(()=>expect(bot.sent.some(m=>m.chat_id==="room-"+who)).toBe(true));
    const reply=bot.sent.find(m=>m.chat_id==="room-"+who).text;
    const {tickets}=await command("sync");
    const item=tickets.find(t=>t.messages.some(m=>m.text===input));
    expect.soft(item?.topic,input).toBe(category);
    expect.soft(reply,input).toMatch(expected);
    expect.soft(reply).not.toMatch(/🤖|Bot tự động|\[Automated\]/);
    expect.soft(reply).toMatch(/\n— Ken$/u);
    if(i<2)expect.soft(reply).not.toMatch(/số lượng|ngày nào|mấy giờ|đã xác nhận|₫/i);
  }
  expect(bot.sent).toHaveLength(cases.length);
  expect((await command("sync")).orders).toHaveLength(0);
  expect((await command("report",{period:"all"})).totals.received).toBe(0);
  expect(fixture.f.generations).toHaveLength(0);
});

it("prepares automation at connection, keeps pre-price enquiries out of orders and starts on the first approved catalog",async()=>{
  fixture=await shopFixture({shop:undefined});
  const {command,call,hook,event,bot,f}=fixture;
  f.settings.zaloInboxDesk=true;
  await f.reopen();
  const {id,accountId,canPrepareSales}=await command("begin");
  expect(canPrepareSales).toBe(true);
  const setup={action:"activate",id,accountId,termsVersion,whenPriced:true,automation:true,consent:true};
  for(const bad of [{consent:false},{automation:false},{inboxOnly:true},{termsVersion:"old"},{shop:fixture.shop}])
    expect((await call({...setup,...bad})).status).toBe(409);
  const first=await command("activate",setup);
  expect(first).toMatchObject({authorization:{mode:"ready"},shop:{products:[],automatic:false},orders:[]});
  const earlier=event("late","3 cơm gà tự lấy");
  await hook(event("first","1 cơm gà tự lấy"));
  await vi.waitFor(()=>expect(bot.sent).toHaveLength(1));
  expect(bot.sent[0].text).not.toMatch(/₫|DH001/);
  const body={action:"importCatalog",firstCatalog:true,products:fixture.shop.products,fee:15000,consent:true,
    thread:first.thread,authority:first.authority,revision:first.revision};
  expect((await call({...body,products:[]})).status).toBe(400);
  expect((await call({...body,consent:false})).status).toBe(409);
  expect((await command("sync")).orders).toEqual([]);
  await f.reopen();
  const saved=await command("importCatalog",body,first);
  expect(saved).toMatchObject({authorization:{mode:"sales"},shop:{automatic:true,fee:15000},orders:[],ticketTotal:1});
  expect((await call(body)).status).toBe(409);
  expect(bot.sent).toHaveLength(1);
  await hook(earlier);
  expect((await command("sync")).orders).toEqual([]);
  await hook(event("new","2 cơm gà giao 12 Lê Lợi, Quận 1"));
  const sale=await command("sync");
  expect(sale.orders).toHaveLength(1);
  expect(sale.orders[0]).toMatchObject({id:"DH001",total:105000,phase:"quote"});
  expect((await command("report",{period:"all"})).totals.received).toBe(0);
  expect(f.generations).toHaveLength(0);
},30000);

it("keeps existing inbox-only grants until the owner approves sales and saves a priced item",async()=>{
  const {command,call,bot,f}=await open();
  const row=await command("sync");
  const product={name:"Sổ tay",price:15000,limit:14,unit:"cuốn"};
  const add={action:"addProduct",thread:row.thread,revision:row.revision,consent:true,product};
  expect((await call(add)).status).toBe(409);
  const ready=await command("startSales",{whenPriced:true,consent:true,automation:true,termsVersion,authority:row.authority},row);
  expect(ready.authorization.mode).toBe("ready");
  expect(ready.shop.products).toHaveLength(0);
  const sold=await command("addProduct",{product,consent:true},ready);
  expect(sold).toMatchObject({authorization:{mode:"sales"},shop:{products:[product],automatic:true}});
  expect(bot.sent).toHaveLength(0);
  expect(f.generations).toHaveLength(0);
});

it("does not expand an inbox grant or a pending consent to order processing on the first price list",async()=>{
  const {command,rawEvent,hook,bot,shop,f}=await open();
  async function send(customer,text){
    expect((await hook(rawEvent(customer,text))).status).toBe(200);
  }
  const last=id=>bot.sent.filter(m=>m.chat_id==="room-"+id).at(-1)?.text;
  await send("old","Chào shop");
  await vi.waitFor(()=>expect(last("old")).toContain("chuyển yêu cầu"));
  await vi.waitFor(async()=>expect((await command("sync")).queue.sent).toBe(1));
  await new Promise(resolve=>setTimeout(resolve,5));
  await send("old","Đồng ý");
  await send("old","Xin báo giá áo thun");
  await send("pending","Hello");
  await send("stopped","Dừng bot");
  await vi.waitFor(()=>expect(last("pending")).toContain("7 days"));
  const before=await command("sync");
  expect(before.tickets).toHaveLength(1);
  await command("startSales",{shop,consent:true,termsVersion,automation:true,authority:before.authority},before);
  await f.reopen();
  await send("old","2 cơm gà tự lấy");
  await send("pending","I agree");
  await send("stopped","2 cơm gà tự lấy");
  await vi.waitFor(()=>expect(last("old")).toContain("Sổ hàng"));
  expect(last("pending")).toContain("long term");
  expect(last("stopped")).toBeUndefined();
  const awaiting=await command("sync");
  expect(awaiting.tickets[0].id).toBe(before.tickets[0].id);
  expect(awaiting.orders).toHaveLength(0);
  expect((await command("report",{period:"all"})).totals.gross).toBe(0);
  const required=/“(Đồng ý [a-f0-9]{6})”/.exec(last("old"))[1];
  await send("old","Quên món");
  await vi.waitFor(()=>expect(last("old")).toContain("Đã xóa gợi ý"));
  await send("old","Đồng ý");
  await send("old","2 cơm gà tự lấy");
  expect((await command("sync")).orders).toHaveLength(0);
  await send("old",required);
  await send("old","2 cơm gà tự lấy");
  expect((await command("sync")).orders).toMatchObject([{phase:"quote",total:90000}]);
  expect(f.generations).toHaveLength(0);
},30000);

it.each([[99,125],[100,125],[120,100]])("keeps enquiries before the catalog boundary for local time %i and provider time %i",(receivedAt,timestamp)=>{
  const put=vi.fn();
  const store={inbox:{find:()=>undefined,put},cancelPending:vi.fn(),publish:vi.fn(),save:vi.fn(),enqueue:vi.fn(),record:vi.fn()};
  const book={shop:{automatic:true,products:[{name:"Cơm gà",price:45000,limit:30}],fee:0},orders:[],notes:[],seen:[]};
  const row={data:{authorization:{mode:"sales",salesAt:100},roles:{},book},endpoint:"qa"};
  shopEvents(store,()=>150,true).inbound(row,{senderId:"1",messageId:"1",timestamp,conversationId:"qa",
    text:"Đồng ý cho bot xử lý đơn: 2 cơm gà tự lấy"},receivedAt);
  expect(put).toHaveBeenCalledOnce();
  expect(book.orders).toHaveLength(0);
  expect(store.record).not.toHaveBeenCalled();
});

it.each(["asked","allowed"])("requires fresh sales disclosure for a legacy %s grant accepted after activation",state=>{
  const key=digest(JSON.stringify(["qa",JSON.stringify(["1","qa"])]));
  const grant={state,at:110,eventTime:110,expires:10000};
  const book={shop:{automatic:true,products:[{name:"Cơm gà",price:45000,limit:30}],fee:0},orders:[],notes:[],seen:[]};
  const store={cancelPending:vi.fn(),save:vi.fn(),enqueue:vi.fn(),record:vi.fn(),acknowledged:vi.fn(()=>true)};
  const row={endpoint:"qa",data:{book,grants:{[key]:grant},roles:{},authorization:{mode:"sales",salesAt:100}}};
  shopEvents(store,()=>150,true).inbound(row,{senderId:"1",messageId:"1",conversationId:"qa",
    timestamp:130,text:state==="asked"?"Đồng ý":"2 cơm gà tự lấy"},140);
  expect(store.acknowledged).not.toHaveBeenCalled();
  expect(store.enqueue.mock.calls[0][4]).toContain("Sổ hàng");
  expect(book.orders).toHaveLength(0);
  expect(store.record).not.toHaveBeenCalled();
  expect(row.data.grants[key]).not.toMatchObject({state:"allowed",scope:"sales"});
});

it("compares consent with local arrival and receipt times and re-prompts once on a delivery race",()=>{
  const store={cancelPending:vi.fn(),save:vi.fn(),enqueue:vi.fn(),acknowledged:vi.fn((_r,_id,_role,_chat,at)=>at>160)};
  const row={endpoint:"qa",data:{book:{shop:{automatic:true},orders:[],notes:[]},roles:{},authorization:{mode:"sales",salesAt:100}}};
  const events=shopEvents(store,()=>200,true);
  const send=(text,timestamp,receivedAt)=>events.inbound(row,{senderId:"1",messageId:String(timestamp),conversationId:"qa",
    timestamp,text},receivedAt);
  send("Xin chào",120,140);
  send("Đồng ý",130,170);
  send("Đồng ý",131,172);
  expect(store.enqueue).toHaveBeenCalledTimes(2);
  expect(store.enqueue.mock.calls[1][4]).toContain("Sổ hàng");
  expect(Object.values(row.data.grants)[0]).toMatchObject({state:"asked"});
  const code=/“Đồng ý ([a-f0-9]{6})”/.exec(store.enqueue.mock.calls[1][4])[1];
  send("Đồng ý",145,175);
  expect(Object.values(row.data.grants)[0]).toMatchObject({state:"asked"});
  send("Đồng ý "+code,149,180);
  expect(Object.values(row.data.grants)[0]).toMatchObject({state:"allowed",scope:"sales"});
});

it.each([
  ["Xin báo giá cà phê rang?","500g","price","chưa phải là xác nhận"],
  ["Xin báo giá áo đồng phục","50 cái","price","chưa phải là xác nhận"],
  ["Bên mình đặt lịch tư vấn ngày mai","9h30","booking","chưa được xác nhận"],
  ["Please book a table at 18:45","Friday","booking","not confirmed"],
  ["Can I get a price for notebooks?","24 pieces","price","not an order"],
])("uses details already supplied in the same private conversation for %s",async (question,answer,category,result)=>{
  const {hook,event,bot,command,f}=await open();
  for(const input of [question,answer])await hook(event("same",input));
  await vi.waitFor(()=>expect(bot.sent.at(-1)?.text).toContain(result));
  const row=await command("sync");
  expect(row.tickets[0].topic).toBe(category);
  expect(row.orders).toHaveLength(0);
  expect(f.generations).toHaveLength(0);
});
