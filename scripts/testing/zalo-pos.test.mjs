import {admitCustomer} from "../../apps/ai-pilot/zalo-shop-consent.mjs";
import {shopCode} from "../../apps/ai-pilot/ledger-digest.mjs";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {mobileZaloConnection} from "../../apps/ai-pilot/mobile-zalo-connection.mjs";
import {shopFixture} from "./zalo-shop-fixture.mjs";
import {allowedAction} from "../../apps/ai-pilot/zalo-edge/store.mjs";
import {handoffView,manualPrint,orderTransfer,printerStatus,reconcileHandoff,station,prepareReceipt} from "../../apps/business-api/print-jobs.mjs";
import {businessCounter} from "../../electron/business-api/counter.mjs";
import {receipt,spool} from "../../electron/business-api/receipt.mjs";
import {destination,retailApi,salePlan} from "../../apps/business-api/retail.mjs";
import {businessRequest,matchedPrices} from "../../apps/business-api/service.mjs";

let fixture,counter;
beforeEach(()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
});
afterEach(async()=>{counter?.close();counter=undefined;vi.useRealTimers();await fixture?.f.close();fixture=undefined;vi.unstubAllEnvs();});
const proof="a".repeat(64),credentials={provider:"kiotviet",store:"cua-hang",key:"synthetic",secret:"secret-for-fixture"};
const line={name:"Cơm gà",count:2,price:45000};
const order={id:"DH001",phase:"kitchen",pickup:true,items:[line],fee:0,total:90000};
const bill={order:order.id,shop:"Quầy thử",pickup:true,items:[line],fee:0,total:90000};
const sender={isDestroyed:()=>false,getPrintersAsync:async()=>[{name:"POS1"}]};
async function setup(){
  fixture=await shopFixture();
  return fixture.activate();
}
async function message(text){
  const payload=fixture.event("test-person",text);
  expect((await fixture.hook(payload)).status).toBe(200);
  return payload;
}
const sync=()=>fixture.command("sync");
async function send(action,body,s){
  const row=s??await sync();
  return fixture.command(action,{consent:true,authority:row.authority,...body},row);
}
it("imports only POS prices without overwriting a newer Zalo stock count",async()=>{
  await setup();
  const original=await send("inventory",{operation:"enable"});
  await send("inventory",{operation:"out",name:"Cơm chay",amount:7});
  const off=await send("inventory",{operation:"disable"});
  const products=original.shop.products.map(({name,price,limit})=>({name,limit,price:price+1000,stockBasis:"physical"}));
  await expect(send("importCatalog",{products},off)).rejects.toThrow("shop_prices_locked");
  const updated=await send("importCatalog",{products,pricesOnly:true},off);
  expect(updated.shop.products[1]).toMatchObject({price:36000,limit:93,onHand:93});
  expect((await send("inventory",{operation:"enable"})).inventory.rows[1]).toMatchObject({onHand:93,available:93});
});

it.each([
  ["cancel after confirmation",["2ga tu lay","chot DH001-1","chot nham, huy don dum minh"]],
  ["condition attached to confirmation",["2ga tu lay","chot DH001-1 nhung dung cho lac","chot DH001-1"]],
  ["unaccented instruction in address",["2ga giao 12 Le Loi dung dau phong","chot DH001-1"]],
  ["hyphenated allergy in address",["2ga giao 12 Le Loi dị-ứng lạc","chot DH001-1"]],
  ["instruction as a delivery question",["2ga giao 12 Le Loi","giao khong hanh duoc khong?","chot DH001-1"]],
  ["instruction mixed with price",["2ga tu lay","gia bao nhieu, dung cho lac?","chot DH001-1"]],
  ["unknown item instead of an address",["2ga","2 kem dua","chot DH001-2"]],
  ["bottles added to a rice order",["2 cơm gà tự lấy","thêm 2 chai","chot DH001-2"]],
  ["a second dish instead of an address",["2 cơm gà","2 trứng ốp la","chot DH001-2"]],
  ["delivery schedule in the address",["2 cơm gà giao 12 Lê Lợi tối nay","chot DH001-1"]],
  ["seasoning in the address",["2 com ga giao 12 Le Loi an nhat nhe","chot DH001-1"]],
  ["delivery time instead of an address",["1 cơm gà giao 30 phút nữa","chot DH001-1"]],
  ["price question in delivery details",["2 cơm gà giao 12 Lê Lợi hết nhiêu","chot DH001-1"]],
])("blocks printing and alerts the owner for %s",async(_reason,messages)=>{
  await setup();
  await send("posStart",{proof});
  for(const text of messages)await message(text);
  expect((await send("posClaim",{proof})).job).toBeUndefined();
  expect((await fixture.command("attention")).count).toBe(1);
  expect(fixture.f.generations).toHaveLength(0);
});

it.each(["/hủy đơn","/cancel","Xin wifi, đơn này đừng làm nữa nhé","Quán có wifi không? Bé không được ăn tôm",
  "Xin wifi, bé k đc ăn lạc","Wifi, bé sợ cay không ớt nha","Do you have parking? No peanuts please."])(
  "stops a confirmed sale when a later message also contains a change: %s",async text=>{
    fixture=await shopFixture();
    fixture.f.settings.zaloInboxDesk=true;
    await fixture.f.reopen();
    await fixture.activate();
    await send("posStart",{proof});
    await message("2ga tu lay");
    await message("chot DH001-1");
    expect((await sync()).printer.waiting).toBe(1);
    expect((await fixture.hook(fixture.rawEvent("test-person",text))).status).toBe(200);
    expect((await send("posClaim",{proof})).job).toBeUndefined();
    expect((await fixture.command("attention")).kind).toBe("order");
  });

it.each(["Quán có Wi-Fi không?","Wifi ở đây là gì?","Cho em xin mật khẩu wifi với"])(
  "keeps a standalone enquiry separate from an approved order: %s",async text=>{
  fixture=await shopFixture();
  fixture.f.settings.zaloInboxDesk=true;
  await fixture.f.reopen();
  await fixture.activate();
  await send("posStart",{proof});
  await message("2ga tu lay");
  await message("chot DH001-1");
  await fixture.hook(fixture.rawEvent("test-person",text));
  expect((await fixture.command("attention")).kind).toBe("question");
  expect((await send("posClaim",{proof})).job).toMatchObject({order:"DH001",total:90000});
  expect(fixture.f.generations).toHaveLength(0);
});

it("updates the open desk on printer expiry and never implies another station can print the old queue",async()=>{
  await setup();
  await send("posStart",{proof});
  await message("2ga tu lay");
  await message("chot DH001-1");
  const row=await sync();
  expect(row.orders[0].printState).toBe("queued");
  const ledger=await fixture.command("statement",{period:"all"});
  expect(ledger.accounts[0].handoffs[0].printState).toBe("queued");
  expect((await fixture.command("statement",{period:"all",watermark:ledger.watermark})).unchanged).toBe(true);
  const after=row.printer.until+1;
  fixture.f.settings.zaloShop.clock=()=>after;
  await fixture.f.reopen();
  const expired=await fixture.command("sync",{},row);
  expect(expired.printer).toMatchObject({enabled:false,waiting:0,uncertain:["DH001"]});
  expect(expired.orders[0].printState).toBe("unknown");
  const refreshed=await fixture.command("statement",{period:"all",watermark:ledger.watermark});
  expect(refreshed.accounts[0].handoffs[0]).toMatchObject({printState:"unknown",recordedPrintState:"queued"});
  expect(await fixture.command("sync",{},expired)).toMatchObject({unchanged:true});
  await send("posStart",{proof});
  expect((await sync()).orders[0].printState).toBe("unknown");
  const report=await fixture.command("report",{period:"all"});
  expect(report.accounts[0].handoffs[0]).toMatchObject({printState:"unknown",recordedPrintState:"queued"});
  expect((await send("posClaim",{proof})).job).toBeUndefined();
});

