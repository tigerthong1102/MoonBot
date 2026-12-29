import {randomBytes} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {afterEach,expect,it,vi} from "vitest";
import {businessBooks} from "../../apps/ai-pilot/zalo-finance.mjs";
import {paymentPhoto,renderTransfer} from "../../apps/ai-pilot/zalo-payment.mjs";
import {slipPaymentNote} from "../../apps/ai-pilot/zalo-payment-ui.js";
import {createShop} from "../../apps/ai-pilot/zalo-hub.mjs";
import {shopStore} from "../../apps/ai-pilot/zalo-shop-store.mjs";
import {admitCustomer} from "../../apps/ai-pilot/zalo-shop-consent.mjs";
import {createChannel} from "../../apps/ai-pilot/zalo-shop.mjs";
import {handoffView,orderTransfer,prepareReceipt,reconcileHandoff,station} from "../../apps/business-api/print-jobs.mjs";
import {seal} from "../../apps/ai-pilot/ledger-seal.mjs";
import {digest} from "../../apps/ai-pilot/ledger-digest.mjs";

const owner="fixture-owner",slot="main",proof="a".repeat(64);
const midnight=Date.parse("2026-12-27T00:00:00+07:00");
const shop={products:[{name:"Cơm",price:50000,limit:10}],automatic:true,fee:0,kitchen:"Bếp",driver:"Giao"};
let db,channel;
afterEach(()=>{channel?.shutdown();channel=undefined;db?.close();vi.unstubAllEnvs();});

function fixture() {
  db=new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON; CREATE TABLE account_deletions(owner TEXT PRIMARY KEY);"+
    "CREATE TABLE mobile_threads(owner TEXT,id TEXT,title TEXT,updated INTEGER,PRIMARY KEY(owner,id));"+
    "CREATE TABLE mobile_turns(owner TEXT,thread TEXT,id TEXT PRIMARY KEY,prompt TEXT,answer TEXT,state TEXT,created INTEGER)");
  const ledger={db,requireOpen(){},tx(work){
    db.exec("BEGIN IMMEDIATE");
    try{const outcome=work();db.exec("COMMIT");return outcome;}catch(error){db.exec("ROLLBACK");throw error;}
  }};
  const settings={mobileAccountChat:true,zaloShop:{key:randomBytes(32),shops:[{owner,limit:100}]}};
  let now=midnight-1000;
  const clock=()=>now;
  const books=businessBooks({ledger,settings,clock});
  const store=shopStore(ledger,settings.zaloShop.key,clock,slot,books);
  store.create(owner,{accountId:"17",accountName:"Tiệm thử"},"17:synthetic-only",shop,100);
  const row=store.load(owner);
  row.phase="active";
  const o={id:"DH001",phase:"kitchen",at:now-1000,revision:1,customer:"Khách 1",sender:"fixture-contact",
    items:[{name:"Cơm",count:1,price:50000}],fee:0,total:50000,pickup:true,address:"",instruction:"",question:"",hold:""};
  row.data.book.orders.push(o);
  books.record(row,o);
  store.save(row);
  return {settings,ledger,clock,books,store,row,o,book:row.data.ledgerId,at(t){now=t;}};
}
function checkedPaper({clock,row,o,books}) {
  const at=clock();
  station(row.data,{action:"posStart",consent:true,proof},at-100,row.thread);
  prepareReceipt(row.data,o,at-50,at-50,at-50);
  const {job}=station(row.data,{action:"posClaim",proof},at-10,row.thread);
  station(row.data,{action:"posReceipt",proof,job:job.id,result:"submitted"},at,row.thread);
  expect(reconcileHandoff(row.data,{order:o.id,kind:"print",consent:true},at)).toBe(true);
  books.handoff(row,o);
}
function transfer({clock,row,o,books},result="submitted"){
  const cmd={action:"saleClaim",consent:true,order:o.id,provider:"sapo",destination:{store:"tiem-thu",name:"Tiệm"},
    orderRevision:o.revision,orderAt:o.at,total:o.total};
  const sale=orderTransfer(row.data,cmd,clock());
  orderTransfer(row.data,{action:"saleReceipt",provider:"sapo",order:o.id,id:sale.id,result,remote:"27"},clock());
  books.handoff(row,o);
}
const handoffs=(f,period="all")=>f.books.report(owner,period,"full",f.book).accounts[0].handoffs;
function openChannel(f){
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  const http=vi.fn(()=>{throw Error("unexpected vendor call");});
  channel=createChannel({...f,http,changed(){},slot});
  const execute=async(action,extra={})=>{
    const current=channel.current(owner);
    return channel.execute(owner,"fixture",{action,thread:current.thread,revision:current.revision,
      authority:current.data.authority,consent:true,...extra},()=>{});
  };
  return {execute,http};
}

