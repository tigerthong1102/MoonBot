import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {shopFixture} from "./zalo-shop-fixture.mjs";
import {allowedAction} from "../../apps/ai-pilot/zalo-edge/store.mjs";

let fixture;
beforeEach(async()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  fixture=await shopFixture();
  await fixture.activate();
});
afterEach(async()=>{try{await fixture?.f.close();}finally{fixture=undefined;vi.unstubAllEnvs();}});
const sync=()=>fixture.command("sync");
async function stock(operation,fields={},current){
  const row=current??await sync();
  return fixture.command("inventory",{operation,authority:row.authority,consent:true,name:"Cơm gà",...fields},row);
}
async function send(text,user="one"){
  expect((await fixture.hook(fixture.event(user,text))).status).toBe(200);
  return sync();
}
async function step(step){
  const row=await sync(),o=row.orders[0];
  return fixture.command("step",{id:o.id,step,orderAt:o.at,orderRevision:o.revision,authority:row.authority,consent:true},row);
}
const first=s=>s.inventory.rows[0];
it("tracks optional inventory from reservation to delivery and carries only what remains",async()=>{
  expect((await sync()).inventory).toBeUndefined();
  const a=await stock("enable");
  expect(first(a)).toMatchObject({onHand:160,available:160,held:0,sold:0});
  const b=await stock("count",{amount:5},a);
  await stock("settings",{minimum:3,cost:27000},b);
  expect(first(await send("2 cơm gà tự lấy"))).toMatchObject({available:5,held:0,low:false});
  const confirmed=await send("Chốt DH001-1");
  expect(first(confirmed)).toMatchObject({available:3,held:2,onHand:5,low:true,value:135000});
  await expect(stock("out",{amount:4})).rejects.toThrow("invalid_inventory");
  await expect(stock("count",{amount:1})).rejects.toThrow("invalid_inventory");
  expect(first(await step("ready"))).toMatchObject({held:2,preparing:0});
  const done=await step("delivered");
  expect(first(done)).toMatchObject({available:3,onHand:3,sold:2,held:0,value:81000});
  expect(done.inventory.entries.filter(e=>e.type==="sale")).toMatchObject([{order:"DH001",lines:[{count:-2}]}]);
  const row=await sync();
  await expect(fixture.command("newShift",{shop:fixture.shop,carryDebt:true,consent:true},row)).rejects.toThrow("invalid_inventory");
  await fixture.command("newShift",{carryStock:true,carryDebt:true,consent:true},row);
  await fixture.f.reopen();
  const next=await sync();
  expect(first(next)).toMatchObject({available:3,sold:0,value:81000});
  expect(next.inventory.entries.filter(e=>e.type==="sale")).toHaveLength(1);
  const totals=(await fixture.command("report",{period:"all"})).totals;
  expect(totals).toMatchObject({gross:90000,received:0,unsettled:90000});
  expect(fixture.f.generations).toHaveLength(0);
});
it("releases held stock on cancellation, blocks overselling and preserves counts on price imports",async()=>{
  await stock("enable");
  await stock("count",{amount:3});
  await send("3 cơm gà tự lấy");
  await send("Chốt DH001-1");
  expect(first(await step("cancel"))).toMatchObject({onHand:3,held:0,sold:0,available:3});
  const products=structuredClone(fixture.shop.products);
  products[0].price=50000;
  const after=await fixture.command("importCatalog",{products,consent:true},await sync());
  expect(first(after).available).toBe(3);
  expect(after.shop.products[0].price).toBe(50000);
  expect((await send("4 cơm gà tự lấy","other")).orders[0].hold).toMatch(/Không đủ/);
  expect((await sync()).inventory.entries.some(e=>e.type==="sale")).toBe(false);
});
it("rejects stale duplicate submissions, invalid counts, mismatched units and non-owner requests",async()=>{
  for(const role of ["desktop","web","iphone",undefined])expect(allowedAction(role,"inventory")).toBe(false);
  expect(allowedAction("admin","inventory")).toBe(true);
  const a=await stock("enable");
  const b=await stock("in",{amount:10,cost:23000},a);
  expect(first(b)).toMatchObject({onHand:170,value:3910000});
  await expect(stock("in",{amount:10},a)).rejects.toThrow("shop_changed");
  for(const bad of [{amount:-1},{amount:0},{amount:1.5},{amount:1e6},{amount:1,cost:-1},{amount:1,consent:false},{amount:1,name:"Missing"}])
    await expect(stock("in",bad)).rejects.toThrow("invalid_inventory");
  for(const bad of [{amount:1,cost:null},{amount:0,minimum:"5"},{amount:1,cost:1}])
    await expect(stock("count",bad)).rejects.toThrow("invalid_inventory");
  const products=structuredClone(fixture.shop.products);
  products[0].unit="kg";
  await expect(fixture.command("importCatalog",{products,consent:true},await sync())).rejects.toThrow("invalid_inventory");
  expect(first(await stock("out",{amount:5}))).toMatchObject({onHand:165});
});
it("supports fractional weighed stock, histories beyond one page and turning tracking off",async()=>{
  const product={name:"Cà phê",unit:"kg",price:200000,limit:2};
  await fixture.command("addProduct",{product,consent:true},await sync());
  await stock("enable");
  for(let i=0;i<12;i++)await stock("in",{amount:0.125,name:"Cà phê",cost:100000});
  const r=await sync();
  expect(r.inventory.rows.at(-1)).toMatchObject({onHand:3.5,value:350000});
  expect(r.inventory.entries).toHaveLength(12);
  const older=await fixture.command("sync",{changePage:true,inventoryBefore:r.inventory.next},r);
  expect(older.inventory.entries.map(e=>e.type)).toEqual(["opening"]);
  const disabled=await stock("disable");
  expect(disabled.inventory.enabled).toBe(false);
  await expect(stock("out",{amount:1})).rejects.toThrow("invalid_inventory");
  expect((await fixture.command("newShift",{shop:fixture.shop,consent:true},disabled)).shop.products).toHaveLength(2);
});