it("requires fresh approval when a manually queued slip has changed",()=>{
  const o=structuredClone(order),data={book:{orders:[o]}};
  station(data,{action:"posStart",proof,automatic:false,consent:true},1);
  expect(manualPrint(data,o.id,2)).toBe(true);
  o.items[0].count=8;o.total=360000;
  expect(station(data,{action:"posClaim",proof},3).job).toBeUndefined();
  expect(handoffView(o).printState).toBe("missed");
  expect(manualPrint(data,o.id,4)).toBe(true);
  expect(station(data,{action:"posClaim",proof},5).job.total).toBe(360000);
});

it.each(["kiotviet","sapo"])("flags new instructions and duplicate %s receipts per shop",provider=>{
  const orders=["DH001","DH002","DH003"].map(id=>({...structuredClone(order),id,at:1,revision:2}));
  const data={book:{orders}},[first,second,other]=orders;
  function transfer(o,store){
    const destination={store,name:"Shop",...(provider==="kiotviet"?{branch:4}:{})};
    const {id}=orderTransfer(data,{action:"saleClaim",consent:true,order:o.id,orderAt:o.at,
      orderRevision:o.revision,provider,total:o.total,destination},1);
    return orderTransfer(data,{action:"saleReceipt",id,provider,order:o.id,remote:"16",result:"submitted"},2);
  }
  expect(transfer(first,"one")).toEqual({recorded:true});
  first.instruction="Không cho đậu phộng";
  expect(handoffView(first).transfer.state).toBe("changed");
  expect(transfer(second,"one")).toEqual({recorded:true,result:"unknown"});
  expect(handoffView(second).transfer.state).toBe("unknown");
  expect(transfer(other,"two")).toEqual({recorded:true});
});