it("keeps the QR reference for each same-name shop after both disconnect without retaining the QR or bank note",async()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  const f=fixture(),key=f.settings.zaloShop.key;
  f.settings.zaloShop.shops.push({owner,slot:"west",limit:100});
  const second=shopStore(f.ledger,key,f.clock,"west",f.books);
  second.create(owner,{accountId:"18",accountName:f.row.data.name},"fixture",shop,100);
  const bits=renderTransfer("TESTONLY"),codes=[];
  for(const row of [f.row,second.load(owner)]){
    row.data.payment={id:"fixture-qr",bits,note:"Private bank note"};
    const o={...f.o,phase:"done",sender:JSON.stringify(["buyer","private-room"])};
    row.data.book.orders=[o];
    f.books.record(row,o);
    const photo=paymentPhoto(row,{role:"customer",orderId:o.id},"private-room",row.data.payment.id,"Done");
    const code=photo.caption.match(/DH001 ([A-F0-9]{10}) Private bank note/)[1];
    expect(code).toEqual(o.paymentCode);
    codes.push(code);
    delete row.data.payment;
    f.books.record(row,o);
  }
  expect(codes[0]).not.toBe(codes[1]);
  db.exec("DELETE FROM zalo_shops");
  const http=vi.fn(()=>{throw Error("unexpected vendor call");});
  channel=createShop({...f,http,changed(){}});
  const run=(action,extras={})=>channel.execute(owner,"fixture",{action,period:"all",...extras},()=>{});
  for(const action of ["report","statement"]){
    const result=await run(action);
    expect(result.sources.map(a=>a.paymentCode)).toEqual(codes);
    expect(result.accounts).toMatchObject(codes.map(paymentCode=>({paymentCode,name:f.row.data.name,
      orders:[{id:"DH001",paymentCode,due:50000}]})));
    expect(JSON.stringify(result)).not.toMatch(/Private bank note|private-room|fixture-qr|thread/);
    expect(JSON.stringify(result)).not.toContain(bits);
  }
  const {accounts:[,west]}=await run("statement");
  const paid=await run("collect",{book:west.book,id:"DH001",version:west.orders[0].version,amount:20000,consent:true});
  expect(paid.accounts.map(a=>[a.orders[0].paymentCode,a.orders[0].due])).toEqual([[codes[0],50000],[codes[1],30000]]);
  expect(http).not.toHaveBeenCalled();
});

it.each(["kiotviet","sapo"])("keeps separate %s references after both shops disconnect without QR",async provider=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  const f=fixture(),http=vi.fn(()=>{throw Error("unexpected vendor call");});
  f.settings.zaloShop.shops.push({owner,slot:"west",limit:100});
  const west=shopStore(f.ledger,f.settings.zaloShop.key,f.clock,"west",f.books);
  west.create(owner,{accountId:"18",accountName:f.row.data.name},"18:synthetic-only",shop,100);
  channel=createShop({...f,http,changed(){}});
  const run=(action,extra={})=>channel.execute(owner,"fixture",{action,period:"all",consent:true,...extra},()=>{});
  const codes=[],threads=[];
  for(const store of [f.store,west]){
    const row=store.load(owner),o={...f.o};
    row.data.grants={[digest(JSON.stringify([row.endpoint,o.sender]))]:{state:"allowed",expires:midnight+86400000}};
    row.data.book.orders=[o];
    const destination={store:"tiem-thu",name:"Tiệm",...(provider==="kiotviet"?{branch:1}:{})};
    const claim={action:"saleClaim",thread:row.thread,consent:true,order:o.id,provider,destination,orderRevision:o.revision,orderAt:o.at,total:o.total};
    const {id}=orderTransfer(row.data,claim,f.clock());
    f.books.record(row,o);
    orderTransfer(row.data,{action:"saleReceipt",order:o.id,provider,id,result:"unknown"},f.clock());
    f.books.handoff(row,o);
    codes.push(digest(row.thread).slice(0,10).toUpperCase());
    threads.push(row.thread);
    row.phase="disconnecting";
    store.save(row);
    await run("disconnect",{slot:row.slot,thread:row.thread,revision:row.revision,localOnly:true});
    expect(store.load(owner)).toBeFalsy();
  }
  channel.shutdown();
  channel=createShop({...f,http,changed(){}});
  const result=await run("statement");
  expect(new Set(codes).size).toBe(2);
  expect(result.accounts).toMatchObject(codes.map(shopCode=>({offlineHandoffs:true,
    offline:[{id:"DH001",transferShopCode:shopCode}],
    handoffs:[{id:"DH001",transfer:{provider,shopCode,state:"unknown"}}]})));
  expect(result.sources.every(a=>!a.paymentCode)).toBe(true);
  for(const thread of threads)expect(JSON.stringify(result)).not.toContain(thread);
  expect(JSON.stringify(result)).not.toContain("fixture-contact");
  const second=result.accounts[1];
  const checked=await run("reconcileOffline",{book:second.book,id:"DH001",resolution:"checkTransfer",version:second.handoffs[0].version});
  expect(checked.accounts.map(a=>a.handoffs[0].transfer)).toMatchObject([
    {shopCode:codes[0],state:"unknown"},{shopCode:codes[1],state:"checked"}]);
  expect(checked.totals).toEqual(result.totals);
  expect(http).not.toHaveBeenCalled();
});

