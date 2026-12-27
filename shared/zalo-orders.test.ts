import { remindWaiting, runLunch, shiftReport, shiftText } from "./zalo-shift.ts";
import { serviceAnswer, settle } from "./zalo-orders.ts";
import { expect, it } from "vitest";
import {
  changeDestination, confirmation, demoShop, editOrder, newOrderBook, receiveOrder, reconcile, stepOrder, used,
} from "./zalo-orders.ts";
import { lunchShift, sampleMessage, supplement } from "./zalo-order-samples.ts";

it("checks availability again when pickup is selected and keeps the original reply in the journal",()=>{
  const book=newOrderBook();
  book.shop.products[0].limit=2;
  const draft=sampleMessage(book,"2 cơm gà")!;
  const other=sampleMessage(book,"1 cơm gà tự lấy")!;
  sampleMessage(book,confirmation(other),other);
  sampleMessage(book,"Pick up",draft);
  expect(draft.phase).toBe("review");
  expect(draft.hold).toContain("Không đủ");
  expect(used(book,"Cơm gà")).toBe(1);
  expect(book.notes.filter(n=>n.order===draft.id && n.to==="inbound").at(-1)?.text).toBe("Pick up");
});

it("holds a prepaid order for reconciliation if waiving delivery would overpay it",()=>{
  const book=newOrderBook();
  const order=sampleMessage(book,"1 cơm gà")!;
  expect(editOrder(book,order.id,order.revision,order.items,"",false,"",60000)).toBe(true);
  sampleMessage(book,"Pickup",order);
  expect(order).toMatchObject({phase:"review",paymentReview:true,pickup:false,total:60000,paid:60000});
  expect(book.notes.some(n=>n.to==="kitchen")).toBe(false);
});

it("routes 100 distinct customers through the lunch queue with traceable handoffs and no duplicate work",()=>{
  const book=lunchShift();
  const count=(phase:string)=>book.orders.filter(o=>o.phase===phase).length;
  expect(new Set(book.orders.map(o=>o.sender)).size).toBe(100);
  expect(["missing","review","quote","kitchen","shipping","done"].map(count)).toEqual([30,10,10,30,10,10]);
  for(const order of book.orders){
    if (order.phase==="missing") sampleMessage(book,supplement(book,order),order);
    if (order.phase==="quote") sampleMessage(book,confirmation(order),order);
  }
  expect(count("kitchen")).toBe(70);
  const tickets=book.notes.filter(n=>n.to==="kitchen");
  expect(tickets).toHaveLength(90);
  expect(new Set(tickets.map(n=>n.order)).size).toBe(90);
  expect(tickets.every(n=>!n.text.includes("Đường mẫu"))).toBe(true);
  expect(book.notes.filter(n=>n.to==="driver")).toHaveLength(20);
  for(const key of book.seen){
    const [sender,id]=JSON.parse(key);
    receiveOrder(book,{sender,id,customer:"repeat",text:"Hủy",at:10000});
  }
  expect(book.duplicates).toBe(220);
  expect(count("cancelled")).toBe(0);
});

it("ignores stale messages, foreign confirmations and stale UI actions",()=>{
  const b=newOrderBook();
  const a=sampleMessage(b,"1 cơm gà tự lấy")!;
  const c=sampleMessage(b,"1 cơm chay tự lấy")!;
  receiveOrder(b,{sender:c.sender,id:"stale",customer:c.customer,text:"Hủy",at:1});
  expect(b.stale).toBe(1);
  const old=confirmation(c);
  sampleMessage(b,confirmation(a),c);
  expect(c.phase).toBe("quote");
  expect(editOrder(b,c.id,c.revision,[{name:"Cơm chay",count:2,price:35000}],"",true)).toBe(true);
  sampleMessage(b,old,c);
  expect(c.phase).toBe("quote");
  const code=confirmation(c);
  sampleMessage(b,code,c);sampleMessage(b,code,c);
  expect(b.notes.filter(n=>n.to==="kitchen")).toHaveLength(1);
  expect(c.total).toBe(70000);
  const revision=c.revision;
  expect(stepOrder(b,c.id,revision,"ready")).toBe(true);
  expect(stepOrder(b,c.id,revision,"delivered")).toBe(false);
  expect(stepOrder(b,c.id,c.revision,"delivered")).toBe(true);
  expect(b.notes.some(n=>n.to==="driver")).toBe(false);
  sampleMessage(b,code,c);
  expect(b.orders).toHaveLength(2);
});