it("queues only a confirmed sale, survives duplicate delivery and only hands out one private snapshot",async()=>{
  const s=await setup();
  const active=await send("posStart",{proof},s);
  expect(active.printer.enabled).toBe(true);
  expect(JSON.stringify(active)).not.toContain(proof);
  await message("2 cơm gà tự lấy");
  expect((await send("posClaim",{proof})).job).toBeUndefined();
  const received=await message("Chốt DH001-1");
  await fixture.hook(received);
  expect((await sync()).printer.waiting).toBe(1);
  await expect(send("posClaim",{proof:"c".repeat(64)})).rejects.toThrow("shop_changed");
  await expect(send("posStop",{proof:"b".repeat(64)})).rejects.toThrow("shop_changed");
  const row=await sync();
  const results=await Promise.all([send("posClaim",{proof},row),send("posClaim",{proof},row)]);
  const jobs=results.filter(r=>r.job);
  expect(jobs).toHaveLength(1);
  const {job}=jobs[0];
  expect(job).toEqual({...bill,shop:expect.any(String),paid:0,id:expect.any(String)});
  expect(JSON.stringify(await sync())).not.toContain(job.id);
  await send("posReceipt",{proof,job:job.id,result:"unknown"});
  expect((await sync()).printer.uncertain).toEqual(["DH001"]);
  expect((await send("posClaim",{proof})).job).toBeUndefined();
  expect((await send("checkHandoff",{kind:"print",order:"DH001"})).printer.uncertain).toEqual([]);
  await expect(send("posReceipt",{proof,job:job.id,result:"submitted"})).rejects.toThrow("shop_changed");
  await send("posStop",{});
  await expect(send("posClaim",{proof})).rejects.toThrow("shop_changed");
  expect(fixture.f.generations).toHaveLength(0);
});
it("asks the buyer first, alerts the owner if still ambiguous and never prints an unresolved order",async()=>{
  fixture=await shopFixture();
  fixture.f.settings.zaloInboxDesk=true;
  await fixture.f.reopen();
  await fixture.activate();
  await send("posStart",{proof,automatic:true});
  await message("cho e 2 com tu lay");
  const pending=(await sync()).orders[0];
  expect(pending).toMatchObject({phase:"missing",total:0});
  expect(pending.question).toContain("Cơm chay");
  expect((await fixture.command("attention")).count).toBe(0);
  await fixture.f.reopen();
  const ambiguous=await message("com");
  await fixture.hook(ambiguous);
  const notice=await fixture.command("attention");
  expect(notice).toMatchObject({count:1,id:pending.id});
  const held=(await sync()).orders[0];
  expect(held).toMatchObject({phase:"review",total:0});
  expect(held.hold).toContain("Cơm chay");
  await message("chot DH001-1");
  expect((await sync()).printer.waiting).toBe(0);
  expect((await send("posClaim",{proof})).job).toBeUndefined();
  expect(fixture.f.generations).toHaveLength(0);
});
it("prints confirmed Zalo orders on the paired POS after the setup window closes, with no more clicks",async()=>{
  const shop=await setup();
  const kv=new Map();kv.put=kv.set;
  const events=[],printed=[];
  const api=async b=>{
    events.push(b.action);
    if(b.action==="identity")return {status:200,data:{binding:"session"}};
    const response=await businessRequest({kv,command:c=>fixture.call(c)},b);
    return {status:response.status,data:await response.json()};
  };
  const dialog={showMessageBox:vi.fn(async()=>({response:1}))};
  let closed=false;
  let wake;
  const finished=new Promise(resolve=>{wake=resolve;});
  const print=async(_win,job,device,width,_lang,current)=>{
    printed.push({order:job.order,total:job.total,device,width,closed,current:current()});
    return true;
  };
  const request=async b=>{
    const r=await api(b);
    if(b.action==="posReceipt" && printed.length===2)wake();
    return r;
  };
  counter=businessCounter({api:request,dialog,print});
  const paired=await counter.request({...sender,isDestroyed:()=>closed},{version:1,action:"pairPrinter",
    slot:shop.slot,thread:shop.thread,binding:"session",device:"POS1",width:80,language:"vi"});
  expect(paired.data.printer.automatic).toBe(true);
  closed=true;
  await new Promise(r=>setTimeout(r,5));
  await message("cho e 2 ga tu lay");
  await fixture.hook(fixture.event("another","ga 3 phan tu lay"));
  expect((await sync()).printer.waiting).toBe(0);
  const first=await message("Chốt DH001-1");
  await fixture.hook(first);
  await fixture.hook(fixture.event("another","Chốt DH002-1"));
  await finished;
  expect(printed).toEqual([
    {order:"DH001",total:90000,device:"POS1",width:80,closed:true,current:true},
    {order:"DH002",total:135000,device:"POS1",width:80,closed:true,current:true}
  ]);
  expect(events).not.toContain("posPrint");
  expect(events.filter(e=>e==="posReceipt")).toHaveLength(2);
  expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
  expect((await sync()).printer.waiting).toBe(0);
  expect(fixture.f.generations).toHaveLength(0);
},20000);
it("keeps operator actions out of device sharing roles",()=>{
  for(const action of ["posClaim","posVerify","posReceipt","posStart","posStop","saleClaim","saleReceipt","checkHandoff"]){
    for(const role of ["web","iphone","desktop",undefined])expect(allowedAction(role,action)).toBe(false);
    expect(allowedAction("admin",action)).toBe(true);
  }
});
it("ignores earlier, cancelled and held orders and never retries after a station disappears",()=>{
  const orders=Array.from({length:5},(_,i)=>({...order,id:"DH00"+i})),data={book:{orders}};
  prepareReceipt(data,orders[0],0);
  station(data,{action:"posStart",proof,consent:true},10);
  for(const o of orders.slice(1))prepareReceipt(data,o,11,11,11);
  orders[1].phase="cancelled";orders[2].hold="check";
  const claim={action:"posClaim",proof};
  expect(station(data,claim,12).job.order).toBe("DH003");
  const check={kind:"print",order:"DH003",consent:true};
  expect(reconcileHandoff(data,check,50)).toBeUndefined();
  expect(reconcileHandoff(data,check,120013)).toBe(true);
  expect(station(data,claim,920000).job).toBeUndefined();
  expect(orders[4].pos.state).toBe("missed");
  expect(printerStatus(data,920001).uncertain).toEqual([]);
  expect(station(data,claim,43200011)).toBeUndefined();
});
it("sends a Vietnamese or English slip to the chosen installed printer only",async()=>{
  const html=receipt({...bill,items:[{...line,name:"<tag> Cơm gà & trà"}]},58,"vi");
  expect(html).toContain("48mm");expect(html).toContain("&lt;tag&gt;");
  expect(html).not.toMatch(/StartupBot|<tag>/);
  expect(receipt(bill,80,"en")).toContain("Check the ledger before collecting");
  expect(receipt(bill,210,"vi")).toContain("size:A4");
  expect(()=>receipt(bill,290,"en")).toThrow("invalid_bill");
  expect(receipt({...bill,paid:40000},58,"vi")).toContain("50.000 ₫");
  expect(()=>receipt({...bill,paid:90001},80,"en")).toThrow("total_mismatch");
  expect(()=>receipt({...bill,total:1},80,"en")).toThrow("total_mismatch");
  const print=vi.fn((opts,done)=>done(true));
  const destroy=vi.fn();
  class Window{
    constructor(options){expect(options.webPreferences).toMatchObject({sandbox:true,nodeIntegration:false,javascript:false});}
    webContents={...sender,print};isDestroyed=()=>false;destroy=destroy;
    async loadURL(url){expect(url.startsWith("data:text/html;charset=utf-8,")).toBe(true);}
  }
  expect(await spool(Window,bill,"gone",80,"en",()=>true)).toBe(false);
  expect(await spool(Window,bill,"POS1",80,"en",()=>false)).toBe(false);
  expect(await spool(Window,bill,"POS1",58,"vi",()=>true,async()=>true)).toBe(true);
  expect(print).toHaveBeenCalledTimes(1);
  expect(print.mock.calls[0][0]).toMatchObject({silent:true,copies:1,deviceName:"POS1"});
  expect(destroy).toHaveBeenCalledTimes(3);
});
const product={id:12,code:"CG",name:"Cơm gà",unit:"",price:45000};
function providerMock(provider,posts,timeout=false,details={},envelope={}){
  return async(url,init)=>{
    expect(init.redirect).toBe("error");
    expect(url).not.toMatch(/synthetic|fixture/);
    if(url==="https://id.kiotviet.vn/connect/token"){
      expect(init.body.get("scopes")).toBe("PublicApi.Access");
      return Response.json({access_token:"fake-bearer"});
    }
    const kiot=provider==="kiotviet";
    expect(new URL(url).origin).toBe(kiot?"https://public.kiotapi.com":"https://cua-hang.mysapo.net");
    if(kiot)expect(init.headers.Retailer).toBe(credentials.store);
    expect(init.headers.Authorization.startsWith(kiot?"Bearer ":"Basic ")).toBe(true);
    if(url.includes("/branches?"))return Response.json({total:1,data:[{id:5,status:1,branchName:"Quầy 1"}]});
    if(url.includes("/products?"))return Response.json({total:1,data:[{...product,basePrice:product.price}]});
    if(url.includes("/products.json?"))return Response.json({products:[{title:product.name,variants:[{id:12,sku:"CG",price:"45000.00"}]}]});
    expect(init.method).toBe("POST");
    expect(new URL(url).pathname).toBe(kiot?"/orders":"/admin/orders.json");
    posts.push(JSON.parse(init.body));
    if(timeout)throw Error("uncertain");
    return Response.json(kiot?{id:19,total:90000,totalPayment:0,branchId:5,...details}:{...envelope,order:{id:19,total_price:"90000.00",financial_status:"pending",...details}});
  };
}
it.each([["kiotviet","/connect/token"],["kiotviet","/branches"],["kiotviet","/products"],["sapo","/admin/products.json"]])(
  "refuses %s when %s reports an error alongside valid data",async(provider,path)=>{
    for(const reason of [{ok:false},{success:false},{errors:["Incomplete data"]}]){
      const posts=[],mock=providerMock(provider,posts),calls=[];
      const fetcher=async(url,init)=>{
        const response=await mock(url,init);
        const current=new URL(url).pathname;
        calls.push(current);
        return current===path?Response.json({...await response.json(),...reason}):response;
      };
      await expect(retailApi({...credentials,provider},fetcher)).rejects.toThrow("provider_unavailable");
      expect(calls.at(-1)).toBe(path);
      expect(posts).toHaveLength(0);
    }
  }
);
it.each(["Đang vận chuyển","Dang van chuyen"])("recognizes %s as a transfer, not a cancellation",async statusValue=>{
  const {catalog,submit}=await retailApi(credentials,providerMock("kiotviet",[],false,{statusValue}));
  expect(await submit(salePlan("kiotviet",catalog,catalog.branches[0].id,order))).toEqual({result:"submitted",remote:"19"});
});
it.each(["kiotviet","sapo"])("never acknowledges %s contradictory receipts",async provider=>{
  const cancelled="Đã hủy".normalize("NFD");
  const bad=provider==="kiotviet"?[{description:"DH999"},{statusValue:"Đã hủy"},{isDeleted:true},{statusValue:cancelled},{total:[90000]},{totalPayment:[0]}]:
    [{currency:"USD"},{cancelled_at:"2026-12-27T01:00:00Z"},{note:"DH999"},{status:cancelled},{total_price:[90000]}];
  bad.push({statusValue:"ĐãHủy"},{status:"DaHuy"},{status:"Lỗi tạo đơn"},{status:"deleted"},
    {ok:false},{error:"Order rejected"},{errors:{order:["Order rejected"]}},{isCancelled:true},{voided:true});
  for(const details of [...bad,{status:"failed"},{statusValue:"Đã từ chối"},{statusValue:"Không thành công"},{statusValue:"Thất bại"},{success:false},{statusValue:"Da huy"},{statusValue:"Đã huỷ"},{status:"cancelled"},{canceled:true},{cancelled:true}]){
    const posts=[];
    const {catalog,submit}=await retailApi({...credentials,provider},providerMock(provider,posts,false,details));
    expect(await submit(salePlan(provider,catalog,catalog.branches[0]?.id,order))).toEqual({result:"unknown"});
    expect(posts).toHaveLength(1);
  }
});
it("checks Sapo's envelope as well as the returned order",async()=>{
  for(const envelope of [{ok:false},{errors:["Order rejected"]},{cancelled:true},{errors:[],error:null}]){
    const posts=[];
    const {catalog,submit}=await retailApi({...credentials,provider:"sapo"},providerMock("sapo",posts,false,{},envelope));
    const result=await submit(salePlan("sapo",catalog,undefined,order));
    expect(result.result).toBe(envelope.error===null?"submitted":"unknown");
    expect(posts).toHaveLength(1);
  }
});
it.each(["kiotviet","sapo"])("checks %s line details even when the total matches",async provider=>{
  const kiot=provider==="kiotviet",key=kiot?"orderDetails":"line_items";
  const original={quantity:2,price:"45000.00",...(kiot?{productId:12,productCode:"CG"}:{variant_id:12,sku:"CG"})};
  for(const rows of [[original],[],null,[original,original],[{...original,quantity:1,price:90000}],[{...original,price:["45000"]}],[{...original,quantity:[2]}],
    [{...original,ok:false}],[{...original,cancelled:true}],[{...original,status:"cancelled"}],[{...original,success:false,errors:["Line rejected"]}],
    [{...original,...(kiot?{productId:29}:{variant_id:29})}],[{...original,...(kiot?{productCode:"X"}:{sku:"X"})}]]){
    const posts=[];
    const {catalog,submit}=await retailApi({...credentials,provider},providerMock(provider,posts,false,{[key]:rows}));
    const plan=salePlan(provider,catalog,catalog.branches[0]?.id,order);
    expect(await submit(plan)).toEqual(rows?.[0]===original && rows.length===1?{result:"submitted",remote:"19"}:{result:"unknown"});
    expect(posts).toHaveLength(1);
  }
});
it.each(["kiotviet","sapo"])("keeps %s credentials local, checks amounts and transfers only an approved order",async provider=>{
  const posts=[];
  const {catalog,submit}=await retailApi({...credentials,provider},providerMock(provider,posts));
  expect(catalog.products).toEqual([product]);
  expect(posts).toHaveLength(0);
  expect(matchedPrices({products:[{...line,limit:6,price:35000}]},catalog.products).next[0]).toMatchObject({limit:6,price:45000});
  if(provider==="sapo")expect(catalog.branches).toEqual([]);
  const plan=salePlan(provider,catalog,catalog.branches[0]?.id,{...order,address:"private",sender:"private"});
  expect(JSON.stringify(plan.body)).not.toMatch(/private|secret-for-fixture|synthetic/);
  expect(await submit(plan)).toEqual({result:"submitted",remote:"19"});
  expect(posts).toHaveLength(1);
  if(provider==="kiotviet")expect(posts[0]).toMatchObject({makeInvoice:false,totalPayment:0,branchId:5});
  else expect(posts[0].order).toMatchObject({send_receipt:false,financial_status:"pending",line_items:[{variant_id:12,quantity:2}]});
  expect(()=>salePlan(provider,{...catalog,products:[product,product]},plan.branchId,order)).toThrow("check_item");
  expect(()=>salePlan(provider,catalog,plan.branchId,{...order,instruction:"Không đậu phộng"})).toThrow("check_notes");
  for(const change of [{paid:1},{settled:1}]){
    expect(()=>salePlan(provider,catalog,plan.branchId,{...order,...change})).toThrow("check_order");
  }
});
it("blocks alternate hosts and redacts vendor failures",async()=>{
  for(const store of ["127.0.0.1","test.host","a@b","a/b","-invalid"])expect(()=>destination({...credentials,store})).toThrow();
  await expect(retailApi(credentials,()=>{throw Error(credentials.secret);})).rejects.toThrow(/^provider_unavailable$/);
});
it.each(["kiotviet","sapo"])("requests a fresh %s preview if the shop changes during the catalog read",async provider=>{
  const posts=[],kv=new Map(),mock=providerMock(provider,posts);
  kv.put=kv.set;
  let revision=1,drift=false,staleClaims=0;
  const command=async b=>{
    if(b.action==="sync")return Response.json({phase:"active",slot:b.slot,thread:b.thread,authority:1,revision,
      orders:[{...order,at:100,revision:1}]});
    if(b.action==="saleClaim" && b.revision!==revision){
      staleClaims++;
      return Response.json({error:{code:"shop_changed"}},{status:409});
    }
    throw Error("unexpected action "+b.action);
  };
  const fetcher=async(url,init)=>{
    if(drift && (url.includes("/products?") || url.includes("/products.json?")))revision++;
    return mock(url,init);
  };
  const context={kv,key:Buffer.alloc(32,9),command,authorize:()=>true,fetcher};
  const ask=async(action,params)=>{
    const response=await businessRequest(context,{version:1,action,provider,consent:true,...params});
    return {status:response.status,...await response.json()};
  };
  const {id:link}=await ask("connect",{...credentials,provider});
  const fields={slot:"main",thread:"counter-a",order:"DH001",authority:1,revision,link,...(provider==="kiotviet"?{branch:5}:{})};
  const {token}=await ask("preview",fields);
  expect(token).toBeTruthy();
  drift=true;
  const result=await ask("transfer",{...fields,token});
  expect(staleClaims).toBe(1);
  expect(posts).toHaveLength(0);
  expect(result).toMatchObject({status:409,error:{code:"refresh"}});
});
it.each(["kiotviet","sapo"])("distinguishes two DH001 orders at the same %s store after both replies are lost",async provider=>{
  const posts=[],kv=new Map(),sources=[{slot:"main",thread:"source-one"},{slot:"shop2",thread:"source-two"}];
  kv.put=kv.set;
  const books=new Map(sources.map(({thread})=>[thread,{orders:[{...order,revision:1,at:100}]}]));
  const command=async b=>{
    const book=books.get(b.thread);
    if(b.action==="sync")return Response.json({phase:"active",slot:b.slot,thread:b.thread,authority:1,revision:1,orders:book.orders.map(handoffView)});
    const result=orderTransfer({book},b,Date.now());
    return result?Response.json({...result,revision:1}):Response.json({}, {status:409});
  };
  const context={kv,key:Buffer.alloc(32,7),command,authorize:()=>true,fetcher:providerMock(provider,posts,true)};
  const ask=async(action,params)=>{
    const response=await businessRequest(context,{version:1,action,provider,consent:true,...params});
    return {status:response.status,...await response.json()};
  };
  const {id:link}=await ask("connect",{...credentials,provider});
  const requests=[];
  for(const source of sources){
    const fields={...source,link,order:"DH001",revision:1,authority:1,...(provider==="kiotviet"?{branch:5}:{})};
    const {token}=await ask("preview",fields);
    expect(token).toBeTruthy();
    requests.push({...fields,token});
  }
  expect(await ask("transfer",{...requests[0],token:requests[1].token})).toMatchObject({status:409,error:{code:"refresh"}});
  expect(posts).toHaveLength(0);
  for(const request of requests){
    expect(await ask("transfer",request)).toEqual({status:200,result:"unknown"});
    expect((await ask("transfer",request)).status).toBe(409);
  }
  const references=posts.map(post=>provider==="kiotviet"?post.description:post.order.note);
  expect(references).toEqual(sources.map(({thread})=>"DH001 "+shopCode(thread)));
  for(const [i,source] of sources.entries()){
    books.get(source.thread).orders.push({...order,id:"DH002",sale:{provider,state:"unknown",destination:{store:credentials.store}}});
    const counter=await ask("details",source);
    expect(counter.status).toBe(200);
    expect("DH001 "+counter.orders[0].transfer.shopCode).toBe(references[i]);
    expect(counter.orders[1].transfer).not.toHaveProperty("shopCode");
    expect(counter).not.toHaveProperty("paymentCode");
  }
  expect(new Set(references).size).toBe(2);
  expect(JSON.stringify(posts)).not.toMatch(/source-one|source-two/);
});
it.each(["kiotviet","sapo"].flatMap(provider=>[[provider,false,false],[provider,true,false],[provider,false,true],[provider,true,true]]))(
  "transfers to %s without implying payment or printing, timeout=%s, auto-print=%s",async(provider,timeout,automatic)=>{
  const auth={...credentials,provider};
  const route=provider==="kiotviet"?{branch:5}:{};
  const target={store:auth.store,...route};
  await setup();
  await send("posStart",{proof,automatic});
  await new Promise(r=>setTimeout(r,5));
  await message("2 cơm gà tự lấy");await message("Chốt DH001-1");
  const s=await sync(),o=s.orders[0],posts=[];
  expect(s.printer.waiting).toBe(automatic?1:0);
  expect(o.printState).toBe(automatic?"queued":undefined);
  const kv=new Map();
  kv.put=kv.set;
  const context={kv,key:Buffer.alloc(32,7),authorize:()=>true,command:b=>{
    expect(JSON.stringify(b)).not.toContain(credentials.secret);
    return fixture.call(b);
  },fetcher:providerMock(provider,posts,timeout)};
  const ask=async(action,extra={},status=200)=>{
    const r=await businessRequest(context,{version:1,action,slot:s.slot,thread:s.thread,...extra});
    const body=await r.json();
    expect(JSON.stringify(body)).not.toContain(credentials.secret);
    expect(r.status,JSON.stringify(body)).toBe(status);return body;
  };
  await ask("connect",auth,409);
  const link=await ask("connect",{...auth,consent:true});
  expect(kv.get("retail/v1/"+provider).toString()).not.toContain(credentials.secret);
  const ref={link:link.id,provider,order:o.id,...route,authority:s.authority,revision:s.revision};
  if(provider==="sapo")await ask("preview",{...ref,branch:5},409);
  const preview=await ask("preview",ref);
  expect(preview.total).toBe(90000);
  expect(posts).toHaveLength(0);
  await ask("transfer",{...ref,token:"forged",consent:true},409);
  expect(posts).toHaveLength(0);
  const request={...ref,consent:true,token:preview.token};
  const submit=()=>businessRequest(context,{version:1,action:"transfer",slot:s.slot,thread:s.thread,...request});
  const attempts=await Promise.all([submit(),submit()]);
  expect(attempts.map(r=>r.status).sort()).toEqual([200,409]);
  for(const response of attempts){
    const body=await response.json();
    expect(JSON.stringify(body)).not.toContain(auth.secret);
    if(response.ok)expect(body.result).toBe(timeout?"unknown":"submitted");
  }
  await ask("transfer",request,409);
  expect(posts).toHaveLength(1);
  const current=await sync();
  expect(current.orders[0].transfer).toMatchObject({provider,destination:target,shopCode:shopCode(s.thread)});
  expect(current.orders[0].paid??0).toBe(0);
  expect(current.orders[0].printState).toBe(automatic?"queued":undefined);
  expect(current.printer.waiting).toBe(automatic?1:0);
  if(provider==="kiotviet")expect(posts[0]).toMatchObject({branchId:5,makeInvoice:false,totalPayment:0});
  else expect(posts[0].order).toMatchObject({financial_status:"pending",send_receipt:false,send_fulfillment_receipt:false});
  const job=(await send("posClaim",{proof})).job;
  if(automatic){
    expect(job).toMatchObject({order:o.id,total:90000,paid:0});
    await send("posReceipt",{proof,job:job.id,result:"submitted"});
    expect((await sync()).orders[0].printState).toBe("submitted");
  }else expect(job).toBeUndefined();
  expect((await send("posClaim",{proof})).job).toBeUndefined();
  expect(fixture.f.generations).toHaveLength(0);
  await ask("disconnect",{...ref,consent:true});
  expect(kv.has("retail/v1/"+provider)).toBe(false);
  await send("disconnect",{});
  const {accounts}=await fixture.command("report");
  const a=(await fixture.command("statement")).accounts[0];
  const cancelled=await fixture.command("reconcileOffline",{book:a.book,version:a.offline[0].version,id:"DH001",amount:0,consent:true,resolution:"cancel"});
  const transfer=account=>account.handoffs.find(row=>row.id===o.id && row.transfer && !row.historical);
  const h=transfer(cancelled.accounts[0]);
  if(automatic)expect(cancelled.accounts[0].handoffs.some(row=>row.id===o.id && row.printState==="changed" && !row.historical)).toBe(true);
  expect(h.transfer.state).toBe("changed");
  const review={book:a.book,id:h.id,version:h.version,consent:true,resolution:"checkTransfer"};
  expect(transfer((await fixture.command("reconcileOffline",review)).accounts[0]).transfer.state).toBe("checked");
  await expect(fixture.command("reconcileOffline",review)).rejects.toThrow("shop_changed");
  expect(transfer(accounts[0]).transfer).toMatchObject({provider,state:timeout?"unknown":"submitted",destination:target,shopCode:shopCode(s.thread)});
});
it("requires the paired operator and queues a Zalo print instruction only once",async()=>{
  await setup();
  await send("posStart",{proof,automatic:false});
  const {code}=await send("cashierInvite",{});
  await new Promise(r=>setTimeout(r,5));
  expect(code).toMatch(/^\/ken-in /);
  await fixture.hook(fixture.rawEvent("owner",code));
  await vi.waitFor(()=>expect(fixture.bot.sent.some(m=>/Nhập \d{6}/.test(m.text))).toBe(true));
  const pin=fixture.bot.sent.find(m=>/Nhập \d{6}/.test(m.text)).text.match(/\d{6}/)[0];
  expect((await send("cashierPair",{candidate:pin})).cashier.paired).toBe(true);
  await message("2 cơm gà tự lấy");await message("Chốt DH001-1");
  await fixture.hook(fixture.rawEvent("stranger","In DH001"));
  expect((await sync()).printer.waiting).toBe(0);
  const print=fixture.rawEvent("owner","In DH001");
  await fixture.hook(print);await fixture.hook(print);
  expect((await fixture.command("report")).accounts[0].handoffs[0].printState).toBe("queued");
  expect((await sync()).printer.waiting).toBe(1);
  expect((await send("posClaim",{proof})).job.order).toBe("DH001");
  await fixture.hook(fixture.rawEvent("owner","In DH001"));
  expect((await send("posClaim",{proof})).job).toBeUndefined();
  await send("cashierForget",{});
  expect((await sync()).cashier?.paired).toBeFalsy();
  expect(fixture.f.generations).toHaveLength(0);
});
it("separates stale confirmations, expired queues, printing changes and owner corrections",()=>{
  const o=structuredClone(order),data={book:{orders:[o]}};
  station(data,{action:"posStart",proof,consent:true},20);
  for(const [sent,seen] of [[19,21],[21,19],[20,20]]){
    prepareReceipt(data,o,25,sent,seen);
    expect(o.pos).toBeUndefined();
  }
  prepareReceipt(data,o,30,29,30);
  const now=43200099;
  expect(printerStatus(data,now)).toMatchObject({enabled:false,waiting:0,uncertain:[o.id]});
  expect(reconcileHandoff(data,{kind:"print",order:o.id,consent:true},now)).toBe(true);
  expect(printerStatus(data,now).uncertain).toEqual([]);
  o.items[0].count=1;o.total=45000;
  expect(printerStatus(data,now).uncertain).toEqual([o.id]);
});
it("never substitutes a default printer and recovers polling without resending a claimed slip",async()=>{
  vi.useFakeTimers();
  const print=vi.fn(async()=>true);
  let attempts=0;
  const api=vi.fn(async b=>{
    if(b.action==="identity")return {status:200,data:{binding:"session"}};
    if(b.action==="details")return {status:200,data:{name:"Bếp",thread:"t",automatic:true,authority:1,revision:2}};
    if(b.action==="posStart")return {status:200,data:{printer:{enabled:true}}};
    if(b.action==="posVerify")return {status:200,data:{verified:b.job}};
    if(b.action==="posClaim"){
      attempts++;
      if(attempts===1)throw Error("offline");
      return {status:200,data:attempts===2?{job:{id:"job",...bill}}:{}};
    }
    throw Error("unconfirmed");
  });
  let response=0;
  counter=businessCounter({api,dialog:{showMessageBox:async()=>({response})},print});
  const pair=(device)=>counter.request(sender,{version:1,binding:"session",slot:"main",thread:"t",action:"pairPrinter",width:80,device});
  expect((await pair("none")).status).toBe(409);
  expect((await pair("POS1")).data.cancelled).toBe(true);
  response=1;
  expect((await pair("POS1")).status).toBe(200);
  await vi.advanceTimersByTimeAsync(18000);
  expect(attempts).toBeGreaterThanOrEqual(3);
  expect(print).toHaveBeenCalledTimes(1);
  counter.close();
  const before=attempts;
  await vi.advanceTimersByTimeAsync(20000);expect(attempts).toBe(before);
});