it("keeps each outstanding POS reference across handoff pages and overnight without borrowing a later code",async()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  const f=fixture(),code=digest(f.row.thread).slice(0,10).toUpperCase();
  const sale={provider:"sapo",state:"unknown",destination:{store:"tiem-thu"},shopCode:code};
  for(let i=1;i<=51;i++){
    const id="DH"+String(i).padStart(3,"0");
    f.books.record(f.row,{...f.o,id,sale});
  }
  f.books.record(f.row,{...f.o,id:"DH052",sale:{...sale,state:"skipped"}});
  f.books.record(f.row,{...f.o,id:"DH053",sale:{...sale,shopCode:undefined}});
  db.exec("DELETE FROM zalo_shops");
  const http=vi.fn(()=>{throw Error("unexpected vendor call");});
  channel=createShop({...f,http,changed(){}});
  const read=async(period,handoffBefore)=>(await channel.execute(owner,"fixture",{
    action:"statement",period,book:f.book,handoffBefore
  },()=>{})).accounts[0];
  const first=await read("all");
  expect(first.handoffs).toHaveLength(50);
  expect(first.handoffs.some(h=>h.id==="DH001")).toBe(false);
  expect(first.offline.filter(o=>o.transferShopCode===code)).toHaveLength(51);
  expect(first.offline.filter(o=>!o.transferShopCode).map(o=>o.id).sort()).toEqual(["DH052","DH053"]);
  const older=await read("all",first.olderHandoffs);
  expect(older.offline).toEqual(first.offline);
  f.at(midnight+1000);
  const next=await read("2026-12-27");
  expect(next.handoffs).toBeUndefined();
  expect(next.offline).toEqual(first.offline);
  f.books.handoff(f.row,{...f.o,id:"DH052",sale},midnight);
  const bill=period=>f.books.report(owner,period).accounts[0].orders.find(o=>o.id==="DH052");
  expect(bill("2026-12-26")).not.toHaveProperty("transferShopCode");
  expect(bill("2026-12-27").transferShopCode).toBe(code);
  expect(http).not.toHaveBeenCalled();
});

it("keeps the original ID-only POS reference on legacy transfers after reopening and review",()=>{
  const f=fixture();
  transfer(f,"unknown");
  f.store.save(f.row);
  const row=f.store.load(owner),order=row.data.book.orders[0];
  expect(f.store.view(row).orders[0].transfer).not.toHaveProperty("shopCode");
  expect(handoffs(f)[0].transfer).not.toHaveProperty("shopCode");
  expect(reconcileHandoff(row.data,{order:order.id,kind:"transfer",consent:true},f.clock())).toBe(true);
  f.books.handoff(row,order);
  expect(handoffs(f)[0].transfer.state).toBe("checked");
  expect(handoffs(f)[0].transfer).not.toHaveProperty("shopCode");
});

