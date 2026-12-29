import {handoffView} from "../business-api/print-jobs.mjs";
import {handoffLedger} from "./zalo-handoff-ledger.mjs";
import {inventoryStore} from "./zalo-inventory.mjs";
import { createHmac,randomUUID } from "node:crypto";
import { businessPeriod } from "../../shared/zalo-command.mjs";
import { shopCode } from "./ledger-digest.mjs";
import { open,seal } from "./ledger-seal.mjs";
import { Fault } from "./fault.mjs";

export const emptyTotals=()=>({finished:0,goods:0,fees:0,gross:0,verified:0,unsettled:0,cod:0,advances:0,refund:0,
  opening:0,issued:0,recovered:0,received:0,returned:0,adjustment:0,net:0});
const safe=n=>{if (!Number.isSafeInteger(n)) throw new Fault(409,"shop_total_limit");return n;};
export function combine(t,delta) {
  for (const key of Object.keys(t)) t[key]=safe(t[key]+(delta[key] ?? 0));
  return t;
}
const formatter=new Intl.DateTimeFormat("vi-VN",{dateStyle:"short",timeStyle:"medium",timeZone:"Asia/Ho_Chi_Minh"});
const time=n=>formatter.format(n);
const date=n=>new Date(n+25200000).toISOString().slice(0,10);
const changed=()=>{throw new Fault(409,"shop_changed");};
const paid=o=>(o.paid||0)+(o.settled||0);
const debt=o=>o.phase==="done"?o.total-paid(o):0;
const position=o=>{
  const done=o.phase==="done",cancel=o.phase==="cancelled",cash=paid(o);
  return {finished:Number(done),gross:done?o.total:0,fees:done?o.fee:0,goods:done?o.total-o.fee:0,
    verified:done?cash:0,unsettled:debt(o),cod:o.phase==="shipping" && !o.pickup && !o.hold?o.total-cash:0,
    advances:!done && !cancel?cash:0,refund:cancel && !o.refunded?cash:0};
};
function movement(before,after) {
  const a=position(before),b=position(after),out=emptyTotals();
  for(const k of Object.keys(a)) out[k]=b[k]-a[k];
  out.issued=Math.max(0,out.unsettled);
  out.recovered=Math.max(0,-out.unsettled);
  const delta=paid(after)-paid(before);
  out.received=Math.max(0,delta);
  out.adjustment=Math.min(0,delta);
  out.returned=after.refunded && !before.refunded?paid(after):0;
  out.net=delta-out.returned;
  return out;
}