it.each([[58,1,true],[210,2,false]])("restores an approved %s mm printer without changing the print mode",async(width,response,automatic)=>{
  const {stationMemory}=await import("../../electron/business-api/station-memory.mjs");
  let map={};
  const tokens=new Map();
  const vault=stationMemory({read:()=>structuredClone(map),write:x=>{map=x;}},{
    isAsyncEncryptionAvailable:async()=>true,getSelectedStorageBackend:()=>"secure",
    encryptStringAsync:async value=>{const id="opaque"+tokens.size;tokens.set(id,value);return Buffer.from(id);},
    decryptStringAsync:async bytes=>({result:tokens.get(bytes.toString()),shouldReEncrypt:false})
  });
  const print=vi.fn(async()=>true);
  let claims=0;
  const api=vi.fn(async b=>{
    if(b.action==="identity")return {status:200,data:{binding:"active"}};
    if(b.action==="details")return {status:200,data:{name:"Cửa hàng",thread:"t",automatic:true,authority:1,revision:2}};
    if(b.action==="posStart")return {status:200,data:{printer:{enabled:true,remembered:b.remember}}};
    if(b.action==="posVerify")return {status:200,data:{verified:b.job}};
    if(b.action==="posClaim")return {status:200,data:++claims===2?{job:{id:"job",...bill}}:{}};
    if(["posReceipt","posStop"].includes(b.action))return {status:200,data:{}};
    throw Error("unexpected");
  });
  const opts={api,memory:vault,print,dialog:{showMessageBox:async()=>({response})}};
  const original=businessCounter(opts);
  vi.useFakeTimers();
  try{
    const started=await original.request(sender,{action:"pairPrinter",version:1,binding:"active",slot:"main",thread:"t",width,device:"POS1",remember:true});
    expect(started.status).toBe(200);
    expect(api.mock.calls.find(([b])=>b.action==="posStart")[0]).toMatchObject({automatic,remember:true});
    expect(JSON.stringify(map)).not.toMatch(/POS1|active/);
    expect(Object.keys(map)).toHaveLength(1);
    vi.clearAllTimers();
    counter=businessCounter(opts);
    await counter.resume();
    await vi.advanceTimersByTimeAsync(1);
    expect(print).toHaveBeenCalledTimes(1);
    expect(print.mock.calls[0].slice(2,4)).toEqual(["POS1",width]);
    expect(api.mock.calls.filter(([b])=>["posStart","posMode"].includes(b.action))).toHaveLength(1);
    await counter.close();
    expect(api.mock.calls.at(-1)[0].action).toBe("posStop");
    expect(map).toEqual({});
    await counter.resume();
    expect(claims).toBe(2);
  }finally{await original.close();}
});