it("links a current order only once the balance becomes eligible for QR",async()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  const f=fixture(),{row,o}=f;
  row.data.payment={id:"fixture-qr",bits:renderTransfer("TESTONLY"),note:"Private note"};
  Object.assign(o,{phase:"done",total:500000000,items:[{name:"Kit",count:10,price:50000000}],
    sender:JSON.stringify(["buyer","private-room"])});
  row.data.grants={[digest(JSON.stringify([row.endpoint,o.sender]))]:{state:"allowed",expires:midnight+86400000}};
  f.books.record(row,o);
  f.store.save(row);
  channel=createShop({...f,http:vi.fn(()=>{throw Error("unexpected vendor call");}),changed(){}});
  const run=(action,extras={})=>channel.execute(owner,"fixture",{action,period:"all",...extras},()=>{});
  const before=await run("statement");
  expect(before.accounts[0].orders[0].paymentCode).toBeUndefined();
  f.at(midnight+1000);
  const after=await run("collect",{book:f.book,id:o.id,version:before.accounts[0].orders[0].version,amount:100000000,consent:true});
  const code=digest(row.thread).slice(0,10).toUpperCase();
  expect(after.accounts[0].orders[0]).toMatchObject({paymentCode:code,due:400000000});
  expect(f.store.load(owner).data.book.orders[0].paymentCode).toBe(code);
  expect(after.sources[0].paymentCode).toBe(code);
  expect((await run("report",{period:"2026-12-26"})).accounts[0].orders[0].paymentCode).toBeUndefined();
});

it("links outstanding slips to the right shop when QR is enabled after completion",async()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  const f=fixture();
  f.settings.zaloShop.shops.push({owner,slot:"west",limit:100});
  const west=shopStore(f.ledger,f.settings.zaloShop.key,f.clock,"west",f.books);
  west.create(owner,{accountId:"18",accountName:f.row.data.name},"fixture",shop,100);
  const stores=[f.store,west],codes=[];
  for(const store of stores){
    const row=store.load(owner);
    row.phase="active";
    const o={...f.o,phase:"done",sender:JSON.stringify(["buyer","private-room"])};
    row.data.grants={[digest(JSON.stringify([row.endpoint,o.sender]))]:{state:"allowed",expires:midnight+86400000}};
    row.data.book.orders=[o,{...o,id:"DH002",skipQr:true},{...o,id:"DH003",paid:o.total},{...o,id:"DH004"}];
    for(const order of row.data.book.orders)f.books.record(row,order,f.clock(),order.id==="DH004");
    store.save(row);
    codes.push(digest(row.thread).slice(0,10).toUpperCase());
  }
  expect(codes[0]).not.toBe(codes[1]);
  const http=vi.fn(()=>{throw Error("unexpected vendor call");});
  channel=createShop({...f,http,changed(){}});
  const run=(action,extra={})=>channel.execute(owner,"fixture",{action,period:"all",...extra},()=>{});
  const bits=renderTransfer("00020101021138520010A000000727012200060000000108TESTONLY0208QRIBFTTA53037045802VN63046DEB");
  const toggle=async(store,enabled)=>{
    const row=store.load(owner);
    await run("paymentQr",{slot:row.slot,thread:row.thread,revision:row.revision,authority:row.data.authority,
      consent:true,enabled,bits,note:"Bep may"});
  };
  const before=await run("statement");
  f.at(midnight+1000);
  await toggle(west,true);
  const partial=await run("statement",{watermark:before.watermark});
  expect(partial.sources.map(s=>s.paymentCode)).toEqual([undefined,codes[1]]);
  await toggle(f.store,true);
  const linked=await run("statement");
  expect(linked.totals).toEqual(before.totals);
  expect(linked.accounts.map(a=>a.orders.find(o=>o.id==="DH001").paymentCode)).toEqual(codes);
  expect(stores.map(store=>store.load(owner).data.book.orders[0].paymentCode)).toEqual(codes);
  expect(linked.accounts.every(a=>a.orders.filter(o=>o.id!=="DH001").every(o=>!o.paymentCode))).toBe(true);
  expect(JSON.stringify(linked)).not.toMatch(/Bep may|TESTONLY|private-room/);
  expect(JSON.stringify(linked)).not.toContain(bits);
  await toggle(west,false);
  await toggle(west,true);
  expect((await run("statement")).watermark).toBe(linked.watermark);
  expect((await run("report",{period:"2026-12-26"})).accounts.every(a=>a.orders.every(o=>!o.paymentCode))).toBe(true);
  expect(http).not.toHaveBeenCalled();
});

