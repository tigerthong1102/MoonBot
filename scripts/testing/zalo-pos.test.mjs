import {admitCustomer} from "../../apps/ai-pilot/zalo-shop-consent.mjs";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {shopFixture} from "./zalo-shop-fixture.mjs";
import {allowedAction} from "../../apps/ai-pilot/zalo-edge/store.mjs";
import {printerStatus,reconcileHandoff,station,prepareReceipt} from "../../apps/business-api/print-jobs.mjs";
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
it("keeps operator actions out of device sharing roles",()=>{
  for(const action of ["posClaim","posReceipt","posStart","posStop","saleClaim","saleReceipt","checkHandoff"]){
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
  expect(await spool(Window,bill,"POS1",58,"vi",()=>true)).toBe(true);
  expect(print).toHaveBeenCalledTimes(1);
  expect(print.mock.calls[0][0]).toMatchObject({silent:true,copies:1,deviceName:"POS1"});
  expect(destroy).toHaveBeenCalledTimes(3);
});
const product={id:12,code:"CG",name:"Cơm gà",unit:"",price:45000};
function providerMock(provider,posts,timeout=false){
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
    posts.push(JSON.parse(init.body));
    if(timeout)throw Error("uncertain");
    return Response.json(kiot?{id:19,total:90000,totalPayment:0,branchId:5}:{order:{id:19,total_price:"90000.00",financial_status:"pending"}});
  };
}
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
  expect(()=>salePlan(provider,catalog,plan.branchId,{...order,paid:1})).toThrow("check_order");
});
it("blocks alternate hosts and redacts vendor failures",async()=>{
  for(const store of ["127.0.0.1","test.host","a@b","a/b","-invalid"])expect(()=>destination({...credentials,store})).toThrow();
  await expect(retailApi(credentials,()=>{throw Error(credentials.secret);})).rejects.toThrow(/^provider_unavailable$/);
});
it.each([["kiotviet",false],["kiotviet",true],["sapo",false],["sapo",true]])(
  "transfers to %s with confirmed destination and durable receipt, timeout=%s",async(provider,timeout)=>{
  const auth={...credentials,provider};
  const route=provider==="kiotviet"?{branch:5}:{};
  const target={store:auth.store,...route};
  await setup();
  await message("2 cơm gà tự lấy");await message("Chốt DH001-1");
  const s=await sync(),o=s.orders[0],posts=[];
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
  expect(current.orders[0].transfer).toMatchObject({provider,destination:target});
  expect(current.orders[0].paid??0).toBe(0);
  await ask("disconnect",{...ref,consent:true});
  expect(kv.has("retail/v1/"+provider)).toBe(false);
  await send("disconnect",{});
  const {accounts}=await fixture.command("report");
  const a=(await fixture.command("statement")).accounts[0];
  const cancelled=await fixture.command("reconcileOffline",{book:a.book,version:a.offline[0].version,id:"DH001",amount:0,consent:true,resolution:"cancel"});
  const h=cancelled.accounts[0].handoffs[0];
  expect(h.transfer.state).toBe("changed");
  const review={book:a.book,id:h.id,version:h.version,consent:true,resolution:"checkTransfer"};
  expect((await fixture.command("reconcileOffline",review)).accounts[0].handoffs[0].transfer.state).toBe("checked");
  await expect(fixture.command("reconcileOffline",review)).rejects.toThrow("shop_changed");
  expect(accounts[0].handoffs[0].transfer).toMatchObject({provider,state:timeout?"unknown":"submitted",destination:target});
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

it("remembers only a locally approved printer, reconnects after launch and revokes on sign-out",async()=>{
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
    if(b.action==="posClaim")return {status:200,data:++claims===2?{job:{id:"job",...bill}}:{}};
    if(["posReceipt","posStop"].includes(b.action))return {status:200,data:{}};
    throw Error("unexpected");
  });
  const opts={api,memory:vault,print,dialog:{showMessageBox:async()=>({response:1})}};
  const original=businessCounter(opts);
  vi.useFakeTimers();
  try{
    const started=await original.request(sender,{action:"pairPrinter",version:1,binding:"active",slot:"main",thread:"t",width:58,device:"POS1",remember:true});
    expect(started.status).toBe(200);
    expect(JSON.stringify(map)).not.toMatch(/POS1|active/);
    expect(Object.keys(map)).toHaveLength(1);
    vi.clearAllTimers();
    counter=businessCounter(opts);
    await counter.resume();
    await vi.advanceTimersByTimeAsync(1);
    expect(print).toHaveBeenCalledTimes(1);
    expect(print.mock.calls[0].slice(2,4)).toEqual(["POS1",58]);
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