it("renews only with the approved station proof and expires an abandoned station",()=>{
  const day=86400000;
  const data={book:{orders:[]}};
  station(data,{action:"posStart",proof,consent:true,remember:true},100);
  const first=data.printer.until;
  expect(station(data,{action:"posClaim",proof:"e".repeat(64)},10*day)).toBeUndefined();
  expect(data.printer.until).toBe(first);
  station(data,{action:"posClaim",proof},10*day);
  expect(data.printer.until).toBe(40*day);
  expect(station(data,{action:"posClaim",proof},40*day)).toBeUndefined();
});

it("keeps never-dispatched jobs distinct from uncertain prints and requires owner review for a marked reprint",()=>{
  const o=structuredClone(order), data={book:{orders:[o]}};
  station(data,{action:"posStart",consent:true,proof},10);
  prepareReceipt(data,o,21,20,21);
  const now=16*60000;
  expect(station(data,{action:"posClaim",proof},now).job).toBeUndefined();
  expect(o.pos.state).toBe("missed");
  const ask=copy=>station(data,{action:"posPrint",order:o.id,copy,consent:true},now+1);
  expect(ask(true).changed).toBe(false);
  expect(ask(false).changed).toBe(true);
  const {job}=station(data,{action:"posClaim",proof},now+2);
  expect(job.copy).toBeUndefined();
  station(data,{action:"posReceipt",proof,job:job.id,result:"submitted"},now+3);
  o.items[0].count=1;o.total=45000;
  expect(ask(false).changed).toBe(false);
  expect(ask(true).changed).toBe(false);
  expect(reconcileHandoff(data,{order:o.id,kind:"print",consent:true},now+4)).toBe(true);
  expect(ask(false).changed).toBe(false);
  expect(ask(true).changed).toBe(true);
  expect(ask(true).changed).toBe(false);
  const replacement=station(data,{action:"posClaim",proof},now+5,"test-counter").job;
  expect(replacement).toMatchObject({total:45000,copy:true});
  expect(receipt(replacement,58,"vi")).toContain("BẢN IN LẠI");
  expect(station(data,{action:"posClaim",proof},now+6).job).toBeUndefined();
});

