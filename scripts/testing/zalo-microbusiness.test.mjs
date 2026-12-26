import { expect,it } from "vitest";
import { confirmation,newOrderBook,receiveOrder } from "../../shared/zalo-orders.ts";
import { zaloOrdersCommand } from "../../shared/zalo-command.mjs";
import { awaitingMoney,extraFilters,shiftTasks,pickSheet,paymentDraft } from "../../apps/ai-pilot/zalo-priorities.js";
import { catalogFor,trades } from "./zalo-vn-scenarios.mjs";

const buyer=book=>{
  let n=0;
  return text=>receiveOrder(book,{text,sender:"customer",customer:"Khách",at:++n,id:String(n)});
};
for(const trade of trades)it(trade[0]+" · đổi số lượng, giữ phí giao và vô hiệu hóa báo giá cũ",()=>{
  const b=newOrderBook(catalogFor(trade)),ask=buyer(b);
  const current=ask(trade[4]+" giao 12 Lê Lợi, Quận 1");
  const old=confirmation(current);
  const amount=current.items[0].count===2?3:2;
  const next=ask("Đổi thành "+amount+" "+trade[3]+" "+trade[1]+" nhé");
  expect(next).toMatchObject({phase:"quote",address:"12 Lê Lợi, Quận 1",total:amount*trade[2]+17000});
  expect(confirmation(next)).not.toEqual(old);
  expect(ask(old).phase).toBe("quote");
  expect(ask(confirmation(next)).phase).toBe("kitchen");
  expect(b.orders).toHaveLength(1);
  const after=ask("Thêm 1 "+trade[3]);
  expect(after.hold).toBeTruthy();
  expect(after.total).toBe(amount*trade[2]+17000);
});
it("cộng theo gam, từ chối nhầm quy cách và yêu cầu vượt tồn",()=>{
  const ask=buyer(newOrderBook(catalogFor(trades[5])));
  ask("1,5 kg xoài cát tự lấy");
  expect(ask("Thêm 250 g")).toMatchObject({phase:"quote",total:84000});
  expect(ask("Giảm còn 500g")).toMatchObject({phase:"quote",total:24000});
  for(const note of ["đổi thành 2 thùng","đổi thành 2 kg có giảm không?","thêm 1kg cho địa chỉ khác","sửa thành 2 kg 50k","thêm 1 kg và 2 kg","giảm còn 5 kg","thêm 0 kg","thêm 100kg"]){
    const order=buyer(newOrderBook(catalogFor(trades[5])));
    order("1 kg xoài cát tự lấy");
    expect(order(note).hold,note).toBeTruthy();
  }
});
it("ưu tiên hoàn tiền, không đòi lại phần đã nhận, tách lấy tại quầy và COD",()=>{
  const list=[
    {phase:"cancelled",paid:120000},{phase:"cancelled",paid:90000,refunded:true},
    {phase:"done",total:500000,paid:100000,settled:50000,id:"DH008"},{phase:"done",total:90000,settled:90000},
    {phase:"shipping",total:120000,dispatched:true},{phase:"shipping",pickup:true},{phase:"shipping",pickup:false},
    {phase:"kitchen",hold:"đổi hàng"},{phase:"quote"},{phase:"missing"}];
  expect(shiftTasks(list).map(t=>t.label)).toEqual(["Kiểm tra hoàn 120.000 ₫","Duyệt yêu cầu của khách",
    "1 đơn tự lấy · 1 đơn chờ giao","Đối soát 350.000 ₫"]);
  expect(list.filter(awaitingMoney)).toHaveLength(1);
  expect(list.filter(extraFilters.ready)).toHaveLength(2);
  expect(paymentDraft(list[2])).toContain("đã ghi nhận 150.000 ₫");
  expect(paymentDraft(list[2])).toContain("350.000 ₫");
  for(const value of [list[1],list[3],list[4],{...list[2],contactExpired:true},{...list[2],paymentReview:true}])
    expect(paymentDraft(value)).toBe("");
});
it("phiếu chung không mang tên khách, chỉ dẫn riêng, địa chỉ hoặc tiền",()=>{
  const line={phase:"kitchen",items:[{name:"Cải thìa",count:0.1,unit:"kg"}],customer:"Anh Nam",address:"12 Lê Lợi",total:10000};
  const sheet=pickSheet([{...line,id:"DH002",at:3,instruction:"Gọi 0900000000"},{...line,id:"DH001",at:1},
    {...line,id:"DH003",at:5},{...line,id:"DH004",hold:"chờ"},{...line,id:"DH005",phase:"quote"}]);
  expect(sheet).toContain("Cải thìa × 0,3 kg");
  expect(sheet.indexOf("DH001")).toBeLessThan(sheet.indexOf("DH002"));
  expect(sheet).not.toMatch(/Nam|Lợi|0900|10[.]?000|DH004|DH005|₫/);
});
it("hiểu câu hỏi công việc của chủ, giữ lệnh hủy và gửi ngoài luồng tự động",()=>{
  expect(zaloOrdersCommand("Ken ơi, hôm nay cần làm gì trên Zalo?")).toBe(true);
  expect(zaloOrdersCommand("Zalo có việc gì cần làm?")).toBe(true);
  expect(zaloOrdersCommand("hủy đơn trên Zalo")).toBe(false);
});