it.each([[3,"vi","Tồn đầu ca"],[7,"en","Opening stock"]])("exports opening capacity after disabling tracking with %i delivered",async (sold,language,label)=>{
  await stock("enable");
  await stock("count",{amount:10});
  await send(sold+" cơm gà tự lấy");
  await send("Chốt DH001-1");
  await step("ready");
  await step("delivered");
  const off=await stock("disable");
  const X=await import("xlsx");
  const {exportPrices,readPriceList}=await import("../../apps/ai-pilot/zalo-books.js");
  const bytes=exportPrices(X,off.shop,language);
  const products=readPriceList(X,bytes);
  expect(off.shop.products[0].onHand).toBe(10-sold);
  expect(products[0].limit).toBe(10);
  const workbook=X.read(bytes);
  expect(workbook.Sheets[workbook.SheetNames[0]].C1.v).toBe(label);
  await fixture.command("importCatalog",{products,consent:true},off);
  expect(first(await stock("enable"))).toMatchObject({onHand:10-sold,available:10-sold,sold});
});

it.each([[3,2,"vi"],[7,0,"en"]])("does not debit %i sales again when tracking is switched off between export and import",async (sold,restock,language)=>{
  await stock("enable");
  await stock("count",{amount:10});
  await send(sold+" cơm gà tự lấy");
  await send("Chốt DH001-1");
  await step("ready");
  const done=await step("delivered");
  const current=restock?await stock("in",{amount:restock}):done;
  const X=await import("xlsx");
  const {exportPrices,readPriceList}=await import("../../apps/ai-pilot/zalo-books.js");
  const products=readPriceList(X,exportPrices(X,current.shop,language));
  const available=10-sold+restock;
  expect(products[0]).toMatchObject({stockBasis:"physical",limit:available});
  const off=await stock("disable");
  const stale=structuredClone(products);
  stale[0].limit++;
  await expect(fixture.command("importCatalog",{products:stale,consent:true},off)).rejects.toThrow("shop_prices_locked");
  await fixture.command("importCatalog",{products,consent:true},off);
  expect(first(await stock("enable"))).toMatchObject({onHand:available,available,sold});
});