export function businessBooks({ledger,settings,clock=Date.now}) {
  const {db}=ledger,key=settings.zaloShop.key;
  db.exec('CREATE TABLE IF NOT EXISTS zalo_ledgers(book TEXT PRIMARY KEY,owner TEXT NOT NULL,slot TEXT NOT NULL,meta BLOB NOT NULL);'+
    'CREATE INDEX IF NOT EXISTS zalo_ledger_owner ON zalo_ledgers(owner,slot);'+
    'CREATE TABLE IF NOT EXISTS zalo_entries(seq INTEGER PRIMARY KEY AUTOINCREMENT,book TEXT NOT NULL REFERENCES zalo_ledgers(book) ON DELETE CASCADE,'+
    'bill TEXT NOT NULL,at INTEGER NOT NULL,until INTEGER,closed INTEGER,carried INTEGER NOT NULL,content BLOB NOT NULL);'+
    'CREATE UNIQUE INDEX IF NOT EXISTS zalo_latest ON zalo_entries(book,bill) WHERE until IS NULL;'+
    'CREATE INDEX IF NOT EXISTS zalo_in_period ON zalo_entries(book,at);'+
    'CREATE INDEX IF NOT EXISTS zalo_carry ON zalo_entries(book,carried,until);'+
    'CREATE TABLE IF NOT EXISTS zalo_daily(book TEXT NOT NULL REFERENCES zalo_ledgers(book) ON DELETE CASCADE,day TEXT NOT NULL,payload BLOB NOT NULL,PRIMARY KEY(book,day));'+
    'CREATE TABLE IF NOT EXISTS zalo_closed(book TEXT NOT NULL REFERENCES zalo_ledgers(book) ON DELETE CASCADE,at INTEGER NOT NULL,payload BLOB NOT NULL);'+
    'CREATE INDEX IF NOT EXISTS zalo_closing ON zalo_closed(book,at);'+
    'CREATE TRIGGER IF NOT EXISTS retire_zalo_ledgers AFTER INSERT ON account_deletions BEGIN DELETE FROM zalo_ledgers WHERE owner=NEW.owner; END;');
  const token=(a,type)=>JSON.stringify(["zalo-business-v1",a.owner,a.slot,a.book,type]);
  const inventory=inventoryStore(db,key,clock);
  const pack=(a,t,x)=>seal(key,token(a,t),JSON.stringify(x));
  const unpack=(a,t,b)=>JSON.parse(open(key,token(a,t),b));
  const handoffs=handoffLedger(ledger,pack,unpack,(...fields)=>createHmac("sha256",key)
    .update(JSON.stringify(["zalo-retail-receipt-v1",...fields])).digest("hex"));
  const account=row=>({owner:row.owner,slot:row.slot,book:row.data.ledgerId});
  const latest=db.prepare("SELECT * FROM zalo_entries WHERE book=? AND bill=? AND until IS NULL");
  const read=(a,r)=>unpack(a,["bill",r.bill,r.at,r.seq],r.content);
  function create(row,legacy=false) {
    row.data.ledgerId=randomUUID();
    const a=account(row);
    db.prepare("INSERT INTO zalo_ledgers VALUES(?,?,?,?)").run(a.book,a.owner,a.slot,pack(a,"meta",{name:row.data.name,legacy}));
  }
  // Only the short code belongs in the books. Never save the QR image, bank
  // details, custom note or thread, and do not infer that a payment was sent.
  function rememberCode(a,code) {
    const stored=db.prepare("SELECT meta FROM zalo_ledgers WHERE book=?").get(a.book);
    const meta=unpack(a,"meta",stored.meta);
    if(meta.paymentCode===code)return;
    if(meta.paymentCode)changed();
    db.prepare("UPDATE zalo_ledgers SET meta=? WHERE book=?").run(pack(a,"meta",{...meta,paymentCode:code}),a.book);
  }
  function apply(a,item,previous,at,closed=null,code) {
    const prior=previous?read(a,previous):{};
    if(previous && at<previous.at) throw new Fault(409,"shop_clock_changed");
    if(item.phase==="done") {
      item.completed=prior.completed ?? at;
      if(prior.paymentCode)item.paymentCode=prior.paymentCode;
      else if(prior.phase!=="done" && code){
        rememberCode(a,code);
        item.paymentCode=code;
      }
    }
    if(!item.party && prior.party) item.party=prior.party;
    if(JSON.stringify(prior)===JSON.stringify(item)) return;
    const change=movement(prior,item);
    if(previous) db.prepare("UPDATE zalo_entries SET until=? WHERE seq=?").run(at,previous.seq);
    const carried=item.paymentReview || debt(item)>0 || (item.phase!=="done" && (item.phase!=="cancelled" || (item.paid && !item.refunded)));
    const seq=db.prepare("INSERT INTO zalo_entries(book,bill,at,closed,carried,content) VALUES(?,?,?,?,?,x'')").run(a.book,item.id,at,closed,carried?1:0).lastInsertRowid;
    db.prepare("UPDATE zalo_entries SET content=? WHERE seq=?").run(pack(a,["bill",item.id,at,seq],item),seq);
    const day=date(at);
    const saved=db.prepare("SELECT payload FROM zalo_daily WHERE book=? AND day=?").get(a.book,day);
    const delta=combine(saved?unpack(a,day,saved.payload):emptyTotals(),change);
    db.prepare("INSERT OR REPLACE INTO zalo_daily VALUES(?,?,?)").run(a.book,day,pack(a,day,delta));
  }
  function handoff(row,o,at=clock()){
    if(!o || (!o.pos && !o.sale))return;
    const a=account(row);
    const {printState,transfer}=handoffView(o);
    handoffs.save(a,o.id,"printState",printState,at);
    handoffs.save(a,o.id,"transfer",transfer,at);
  }
  function paymentCodeFor(row,o) {
    const due=debt(o);
    if(!o.sample && !o.skipQr && !o.hold && !o.paymentReview && !o.contactExpired && row.data.payment?.id &&
      row.thread && Number.isSafeInteger(due) && due>0 && due<500000000)return shopCode(row.thread);
  }
  function restorePaymentCodes(row) {
    const a=account(row);
    let restored=false;
    for(const o of row.data.book.orders){
      if(o.phase!=="done" || o.paymentCode)continue;
      const entry=latest.get(a.book,o.id);
      if(!entry || entry.closed!==null)continue;
      const item=read(a,entry);
      if(item.phase!=="done" || !item.paymentCode)continue;
      o.paymentCode=item.paymentCode;
      restored=true;
    }
    return restored;
  }
  function enablePaymentCodes(row) {
    const a=account(row),at=clock();
    for(const o of row.data.book.orders) {
      const paymentCode=paymentCodeFor(row,o);
      if(!paymentCode)continue;
      const previous=latest.get(a.book,o.id);
      if(!previous || previous.closed!==null)continue;
      const item=read(a,previous);
      if(item.estimated || item.hold || item.paymentReview || debt(item)!==debt(o))continue;
      if(!item.paymentCode){
        rememberCode(a,paymentCode);
        apply(a,{...item,paymentCode},previous,at);
      }
      o.paymentCode=item.paymentCode??paymentCode;
    }
  }
  function record(row,o,at=clock(),legacy=false,closed=null) {
    handoff(row,o,at);
    const a=account(row);
    const previous=latest.get(a.book,o.id);
    if(!previous && !o.paid && !o.paymentReview && !["kitchen","shipping","done","cancelled"].includes(o.phase)) return;
    const item={id:o.id,items:o.items.map(({name,count,unit,price})=>({name,count,unit,price})),phase:o.phase,hold:!!o.hold,
      total:o.total,fee:o.fee,pickup:!!o.pickup,paid:o.paid||0,refunded:!!o.refunded,dispatched:!!o.dispatched,settled:o.settled||0};
    if(o.paymentReview)item.paymentReview=true;
    if(legacy) item.estimated=true;
    if(o.sender) item.party="KH-"+createHmac("sha256",key).update(token(a,["party",o.sender])).digest("hex").slice(0,12).toUpperCase();
    apply(a,item,previous,at,closed,legacy?undefined:paymentCodeFor(row,o));
    // Live slips must use only the reference recorded for this receivable.
    if(item.paymentCode)o.paymentCode=item.paymentCode;
    else delete o.paymentCode;
  }
  function close(row,orders,at,legacy=false) {
    const a=account(row);
    const completed=orders.filter(o=>o.phase==="done");
    const r={count:completed.length,gross:0,fees:0,verified:0,estimated:legacy};
    const set=db.prepare("UPDATE zalo_entries SET closed=? WHERE book=? AND bill=? AND closed IS NULL");
    for (const o of orders) {
      if (legacy) record(row,o,at,true,at);
      else set.run(at,a.book,o.id);
      if(o.phase==="done") {r.gross=safe(r.gross+o.total);r.fees=safe(r.fees+o.fee);r.verified=safe(r.verified+paid(o));}
    }
    if(orders.length) db.prepare("INSERT INTO zalo_closed VALUES(?,?,?)").run(a.book,at,pack(a,["shift",at],r));
  }
  function accounts(owner) {
    return db.prepare("SELECT * FROM zalo_ledgers WHERE owner=? ORDER BY rowid").all(owner)
      .map(a=>({...a,...unpack(a,"meta",a.meta)}));
  }
  function windowOf(value) {
    const period=businessPeriod(value,clock());
    if(!period) throw new Fault(400,"invalid_period");
    return period;
  }
  function sum(a,p) {
    const totals=emptyTotals(),from=date(p.start),to=date(p.end-1);
    for(const {day,payload} of db.prepare("SELECT day,payload FROM zalo_daily WHERE book=? AND day<=? ORDER BY day").iterate(a.book,to)) {
      const d=unpack(a,day,payload);
      if(day>=from) combine(totals,d);
      else {
        for(const k of ["unsettled","cod","advances","refund"]) totals[k]=safe(totals[k]+d[k]);
        totals.opening=totals.unsettled;
      }
    }
    return totals;
  }
  function rows(a,p,onlyDebts) {
    const select="SELECT * FROM zalo_entries WHERE book=? AND at<? AND (until IS NULL OR until>=?) AND ";
    const query=onlyDebts?db.prepare(select+"carried=1 ORDER BY seq DESC").iterate(a.book,p.end,p.end):
      db.prepare(select+"(at>=? OR carried=1) ORDER BY seq DESC").iterate(a.book,p.end,p.end,p.start);
    const orders=[],pending=new Map();
    for(const r of query) {
      const o=read(a,r);
      if(onlyDebts && !debt(o) && date(p.end-1)!==p.today) continue;
      const closed=r.closed && r.closed<p.end;
      orders.push({...o,version:r.seq,due:debt(o),time:time(o.completed ?? r.at),posted:time(r.at),shift:closed?time(r.closed):"Chưa chốt ca",
        age:o.completed?Math.floor((Date.parse(date(p.end-1))-Date.parse(date(o.completed)))/86400000):0});
      if(r.carried && o.phase!=="done")pending.set(o.id,orders.at(-1));
    }
    handoffs.attachTransferCodes(a,p.end,pending);
    return orders;
  }
  function report(owner,value,mode="full",book,handoffBefore) {
    if(handoffBefore!==undefined && (!book || !Number.isSafeInteger(handoffBefore) || handoffBefore<1))changed();
    const p=windowOf(value),totals=emptyTotals(),list=accounts(owner);
    if(book!==undefined && !list.some(a=>a.book===book)) throw new Fault(404,"not_found");
    const included=list.filter(a=>book===undefined || book===a.book);
    const result=included.map(a=>{
      const summary=sum(a,p);
      combine(totals,summary);
      const records=mode==="summary"?[]:rows(a,p,mode==="debts");
      const closed=mode==="full"?db.prepare("SELECT * FROM zalo_closed WHERE book=? AND at>=? AND at<? ORDER BY at DESC")
        .all(a.book,p.start,p.end).map(c=>({...unpack(a,["shift",c.at],c.payload),time:time(c.at)})):[];
      const latest=mode==="summary"?[]:handoffs.rows(a,p,handoffBefore).map(({at,...entry})=>({...entry,time:time(at)}));
      return {book:a.book,name:a.name,slot:a.slot,paymentCode:a.paymentCode,legacy:a.legacy,summary,orders:records,closed,...(latest.length?{handoffs:latest.slice(0,50)}:{}),...(latest.length>50?{olderHandoffs:latest[49].version}:{}),...(handoffBefore?{handoffBefore}:{})};
    });
    return {phase:"statement",period:p.key,label:p.label,today:p.today,current:date(p.end-1)===p.today,totals,accounts:result,
      sources:list.map(({book,name,slot,paymentCode})=>({book,name,slot,paymentCode})),book,asOf:time(clock())};
  }
  function watermark(owner) {
    const latest=db.prepare("SELECT max(seq) stamp FROM zalo_entries WHERE book=?");
    const moves=db.prepare("SELECT max(seq) stamp FROM zalo_stock_moves WHERE book=?");
    const closing=db.prepare("SELECT rowid FROM zalo_closed WHERE book=? ORDER BY at DESC,rowid DESC LIMIT 1");
    const sources=db.prepare("SELECT book FROM zalo_ledgers WHERE owner=? ORDER BY rowid").all(owner);
    const active=db.prepare("SELECT endpoint FROM zalo_shops WHERE owner=? ORDER BY slot").all(owner);
    return createHmac("sha256",key).update(JSON.stringify([owner,date(clock()),active,sources.map(({book})=>[
      book,latest.get(book).stamp,moves.get(book).stamp,handoffs.stamp(book),closing.get(book)?.rowid])])).digest("hex");
  }
  function reconcileOffline(owner,b,current) {
    const a=accounts(owner).find(x=>x.book===b.book);
    if(!a || b.consent!==true || typeof b.id!=="string")changed();
    const connected=current(a.slot)?.data.ledgerId===a.book;
    const now=clock(),prev=latest.get(a.book,b.id);
    const isPrint=b.resolution==="checkPrint";
    const isHandoff=isPrint || b.resolution==="checkTransfer";
    if(!prev || (connected && (!isHandoff || prev.closed===null)))changed();
    if(isHandoff){
      const kind=isPrint?"printState":"transfer";
      const stored=handoffs.get(a,b.id,kind);
      if(!stored || stored.version!==b.version)changed();
      const state=isPrint?stored.value:stored.value.state;
      if(!["changed","unknown","missed"].includes(state) && !(state==="claimed" && now-stored.at>=120000))changed();
      handoffs.save(a,b.id,kind,isPrint?"checked":{...stored.value,state:"checked"},now);
      return;
    }
    if(prev.seq!==b.version || prev.closed || !prev.carried || windowOf(b.period).end<=now) changed();
    const o=read(a,prev);
    if(o.phase==="done" || o.refunded || b.amount!==paid(o)) changed();
    if(o.paymentReview){
      // Customer claims never count as cash. Only an owner may verify the total received.
      const amount=b.verifiedAmount;
      if(b.resolution!=="verify" || !Number.isSafeInteger(amount) || amount<0 ||
          amount>(["kitchen","shipping"].includes(o.phase)?o.total:Math.max(o.total,1e9)))changed();
      o.paid=amount;delete o.paymentReview;
      if(o.phase==="cancelled")o.hold=false;
      o.manual=true;
      apply(a,o,prev,now);return;
    }
    if(b.resolution==="refund" && o.phase==="cancelled" && o.paid) o.refunded=true;
    else if(b.resolution==="cancel" && o.phase!=="cancelled") o.phase="cancelled";
    else if(b.resolution==="delivered" && ["shipping","kitchen"].includes(o.phase) && o.total>0 && o.total>=paid(o)) o.phase="done";
    else changed();
    o.manual=true;o.hold=false;
    if(o.phase==="cancelled"){
      const transfer=handoffs.get(a,o.id,"transfer")?.value;
      if(transfer && transfer.state!=="skipped")handoffs.save(a,o.id,"transfer",{...transfer,state:"changed"},now);
      const print=handoffs.get(a,o.id,"printState")?.value;
      if(print && !["missed","skipped"].includes(print))
        handoffs.save(a,o.id,"printState",print==="queued"?"skipped":"changed",now);
    }
    if(o.phase==="done")inventory.offlineSale(a,o);
    apply(a,o,prev,now);
  }
  function collect(owner,b,active) {
    const a=accounts(owner).find(x=>x.book===b.book);
    if(!a || b.consent!==true || typeof b.id!=="string" || !Number.isSafeInteger(b.amount) || b.amount<=0) changed();
    const now=clock();
    if (windowOf(b.period).end<=now) changed();
    const prev=latest.get(a.book,b.id);
    if(!prev || prev.seq!==b.version) changed();
    const o=read(a,prev);
    if(b.amount>debt(o)) changed();
    const row=active(a.slot);
    if(row?.data.ledgerId===a.book && !prev.closed) {
      const live=row.data.book.orders.find(v=>v.id===o.id);
      if(!live || debt(live)!==debt(o)) changed();
      live.settled=(live.settled||0)+b.amount;live.revision++;
      // A partial payment can bring the remaining balance below the QR ceiling.
      if(!o.paymentCode && !o.estimated && !o.hold && !o.paymentReview){
        const code=paymentCodeFor(row,live);
        if(code){rememberCode(a,code);o.paymentCode=code;}
      }
      if(o.paymentCode)live.paymentCode=o.paymentCode;
      handoff(row,live,now);
      active(a.slot,row,live);
    }else if(handoffs.get(a,o.id,"printState")?.value==="checked"){
      handoffs.save(a,o.id,"printState","changed",now);
    }
    apply(a,{...o,settled:o.settled+b.amount},prev,now,prev.closed);
  }
  return {create,record,restorePaymentCodes,enablePaymentCodes,handoff,close,report,collect,watermark,reconcileOffline,inventory,hasReceipt:handoffs.hasReceipt};
}