it("asks only for missing fields and uses shop prices even after price questions",()=>{
  const b=newOrderBook();
  const o=sampleMessage(b,"Cơm gà, giao 12 Lê Lợi, Quận 1")!;
  expect(o.question).toContain("số lượng");
  expect(o.question).not.toContain("địa chỉ");
  sampleMessage(b,"hai phần nhé",o);
  expect(o.total).toBe(105000);
  const code=confirmation(o);
  sampleMessage(b,"Cơm gà bao nhiêu một phần, có tính phí giao không?",o);
  expect(b.notes.at(-1)?.text).toContain("45.000");
  expect(confirmation(o)).toBe(code);
  sampleMessage(b,"giao 20 Lê Lợi",o);
  sampleMessage(b,code,o);
  expect(o.phase).toBe("review");
  const p=sampleMessage(b,"hai cơm gà, một trà tắc, ship 32 Đường Mẫu")!;
  expect(p.total).toBe(120000);
  expect(p.phase).toBe("quote");
});

it.each(["2 cơm gà, giao Quận 1","1 cơm gà giao 12","1 cơm gà giao 4 phường 5","2 cơm gà, giao Q1"])("requires delivery details for %s",text=>{
  const b=newOrderBook(),o=sampleMessage(b,text)!;
  expect(o.phase).toBe("missing");
  expect(o.question).toContain("số nhà");
  sampleMessage(b,"12 Lê Lợi",o);
  expect(o.phase).toBe("quote");
});

it.each(["1 cơm gà giá 5k tự lấy","1 cơm gà dị ứng tự lấy","1 cơm gà và 2 bún chả tự lấy","100 cơm gà","0 cơm gà","2 cơm gà + cơm gà","2 cơm gà giao 12 Lê Lợi sau 12h","1 cơm gà tự lấy giao 12 Lê Lợi"])("holds exceptions for the owner: %s",text=>{
  const b=newOrderBook(),o=sampleMessage(b,text)!;
  expect(o.phase).toBe("review");
  expect(b.notes.some(n=>n.to==="customer" || n.to==="kitchen")).toBe(false);
});

it("prevents overselling the last item and refuses unknown or fabricated unit prices",()=>{
  const shop=demoShop();shop.products[0].limit=1;shop.products[1].price=0;
  const b=newOrderBook(shop);
  const a=sampleMessage(b,"1 cơm gà tự lấy")!, c=sampleMessage(b,"1 cơm gà tự lấy")!;
  sampleMessage(b,confirmation(a),a);sampleMessage(b,confirmation(c),c);
  expect(a.phase).toBe("kitchen");expect(c.phase).toBe("review");expect(used(b,"Cơm gà")).toBe(1);
  const d=sampleMessage(b,"1 cơm sườn tự lấy")!;
  expect(d.hold).toContain("giá");
  expect(editOrder(b,d.id,d.revision,[{name:"Cơm sườn",count:1,price:1}],"",true)).toBe(false);
  expect(stepOrder(b,a.id,a.revision,"cancel")).toBe(true);
  expect(used(b,"Cơm gà")).toBe(0);
});

it("requires verification for payment claims and never forwards the old address or kitchen instructions to the driver",()=>{
  const b=newOrderBook(),o=sampleMessage(b,"2 cơm gà không hành giao 12 Lê Lợi")!;
  expect(o.hold).toBeTruthy();
  expect(editOrder(b,o.id,o.revision,o.items,o.address,false,"Không hành")).toBe(true);
  sampleMessage(b,confirmation(o),o);
  expect(b.notes.find(n=>n.to==="kitchen")?.text).toContain("Không hành");
  sampleMessage(b,"Tôi đã chuyển khoản đủ",o);
  expect(stepOrder(b,o.id,o.revision,"ready")).toBe(false);
  expect(stepOrder(b,o.id,o.revision,"resume")).toBe(false);
  expect(reconcile(b,o.id,o.revision,90000)).toBe(true);
  sampleMessage(b,"đổi sang 99 Đường Mẫu",o);
  expect(changeDestination(b,o.id,o.revision,"99 Đường Mẫu")).toBe(true);
  expect(stepOrder(b,o.id,o.revision,"ready")).toBe(false);
  sampleMessage(b,confirmation(o),o);
  expect(stepOrder(b,o.id,o.revision,"ready")).toBe(true);
  const tickets=b.notes.filter(n=>n.to==="driver");
  expect(tickets).toHaveLength(1);
  expect(tickets[0].text).toBe("DH001 · 99 Đường Mẫu · Thu hộ 15.000 ₫");
  expect(b.notes.filter(n=>n.to==="kitchen")).toHaveLength(1);
});

it("handles customer cancellation or manual mode and fails closed on invalid shop settings",()=>{
  const b=newOrderBook({...demoShop(),automatic:false});
  const o=sampleMessage(b,"1 cơm gà tự lấy")!;
  expect(o.phase).toBe("review");
  sampleMessage(b,"Hủy",o);
  expect(o.phase).toBe("cancelled");
  expect(()=>newOrderBook({...demoShop(),fee:-1})).toThrow();
  expect(()=>newOrderBook({...demoShop(),driver:demoShop().kitchen})).toThrow();
});