it("revokes a paired operator on opt-out and drops an expired unconfirmed invitation",async()=>{
  await setup();
  const {code}=await send("cashierInvite",{});
  await new Promise(r=>setTimeout(r,5));
  await fixture.hook(fixture.rawEvent("owner",code));
  await vi.waitFor(()=>expect(fixture.bot.sent.some(m=>/Nhập \d{6}/.test(m.text))).toBe(true));
  const pin=fixture.bot.sent.find(m=>/Nhập \d{6}/.test(m.text)).text.match(/\d{6}/)[0];
  expect((await send("cashierPair",{candidate:pin})).cashier.paired).toBe(true);
  await fixture.hook(fixture.rawEvent("owner","Quên món"));
  expect((await sync()).cashier.paired).toBe(true);
  const stop=await fixture.hook(fixture.rawEvent("owner","Dừng bot"));
  expect(stop.status).toBe(200);
  expect((await sync()).cashier).toBeUndefined();
  await send("cashierInvite",{});
  expect((await sync()).cashier?.paired).toBe(false);
  const after=Date.now()+301000;
  fixture.f.settings.zaloShop.clock=()=>after;
  await fixture.f.reopen();
  expect((await sync()).cashier).toBeUndefined();
});

it("writes every skipped slip to the ledger on a remote stop",async()=>{
  await setup();
  await send("posStart",{proof});
  for(const [id,seq] of [["first",1],["second",2]]){
    await fixture.hook(fixture.event(id,"2 cơm gà tự lấy"));
    await fixture.hook(fixture.event(id,"Chốt DH00"+seq+"-1"));
  }
  expect((await sync()).printer.waiting).toBe(2);
  await send("posStop",{});
  await fixture.f.reopen();
  const rows=(await fixture.command("report")).accounts[0].handoffs;
  expect(rows.map(h=>h.printState)).toEqual(["skipped","skipped"]);
});

it("honours withdrawal with a full consent directory even without an existing customer entry",()=>{
  const noop=()=>{};
  const store={save:vi.fn(),favorites:{forget:vi.fn()},scrubSuggestions:noop,inbox:{forget:vi.fn()},cancelCustomer:vi.fn()};
  const row={endpoint:"synthetic",data:{grants:Object.fromEntries(Array.from({length:5000},(_,i)=>[i,{expires:100000}])),
    book:{orders:[],notes:[]}}};
  expect(admitCustomer(store,row,{text:"Dừng bot",timestamp:20,conversationId:"room"},"customer","dung bot",21,true,21)).toBe(false);
  expect(store.save).toHaveBeenCalledWith(row);
  expect(store.inbox.forget).toHaveBeenCalledWith(row,"customer");
  expect(store.cancelCustomer).toHaveBeenCalledWith(row,"room");
  expect(Object.keys(row.data.grants)).toHaveLength(5000);
  delete row.data.grants[0];
  const delayed={text:"Đồng ý cho bot xử lý đơn: 2 cơm gà",timestamp:19,conversationId:"room"};
  expect(admitCustomer(store,row,delayed,"customer","dong y cho bot xu ly don: 2 com ga",24,true,24)).toBe(false);
  expect(Object.keys(row.data.grants)).toHaveLength(4999);
  store.cancelPending=noop;
  expect(admitCustomer(store,row,{...delayed,timestamp:28},"customer","dong y cho bot xu ly don: 2 com ga",30,true,30)).toBe("2 cơm gà");
});