it("restores a pre-upgrade slip reference only from that order's ledger entry on reopen",()=>{
  const f=fixture(),{row,books}=f;
  const sender=JSON.stringify(["buyer","private-room"]);
  const older={...f.o,id:"DH002",phase:"done",sender};
  books.record(row,older);
  row.data.payment={id:"fixture-qr",bits:renderTransfer("TESTONLY"),note:"Bep May"};
  const issued={...f.o,phase:"done",sender};
  books.record(row,{...issued});
  row.data.book.orders=[issued,older];
  for(const o of row.data.book.orders)
    f.store.enqueue(row,o.id,"customer","private-room","Done",row.data.payment.id,f.clock()+120000);
  f.store.save(row);
  const before=books.report(owner,"all");
  const code=before.accounts[0].orders.find(o=>o.id===issued.id).paymentCode;
  expect(code).toBe(digest(row.thread).slice(0,10).toUpperCase());
  expect(f.store.load(owner).data.book.orders.every(o=>!o.paymentCode)).toBe(true);
  const reopen=()=>shopStore(f.ledger,f.settings.zaloShop.key,f.clock,slot,businessBooks(f));
  const store=reopen(),restored=store.load(owner),view=store.view(restored);
  expect(view.orders.map(o=>o.paymentCode)).toEqual([code,undefined]);
  expect(view.orders.map(o=>slipPaymentNote(view,o))).toEqual([code+" Bep May","Bep May"]);
  const pending=db.prepare("SELECT * FROM zalo_shop_outbox WHERE status='pending'").all();
  expect(pending).toHaveLength(2);
  for(const item of pending){
    const o=view.orders.find(order=>order.id===item.orderId);
    const {recipient,paymentRef,text}=store.unpack(restored,item);
    const photo=paymentPhoto(restored,item,recipient,paymentRef,text);
    expect(photo.caption).toContain("Nội dung chuyển khoản: "+o.id+" "+slipPaymentNote(view,o)+"\n");
  }
  expect(reopen().load(owner).revision).toBe(restored.revision);
  expect(books.report(owner,"all")).toEqual(before);
});

it("does not backfill a transfer reference for a skipped QR, an old receipt or a migrated sale",()=>{
  const f=fixture(),o={...f.o,phase:"done"};
  f.books.record(f.row,o);
  f.row.data.payment={id:"later"};
  f.books.record(f.row,o);
  f.books.record(f.row,{...o,id:"DH002",skipQr:true});
  f.books.record(f.row,{...o,id:"DH003"},f.clock(),true);
  f.books.record(f.row,{...o,id:"DH004",paid:o.total});
  const [a]=f.books.report(owner,"all").accounts;
  expect(a.paymentCode).toBeUndefined();
  expect(a.orders).toHaveLength(4);
  expect(a.orders.every(order=>!order.paymentCode)).toBe(true);
  expect(o.paymentCode).toBeUndefined();
  const fresh={...o,id:"DH005"};
  f.books.record(f.row,fresh);
  expect(fresh.paymentCode).toBe(digest(f.row.thread).slice(0,10).toUpperCase());
  expect(o.paymentCode).toBeUndefined();
});

it.each(["sapo","kiotviet"])("detects reused %s receipts across shifts and restarts",async provider=>{
  const f=fixture();
  const destination={store:"tiem-thu",name:"Tiệm",...(provider==="kiotviet"?{branch:1}:{})};
  const claim={action:"saleClaim",consent:true,provider,destination,orderAt:f.o.at,orderRevision:f.o.revision,total:f.o.total};
  const {id}=orderTransfer(f.row.data,{...claim,order:f.o.id},f.clock());
  orderTransfer(f.row.data,{action:"saleReceipt",provider,order:f.o.id,id,result:"submitted",remote:"27"},f.clock());
  f.o.phase="done";
  f.books.record(f.row,f.o);
  f.store.save(f.row);
  const {execute}=openChannel(f);
  await execute("newShift",{shop,carryDebt:true});
  const row=f.store.load(owner);
  const next={...f.o,id:"DH002",phase:"kitchen",sale:undefined};
  row.data.grants={[digest(JSON.stringify([row.endpoint,next.sender]))]:{state:"allowed",expires:midnight+86400000}};
  row.data.book.orders.push(next);
  f.books.record(row,next);
  f.store.save(row);
  channel.shutdown();
  db.exec("DROP TABLE IF EXISTS zalo_retail_receipts");
  f.books=businessBooks(f);
  const restarted=openChannel(f);
  const sale=await restarted.execute("saleClaim",{...claim,order:next.id});
  expect(await restarted.execute("saleReceipt",{id:sale.id,provider,order:next.id,result:"submitted",remote:"27"}))
    .toMatchObject({recorded:true,result:"unknown"});
  expect(handoffs(f).find(h=>h.id===next.id).transfer.state).toBe("unknown");
  expect(handoffs(f).find(h=>h.id===f.o.id).transfer.remote).toBe("27");
});