it("answers menu, stock, fee and progress questions without changing or repeating the order",()=>{
  const b=newOrderBook();
  expect(serviceAnswer(b,"Menu")).toContain("Cơm gà 45.000");
  expect(serviceAnswer(b,"Phí ship bao nhiêu?")).toContain("15.000");
  const o=sampleMessage(b,"1 cơm gà tự lấy")!;
  sampleMessage(b,confirmation(o),o);
  sampleMessage(b,"Đơn của mình đến đâu rồi?",o);
  expect(b.notes.at(-1)?.text).toContain("Đang chuẩn bị");
  expect(o.hold).toBe("");
  expect(b.notes.filter(n=>n.to==="kitchen")).toHaveLength(1);
  expect(serviceAnswer(b,"còn cơm gà không")).toContain("45.000");
});

it("separates delivery from settlement, keeps the kitchen list private, and never chases a customer twice",()=>{
  const b=lunchShift();
  const previous=shiftReport(b);
  expect(previous).toMatchObject({goods:795000,fees:150000,gross:945000,unsettled:945000,verified:0,cod:1080000});
  expect(shiftText(b,"kitchen")).not.toContain("Đường mẫu");
  expect(shiftText(b,"delivery")).not.toContain("Cơm");
  expect(remindWaiting(b)).toBe(40);expect(remindWaiting(b)).toBe(0);
  expect(runLunch(b)).toBe(400);expect(runLunch(b)).toBe(0);
  const r=shiftReport(b);
  expect(r).toMatchObject({gross:9225000,goods:7875000,fees:1350000,unsettled:9225000,cod:0,messages:610});
  expect(r.finished).toHaveLength(90);expect(r.review).toHaveLength(10);
  const first=r.unpaid[0];
  expect(settle(b,first,1)).toBe(false);expect(settle(b,first,first.total)).toBe(true);
  expect(settle(b,first,first.total)).toBe(false);
  expect(shiftReport(b).unsettled).toBe(r.gross-first.total);
  const manual=sampleMessage(b,"1 cơm gà tự lấy")!;
  expect(runLunch(b)).toBe(0);
  expect(manual.phase).toBe("quote");
});

it("distinguishes preparation instructions from addresses and preserves gram-scale packaging totals",()=>{
  const order=(text:string)=>receiveOrder(newOrderBook({...demoShop(),fee:0,products:[
    {name:"Cacao",price:80000,unit:"kg",limit:10},{name:"Cơm gà",price:45000,limit:10},
  ]}),{sender:"tester",id:"1",at:1,customer:"Test",text});
  for(const detail of ["bỏ đậu phộng","xin bỏ trứng","nhớ bỏ mè giúp em","để nước sốt riêng","bọc kỹ giúp mình"])
    expect(order("2 cơm gà giao 12 Lê Lợi, "+detail)?.hold,detail).toBeTruthy();
  expect(order("2 cơm gà giao 12 Lê Lợi, Phường Bến Nghé, Quận 1, TP.HCM")).toMatchObject({phase:"quote",total:90000});
  const bags=order("Cho mình 3 túi cacao, mỗi túi 125g, giao 12 Lê Lợi");
  expect(bags).toMatchObject({phase:"quote",total:30000,items:[{count:0.375}]});
});

it("lets an owner cancel a refused pickup without recording a sale",()=>{
  const b=newOrderBook(demoShop());
  const o=receiveOrder(b,{sender:"buyer",id:"1",at:1,customer:"Test",text:"2 cơm gà tự lấy"})!;
  receiveOrder(b,{sender:"buyer",id:"2",at:2,customer:"Test",text:confirmation(o)});
  expect(stepOrder(b,o.id,o.revision,"ready")).toBe(true);
  expect(stepOrder(b,o.id,o.revision,"cancel")).toBe(true);
  expect(o.phase).toBe("cancelled");
});

it("distinguishes a cup of tea from a deposit without trusting payment claims",()=>{
  const tea=(text:string)=>sampleMessage(newOrderBook({...demoShop(),products:[{name:"Trà",unit:"cốc",price:23000,limit:10}]}),text);
  for(const input of ["4 cốc trà tự lấy","4 CỐC TRÀ TỰ LẤY".normalize("NFD")])
    expect(tea(input)).toMatchObject({phase:"quote",total:92000});
  for(const input of ["4 cốc trà tự lấy, đã cọc 20k","4 coc tra tu lay","4 cọc trà tự lấy","4 cốc trà đã chuyển khoản"])
    expect(tea(input)).toMatchObject({paymentReview:true,phase:"review"});
});