it("can reach a first unresolved slip after 50 subsequent receipts without crossing books",async()=>{
  const {businessBooks}=await import("../../apps/ai-pilot/zalo-finance.mjs");
  await setup();
  const {ledger,settings}=fixture.f;
  const books=businessBooks({ledger,settings});
  const {owner,slot,book}=ledger.db.prepare("SELECT owner,slot,book FROM zalo_ledgers").get();
  for(let i=1;i<=51;i++)books.handoff({owner,slot,data:{ledgerId:book}},
    {...order,id:"DH"+String(i).padStart(3,"0"),pos:{state:i===1?"unknown":"skipped"}});
  await send("disconnect",{});
  const first=(await fixture.command("statement",{book})).accounts[0];
  expect(first.handoffs).toHaveLength(50);
  expect(first.olderHandoffs).toBe(first.handoffs[49].version);
  const last=(await fixture.command("statement",{book,handoffBefore:first.olderHandoffs})).accounts[0];
  expect(last.offlineHandoffs).toBe(true);
  expect(last.handoffs).toMatchObject([{id:"DH001",printState:"unknown"}]);
  expect(last.olderHandoffs).toBeUndefined();
  expect(()=>books.report("unrelated","all","debts",book,first.olderHandoffs)).toThrow("not_found");
});

it.each(["price","payment","stop","timeout","jam"])("binds approval for a replacement to the reviewed paper version (%s)",reason=>{
  const o=structuredClone(order),data={book:{orders:[o]}};
  const pair={action:"posStart",proof,consent:true};
  station(data,pair,1);
  prepareReceipt(data,o,10,9,10);
  const claim={action:"posClaim",proof};
  const first=station(data,claim,11).job;
  station(data,{action:"posReceipt",job:first.id,result:"submitted",proof},12);
  const request={action:"posPrint",order:o.id,consent:true};
  expect(station(data,{...request,copy:true},13).changed).toBe(false);
  const review={order:o.id,kind:"print",consent:true};
  expect(reconcileHandoff(data,review,14)).toBe(true);
  expect(station(data,{...request,copy:true},15).changed).toBe(true);
  if(reason==="price"){o.items[0].price=10000;o.total=20000;}
  if(reason==="payment")o.paid=10000;
  if(reason==="stop"){station(data,{action:"posStop",consent:true},17);station(data,pair,18);}
  const retryAt=reason==="timeout"?1000000:20;
  const result=station(data,claim,retryAt);
  if(reason==="jam")expect(result.job).toMatchObject({copy:true,total:90000});
  else{
    expect(result.job).toBeUndefined();
    expect(station(data,request,retryAt+1).changed).toBe(false);
    expect(station(data,{...request,copy:true},retryAt+2).changed).toBe(false);
    expect(printerStatus(data,retryAt+3).uncertain).toContain(o.id);
  }
});

it.each([false,true])("retains the actual handoff day and cursor when only fulfillment changes (checked %s)",async checked=>{
  const {businessBooks}=await import("../../apps/ai-pilot/zalo-finance.mjs");
  await setup();
  const {ledger,settings}=fixture.f;
  let now=Date.parse("2026-12-26T23:58:00+07:00");
  const books=businessBooks({ledger,settings,clock:()=>now});
  const {owner,slot,book}=ledger.db.prepare("SELECT owner,slot,book FROM zalo_ledgers").get();
  const row={owner,slot,data:{ledgerId:book}};
  const o=structuredClone(order);
  const data={book:{orders:[o]}};
  station(data,{action:"posStart",proof,consent:true},now-20);
  prepareReceipt(data,o,now-10,now-15,now-10);
  const {job}=station(data,{action:"posClaim",proof},now-5);
  station(data,{action:"posReceipt",proof,job:job.id,result:"submitted"},now);
  if(checked)expect(reconcileHandoff(data,{order:o.id,consent:true,kind:"print"},now)).toBe(true);
  books.handoff(row,o);
  const prior=books.report(owner,"2026-12-26").accounts[0].handoffs;
  expect(prior).toHaveLength(1);
  now+=300000;
  books.handoff(row,{...o,phase:"shipping",revision:2});
  expect(books.report(owner,"2026-12-26").accounts[0].handoffs).toEqual(prior);
  expect(books.report(owner,"2026-12-27").accounts[0].handoffs).toBeUndefined();
});

it("records one verified refund on mobile, updating attention and the ledger without transferring funds",async()=>{
  await setup();
  await message("2 cơm gà tự lấy, đã chuyển khoản cọc 30.000 đồng");
  await message("Hủy đơn");
  const row=await sync(),[o]=row.orders;
  const paid=await send("payment",{id:o.id,orderRevision:o.revision,amount:30000},row);
  const request={action:"refund",binding:"b".repeat(64),slot:paid.slot,thread:paid.thread,revision:paid.revision,
    authority:paid.authority,id:o.id,orderAt:o.at,orderRevision:paid.orders[0].revision,amount:30000,consent:true};
  const mobile=extra=>mobileZaloConnection({...request,...extra},async({binding,...fields})=>{
    expect(binding).toBe(request.binding);
    const response=await fixture.call(fields);
    if(!response.ok)throw Error((await response.json()).error.code);
    return response.json();
  });
  expect((await fixture.command("attention")).kind).toBe("refund");
  await expect(mobile({consent:false})).rejects.toThrow("invalid_request");
  for(const mismatch of [{orderAt:o.at+1},{amount:1},{authority:paid.authority+1}])
    await expect(mobile(mismatch)).rejects.toThrow("shop_changed");
  expect((await mobile()).desk.totals.refund).toBe(0);
  expect((await fixture.command("attention")).count).toBe(0);
  await expect(mobile()).rejects.toThrow("shop_changed");
  expect((await fixture.command("report",{period:"all"})).totals).toMatchObject({net:0,returned:30000,received:30000});
});

