import { remindWaiting, runLunch, shiftReport, shiftText } from "./zalo-shift.ts";
import { collection, serviceAnswer, settle } from "./zalo-orders.ts";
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

it.each(["1 cơm gà giao 12 Lê Lợi","1 cơm gà tự lấy"])("reconciles a deposit before reducing a draft total · %s",text=>{
  const b=newOrderBook(),o=sampleMessage(b,"3 cơm gà")!;
  expect(editOrder(b,o.id,o.revision,o.items,"",false,"",130000)).toBe(true);
  sampleMessage(b,text,o);
  expect(o).toMatchObject({phase:"review",paymentReview:true,items:[{count:3}],total:150000,paid:130000,pickup:false,address:""});
  sampleMessage(b,confirmation(o),o);
  expect(stepOrder(b,o.id,o.revision,"ready")).toBe(false);
  expect(b.notes.some(n=>n.to==="driver" || n.to==="kitchen" || n.text.includes("-70.000"))).toBe(false);
});

it("allows a revised total that still covers the deposit and sends the exact balance to the driver",()=>{
  const b=newOrderBook(),o=sampleMessage(b,"3 cơm gà")!;
  expect(editOrder(b,o.id,o.revision,o.items,"",false,"",40000)).toBe(true);
  sampleMessage(b,"1 cơm gà giao 12 Lê Lợi",o);
  expect(o).toMatchObject({phase:"quote",total:60000,paid:40000});
  sampleMessage(b,confirmation(o),o);
  expect(stepOrder(b,o.id,o.revision,"ready")).toBe(true);
  expect(b.notes.find(n=>n.to==="driver")?.text).toContain("Thu hộ 20.000 ₫");
});

it("blocks already stored overpaid quotes and handoffs until reconciled",()=>{
  const b=newOrderBook(),o=sampleMessage(b,"1 cơm gà giao 12 Lê Lợi")!;
  o.paid=130000;
  sampleMessage(b,confirmation(o),o);
  expect(o).toMatchObject({phase:"review",paymentReview:true});
  const old=sampleMessage(b,"1 cơm gà giao 12 Lê Lợi")!;
  sampleMessage(b,confirmation(old),old);
  old.paid=130000;
  expect(stepOrder(b,old.id,old.revision,"ready")).toBe(false);
  expect(collection(old)).not.toContain("Thu hộ");
  expect(b.notes.some(n=>n.to==="driver")).toBe(false);
});

it.each(["2 ga 1 suon","2 ga nuong","2 cmo ga","2 ga 1suon","2 bánh mì","2 nước ngọt","2 bun cha","2 ca phe den"])("does not silently accept a possible item as a delivery address · %s",text=>{
  const b=newOrderBook(),o=sampleMessage(b,"1 com chay")!;
  sampleMessage(b,text,o);
  expect(o.address).toBe("");
  expect(["missing","review"]).toContain(o.phase);
  sampleMessage(b,confirmation(o),o);
  expect(b.notes.some(n=>n.to==="kitchen")).toBe(false);
});

it.each(["kiêng đậu phộng","kieng lac","ko hành","ko lấy nữa","k lấy nữa","k hanh","trừ lạc","tránh đậu phộng"])("keeps a note or cancellation out of the delivery address · %s",note=>{
  for(const separate of [false,true]){
    const b=newOrderBook(),address="12 Lê Lợi "+note;
    const o=sampleMessage(b,separate?"2 cơm gà":"2 cơm gà giao "+address)!;
    if(separate)sampleMessage(b,address,o);
    expect(o).toMatchObject({address:"",phase:"review"});
    sampleMessage(b,confirmation(o),o);
    expect(b.notes.some(n=>n.to==="kitchen" || n.to==="driver")).toBe(false);
  }
});

it.each(["2 ngày nữa","12 trưa nhé","12 Lê Lợi k hạt điều","12 Lê Lợi bé dịứng tôm","12 Lê Lợi 2 kem dừa",
  "12 Lê Lợi bo trung","12 Lê Lợi tổng bn","12 Lê Lợi khỏi ship","12 Lê Lợi 1 coca nha",
  "12 Lê Lợi em ăn chay","12 Lê Lợi chay thôi","12 Lê Lợi bé dị ứg tôm"])(
  "blocks unverified timing, notes and extras in a delivery address · %s",address=>{
    const b=newOrderBook(),o=sampleMessage(b,"1 cơm gà giao "+address)!;
    expect(o).toMatchObject({phase:"review",address:""});
    sampleMessage(b,confirmation(o),o);
    expect(b.notes.some(n=>n.to==="kitchen" || n.to==="driver")).toBe(false);
  });

