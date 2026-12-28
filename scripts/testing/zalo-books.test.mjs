import {afterEach,beforeEach,expect,it,vi} from "vitest";
import * as X from "xlsx";
import {zaloReportCommand} from "../../shared/zalo-command.mjs";
import {readPriceList,exportLedger,exportPrices} from "../../apps/ai-pilot/zalo-books.js";
import {shopFixture} from "./zalo-shop-fixture.mjs";

let current;
beforeEach(()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
});
afterEach(async()=>{
  try {await current?.f.close();} finally {current=undefined;vi.unstubAllEnvs();}
});
it("keeps owner reports local and ignores questions, negations and external destinations",async()=>{
  expect(zaloReportCommand("Ken, hãy xuất sổ Zalo ra Excel")).toBe("xlsx");
  expect(zaloReportCommand("Lưu báo cáo Zalo vào ghi chú")).toBe("txt");
  for (const text of ["Xuất sổ Zalo ra Excel?","Đừng xuất sổ Zalo thành Excel","Gửi sổ Zalo cho kế toán","Xuất sổ Zalo ra Word cho khách"])
    expect(zaloReportCommand(text)).toBeUndefined();
  current=await shopFixture();
  const {f,cookie}=current;
  const res=await f.call("/send",cookie,{id:crypto.randomUUID(),thread:crypto.randomUUID(),account:"alice",prompt:"Xuất đơn hàng Zalo ra Word",save:true});
  expect(await res.text()).toContain("https://mobile.example.test/mobile#zalo-export-docx");
  for(const [prompt,route] of [["Xuất sổ Zalo ra XML","zalo-export-xml"],["Ken, xuất sổ Zalo tháng 12/2025 ra PDF","zalo-books-2025-12-export-pdf"]]){
    const answer=await f.call("/send",cookie,{id:crypto.randomUUID(),thread:crypto.randomUUID(),account:"alice",prompt,save:true});
    expect(await answer.text()).toContain("https://mobile.example.test/mobile#"+route);
  }
  for(const [prompt,question] of [
    ["Ken, xuất sổ Zalo tháng 12/2025 ra XLM","Mình hiểu “XLM” là “XML”"],
    ["Export Zalo receivables this month as XLM","I read “XLM” as “XML”"],
  ]){
    const response=await f.call("/send",cookie,{id:crypto.randomUUID(),thread:crypto.randomUUID(),account:"alice",prompt,save:true});
    const text=await response.text();
    expect(text).toContain(question);
    expect(text).toContain(prompt.replace("XLM","XML"));
    expect(text).not.toContain("#zalo");
  }
  expect(f.generations).toHaveLength(0);
},30000);
function workbook(change=()=>{}) {
  const sheet=X.utils.aoa_to_sheet([["Đơn vị","Tên món","Tồn kho","Giá bán"],["suất","Cơm chiên",40,"50.000 ₫"]]);
  const book=X.utils.book_new();
  X.utils.book_append_sheet(book,sheet,"Thực đơn");
  change(sheet,book);
  return X.write(book,{type:"array",bookType:"xlsx"});
}
it("imports the editable template and reordered Vietnamese columns",()=>{
  expect(()=>readPriceList(X,new Uint8Array(524289))).toThrow();
  expect(()=>readPriceList(X,new Uint8Array(workbook()).slice(0,-22))).toThrow();
  expect(readPriceList(X,exportPrices(X))[1]).toEqual({name:"Xoài cát",price:48000,limit:50,unit:"kg"});
  expect(readPriceList(X,workbook())).toEqual([{name:"Cơm chiên",price:50000,limit:40,unit:"suất",stockBasis:"physical"}]);
});
it.each([
  ["fractional numeric VND",s=>{s.D2={t:"n",v:50.001};}],
  ["ambiguous price",s=>{s.D2.v="50,000";}],
  ["negative stock",s=>{s.C2.v=-1;}],
  ["formula",s=>{s.D2={t:"n",f:"100*500",v:50000};}],
  ["link",s=>{s.B2.l={Target:"https://example.invalid/"};}],
  ["hidden row",s=>{s["!rows"]=[{},{hidden:true}];}],
  ["hidden column",s=>{s["!cols"]=[{hidden:true}];}],
  ["duplicate",s=>X.utils.sheet_add_aoa(s,[["suất","Com chien",4,1000]],{origin:-1})],
  ["too many rows",s=>X.utils.sheet_add_aoa(s,Array.from({length:50},(_,i)=>["kg","Xoài "+i,5,1000]),{origin:-1})],
  ["second sheet",(_,b)=>X.utils.book_append_sheet(b,X.utils.aoa_to_sheet([[1]]),"Other")],
])("rejects %s without importing a partial catalog",(_,change)=>{
  expect(()=>readPriceList(X,workbook(change))).toThrow();
});
it("persists the approved price, protects existing stock and notifies only the right customer once per shipment",async()=>{
  current=await shopFixture();
  const {f,bot,command,activate,hook,event}=current;
  const send=(from,text)=>hook(event(from,text));
  const sync=()=>command("sync");
  await activate();
  const products=readPriceList(X,workbook());
  const load=(rows=products)=>sync().then(row=>command("importCatalog",{consent:true,products:rows},row));
  await load();
  await f.reopen();
  for(const role of ["kitchen","driver"]) {
    const {code}=await command("invite",{role},await sync());
    await send(role,code);
    await command("approveRole",{role,consent:true},await sync());
  }
  await send("a","1 suất cơm chiên bao nhiêu tiền?");
  expect(bot.sent.at(-1).text).toContain("50.000");
  expect((await sync()).orders).toHaveLength(0);
  await send("a","2 suất cơm chiên giao 12 Lê Lợi");
  await expect(load()).rejects.toThrow("shop_prices_locked");
  await send("a","Chốt DH001-1");
  await expect(load([{...products[0],limit:1}])).rejects.toThrow("shop_prices_locked");
  await load([{...products[0],price:55000}]);
  await send("kitchen","Xong DH001");
  const shipped=()=>bot.sent.filter(m=>m.text.includes("trên đường giao"));
  expect(shipped()).toHaveLength(0);
  await send("kitchen","Đang giao DH001");
  expect(shipped()).toHaveLength(0);
  await send("driver","Đang giao DH001");
  await send("driver","Đang giao DH001");
  expect(shipped()).toMatchObject([{chat_id:"room-a"}]);
  await send("driver","Đã giao DH001");
  const row=await sync();
  expect(row.orders[0]).toMatchObject({phase:"done",total:115000,dispatched:true});
  await command("payment",{id:"DH001",orderRevision:row.orders[0].revision,consent:true,amount:115000},row);
  await send("b","1 suất cơm chiên tự lấy");
  const report=await command("report");
  expect(report.accounts[0].orders[0].total).toBe(55000);
  expect(report.totals).toMatchObject({gross:115000,verified:115000,fees:15000,goods:100000,unsettled:0});
  expect(JSON.stringify(report)).not.toMatch(/room-|Lê Lợi|synthetic|secret|thread|sender|customer/);
  const excel=X.read(exportLedger(X,report,"xlsx"),{type:"array"});
  expect(excel.SheetNames).toHaveLength(5);
  expect(excel.Sheets["Tong hop"].E2.v).toBe(115000);
  const doc=X.CFB.read(exportLedger(X,report,"docx"),{type:"array"});
  const xml=new TextDecoder().decode(X.CFB.find(doc,"/word/document.xml").content);
  for(const output of [xml,new TextDecoder().decode(exportLedger(X,report,"txt"))]) {
    expect(output).toContain("115.000 ₫");
    expect(output).toContain("DH001");
    expect(output).not.toContain("Lê Lợi");
  }
  expect(f.generations).toHaveLength(0);
},60000);
it("keeps cancelled deposits pending until manual refund reconciliation, even across a restart",async()=>{
  current=await shopFixture();
  const {f,command,activate,hook,event,shop}=current;
  await activate();
  await hook(event("buyer","2 cơm gà tự lấy"));
  const act=async (action,params)=>{
    const row=await command("sync");
    return command(action,{id:"DH001",orderRevision:row.orders[0].revision,consent:true,...params},row);
  };
  await act("edit",{items:[{name:"Cơm gà",count:2}],address:"",pickup:true,instruction:"",paid:30000});
  await act("step",{step:"cancel"});
  await f.reopen();
  await expect(act("newShift",{shop})).rejects.toThrow("shop_unfinished");
  await expect(act("refund",{amount:3000})).rejects.toThrow("shop_changed");
  expect((await command("report")).totals).toMatchObject({refund:30000,verified:0,gross:0});
  await act("refund",{amount:30000});
  await expect(act("refund",{amount:30000})).rejects.toThrow("shop_changed");
  await act("newShift",{shop});
  expect((await command("report")).totals).toMatchObject({refund:0,verified:0,gross:0});
},60000);