it("lets the signed-in mobile owner opt into a printer, print once and hide it again",async()=>{
  await setup();
  const binding="b".repeat(64),business="f".repeat(64),account="owner@example.test";
  const kv=new Map();
  const call=async b=>{
    if(b.action==="identity")return {binding,account};
    const {binding:session,...fields}=b;
    expect(session).toBe(binding);
    return (await fixture.call(fields)).json();
  };
  const counter=async b=>{
    if(b.action==="identity")return {binding:business,account};
    expect(b.binding).toBe(business);
    const r=await businessRequest({command:c=>fixture.call(c),kv},b);
    expect(r.status).toBe(200);
    return r.json();
  };
  const current=await sync();
  const input={binding,slot:current.slot,thread:current.thread};
  const mobile=(action,extra={})=>mobileZaloConnection({...input,action,...extra},call,counter);
  const change=({revision,authority})=>({revision,authority,consent:true});
  const absent=(await mobile("desk")).desk;
  expect(absent.printing).toBeUndefined();
  await expect(mobile("printMode",{...change(absent),mode:"auto"})).rejects.toMatchObject({message:"shop_changed",status:409});
  await send("posStart",{proof,automatic:false});
  await message("2 cơm gà tự lấy");await message("Chốt DH001-1");
  const first=(await mobile("desk")).desk,o=first.orders[0];
  expect(first.printing).toBe("manual");
  for(const [block,change] of [["permission",{canManage:false}],["inactive",{phase:"paused"}],["automation",{shop:{automatic:false}}]]){
    const mock=async b=>{
      const r=await call(b);
      return b.action==="sync"?{...r,...change,shop:{...r.shop,...change.shop}}:r;
    };
    const {desk}=await mobileZaloConnection({...input,action:"desk"},mock,counter);
    expect(desk.printBlock).toBe(block);
    expect(desk.printing).toBeUndefined();
    expect(desk.orders[0].canPrint).toBeUndefined();
  }
  expect(o.canPrint).toBe(true);
  const intent={...change(first),id:o.id,orderRevision:o.revision,orderAt:o.at};
  await expect(mobile("printSlip",{...intent,consent:false})).rejects.toMatchObject({message:"invalid_request",status:400});
  await expect(mobile("printSlip",{...intent,orderAt:o.at+1})).rejects.toMatchObject({message:"shop_changed",status:409});
  await expect(mobileZaloConnection({...input,...intent,action:"printSlip"},call,async()=>({binding:business,account:"other@example.test"}))).rejects.toMatchObject({message:"shop_changed",status:409});
  expect((await sync()).printer.waiting).toBe(0);
  const paused=(await mobile("printMode",{...change(first),mode:"off"})).desk;
  expect(paused.printing).toBe("off");
  expect(paused.orders[0].canPrint).toBeUndefined();
  await expect(mobile("printSlip",{...intent,...change(paused)})).rejects.toMatchObject({message:"shop_changed",status:409});
  const enabled=(await mobile("printMode",{...change(paused),mode:"auto"})).desk;
  expect(enabled.printing).toBe("auto");
  expect((await sync()).printer.waiting).toBe(0);
  const request={...intent,...change(enabled)};
  const queued=(await mobile("printSlip",request)).desk;
  expect(queued.orders[0].printState).toBe("queued");
  expect(queued.orders[0].canPrint).toBeUndefined();
  await expect(mobile("printSlip",request)).rejects.toMatchObject({message:"shop_changed",status:409});
  const {job}=await send("posClaim",{proof});
  expect(job).toMatchObject({order:o.id,total:90000});
  await send("posReceipt",{proof,job:job.id,result:"submitted"});
  expect((await mobile("desk")).desk.orders[0].printState).toBe("submitted");
  expect((await send("posClaim",{proof})).job).toBeUndefined();
  expect(fixture.f.generations).toHaveLength(0);
});

it.each(["kiotviet","sapo"].flatMap(provider=>["claim","verify"].map(stage=>[provider,stage])))(
  "does not send to %s if the buyer changes their mind after %s",async(provider,stage)=>{
  await setup();
  await message("2 cơm gà tự lấy");await message("Chốt DH001-1");
  const s=await sync(),posts=[],kv=new Map();
  kv.put=kv.set;
  let claimed=false;
  const ctx={kv,key:Buffer.alloc(32,7),fetcher:providerMock(provider,posts),command:async b=>{
    const r=await fixture.call(b);
    if(stage==="claim" && b.action==="saleClaim" && r.ok)claimed=true;
    if(stage==="verify" && b.action==="saleVerify" && r.ok)await message("chot nham, huy don dum minh");
    return r;
  },authorize:async()=>{
    if(claimed){claimed=false;await message("chot nham, huy don dum minh");}
    return true;
  }};
  const ask=(action,fields)=>businessRequest(ctx,{version:1,action,slot:s.slot,thread:s.thread,provider,consent:true,...fields});
  const {id:link}=await (await ask("connect",{...credentials,provider})).json();
  const req={order:"DH001",link,revision:s.revision,authority:s.authority,...(provider==="kiotviet"?{branch:5}:{})};
  const {token}=await (await ask("preview",req)).json();
  expect(token).toBeTruthy();
  expect((await ask("transfer",{...req,token})).status).toBe(409);
  expect(posts).toHaveLength(0);
  const item=(await sync()).orders[0];
  expect(item.hold || item.phase==="cancelled").toBeTruthy();
  expect(item.transfer).toBeUndefined();
});

it.each(["kiotviet","sapo"])("allows fresh approval only when no order was sent to %s",async provider=>{
  const s=await setup();
  await message("2 cơm gà tự lấy");await message("Chốt DH001-1");
  const posts=[],kv=new Map();
  kv.put=kv.set;
  let detach=true;
  const ctx={kv,key:Buffer.alloc(32,7),authorize:()=>true,fetcher:providerMock(provider,posts),command:async b=>{
    const r=await fixture.call(b);
    if(detach && b.action==="saleClaim" && r.ok)kv.delete("retail/v1/"+provider);
    return r;
  }};
  const ask=async(action,body={},status=200)=>{
    const r=await businessRequest(ctx,{version:1,action,slot:s.slot,thread:s.thread,provider,consent:true,...body});
    expect(r.status).toBe(status);
    return r.json();
  };
  const approve=async()=>{
    const {id:link}=await ask("connect",{...credentials,provider});
    const {revision,authority}=await sync();
    const req={order:"DH001",link,revision,authority,...(provider==="kiotviet"?{branch:5}:{})};
    const {token}=await ask("preview",req);
    return {...req,token};
  };
  const previous=await approve();
  expect(await ask("transfer",previous,409)).toMatchObject({error:{code:"check_destination"}});
  expect(posts).toHaveLength(0);
  await fixture.f.reopen();
  expect((await sync()).orders[0].transfer).toBeUndefined();
  expect((await fixture.command("statement",{period:"all"})).accounts[0].handoffs[0].transfer.state).toBe("skipped");
  detach=false;
  const fresh=await approve();
  await ask("transfer",previous,409);
  expect(posts).toHaveLength(0);
  expect(await ask("transfer",fresh)).toEqual({result:"submitted",remote:"19"});
  expect(posts).toHaveLength(1);
});

it.each(["manual","off"])("keeps queued slips when mobile changes the mode to %s",async mode=>{
  const s=await setup();
  await send("posStart",{proof,automatic:true});
  await new Promise(r=>setTimeout(r,5));
  await message("2 cơm gà tự lấy");await message("Chốt DH001-1");
  const row=await sync(),binding="b".repeat(64),account="owner@example.test",kv=new Map();
  const auth=async b=>b.action==="identity"?{binding,account}:(await fixture.call(b)).json();
  const business=async b=>b.action==="identity"?{binding:"d".repeat(64),account}:(await businessRequest({kv,command:c=>fixture.call(c)},b)).json();
  const {desk}=await mobileZaloConnection({action:"printMode",binding,slot:s.slot,thread:s.thread,revision:row.revision,
    consent:true,authority:row.authority,mode},auth,business);
  expect(desk.printing).toBe(mode);
  expect((await sync()).printer.waiting).toBe(1);
  await fixture.hook(fixture.event("another","2 cơm gà tự lấy"));
  await fixture.hook(fixture.event("another","Chốt DH002-1"));
  expect((await sync()).orders[0].printState).toBeUndefined();
  expect((await send("posClaim",{proof})).job.order).toBe("DH001");
  expect((await send("posClaim",{proof})).job).toBeUndefined();
});

it("tells the owner to check preparation notes without sharing the actual text",async()=>{
  const posts=[],kv=new Map();
  kv.put=kv.set;
  const shop={slot:"main",thread:"t",phase:"active",revision:1,authority:1,orders:[{...order,instruction:"Private note"}]};
  const fetcher=vi.fn(providerMock("kiotviet",posts));
  const ctx={kv,key:Buffer.alloc(32,7),authorize:()=>true,fetcher,command:async()=>Response.json(shop)};
  const send=async(action,body={})=>businessRequest(ctx,{version:1,action,slot:shop.slot,thread:shop.thread,provider:"kiotviet",consent:true,...body});
  const {id:link}=await (await send("connect",credentials)).json();
  const view=await (await send("details")).json();
  expect(view.orders[0].hasInstruction).toBe(true);
  expect(JSON.stringify(view)).not.toContain("Private note");
  fetcher.mockClear();
  for(const action of ["preview","transfer"]){
    const r=await send(action,{authority:1,revision:1,branch:5,link,order:order.id});
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({error:{code:"check_notes"}});
  }
  expect(fetcher).not.toHaveBeenCalled();
});