it("keeps the print before midnight and the independent transfer after midnight in their own periods",()=>{
  const f=fixture();
  checkedPaper(f);
  const prior=handoffs(f,"2026-12-26");
  f.at(midnight+1000); transfer(f,"unknown");
  expect(handoffs(f,"2026-12-26")).toEqual(prior);
  const [today]=handoffs(f,"2026-12-27");
  expect(today).toMatchObject({id:f.o.id,transfer:{provider:"sapo",state:"unknown"}});
  expect(today.printState).toBeUndefined();
  expect(handoffs(f)).toHaveLength(2);
  f.books.reconcileOffline(owner,{book:f.book,id:f.o.id,version:today.version,consent:true,resolution:"checkTransfer"},()=>undefined);
  expect(handoffs(f).find(h=>h.transfer).transfer.state).toBe("checked");
  expect(handoffs(f,"2026-12-26")).toEqual(prior);
});

it.each(["active","closed","disconnected"])("records a changed checked slip and the debt together when the order is %s",mode=>{
  const f=fixture();checkedPaper(f);
  f.o.phase="done";f.books.record(f.row,f.o);
  if(mode==="closed"){
    f.books.close(f.row,[f.o],f.clock());
    f.row.data.book.orders=[];
  }
  const [bill]=f.books.report(owner,"all").accounts[0].orders;
  const [old]=handoffs(f);
  f.at(midnight+1000);
  const cmd={book:f.book,id:f.o.id,version:bill.version,period:"all",consent:true,amount:20000};
  const active=()=>mode==="disconnected"?undefined:f.row;
  f.ledger.tx(()=>f.books.collect(owner,cmd,active));
  const [updated]=handoffs(f);
  expect(updated.printState).toBe("changed");
  if(mode==="active")expect(handoffView(f.o).printState).toBe(updated.printState);
  expect(f.books.report(owner,"all").totals).toMatchObject({gross:50000,received:20000,unsettled:30000});
  expect(handoffs(f,"2026-12-26")).toMatchObject([{version:old.version,printState:"checked",historical:true}]);
  const check=version=>f.books.reconcileOffline(owner,{...cmd,version,resolution:"checkPrint"},active);
  expect(()=>check(old.version)).toThrow("shop_changed");
  if(mode==="active"){
    expect(()=>check(updated.version)).toThrow("shop_changed");
    expect(reconcileHandoff(f.row.data,{order:f.o.id,kind:"print",consent:true},f.clock())).toBe(true);
    f.books.handoff(f.row,f.o);
  }else check(updated.version);
  expect(handoffs(f)[0].printState).toBe("checked");
  expect(()=>f.ledger.tx(()=>f.books.collect(owner,cmd,active))).toThrow("shop_changed");
});

it("allows the connected owner to check the current slip from a closed shift after collecting carried debt",async()=>{
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_PILOT","1");vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT","1");
  const f=fixture();checkedPaper(f);
  f.o.phase="done";f.books.record(f.row,f.o);
  f.row.data.grants={[digest(JSON.stringify([f.row.endpoint,f.o.sender]))]:{state:"allowed",expires:midnight+86400000}};
  f.store.save(f.row);
  const http=vi.fn(()=>{throw Error("unexpected vendor call");});
  channel=createShop({...f,http,changed(){}});
  const run=(action,body={})=>channel.execute(owner,"fixture",{action,slot,...body},()=>{});
  const live=await run("sync");
  const initial=await run("statement");
  const [account]=initial.accounts,[before]=account.handoffs;
  expect(before.closed).toBeUndefined();
  await run("newShift",{shop,thread:live.thread,revision:live.revision,authority:live.authority,consent:true,carryDebt:true});
  expect((await run("sync")).orders).toHaveLength(0);
  const refreshed=await run("statement",{watermark:initial.watermark});
  expect(refreshed.accounts[0].handoffs[0]).toMatchObject({version:before.version,closed:true});
  f.at(midnight+1000);
  const paid=await run("collect",{book:f.book,id:f.o.id,amount:20000,version:account.orders[0].version,consent:true});
  const [current]=paid.accounts[0].handoffs;
  expect(paid.accounts[0].offlineHandoffs).toBeUndefined();
  expect(current).toMatchObject({printState:"changed",closed:true});
  const [past]=(await run("statement",{period:"2026-12-26"})).accounts[0].handoffs;
  expect(past).toMatchObject({version:before.version,printState:"checked",historical:true});
  expect(past.closed).toBeUndefined();
  const check={book:f.book,id:f.o.id,consent:true,resolution:"checkPrint"};
  await expect(run("reconcileOffline",{...check,version:past.version})).rejects.toThrow("shop_changed");
  await expect(run("reconcileOffline",{...check,resolution:"checkTransfer",version:current.version})).rejects.toThrow("shop_changed");
  const confirmed=await run("reconcileOffline",{...check,version:current.version});
  expect(confirmed.accounts[0].handoffs[0]).toMatchObject({printState:"checked",closed:true});
  expect(confirmed.totals).toMatchObject({gross:50000,received:20000,unsettled:30000});
  await expect(run("reconcileOffline",{...check,version:current.version})).rejects.toThrow("shop_changed");
  expect(http).not.toHaveBeenCalled();
});