it.each(["2 cơm gà tỏi tự lấy","2 com ga toi tu lay","2 cơm gà tỏi mình ghé lấy"])("keeps the product suffix at pickup · %s",text=>{
  const b=newOrderBook();
  b.shop.products.push({name:"Cơm gà tỏi",price:65000,limit:20});
  expect(sampleMessage(b,text)).toMatchObject({phase:"quote",pickup:true,items:[{name:"Cơm gà tỏi",count:2}],total:130000});
  expect(sampleMessage(b,"2 cơm gà tôi tự lấy")).toMatchObject({phase:"quote",total:90000});
});

it.each([["Nấm xào","Nấm xào tỏi"],["Ba chỉ","Ba chỉ nướng"],["Ba chỉ","Cơm ba chỉ"]])("asks for quantity on a shortened name · %s",(short,name)=>{
  const b=newOrderBook();
  b.shop.products.push({name,price:60000,limit:20});
  const draft=sampleMessage(b,short+" tự lấy")!;
  expect(draft).toMatchObject({phase:"missing",items:[{name,count:0}]});
  sampleMessage(b,"2",draft);
  expect(draft).toMatchObject({phase:"quote",total:120000});
});

it.each([["Nấm xào",60000,"60.000"],["Ba rọi nướng",55000,"55.000"]] as const)(
  "treats the complete menu label as a name rather than a spoken count · %s",(name,price,label)=>{
    const b=newOrderBook();
    b.shop.products.push({name,price,limit:100});
    expect(serviceAnswer(b,name+" giá bao nhiêu?")).toContain(label);
    const incomplete=sampleMessage(b,name+" tự lấy")!;
    expect(incomplete).toMatchObject({phase:"missing",total:0,items:[{name,count:0}]});
    expect(sampleMessage(b,"2 "+name+" tự lấy")).toMatchObject({phase:"quote",total:price*2});
    expect(sampleMessage(b,"năm trà tắc tự lấy")).toMatchObject({phase:"quote",total:75000});
  });

it.each(["102A Lý Tự Trọng","9 Ly Thuong Kiet","15 Phan Xích Long","22 Phan Đình Phùng, Quận 1"])(
  "distinguishes a street name from units of measure · %s",address=>{
    for(const separate of [true,false]){
      const b=newOrderBook(),o=sampleMessage(b,separate?"1 cơm gà":"1 cơm gà giao "+address)!;
      if(separate)sampleMessage(b,address,o);
      expect(o).toMatchObject({phase:"quote",address,total:60000});
    }
  });

it("accepts a numbered street when a different product contains the word Đường",()=>{
  const b=newOrderBook(),o=sampleMessage(b,"1 com chay")!;
  b.shop.products.push({name:"Đường phèn",unit:"kg",price:22000,limit:10});
  sampleMessage(b,"12 Đường 3 Tháng 2",o);
  expect(o).toMatchObject({phase:"quote",address:"12 Đường 3 Tháng 2"});
});

it.each(["2 gói","2goi","hai gói","2 chai"])("preserves the customer's explicit package unit across messages · %s",text=>{
  const b=newOrderBook({...demoShop(),products:[{name:"Xoài",price:45000,unit:"kg",limit:20}]});
  const o=sampleMessage(b,text)!;
  sampleMessage(b,"xoài tự lấy",o);
  expect(o.phase).toBe("review");
  expect(o.total).toBe(0);
  expect(b.notes.some(n=>n.to==="kitchen")).toBe(false);
});

