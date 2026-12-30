import {handoffView,needsReview} from "../business-api/print-jobs.mjs";
import {questionKey} from "./zalo-knowledge.mjs";
import {inventoryStore} from "./zalo-inventory.mjs";
import {favoriteStore} from "./zalo-favorites.mjs";
import {ticketStore} from "./zalo-ticket-store.mjs";
import {pruneGrants,automaticLabel,contactDeadline} from "./zalo-shop-consent.mjs";
import { randomUUID, randomBytes, timingSafeEqual } from "node:crypto";
import { digest,shopCode } from "./ledger-digest.mjs";
import { Fault } from "./fault.mjs";
import { open, seal } from "./ledger-seal.mjs";
import { cancelDriverRetry, newOrderBook, stockHold } from "../../shared/zalo-orders.ts";

export function eventReceipt(event){
  return {
    hash:digest(JSON.stringify([event.conversationId,event.messageId])),
    fingerprint:digest(JSON.stringify([event.senderId,event.timestamp,event.text])),
  };
}

export const dayMs=86400000;
const scope=(row,type)=>JSON.stringify(["zalo-shop-v1",row.owner,row.slot,row.bot,row.endpoint,type]);

export function shopStore(ledger,key,clock,slot,books) {
  const db=ledger.db;
  if (!(key instanceof Uint8Array) || key.length!==32) throw Error("Invalid shop encryption key");
  db.exec('CREATE TABLE IF NOT EXISTS zalo_shops('+
    'owner TEXT NOT NULL,slot TEXT NOT NULL,bot TEXT UNIQUE NOT NULL,thread TEXT UNIQUE NOT NULL,endpoint TEXT UNIQUE NOT NULL,'+
    'phase TEXT NOT NULL,revision INTEGER NOT NULL,since INTEGER NOT NULL,secret BLOB NOT NULL,token BLOB NOT NULL,data BLOB NOT NULL,'+
    'PRIMARY KEY(owner,slot),FOREIGN KEY(owner,thread) REFERENCES mobile_threads(owner,id) ON DELETE CASCADE);'+
    'CREATE TABLE IF NOT EXISTS zalo_shift_books(endpoint TEXT NOT NULL REFERENCES zalo_shops(endpoint) ON DELETE CASCADE,'+
    'id TEXT PRIMARY KEY,closed INTEGER NOT NULL,content BLOB NOT NULL);'+
    'CREATE INDEX IF NOT EXISTS zalo_shift_history ON zalo_shift_books(endpoint,closed);'+
    'CREATE TABLE IF NOT EXISTS zalo_shop_incoming(endpoint TEXT NOT NULL REFERENCES zalo_shops(endpoint) ON DELETE CASCADE,'+
    'event TEXT NOT NULL,fingerprint TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(endpoint,event));'+
    'CREATE TABLE IF NOT EXISTS zalo_shop_outbox(endpoint TEXT NOT NULL REFERENCES zalo_shops(endpoint) ON DELETE CASCADE,'+
    'id TEXT PRIMARY KEY,orderId TEXT NOT NULL,role TEXT NOT NULL,content BLOB NOT NULL,status TEXT NOT NULL,'+
    'created INTEGER NOT NULL,attempted INTEGER,receipt TEXT);'+
    'CREATE INDEX IF NOT EXISTS zalo_pending ON zalo_shop_outbox(endpoint,status,created);'+
    'CREATE INDEX IF NOT EXISTS zalo_dispatch ON zalo_shop_outbox(endpoint,status);'+
    'CREATE INDEX IF NOT EXISTS zalo_attempted ON zalo_shop_outbox(endpoint,attempted);');
  const columns=db.prepare("PRAGMA table_info(zalo_shop_outbox)").all().map(c=>c.name);
  if(!columns.includes("expires"))db.exec("ALTER TABLE zalo_shop_outbox ADD COLUMN expires INTEGER DEFAULT 0");
  if(!columns.includes("sentAt"))db.exec("ALTER TABLE zalo_shop_outbox ADD COLUMN sentAt INTEGER");
  if(!columns.includes("contact"))db.exec("ALTER TABLE zalo_shop_outbox ADD COLUMN contact TEXT");
  if(!columns.includes("expiredDriverStop"))db.exec("ALTER TABLE zalo_shop_outbox ADD COLUMN expiredDriverStop INTEGER");
  db.exec("CREATE INDEX IF NOT EXISTS zalo_contact_expiry ON zalo_shop_outbox(endpoint,expires);"+
    "CREATE INDEX IF NOT EXISTS zalo_contact_key ON zalo_shop_outbox(endpoint,contact);");
  const clearPayload="UPDATE zalo_shop_outbox SET content=x'',receipt=NULL,contact=NULL,expires=NULL,"+
    "status=CASE WHEN status IN ('pending','deferred') THEN 'cancelled' ELSE status END WHERE endpoint=? AND ";
  const scrubExpired=db.prepare(clearPayload+"expires<=?");
  const scrubContact=db.prepare(clearPayload+"contact=?");
  const contactKey=(row,chat)=>digest(JSON.stringify([row.endpoint,chat]));
  const inventory=books.inventory??inventoryStore(db,key,clock);
  const inbox=ticketStore(db,key,clock),favorites=favoriteStore(db,key,clock);
  const encode=(row,data)=>seal(key,scope(row,"data"),JSON.stringify(data));
  const meta=db.prepare("SELECT owner,slot,bot,thread,endpoint,phase,revision,since,token FROM zalo_shops WHERE owner=? AND slot=?");
  const header=owner=>meta.get(owner,slot);
  function touch(row){
    const updated=db.prepare("UPDATE zalo_shops SET revision=revision+1 WHERE endpoint=? AND revision=?").run(row.endpoint,row.revision);
    if(!updated.changes)throw new Fault(409,"shop_changed");
    row.revision++;
  }
  function load(owner) {
    const row=db.prepare("SELECT * FROM zalo_shops WHERE owner=? AND slot=?").get(owner,slot);
    if (!row) return;
    return {...row,data:JSON.parse(open(key,scope(row,"data"),row.data))};
  }
  function reconcileRetries(row,book) {
    const status=db.prepare("SELECT status FROM zalo_shop_outbox WHERE endpoint=? AND id=? AND role='driver' AND orderId=?");
    for(const [orderId,id] of Object.entries(book.driverRetries)){
      const notice=status.get(row.endpoint,id,orderId);
      if(notice && !["sent","resolved","cancelled"].includes(notice.status))continue;
      delete book.driverRetries[orderId];
      if(notice?.status!=="cancelled")continue;
      const order=book.orders.find(o=>o.id===orderId);
      if(order && cancelDriverRetry(book,order)){
        cancelPending(row,"status-"+orderId);
        books.record(row,order);
      }
    }
    if(!Object.keys(book.driverRetries).length)delete book.driverRetries;
  }
  function save(row) {
    const book=row.data.book;
    if(book.driverRetries)reconcileRetries(row,book);
    if (book.notes.length>500) book.notes=book.notes.slice(-500);
    const updated=db.prepare("UPDATE zalo_shops SET phase=?,since=?,revision=revision+1,data=? WHERE endpoint=? AND revision=?")
      .run(row.phase,row.since,encode(row,row.data),row.endpoint,row.revision);
    if (!updated.changes) throw new Fault(409,"shop_changed");
    row.revision++;
  }
  function create(owner,identity,token,shop,limit,authorization) {
    const row={owner,slot,bot:identity.accountId,thread:randomUUID(),endpoint:randomBytes(24).toString("base64url"),phase:"registering",revision:1,since:clock()};
    const secret=randomBytes(32).toString("base64url");
    const book=shop?newOrderBook(shop):{shop:{products:[],fee:0,automatic:false},orders:[],notes:[],seen:[],duplicates:0,stale:0};
    const data={authorization,privateActivity:true,name:identity.accountName || identity.accountId,book,limit,roles:{},authority:1,assistant:"ken"};
    ledger.tx(()=>{
      ledger.requireOpen(owner);
      if (db.prepare("SELECT 1 FROM zalo_shops WHERE (owner=? AND slot=?) OR bot=?").get(owner,slot,row.bot)) throw new Fault(409,"shop_already_bound");
      books.create({...row,data});
      db.prepare("INSERT INTO mobile_threads VALUES(?,?,?,?)").run(owner,row.thread,"Zalo · "+data.name,clock());
      db.prepare("INSERT INTO zalo_shops VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(owner,slot,row.bot,row.thread,row.endpoint,row.phase,1,row.since,
        Buffer.from(digest(secret),"hex"),seal(key,scope(row,"token"),token),encode(row,data));
    });
    return {row,secret};
  }
  function authenticate(endpoint,secret) {
    if (typeof secret!=="string" || !/^[A-Za-z0-9_-]{43}$/.test(secret)) return;
    const r=db.prepare("SELECT owner,bot,secret,revision,phase FROM zalo_shops WHERE endpoint=? AND slot=?").get(endpoint,slot);
    if (r && timingSafeEqual(r.secret,Buffer.from(digest(secret),"hex"))) return r;
  }
  function publish(row,prompt,answer) {
    const last=db.prepare("SELECT MAX(created) stamp FROM mobile_turns WHERE owner=? AND thread=?").get(row.owner,row.thread);
    const stamp=Math.max(clock(),(last.stamp ?? 0)+1);
    db.prepare("INSERT INTO mobile_turns(owner,thread,id,prompt,answer,state,created) VALUES(?,?,?,?,?,'zalo_shop',?)")
      .run(row.owner,row.thread,randomUUID(),prompt,answer,stamp);
    db.prepare("UPDATE mobile_threads SET updated=? WHERE owner=? AND id=?").run(stamp,row.owner,row.thread);
  }
  function enqueue(row,orderId,role,recipient,text,paymentRef,expires=0,authored=false,replyScope) {
    const id=randomUUID();
    if(role==="customer" && !authored && text.length+automaticLabel.length<=2000)text+=automaticLabel;
    const content=seal(key,scope(row,id),JSON.stringify({recipient,text,paymentRef,sendLimit:row.data.limit,providerPlan:row.data.authorization?.providerPlan,expires,replyScope}));
    const sender=role!=="customer" && row.data.book?.orders.find(o=>o.id===orderId)?.sender;
    const chat=sender?JSON.parse(sender)[1]:recipient;
    db.prepare("INSERT INTO zalo_shop_outbox(endpoint,id,orderId,role,content,status,created,expires,contact) VALUES(?,?,?,?,?,'pending',?,?,?)")
      .run(row.endpoint,id,orderId,role,content,clock(),expires,contactKey(row,chat));
    return id;
  }
  function recentAnswer(row,chat,text,question) {
    const now=clock();
    const last=db.prepare("SELECT id,content,status FROM zalo_shop_outbox WHERE endpoint=? AND contact=? "+
      "AND role='customer' AND created>? AND expires>? ORDER BY rowid DESC LIMIT 1")
      .get(row.endpoint,contactKey(row,chat),now-10000,now);
    if(!last || !["pending","sending","sent"].includes(last.status))return false;
    const prior=JSON.parse(open(key,scope(row,last.id),last.content));
    const guide=prior.replyScope?.guide;
    if(question!==undefined ? !guide || questionKey(guide.question)!==questionKey(question) : !!guide)return false;
    return prior.recipient===chat && !prior.paymentRef && prior.text===text+automaticLabel;
  }
  function replay(row,event) {
    const {hash,fingerprint}=eventReceipt(event);
    const old=db.prepare("SELECT fingerprint FROM zalo_shop_incoming WHERE endpoint=? AND event=?").get(row.endpoint,hash);
    if (old && old.fingerprint!==fingerprint) throw new Fault(409,"event_changed");
    if (old) return true;
    db.prepare("INSERT INTO zalo_shop_incoming VALUES(?,?,?,?)").run(row.endpoint,hash,fingerprint,clock());
    return false;
  }
  function daily(row) {
    return db.prepare("SELECT count(*) n FROM zalo_shop_outbox WHERE endpoint=? AND attempted>?").get(row.endpoint,clock()-dayMs).n;
  }
  function queue(row) {
    const counts=db.prepare("SELECT status,count(*) n FROM zalo_shop_outbox WHERE endpoint=? GROUP BY status").all(row.endpoint);
    return Object.fromEntries(counts.map(({status,n})=>[status,n]));
  }
  function queuedCustomers(row) {
    return new Set(db.prepare("SELECT DISTINCT orderId FROM zalo_shop_outbox WHERE endpoint=? AND status='pending' "+
      "AND role='customer' AND expires>? AND created>=?").all(row.endpoint,clock(),clock()-15*60000).map(item=>item.orderId));
  }
  function canResume(row,o,unsettled) {
    if(row.phase!=="active" || !o.hold || o.paymentReview || o.proposedAddress ||
      !["kitchen","shipping"].includes(o.phase) || (o.paid??0)+(o.settled??0)>o.total)return false;
    if(o.deliveryFailed && (!o.driverPaused || !row.data.roles.driver?.chat || o.contactExpired ||
      !o.address || contactDeadline(row,o.sender)<=clock()))return false;
    return !(o.kitchenPaused || o.driverPaused) || !(unsettled?.has(o.id) ?? unsettledSend(row,o.id));
  }
  function view(row,page,focusTicket) {
    const {book,roles,invitation,name,limit}=row.data;
    const held=db.prepare("SELECT id,orderId,role FROM zalo_shop_outbox WHERE endpoint=? AND status='unknown' ORDER BY created,rowid LIMIT 1").get(row.endpoint);
    if(held?.orderId==="answers" && held.role==="customer"){
      const payload=db.prepare("SELECT content,attempted FROM zalo_shop_outbox WHERE endpoint=? AND id=? AND expires>?")
        .get(row.endpoint,held.id,clock());
      if(payload?.content.byteLength){
        const reply=JSON.parse(open(key,scope(row,held.id),payload.content));
        const guide=reply.replyScope?.guide;
        if(guide && contactDeadline(row,guide.customer)>clock()){
          const ticket=inbox.find(row,guide.customer);
          const order=!ticket && book.orders.find(o=>!o.sample && !o.contactExpired && o.sender===guide.customer);
          held.guide={question:guide.question,asked:guide.at,text:reply.text,attempted:payload.attempted,
            ...(ticket?{conversation:ticket.id.slice(-6).toUpperCase()}:order?{order:order.id}:{})};
        }
      }
    }
    const unsettled=new Set(db.prepare("SELECT DISTINCT orderId FROM zalo_shop_outbox WHERE endpoint=? AND status IN ('sending','unknown')")
      .all(row.endpoint).map(item=>item.orderId));
    const delivery=new Map();
    const latest=db.prepare("SELECT orderId,role,status FROM zalo_shop_outbox WHERE rowid IN "+
      "(SELECT max(rowid) FROM zalo_shop_outbox WHERE endpoint=? GROUP BY orderId,role)").all(row.endpoint);
    for (const item of latest) {
      const state=delivery.get(item.orderId) ?? {};
      state[item.role]=item.status;
      delivery.set(item.orderId,state);
    }
    // Group only live contacts within this shop. The sender identifier never leaves the store.
    const customers=new Map();
    for(const o of book.orders) {
      if(o.sender && !o.sample && !o.contactExpired && (!customers.has(o.sender)||Number(customers.get(o.sender).slice(2))>Number(o.id.slice(2))))customers.set(o.sender,o.id);
    }
    const disputed=inbox.care.disputedQuotes(row,book.orders);
    const messages=page===undefined?{}:inbox.page(row,page,delivery,focusTicket);
    return {...messages,slot,assistant:row.data.assistant,authority:row.data.authority,phase:row.phase,bot:row.bot,name,thread:row.thread,revision:row.revision,limit,used:daily(row),queue:queue(row),held,
      authorization:row.data.authorization,seller:row.data.seller,
      paymentCode:shopCode(row.thread),payment:row.data.payment?{bits:row.data.payment.bits,note:row.data.payment.note}:undefined,
      roles:Object.keys(roles),binding:invitation && invitation.expires>clock()?{
        id:invitation.id,role:invitation.role,expires:invitation.expires,candidate:invitation.candidate?.sender.slice(-6)}:undefined,
      shop:book.shop,orders:book.orders.map(o=>({...handoffView(o),
        ...(disputed.has(o.id)?{hold:stockHold,question:"",canResume:false}:{}),
        ...(o.hold?{canResume:canResume(row,o,unsettled)}:{}),
        ...(!o.sample && !o.contactExpired && customers.has(o.sender)?{customerRef:customers.get(o.sender)}:{}),delivery:delivery.get(o.id)})),
      messages:book.notes.slice(-100).map(({target:_target,...n})=>n)};
  }
  function holdPending(row,id,driverPaused,kitchenPaused) {
    db.prepare("UPDATE zalo_shop_outbox SET status='deferred' WHERE endpoint=? AND orderId=? AND status='pending' AND (?=0 OR role!='driver') AND (?=0 OR role!='kitchen')")
      .run(row.endpoint,id,driverPaused?1:0,kitchenPaused?1:0);
  }
  function releasePending(row,id) {
    db.prepare("UPDATE zalo_shop_outbox SET status='pending' WHERE endpoint=? AND orderId=? AND status='deferred'").run(row.endpoint,id);
  }
  function cancelRole(row,role,id) {
    db.prepare("UPDATE zalo_shop_outbox SET status='cancelled' WHERE endpoint=? AND role=? AND status IN ('pending','deferred') AND (? IS NULL OR orderId=?)")
      .run(row.endpoint,role,id ?? null,id ?? null);
  }
  function kitchenStarted(row,id,chat) {
    const item=db.prepare("SELECT id,status,content FROM zalo_shop_outbox WHERE endpoint=? AND role='kitchen' AND orderId=? ORDER BY rowid DESC LIMIT 1")
      .get(row.endpoint,id);
    if(!item?.content.byteLength || !["sent","resolved","sending","unknown"].includes(item.status))return false;
    return JSON.parse(open(key,scope(row,item.id),item.content)).recipient===chat;
  }
  function acknowledged(row,orderId,role,chat,at,priorHandoff=false) {
    const paused=priorHandoff && role==="driver";
    const latest=db.prepare("SELECT * FROM zalo_shop_outbox WHERE endpoint=? AND role=? AND orderId=? ORDER BY rowid DESC LIMIT 1 OFFSET ?");
    let item=latest.get(row.endpoint,role,orderId,0);
    if(paused && item?.expiredDriverStop===1 && item.status==="cancelled"){
      item=latest.get(row.endpoint,role,orderId,1);
    }else if(paused && item?.content.byteLength) {
      const notice=JSON.parse(open(key,scope(row,item.id),item.content));
      if(notice.recipient!==chat)return false;
      if(notice.text.startsWith("Tạm dừng "+orderId+"."))item=latest.get(row.endpoint,role,orderId,1);
    }
    if(!item || !item.content.byteLength)return false;
    const confirmed=role==="customer"
      ?item.status==="sent" && Number.isSafeInteger(item.sentAt) && item.sentAt<at
      :["sent","resolved"].includes(item.status) && item.attempted<=at;
    if(!confirmed)return false;
    const delivered=JSON.parse(open(key,scope(row,item.id),item.content));
    return delivered.recipient===chat && (!paused || !delivered.text.startsWith("Tạm dừng "+orderId+"."));
  }
  function scrubSuggestions(row,id) {
    db.prepare(clearPayload+"orderId=?").run(row.endpoint,id);
  }
  function cancelCustomer(row,recipient) {
    scrubContact.run(row.endpoint,contactKey(row,recipient));
  }
  function cancelPending(row,orderId,affected,refreshStock) {
    if(affected){
      const replies=db.prepare("SELECT rowid AS position,id,created,content FROM zalo_shop_outbox WHERE endpoint=? AND orderId=? "+
        "AND role='customer' AND status IN ('pending','deferred')").all(row.endpoint,orderId);
      let count=0;
      for(const reply of replies){
        const payload=JSON.parse(open(key,scope(row,reply.id),reply.content));
        if(!affected(payload,reply.position)){
          const stock=payload.replyScope?.stockAlert;
          if(stock && clock()-reply.created<=15*60_000 && refreshStock?.(stock,reply.id,payload.text)){
            db.prepare("UPDATE zalo_shop_outbox SET content=? WHERE endpoint=? AND id=? AND status IN ('pending','deferred')")
              .run(seal(key,scope(row,reply.id),JSON.stringify(payload)),row.endpoint,reply.id);
          }
          continue;
        }
        count+=db.prepare("UPDATE zalo_shop_outbox SET status='cancelled' WHERE endpoint=? AND id=? AND status IN ('pending','deferred')")
          .run(row.endpoint,reply.id).changes;
      }
      return count;
    }
    return db.prepare("UPDATE zalo_shop_outbox SET status='cancelled' WHERE endpoint=? AND status IN ('pending','deferred') AND (? IS NULL OR orderId=?)")
      .run(row.endpoint,orderId ?? null,orderId ?? null).changes;
  }
  function migrate() {
    for (const {owner} of db.prepare("SELECT owner FROM zalo_shops WHERE slot=?").all(slot)) {
      const row=load(owner);
      if(!row.data.privateActivity){
        db.prepare("UPDATE mobile_turns SET prompt='Zalo',answer='Đã ẩn nội dung liên hệ.' WHERE owner=? AND thread=? AND state='zalo_shop' "+
          "AND (prompt LIKE 'Khách %' OR prompt LIKE 'Tin đến muộn %' OR prompt LIKE 'Nơi chuẩn bị %' OR prompt LIKE 'Bên giao hàng %' "+
          "OR prompt IN ('Zalo · Tin khách','Cần xử lý ngoài ca') OR prompt LIKE 'Chủ cửa hàng · DH%')").run(row.owner,row.thread);
        row.data.privateActivity=true;save(row);
      }
      if(row.data.tickets){
        for(const ticket of row.data.tickets)inbox.put(row,ticket);
        delete row.data.tickets;
        save(row);
      }
      if (row.data.ledgerId) {
        if(books.restorePaymentCodes(row))save(row);
        continue;
      }
      books.create(row,true);
      const saved=db.prepare("SELECT id,closed,content FROM zalo_shift_books WHERE endpoint=? ORDER BY closed").all(row.endpoint);
      for (const s of saved) {
        const orders=JSON.parse(open(key,scope(row,"shift:"+s.id),s.content));
        books.close(row,orders,s.closed,true);
      }
      for(const o of row.data.book.orders) books.record(row,o,Math.min(clock(),o.at),true);
      db.prepare("DELETE FROM zalo_shift_books WHERE endpoint=?").run(row.endpoint);
      delete row.data.closed;
      save(row);
    }
  }
  ledger.tx(migrate);
  function expireContacts(row,now=clock()) {
      const book=row.data.book;
      scrubExpired.run(row.endpoint,now);
      const expired=book.orders.filter(o=>!o.contactExpired && contactDeadline(row,o.sender)<=now);
      let removed=pruneGrants(row,now);
      if(row.data.printer?.proof && row.data.printer.until<=now){
        delete row.data.printer.proof;
        removed=true;
      }
      if(row.data.counterLink?.until<=now){
        delete row.data.counterLink;
        removed=true;
      }
      if(!expired.length)return removed;
      for(const o of expired)cancelPending(row,o.id);
      const ids=new Set(expired.map(o=>o.id));
      book.notes=book.notes.filter(n=>!ids.has(n.order));
      book.orders=book.orders.filter(o=>!ids.has(o.id) || o.paid || o.paymentReview ||
        ["kitchen","shipping","done"].includes(o.phase) || needsReview(row.data,o,now));
      for(const o of book.orders) {
        if(!ids.has(o.id)) continue;
        o.contactExpired=true;o.sender="";o.address="";o.instruction="";o.question="";o.proposedAddress=undefined;
        o.revision++;
        if(!["done","cancelled"].includes(o.phase)) {
          o.hold="Đã hết hạn liên hệ. Kiểm tra thủ công trước khi xử lý.";
          books.record(row,o);
        }else if(o.pos || o.sale)books.handoff(row,o);
      }
      return true;
  }
  function prune() {
    favorites.prune();
    const cutoff=clock()-7*dayMs;
    for (const {owner} of db.prepare("SELECT owner FROM zalo_shops WHERE slot=?").all(slot)) {
      const row=load(owner);
      const removed=expireContacts(row);
      if(inbox.prune(row)||removed)save(row);
    }
    db.prepare("DELETE FROM zalo_shop_incoming WHERE at<?").run(cutoff);
    db.prepare("DELETE FROM mobile_turns WHERE state='zalo_shop' AND created<?").run(cutoff);
    db.prepare("DELETE FROM zalo_shop_outbox WHERE created<? AND status NOT IN ('unknown','sending')").run(cutoff);
    db.prepare("UPDATE zalo_shop_outbox SET content=x'',receipt=NULL WHERE created<? AND status='unknown'").run(cutoff);
  }
  const unsettledSend=(row,id)=>!!db.prepare("SELECT 1 FROM zalo_shop_outbox WHERE endpoint=? AND orderId=? AND status IN ('sending','unknown') LIMIT 1").get(row.endpoint,id);
  return {inbox,favorites,inventory,scrubSuggestions,expireContacts,unsettledSend,canResume,header,touch,load,save,create,record:books.record,handoff:books.handoff,authenticate,publish,enqueue,replay,daily,queue,view,cancelCustomer,cancelPending,holdPending,releasePending,kitchenStarted,acknowledged,cancelRole,prune,
    recentAnswer,queuedCustomers,token:row=>open(key,scope(row,"token"),row.token),
    refreshReply(row,item,payload){
      const content=seal(key,scope(row,item.id),JSON.stringify(payload));
      db.prepare("UPDATE zalo_shop_outbox SET content=? WHERE endpoint=? AND id=? AND status='pending'")
        .run(content,row.endpoint,item.id);
    },
    unpack:(row,item)=>JSON.parse(open(key,scope(row,item.id),item.content))};
}