it("rolls back the payment, order and changed slip together if saving the active shop fails",()=>{
  const f=fixture();checkedPaper(f);
  f.o.phase="done";f.books.record(f.row,f.o);f.store.save(f.row);
  const before=f.books.report(owner,"all");
  const pay={book:f.book,id:f.o.id,version:before.accounts[0].orders[0].version,period:"all",consent:true,amount:20000};
  const failAfterSave=(_slot,row)=>{
    if(!row)return f.store.load(owner);
    f.store.save(row);
    throw Error("save failed");
  };
  expect(()=>f.ledger.tx(()=>f.books.collect(owner,pay,failAfterSave))).toThrow("save failed");
  expect(f.books.report(owner,"all")).toEqual(before);
  expect(f.store.load(owner).data.book.orders[0].settled??0).toBe(0);
});

it("retains a cancelled transfer after contact expiry and lets the owner reconcile and close the shift",async()=>{
  const f=fixture();transfer(f);
  f.o.phase="cancelled";f.o.address="Địa chỉ khách thử";f.o.question="Câu hỏi thử";f.o.instruction="Ghi chú thử";
  f.row.data.book.notes.push({order:f.o.id,text:"Tin riêng"});
  f.books.record(f.row,f.o);f.store.save(f.row);
  const {execute,http}=openChannel(f);
  const current=channel.current(owner),[redacted]=current.data.book.orders;
  expect(redacted).toMatchObject({id:f.o.id,phase:"cancelled",contactExpired:true,sender:"",address:"",instruction:"",question:""});
  expect(current.data.book.notes).toEqual([]);
  expect(handoffView(redacted).transfer.state).toBe("changed");
  await expect(execute("newShift",{shop})).rejects.toThrow("handoff_unfinished");
  await execute("checkHandoff",{kind:"transfer",order:f.o.id});
  await execute("newShift",{shop});
  expect(channel.current(owner).data.book.orders).toEqual([]);
  expect(handoffs(f)[0].transfer.state).toBe("checked");
  expect(http).not.toHaveBeenCalled();
});

it("reflects erasure of an approved instruction in the ledger when the customer withdraws after delivery",()=>{
  const f=fixture();
  f.o.instruction="Để sốt riêng";
  checkedPaper(f);
  f.o.phase="done";f.books.record(f.row,f.o);f.store.save(f.row);
  const event={text:"Dừng bot",conversationId:"fixture-chat",timestamp:f.clock()};
  admitCustomer(f.store,f.row,event,f.o.sender,"dung bot",f.clock(),true,f.clock());
  const [live]=f.store.load(owner).data.book.orders;
  expect(live.instruction).toBe("");
  expect(live.sender).toBe("");
  expect(handoffView(live).printState).toBe("changed");
  expect(handoffs(f)[0].printState).toBe("changed");
  expect(JSON.stringify(f.books.report(owner,"all"))).not.toContain("Để sốt riêng");
});