it("carries compatible units forward and refuses to convert bottles into glasses",()=>{
  const b=newOrderBook({...demoShop(),products:[{name:"Nước cam",price:30000,unit:"ly",limit:10}]});
  const wrong=sampleMessage(b,"2 chai")!,right=sampleMessage(b,"2 ly")!;
  sampleMessage(b,"Nước cam tự lấy",wrong);
  sampleMessage(b,"Nước cam tự lấy",right);
  expect(wrong.phase).toBe("review");
  expect(right).toMatchObject({phase:"quote",total:60000,items:[{count:2,unit:"ly"}]});
});

it.each(["Combo A","Combo Nhà"])("keeps product names ending in a possible chat particle · %s",name=>{
  const b=newOrderBook({...demoShop(),products:[{name:"Combo",price:50000,limit:10},{name,price:100000,limit:10}]});
  expect(serviceAnswer(b,"Giá 2 "+name)).toContain("200.000");
  expect(sampleMessage(b,"cho e 2 "+name+" tự lấy")).toMatchObject({phase:"quote",total:200000,items:[{name,count:2}]});
  expect(sampleMessage(b,"2 "+name+" nhé giao 12 Lê Lợi")).toMatchObject({phase:"quote",total:215000,items:[{name,count:2}]});
  const plain=sampleMessage(b,"2 Combo tự lấy")!;
  sampleMessage(b,"thêm 1 "+name,plain);
  expect(plain).toMatchObject({phase:"review",items:[{name:"Combo",count:2}]});
  const variant=sampleMessage(b,"2 "+name+" tự lấy")!;
  sampleMessage(b,"thêm 1 "+name+" nhé",variant);
  expect(variant).toMatchObject({phase:"quote",total:300000,items:[{name,count:3}]});
});