it("previews edited totals with integer VND, rejects fractional dong and excess deposits",async()=>{
  const {editPreview}=await import("../../apps/ai-pilot/zalo-edit-ui.js");
  const product={name:"Xoài",price:48000,limit:4,unit:"kg"};
  const q=count=>[{product,count}];
  expect(editPreview(q(1.25),15000,5000)).toEqual({total:75000,remaining:70000});
  expect(editPreview(q(1.25),0,60001)).toBeUndefined();
  expect(editPreview(q(4.1),0,0)).toBeUndefined();
  product.price=49999;
  expect(editPreview(q(.5),0,0)).toBeUndefined();
});

it("blocks a stale editor and requires confirmed stop and a fresh quote before changing prep",async()=>{
  const {shopFixture}=await import("./zalo-shop-fixture.mjs");
  const {vi}=await import("vitest");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  const {f,activate,command,hook,event}=await shopFixture();
  try{
    await activate();
    await hook(event("buyer","2 cơm gà tự lấy"));
    const read=()=>command("sync");
    const edit=(row,count,extra={})=>command("edit",{id:"DH001",orderRevision:row.orders[0].revision,orderAt:row.orders[0].at,
      authority:row.authority,items:[{name:"Cơm gà",count}],address:"",pickup:true,instruction:"",paid:0,consent:true,...extra},row);
    const first=await read();
    await edit(first,3);
    await expect(edit(first,4)).rejects.toThrow("shop_changed");
    await hook(event("buyer","Chốt DH001-2"));
    const prep=await read();
    expect(prep.orders[0]).toMatchObject({phase:"kitchen",total:135000});
    await expect(edit(prep,1)).rejects.toThrow("shop_changed");
    await expect(edit(prep,1,{stopped:true,paid:42000})).rejects.toThrow("shop_changed");
    const result=await edit(prep,1,{stopped:true});
    expect(result.orders[0]).toMatchObject({phase:"quote",total:45000});
    await hook(event("buyer","Chốt DH001-2"));
    expect((await read()).orders[0].phase).toBe("quote");
    await hook(event("buyer",confirmation(result.orders[0])));
    const last=await read();
    expect(last.orders[0].phase).toBe("kitchen");
    const shipped=await command("step",{id:"DH001",orderRevision:last.orders[0].revision,step:"ready"},last);
    await expect(edit(shipped,2,{stopped:true})).rejects.toThrow("shop_changed");
    expect(f.generations).toHaveLength(0);
  } finally{await f.close();vi.unstubAllEnvs();}
},30000);

it("counts only completed orders in sales and separates deposits, delivery collections and refunds",async()=>{
  const {shiftBalances}=await import("../../apps/ai-pilot/zalo-hub-ui.js");
  const orders=[
    {phase:"quote",total:900000},{phase:"kitchen",total:90000,paid:20000},
    {phase:"shipping",total:105000,paid:15000},{phase:"shipping",total:125000,pickup:true},
    {phase:"shipping",total:100000,hold:"review"},{phase:"cancelled",paid:60000},
    {phase:"cancelled",paid:10000,refunded:true},{phase:"done",total:200000,paid:50000,settled:35000},
    {phase:"done",total:50000,settled:50000},
  ];
  expect(shiftBalances(orders)).toEqual({completed:2,gross:250000,received:135000,due:115000,
    advances:35000,cod:90000,refund:60000});
});

it("opens the VN trading day for everyday reconciliation questions without taking an action",async()=>{
  const {zaloFinanceCommand}=await import("../../shared/zalo-command.mjs");
  const now=Date.UTC(2026,11,31,17,5);
  for(const q of ["Ken ơi, hôm nay bán được bao nhiêu?","Hôm nay ai còn nợ?","Hôm nay còn bao nhiêu tiền thu hộ?",
       "Đối soát cuối ngày","How much did I collect on Zalo today?","Who still owes me on Zalo?"])
    expect(zaloFinanceCommand(q,now),q).toEqual({period:"2027-01-01"});
  for(const q of ["Nhắn đòi nợ khách hôm nay","Hôm nay ai còn nợ thì nhắn luôn","Chốt ca ngay","Hoàn tiền Zalo"])
    expect(zaloFinanceCommand(q,now),q).toBeUndefined();
});
it("accepts the exact English confirmation shown on a shared slip, never an obsolete version",async()=>{
  const ask=buyer(newOrderBook(catalogFor(trades[0])));
  const o=ask(trades[0][4]+" giao 12 Lê Lợi, Quận 1");
  expect(ask("Confirm "+o.id+"-0").phase).toBe("quote");
  expect(ask("Confirm "+o.id+"-"+o.revision).phase).toBe("kitchen");
  const {withdrawsPermission}=await import("../../apps/ai-pilot/zalo-shop-consent.mjs");
  expect(withdrawsPermission("stop bot")).toBe(true);
  expect(withdrawsPermission("stop bot later")).toBe(false);
});