it("pages old shifts by the recorded versions and refuses a different shop owner's book",()=>{
  const f=fixture();
  const ids=Array.from({length:51},(_,i)=>"DH"+String(i+1).padStart(3,"0"));
  for(const id of ids)f.books.handoff(f.row,{...f.o,id,pos:{state:"unknown"}});
  const previous=handoffs(f,"2026-12-26");
  expect(previous).toHaveLength(50);
  const watermark=f.books.watermark(owner);
  f.at(midnight+1000);
  f.books.handoff(f.row,{...f.o,id:ids[0],pos:{state:"missed"}});
  const first=f.books.report(owner,"2026-12-26","full",f.book).accounts[0];
  expect(first.handoffs).toEqual(previous);
  const last=f.books.report(owner,"2026-12-26","full",f.book,first.olderHandoffs).accounts[0];
  expect(last.handoffs).toMatchObject([{id:ids[0],printState:"unknown",historical:true}]);
  expect(last.olderHandoffs).toBeUndefined();
  expect(handoffs(f,"2026-12-27")).toMatchObject([{id:ids[0],printState:"missed"}]);
  expect(f.books.watermark(owner)).not.toBe(watermark);
  expect(()=>f.books.report("other-owner","all","full",f.book,first.olderHandoffs)).toThrow("not_found");
});

it("saves every expired print and the newly claimed slip together, and leaves an empty renewal out of the ledger",async()=>{
  const f=fixture(),now=f.clock(),{data}=f.row;
  const grant=digest(JSON.stringify([f.row.endpoint,f.o.sender]));
  data.grants={[grant]:{state:"allowed",expires:now+9*86400000}};
  data.book.orders.push({...f.o,id:"DH002"},{...f.o,id:"DH003"});
  station(data,{action:"posStart",consent:true,proof,remember:true},now-1200000,f.row.thread);
  for(const [i,o] of data.book.orders.entries()){
    const at=now-(i<2?1100000:100);
    prepareReceipt(data,o,at,at,at);
    f.books.handoff(f.row,o);
  }
  f.store.save(f.row);
  const {execute,http}=openChannel(f);
  const {job}=await execute("posClaim",{proof});
  expect(job.order).toBe("DH003");
  expect(job.shop).toBe(f.row.data.name+" · "+digest(f.row.thread).slice(0,10).toUpperCase());
  expect(Object.fromEntries(handoffs(f).map(h=>[h.id,h.printState]))).toEqual({DH001:"missed",DH002:"missed",DH003:"claimed"});
  await execute("posReceipt",{job:job.id,result:"submitted",proof});
  const before=handoffs(f),record=vi.spyOn(f.books,"handoff");
  f.at(now+8*86400000);
  expect((await execute("posClaim",{proof})).job).toBeUndefined();
  expect(record).not.toHaveBeenCalled();
  expect(handoffs(f)).toEqual(before);
  expect(http).not.toHaveBeenCalled();
});

it.each([true,false])("preserves legacy print and transfer times across restart (transaction interface %s)",hasTransaction=>{
  const f=fixture();
  const at=f.clock(),id=f.o.id;
  const transfer={provider:"sapo",destination:{store:"tiem-thu"},state:"unknown"};
  db.exec("CREATE TABLE IF NOT EXISTS zalo_handoffs(seq INTEGER PRIMARY KEY AUTOINCREMENT,book TEXT NOT NULL REFERENCES zalo_ledgers(book) ON DELETE CASCADE,"+
    "bill TEXT NOT NULL,at INTEGER NOT NULL,content BLOB NOT NULL,UNIQUE(book,bill))");
  const scope=JSON.stringify(["zalo-business-v1",owner,slot,f.book,["handoff",id,at]]);
  const content=seal(f.settings.zaloShop.key,scope,JSON.stringify({id,printState:"checked",transfer}));
  db.prepare("INSERT INTO zalo_handoffs(seq,book,bill,at,content) VALUES(?,?,?,?,?)").run(18,f.book,id,at,content);
  f.at(midnight+500);
  const options={...f,ledger:hasTransaction?f.ledger:{db}};
  f.books=businessBooks(options);
  const receipts=handoffs(f,"2026-12-26");
  expect(receipts).toHaveLength(2);
  expect(receipts.find(h=>h.printState)?.printState).toBe("checked");
  const retail=receipts.find(h=>h.transfer);
  expect(retail.transfer).toEqual(transfer);
  expect(retail.version).toBeGreaterThan(18);
  f.books=businessBooks(options);
  expect(handoffs(f,"2026-12-26")).toEqual(receipts);
  f.books.reconcileOffline(owner,{book:f.book,id,version:retail.version,resolution:"checkTransfer",consent:true},()=>undefined);
  expect(handoffs(f,"2026-12-26").find(h=>h.transfer)).toMatchObject({version:retail.version,historical:true,transfer:{state:"unknown"}});
  expect(handoffs(f,"2026-12-27")).toMatchObject([{id,transfer:{state:"checked"}}]);
});