it("distinguishes a polite ạ from the actual product code A in the same menu",()=>{
  const b=newOrderBook({...demoShop(),products:[{name:"Combo",price:50000,limit:10},{name:"Combo A",price:100000,limit:10}]});
  expect(serviceAnswer(b,"Giá 2 Combo ạ?")).toContain("100.000");
  const o=sampleMessage(b,"2 Combo ạ tự lấy".normalize("NFD"))!;
  expect(o).toMatchObject({phase:"quote",total:100000,items:[{name:"Combo",count:2}]});
  sampleMessage(b,"thêm 1 Combo ạ",o);
  expect(o).toMatchObject({phase:"quote",total:150000,items:[{name:"Combo",count:3}]});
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
  expect(bags).toMatchObject({phase:"quote",total:30000,items:[{count:0.375}],instruction:"Chia 3 túi × 125g"});
  expect(order("2 cơm gà giao 12 Lê Lợi 1 trà")?.phase).toBe("review");
  const b=newOrderBook({...demoShop(),products:[{name:"Gạo thơm",price:20000,unit:"kg",limit:20}]});
  const send=(id:number,text:string)=>receiveOrder(b,{sender:"buyer",id:String(id),at:id,customer:"Test",text})!;
  const rice=send(1,"2 tui gao thom, moi tui 250g tu lay");
  expect(rice).toMatchObject({phase:"quote",pickup:true,total:10000,instruction:"Chia 2 túi × 250g"});
  send(2,confirmation(rice));
  expect(b.notes.filter(n=>n.to==="kitchen").map(n=>n.text).join(" ")).toContain("Chia 2 túi × 250g");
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

it.each([
  ["cho e 2 ga tu lay","Cơm gà",2,90000],
  ["cho mik 2 suat com ga nha, minh qua lay","Cơm gà",2,90000],
  ["lay giup e 1 suon mang ve","Cơm sườn",1,50000],
  ["2com ga tu lay","Cơm gà",2,90000],
  ["2ga tu lay","Cơm gà",2,90000],
  ["gà 2 phần tự lấy","Cơm gà",2,90000],
  ["e lay 3 phan chay nhe tu lay","Cơm chay",3,105000],
])("reads chat shorthand without committing a sale · %s",(text,name,count,total)=>{
  const b=newOrderBook();
  const o=sampleMessage(b,text)!;
  expect(o).toMatchObject({phase:"quote",items:[{name,count}],pickup:true,total});
  expect(o.question).toContain(name);
  expect(b.notes[0].text).toBe(text);
  expect(b.notes.some(n=>n.to==="kitchen")).toBe(false);
});

it("keeps a short product request attached to its quantity and the original address",()=>{
  const b=newOrderBook();
  b.shop.products.push({name:"Cơm gà nướng",price:55000,limit:8});
  const o=sampleMessage(b,"cho e 2 ga ship 12 Lê Lợi, Quận 1")!;
  expect(o).toMatchObject({phase:"missing",total:0,loose:2,items:[],address:"12 Lê Lợi, Quận 1"});
  expect(o.question).toContain("Cơm gà nướng");
  expect(o.question).toContain("Cơm gà");
  sampleMessage(b,"nuong",o);
  expect(o).toMatchObject({phase:"quote",items:[{name:"Cơm gà nướng",count:2}],total:110000+b.shop.fee});
  sampleMessage(b,confirmation(o),o);
  expect(b.notes.filter(n=>n.to==="kitchen")).toHaveLength(1);
});

it.each(["nhiều đường","tach dau phong","dị-ứng lạc","di‑ung lac","ít đường","it da"])("holds a second request after the address: %s",extra=>{
  const b=newOrderBook();
  b.shop.products.push({name:"Trà sữa",price:30000,unit:"ly",limit:20});
  const o=sampleMessage(b,"1 tra sua it da giao 12 Le Loi "+extra)!;
  expect(o.phase).toBe("review");
  sampleMessage(b,confirmation(o),o);
  expect(b.notes.some(n=>n.to==="kitchen")).toBe(false);
});

it.each(["12 Lý Tự Trọng","12 Phan Xích Long"])("keeps a drink request and a complete street name: %s",address=>{
  const b=newOrderBook();
  b.shop.products.push({name:"Trà sữa",price:30000,unit:"ly",limit:20});
  expect(sampleMessage(b,"1 trà sữa ít đá giao "+address)).toMatchObject({phase:"quote",address,instruction:"Ít đá"});
});

it("keeps the drink note in the quote and the confirmed preparation slip",()=>{
  const b=newOrderBook();
  b.shop.products.push({name:"Bạc xỉu",price:27000,unit:"ly",limit:20});
  const o=sampleMessage(b,"1 bac xiu it da")!;
  expect(o).toMatchObject({phase:"missing",instruction:"Ít đá",items:[{name:"Bạc xỉu",count:1}]});
  sampleMessage(b,"minh ghe lay nha",o);
  expect(o.phase).toBe("quote");
  expect(o.question).toContain("Ít đá");
  sampleMessage(b,confirmation(o),o);
  expect(b.notes.find(n=>n.to==="kitchen")?.text).toContain("Ít đá");
});

it("quotes shortened names for enquiries, handles multiple lines and keeps item variants distinct",()=>{
  const b=newOrderBook();
  expect(serviceAnswer(b,"cho e hoi 2 ga bn tien?")).toContain("90.000");
  expect(b.orders).toHaveLength(0);
  const short=sampleMessage(b,"cho e ga")!;
  expect(short).toMatchObject({phase:"missing",items:[{name:"Cơm gà",count:0}]});
  expect(short.question).toContain("số lượng");
  expect(sampleMessage(b,"cho e 2 ga 1 suon tu lay")).toMatchObject({phase:"quote",total:140000});
  const o=sampleMessage(b,"cho e 2 ga + 1 suon tu lay")!;
  expect(o).toMatchObject({phase:"quote",total:140000,items:[{name:"Cơm gà",count:2},{name:"Cơm sườn",count:1}]});
  b.shop.products.push({name:"Áo thun size L",unit:"áo",price:120000,limit:2});
  expect(sampleMessage(b,"2 ao thun tu lay")?.phase).not.toBe("quote");
});

it.each(["2 ga khong hanh","ko lay 2 ga","2 ga ck roi","2 ga 35k","2 ga di ung lac","2 ga hay suon","2 ga 1 mon la","2 ga ?","2 ga size S","2 ga them 1","2 ga it da"])("never guesses when chat text has an unhandled instruction · %s",text=>{
  const b=newOrderBook();
  const o=sampleMessage(b,text+" tu lay")!;
  expect(["missing","review"]).toContain(o.phase);
  expect(b.notes.some(n=>n.to==="kitchen")).toBe(false);
});

it("asks for the missing amount on a bare menu fragment and retains the drink note across turns",()=>{
  const b=newOrderBook();
  b.shop.products.push({name:"Cà phê sữa đá",price:25000,unit:"ly",limit:8});
  const o=sampleMessage(b,"cf sua da it da")!;
  expect(o).toMatchObject({phase:"missing",instruction:"Ít đá",items:[{name:"Cà phê sữa đá",count:0}],total:0});
  expect(o.question).toContain("số lượng");
  sampleMessage(b,"2 ly",o);
  sampleMessage(b,"e ghe lay",o);
  expect(o).toMatchObject({phase:"quote",total:50000,pickup:true});
  expect(o.question).toContain("Ít đá");
  expect(b.notes.some(n=>n.to==="kitchen")).toBe(false);
});

it("asks which item and how many when the first message lacks both",()=>{
  const b=newOrderBook();
  const o=sampleMessage(b,"com")!;
  expect(o).toMatchObject({phase:"missing",total:0,items:[]});
  expect(o.question).toContain("Cơm gà");
  expect(o.question).toContain("số lượng");
  expect(o.question).not.toContain("undefined");
  sampleMessage(b,"ga",o);
  expect(o).toMatchObject({phase:"missing",items:[{name:"Cơm gà",count:0}]});
  sampleMessage(b,"2 tu lay",o);
  expect(o).toMatchObject({phase:"quote",total:90000});
});

it.each(["cho a 2ga 1suon minh ghe lay","2ga 1suon, minh tu lay","2 ga 1 suon tu lay"])("separates compact chat lines with explicit counts · %s",text=>{
  expect(sampleMessage(newOrderBook(),text)).toMatchObject({phase:"quote",total:140000,items:[{name:"Cơm gà",count:2},{name:"Cơm sườn",count:1}]});
});

it.each(["ga","mon nao cung dc","suon","3 nuong","nuong va ga","khong lay nua"])("asks the owner instead of routing a conflicting answer · %s",reply=>{
  const b=newOrderBook();
  b.shop.products.push({name:"Cơm gà nướng",price:55000,limit:8});
  const o=sampleMessage(b,"cho e 2 ga tu lay")!;
  expect(o.phase).toBe("missing");
  expect(o.question).toContain("Cơm gà nướng");
  expect(b.notes.some(n=>n.to==="owner")).toBe(false);
  sampleMessage(b,reply,o);
  expect(o).toMatchObject({phase:"review",total:0});
  expect(b.notes.find(n=>n.to==="owner")?.text).toContain("Cơm gà nướng");
  sampleMessage(b,confirmation(o),o);
  expect(o.phase).toBe("review");
  expect(b.notes.some(n=>n.to==="kitchen"||n.to==="driver")).toBe(false);
});

it.each([["cmo ga","Đúng rồi"],["coom ga","dung roi"],["com ag","Đúng"]])("asks about %s before pricing and still needs a fresh order confirmation",(typo,reply)=>{
  const b=newOrderBook();
  const o=sampleMessage(b,"cho e 2 "+typo+" tu lay")!;
  expect(o).toMatchObject({phase:"missing",items:[],total:0,loose:2,pickup:true});
  expect(o.question).toContain("(Mình hiểu “"+typo+"” là “Cơm gà”.)");
  expect(o.question).not.toContain("Chốt");
  const old=confirmation(o);
  sampleMessage(b,reply,o);
  expect(o).toMatchObject({phase:"quote",total:90000,items:[{name:"Cơm gà",count:2}]});
  sampleMessage(b,old,o);
  expect(o.phase).toBe("quote");
  expect(b.notes.at(-1)).toMatchObject({to:"customer",text:expect.stringContaining(confirmation(o))});
  expect(b.notes.some(n=>n.to==="kitchen")).toBe(false);
  sampleMessage(b,confirmation(o),o);
  expect(b.notes.filter(n=>n.to==="kitchen")).toHaveLength(1);
});
it.each(["dừng","đừng","dung","không","ok","đúng nhưng 3 phần"])("does not turn %s into consent to a guessed name",answer=>{
  const b=newOrderBook(),o=sampleMessage(b,"2 cmo ga tu lay")!;
  sampleMessage(b,answer,o);
  expect(o).toMatchObject({phase:"review",total:0});
  expect(b.notes.some(n=>n.to==="owner")).toBe(true);
  expect(b.notes.some(n=>n.to==="kitchen")).toBe(false);
});
it("does not guess numeric product codes, modifiers, allergies or change a price enquiry into an order",()=>{
  const b=newOrderBook();
  b.shop.products.push({name:"Áo thun size XL",unit:"áo",price:90000,limit:6},{name:"Sổ A4",price:25000,limit:20});
  for(const text of ["2 ao thnu size XL","2 so A5","2 com ag di ung lac","2 cmo ga k ot","2 cmo ga ck roi"]){
    const o=sampleMessage(b,text+" tu lay")!;
    expect(o.phase).toBe("review");
    expect(o.spelling).toBeUndefined();
  }
  const fresh=newOrderBook();
  expect(serviceAnswer(fresh,"2 cmo ga bn tien?")).toContain("(Mình hiểu “cmo ga” là “Cơm gà”.)");
  expect(fresh.orders).toEqual([]);
});

it.each(["1 cơm gà no pickup","1 cơm gà pickup?","1 cơm gà giao 12 Lê Lợi, pickup","1 cơm gà pickup or delivery","1 cơm gà đã ck pickup","1 cơm gà pickup, I already paid"])(
  "never treats an unclear pickup or a payment statement as an agreed pickup · %s",text=>{
    const b=newOrderBook();
    const o=sampleMessage(b,text)!;
    expect(o.phase).not.toBe("quote");
    expect(o.pickup).toBe(false);
    expect(used(b,"Cơm gà")).toBe(0);
  });

it("keeps a catalog suffix named Pickup instead of quoting the shorter item",()=>{
  const b=newOrderBook();
  b.shop.products.push({name:"Cơm gà Pickup",price:70000,limit:5});
  const o=sampleMessage(b,"1 cơm gà pickup")!;
  expect(o).toMatchObject({phase:"missing",pickup:false,items:[{name:"Cơm gà Pickup",price:70000}]});
});

it.each(["2 Pizza Pickup","3 Pizza Pick up","12 Pizza Pick-up"])("asks for the quantity of the full product name · %s",name=>{
  const b=newOrderBook();
  b.shop.products.push({name:"Pizza",price:50000,limit:20},{name,price:84000,limit:5});
  const o=sampleMessage(b,name)!;
  expect(o).toMatchObject({phase:"missing",pickup:false,total:0,items:[{name,count:0,price:84000}]});
  expect(o.question).toContain("số lượng");
  expect(sampleMessage(b,"1 Pizza pickup")).toMatchObject({phase:"quote",pickup:true,total:50000,replyLanguage:"en"});
});

it.each(["da","Vang!","da vang","vang a","dạ","vâng","Cám ơn","CÁM ƠN shop!".normalize("NFD"),"cam on"])("accepts short acknowledgements throughout fulfilment · %s",text=>{
  const b=newOrderBook();
  const o=sampleMessage(b,"1 cơm gà giao 12 Lê Lợi")!;
  sampleMessage(b,confirmation(o),o);
  sampleMessage(b,text,o);
  expect(o).toMatchObject({phase:"kitchen",hold:""});
  stepOrder(b,o.id,o.revision,"ready");
  sampleMessage(b,text,o);
  expect(o).toMatchObject({phase:"shipping",hold:""});
  stepOrder(b,o.id,o.revision,"delivered");
  expect(sampleMessage(b,text,o)).toBeUndefined();
  expect(b.orders).toMatchObject([{phase:"done"}]);
});

it("keeps an English pickup complete when the customer thanks the shop",()=>{
  const b=newOrderBook();
  b.shop.products[0].unit="suất";
  const o=sampleMessage(b,"2 cơm gà pickup")!;
  expect(o.question).toContain("2 portions × Cơm gà · Pickup · Total 90,000 VND");
  sampleMessage(b,"Confirm DH001-1",o);
  stepOrder(b,o.id,o.revision,"ready");
  stepOrder(b,o.id,o.revision,"delivered");
  for(const text of ["Thanks!","Cảm ơn shop!","👍","OK ạ"])expect(sampleMessage(b,text,o)).toBeUndefined();
  expect(b.orders).toMatchObject([{phase:"done",total:90000}]);
});