it.each(["vi","en"])("rejects stale %s stock snapshots after a manual withdrawal even without sales",async language=>{
  const X=await import("xlsx");
  const {exportPrices,readPriceList}=await import("../../apps/ai-pilot/zalo-books.js");
  const tracked=await stock("enable");
  const products=readPriceList(X,exportPrices(X,tracked.shop,language));
  const adjusted=await stock("out",{name:"Cơm chay",amount:7});
  const off=await stock("disable");
  expect(off.shop.products[1].onHand).toBe(93);
  await expect(fixture.command("importCatalog",{products,consent:true},off)).rejects.toThrow("shop_prices_locked");
  const latest=readPriceList(X,exportPrices(X,adjusted.shop,language));
  latest[1].price=36000;
  const updated=await fixture.command("importCatalog",{products:latest,consent:true},off);
  expect(updated.shop.products[1]).toMatchObject({price:36000,onHand:93,limit:93});
  expect((await stock("enable")).inventory.rows[1]).toMatchObject({onHand:93,available:93,sold:0});
});

it("applies the stock ceiling to current physical units after a restock",async()=>{
  await stock("enable");
  await stock("count",{amount:100000});
  await send("2 cơm gà tự lấy");
  await send("Chốt DH001-1");
  await step("ready");
  await step("delivered");
  expect(first(await stock("in",{amount:2})).onHand).toBe(100000);
  await expect(stock("in",{amount:1})).rejects.toThrow("invalid_inventory");
  const added=await fixture.command("addProduct",{product:{name:"Trà",price:20000,limit:10},consent:true},await sync());
  expect(first(added).available).toBe(100000);
  const X=await import("xlsx");
  const {exportPrices,readPriceList}=await import("../../apps/ai-pilot/zalo-books.js");
  const products=readPriceList(X,exportPrices(X,added.shop));
  expect(products[0].limit).toBe(100000);
  expect(added.shop.products[0].limit).toBe(100002);
  const refreshed=await fixture.command("importCatalog",{products,consent:true},await sync());
  expect(first(refreshed).onHand).toBe(100000);
  const paused=await stock("disable");
  const disabled=await fixture.command("importCatalog",{products,consent:true},paused);
  const existing=disabled.shop.products;
  expect(existing[0].onHand).toBe(100000);
  const bytes=exportPrices(X,disabled.shop);
  expect(()=>readPriceList(X,bytes)).toThrow("invalid_catalog");
  const prices=readPriceList(X,bytes,existing);
  expect(prices[0].limit).toBe(100002);
  const altered=structuredClone(prices);
  altered[0].limit++;
  await expect(fixture.command("importCatalog",{products:altered,consent:true},disabled)).rejects.toThrow("invalid_shop");
  await fixture.command("importCatalog",{products:prices,consent:true},disabled);
  expect(first(await stock("enable"))).toMatchObject({available:100000,sold:2});
});

it("retains the disconnected book and journals a verified offline delivery exactly once",async()=>{
  await stock("enable");
  await send("2 cơm gà tự lấy");
  await send("Chốt DH001-1");
  const {accounts:[{book,orders:[o]}]}=await fixture.command("report");
  const accept={book,version:o.version,id:"DH001",amount:0,consent:true,resolution:"delivered"};
  await fixture.command("disconnect",{consent:true},await sync());
  await fixture.f.reopen();
  const result=await fixture.command("reconcileOffline",accept);
  expect(result.totals.gross).toBe(90000);
  expect(result.stockHistory.entries[0]).toMatchObject({type:"sale",order:"DH001",lines:[{count:-2}]});
  await expect(fixture.command("reconcileOffline",accept)).rejects.toThrow("shop_changed");
  await fixture.activate();
  const history=await fixture.command("statement",{book});
  expect(history.stockHistory.entries.filter(e=>e.type==="sale")).toHaveLength(1);
  expect((await sync()).inventory).toBeUndefined();
});

it("keeps fractional measured quantities stable through a spreadsheet round trip",async()=>{
  const X=await import("xlsx");
  const {exportPrices,readPriceList}=await import("../../apps/ai-pilot/zalo-books.js");
  const products=[{name:"Cà phê",unit:"kg",limit:2.5,price:210000}];
  expect(readPriceList(X,exportPrices(X,{products}))).toEqual(products);
});