export function financeText(r,english=false) {
  const t=r.totals,m=n=>n.toLocaleString("vi-VN")+" ₫";
  if(english){
    const money=n=>n.toLocaleString("en-US")+" ₫";
    return [r.period==="all"?"All time":r.period,"Completed orders "+t.finished+" · Sales "+money(t.goods),
      "Delivery fees "+money(t.fees)+" · Order total "+money(t.gross),
      "Collected "+money(t.received)+" · Refunded "+money(t.returned)+" · Adjustments "+money(t.adjustment),
      "Opening balance "+money(t.opening)+" · New receivables "+money(t.issued)+" · Debt collected "+money(t.recovered),
      "Closing receivables "+money(t.unsettled),"Deposits "+money(t.advances)+" · Refunds due "+money(t.refund),
      ...(r.accounts.some(a=>a.legacy)?["Some older entries have estimated dates."]:[])].join("\n");
  }
  return [r.label,t.finished+" đơn hoàn tất · Doanh thu tiền hàng "+m(t.goods),
    "Phí giao "+m(t.fees)+" · Tổng đơn "+m(t.gross),"Thu trong kỳ "+m(t.received)+" · Đã hoàn "+m(t.returned)+" · Điều chỉnh "+m(t.adjustment),
    "Nợ đầu kỳ "+m(t.opening)+" · Phát sinh "+m(t.issued)+" · Thu nợ "+m(t.recovered),"Còn phải thu cuối kỳ "+m(t.unsettled),
    "Khách trả trước "+m(t.advances)+" · Cần hoàn "+m(t.refund),...(r.accounts.some(a=>a.legacy)?["Sổ cũ có ngày ghi nhận ước tính."]:[])].join("\n");
}
