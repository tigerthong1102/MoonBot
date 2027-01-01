import {cashier,cashierView} from "../business-api/operator.mjs";
import {needsReview,orderTransfer,printerStatus,reconcileHandoff,station} from "../business-api/print-jobs.mjs";
import {compileAnswers} from "./zalo-knowledge.mjs";
import {stockRows} from "./zalo-inventory.mjs";
import {syncOrderTicket,updateTicket} from "./zalo-tickets.mjs";
import { shopIngress } from "./zalo-shop-ingress.mjs";
import {termsVersion} from "./zalo-authorization.js";
import { merchant } from "./zalo-voucher.js";
import { paymentSettings,previewTransfer } from "./zalo-payment.mjs";
export { shopSettings } from "./commercial/zalo-shop-settings.mjs";
import { createZaloOwnerDiscovery } from "../../server/zalo-owner-discovery.ts";
import { createZaloOfficialWebhookClient, normalizedOfficialText, sendZaloPrivateText, zaloPairingEnabled } from "../../server/zalo-official.ts";
import { privacyRequest } from "./zalo-shop-consent.mjs";
import { newOrderBook, normalizeOrderText, used } from "../../shared/zalo-orders.ts";
import { Fault } from "./fault.mjs";
import { shopStore } from "./zalo-shop-store.mjs";
import { shopEvents } from "./zalo-shop-events.mjs";
import { shopDelivery } from "./zalo-shop-delivery.mjs";
import { readObject } from "./request-body.mjs";

const fail=(code,status=409)=>{throw new Fault(status,code);};
function catalog(input,existing=[]) {
  try {
    const products=input.products.map(p=>({name:p.name.trim(),price:p.price,limit:p.limit,...(p.unit!==undefined?{unit:p.unit}:{})}));
    if (products.some(p=>!p.price)) throw Error();
    // Restocking after deliveries can put shift capacity above the physical ceiling.
    // Only an exact carry-over from this book may keep that capacity.
    const retained=new Map();
    for(const [i,p] of products.entries()){
      if(p.limit>100000 && existing.some(x=>x.name===p.name && x.unit===p.unit && x.limit===p.limit)){
        retained.set(i,p.limit);
        p.limit=100000;
      }
    }
    const shop=newOrderBook({products,fee:input.fee,kitchen:"Nơi chuẩn bị",driver:"Bên giao hàng",automatic:true}).shop;
    for(const [i,limit] of retained)shop.products[i].limit=limit;
    return shop;
  } catch {fail("invalid_shop",400);}
}

export function createChannel({ledger,settings,http,changed,slot,books,selfServiceLimit,clock=Date.now}) {
  if (!settings.zaloShop || !settings.mobileAccountChat || (settings.commercialOnly && !settings.zaloLive)) return;
  const {key,shops}=settings.zaloShop;
  const configs=new Map(),pending=new Map(),busy=new Set();
  const {db}=ledger;
  for (const cfg of shops) {
    if ((cfg.slot ?? "main")!==slot) continue;
    if (!cfg.owner || typeof cfg.owner!=="string" || configs.has(cfg.owner) ||
      !Number.isSafeInteger(cfg.limit) || cfg.limit<1 || cfg.limit>10000 ||
      (cfg.defaultLimit!==undefined&&(!Number.isSafeInteger(cfg.defaultLimit)||cfg.defaultLimit<1||cfg.defaultLimit>cfg.limit)) ||
      ((cfg.token || cfg.qrAllowed) && !cfg.botId) || (cfg.token && cfg.qrAllowed) ||
      (cfg.botId!==undefined && (typeof cfg.botId!=="string" || !/^[\w.:-]{1,128}$/.test(cfg.botId) ||
        Array.from(configs.values()).some(c=>c.botId===cfg.botId)))) throw Error("Invalid Zalo entry");
    configs.set(cfg.owner,{...cfg,shop:cfg.shop && catalog(cfg.shop)});
  }
  // Only the opt-in channel can admit new owners. Never extend a managed owner's grants.
  const assigned=selfServiceLimit && new Set(shops.map(c=>c.owner));
  const configFor=owner=>assigned && typeof owner==="string" && owner && !assigned.has(owner)
    ? {limit:selfServiceLimit} : configs.get(owner);
  let stopped=false, nextPurge=0;
  const enabled=owner=>!stopped && zaloPairingEnabled() && !!configFor(owner);
  const allowed=(owner,bot)=>enabled(owner) && (!configFor(owner).botId || configFor(owner).botId===bot) &&
    !shops.some(c=>(c.owner!==owner || (c.slot ?? "main")!==slot) && c.botId===bot);
  const store=shopStore(ledger,key,clock,slot,books), events=shopEvents(store,clock);
  function stopPrinter(row){
    const stopped=station(row.data,{action:"posStop",consent:true},clock(),row.thread);
    for(const order of stopped?.skipped??[])books.handoff(row,order);
  }
  function admitted(owner) {
    if(!settings.zaloLive || settings.shopActive(owner)) return true;
    const row=store.load(owner);
    if(row?.phase==="active") {
      stopPrinter(row);
      row.phase="paused";
      row.data.authority++;
      delivery.withdrawAnswers(row);
      store.cancelPending(row);
      store.save(row);
      store.publish(row,"Zalo","Quyền tự động hóa tạm dừng. Đã hủy các tin chờ gửi. Kiểm tra gói trước khi kết nối lại.");
    }
    return false;
  }
  const plan=(owner,approved)=>configFor(owner).ownerPlan===true || (configFor(owner).allowPlan===true && approved===true);
  const atLimit=row=>!plan(row.owner,row.data.authorization?.providerPlan) &&
    store.daily(row)>=Math.min(configFor(row.owner).limit,row.data.limit);
  const delivery=shopDelivery({ledger,store,clock,slot,changed,background:settings.zaloBackground,enabled:owner=>enabled(owner)&&admitted(owner),allowed,parallel:settings.zaloShop.parallel,perSecond:settings.zaloShop.perSecond,limit:owner=>configFor(owner).limit,
    plan,answersAllowed:()=>settings.zaloInboxDesk===true,
    provider:{send:(token,to,text,signal,photo)=>sendZaloPrivateText(token,to,photo?.caption ?? text,signal,http,
      photo?new Blob([photo.png],{type:"image/png"}):undefined)}});
  const callback=row=>settings.mobileOrigin+"/hooks/zalo-shop/"+row.endpoint;
  const client=row=>createZaloOfficialWebhookClient(row.bot,store.token(row),http);
  const clear=owner=>{pending.get(owner)?.discovery.shutdown();pending.delete(owner);};
  const current=owner=>{
    const row=store.load(owner);
    if (row && !allowed(owner,row.bot)) fail("shop_unavailable",403);
    if(row && store.expireContacts(row))store.save(row);
    return row;
  };
  const off=cfg=>({slot,phase:"off",termsVersion,method:cfg.token?"managed":cfg.qrAllowed?"qr":"token",shop:cfg.shop,...(!cfg.shop?{canPrepareSales:true}:{}),...(cfg.ownerPlan?{providerPlan:true}:{}),...(cfg.allowPlan?{allowPlan:true}:{}),limit:cfg.defaultLimit??cfg.limit,...(cfg.allowPlan || cfg.defaultLimit<cfg.limit?{maxLimit:cfg.limit}:{})});
  function view(row,page=0,before,draftIds,focusTicket) {
    const data=store.view(row,page,focusTicket);
    const answers=row.data.answers;
    if(settings.zaloInboxDesk)data.answers={text:answers?.text??"",automatic:settings.zaloInboxDesk===true && !!answers?.automatic,
      ...(settings.zaloInboxDesk===true?{}:{draftOnly:true})};
    if(Array.isArray(draftIds) && draftIds.length && draftIds.length<=128){
      const visible=new Set(data.tickets.map(t=>t.id));
      data.draftVersions={};
      for(const id of new Set(draftIds)){
        if(typeof id!=="string" || !/^YC-[a-z0-9-]{1,64}$/i.test(id) || visible.has(id))continue;
        const ticket=store.inbox.byId(row,id);
        if(ticket && ticket.state!=="closed")data.draftVersions[id]=store.inbox.care.version(row,ticket);
      }
    }
    if(row.data.operator || row.data.counterLink)data.cashier=cashierView(row.data,clock());
    if(row.data.printer){
      data.printer=printerStatus(row.data,clock());
      const uncertain=new Set(data.printer.uncertain);
      for(const o of data.orders){
        if(o.printState==="queued" && uncertain.has(o.id))o.printState="unknown";
      }
    }
    if(row.data.inventory){
      data.inventory=store.inventory.view(row,before);
      const physical=data.inventory.enabled?data.inventory.rows:stockRows(row.data);
      data.shop={...data.shop,inventoryEnabled:data.inventory.enabled,products:data.shop.products.map((p,i)=>({...p,onHand:physical[i].onHand}))};
    }
    const cfg=configFor(row.owner);
    if(cfg.ownerPlan || (cfg.allowPlan && data.authorization?.providerPlan===true))data.providerPlan=true;
    data.limit=Math.min(data.limit,cfg.limit);
    return data;
  }
  function requireVersion(owner,b) {
    const row=current(owner);
    if (!row || row.thread!==b.thread) fail("shop_changed");
    if(["ticketState","ticketReply"].includes(b.action) && b.authority===row.data.authority){
      const ticket=store.inbox.byId(row,b.id);
      if(ticket && store.inbox.care.version(row,ticket)===b.ticketVersion)return row;
    }
    if (row.revision===b.revision) return row;
    // Incoming messages do not invalidate owner settings if their authority is unchanged.
    if (b.action==="importCatalog" && b.firstCatalog===true && row.data.authorization?.mode==="ready" &&
        b.authority===row.data.authority)return row;
    if (["previewPaymentQr","paymentQr","seller","startSales","answers"].includes(b.action) && b.authority===row.data.authority) return row;
    if (["edit","step","destination","payment"].includes(b.action) && b.authority===row.data.authority &&
        row.data.book.orders.some(o=>o.id===b.id && o.at===b.orderAt && o.revision===b.orderRevision)) return row;
    fail("shop_changed");
  }
  async function enroll(owner,session,b,check) {
    const cfg=configFor(owner), initial=off(cfg);
    if (b.action==="begin") {
      if((b.useQr!==undefined && typeof b.useQr!=="boolean") || (b.useQr && (!cfg.qrAllowed || b.token!==undefined)))fail("shop_consent");
      clear(owner);
      const discovery=createZaloOwnerDiscovery({allowed:()=>enabled(owner),request:http,now:clock});
      pending.set(owner,{session,discovery,source:b.useQr?"qr":b.token!==undefined?"bot-api":"managed-api",expiry:clock()+300000});
    }
    const entry=pending.get(owner);
    if (!entry || entry.session!==session || entry.expiry<=clock()) fail("shop_expired");
    const {discovery}=entry;
    if (b.action==="begin" || b.action==="check") {
      const signal=AbortSignal.timeout(12000);
      const candidate=b.action==="check"?await discovery.check(b.id,signal):
        b.useQr===true?await discovery.begin(signal):await discovery.connect(b.token===undefined && cfg.token?cfg.token:(typeof b.token==="string"?b.token.trim():""),signal);
      check();
      if (candidate.accountId && !allowed(owner,candidate.accountId)) {clear(owner);fail("shop_mismatch");}
      return {...initial,...candidate};
    }
    if (b.action==="cancelLogin") {clear(owner);return initial;}
    const waiting=b.whenPriced===true && b.automation===true && b.inboxOnly===undefined && !cfg.shop && b.shop===undefined;
    if(b.whenPriced!==undefined && !waiting)fail("shop_consent");
    const inboxOnly=b.inboxOnly===true && b.automation===false && !cfg.shop && b.shop===undefined;
    if (b.action!=="activate" || b.termsVersion!==termsVersion || b.consent!==true || (!inboxOnly && (b.automation!==true || b.inboxOnly===true)) || !allowed(owner,b.accountId)) fail("shop_consent");
    if(cfg.ownerPlan && b.providerPlan!==true)fail("shop_consent");
    if(b.providerPlan!==undefined && (b.providerPlan!==true || (!cfg.allowPlan && !cfg.ownerPlan) || b.acceptLimit!==true || b.dailyLimit!==undefined))fail("shop_consent");
    const dailyLimit=b.dailyLimit===undefined?initial.limit:b.dailyLimit;
    if(!Number.isSafeInteger(dailyLimit)||dailyLimit<1||dailyLimit>cfg.limit||
      (b.dailyLimit!==undefined&&(!initial.maxLimit||b.acceptLimit!==true)))fail("shop_consent");
    const shop=inboxOnly || waiting?null:catalog(cfg.shop ?? b.shop);
    discovery.approve(b.id,b.accountId);
    const token=discovery.token(b.id,b.accountId);
    if (!token) fail("shop_expired");
    const c=createZaloOfficialWebhookClient(b.accountId,token,http);
    const identity=await c.verifyIdentity();
    if (identity.accountName?.includes(token) || /\p{C}/u.test(identity.accountName ?? "")) delete identity.accountName;
    if (await c.configuredUrl()!=="") fail("shop_managed");
    check();
    if (!discovery.token(b.id,b.accountId)) fail("shop_expired");
    const {row,secret}=store.create(owner,identity,token,shop,dailyLimit,{version:termsVersion,at:clock(),source:entry.source,mode:waiting?"ready":inboxOnly?"inbox":"sales",...(b.providerPlan?{providerPlan:true}:{})});
    clear(owner);
    return finish(owner,row,c,check,secret);
  }
  async function finish(owner,row,c,check,secret) {
    const url=callback(row);
    let verified=false;
    try {
      const ok=secret ? await c.configure(url,secret) : await c.test(url);
      verified=ok && await c.configuredUrl()===url;
    } catch {verified=false;}
    check();
    return ledger.tx(()=>{
      const fresh=requireVersion(owner,row);
      fresh.phase=verified?"active":"repair";
      fresh.since=clock();
      store.save(fresh);
      store.publish(fresh,"Zalo · "+fresh.data.name,verified?(fresh.data.book.shop.automatic?"Đang nhận đơn qua Zalo.":"Đã kết nối Zalo. Đang nhận tin, chưa bật báo giá."):"Chưa xác minh được kết nối. Đã dừng nhận đơn.");
      return view(fresh);
    });
  }
  async function connection(owner,b,check) {
    if (b.consent!==true) fail("shop_consent");
    const row=requireVersion(owner,b);
    const c=client(row);
    if (b.action==="disconnect") {
      if (b.localOnly===true) {
        if(row.phase!=="disconnecting")fail("shop_changed");
        check();
        delivery.abort(owner);
        db.prepare("DELETE FROM mobile_threads WHERE owner=? AND id=?").run(owner,row.thread);
        return {...off(configFor(owner)),localOnly:true};
      }
      delivery.abort(owner);
      ledger.tx(()=>{stopPrinter(row);row.phase="disconnecting";store.cancelPending(row);store.save(row);});
      await c.verifyIdentity();
      const url=await c.configuredUrl();
      check();
      if (url===callback(row)) {
        if (!await c.remove() || await c.configuredUrl()!=="") fail("shop_disconnect");
      } else if (url!=="") fail("shop_managed");
      check();
      db.prepare("DELETE FROM mobile_threads WHERE owner=? AND id=?").run(owner,row.thread);
      return off(configFor(owner));
    }
    if (!["repair","registering","paused"].includes(row.phase)) fail("shop_changed");
    await c.verifyIdentity();
    if (await c.configuredUrl()!==callback(row)) fail("shop_managed");
    check();
    return finish(owner,row,c,check);
  }
  async function execute(owner,session,b,authorize) {
    const clearing=b.action==="answers" && b.text==="" && b.automatic===false;
    const check=()=>{if (!enabled(owner)) fail("not_found",404);
      authorize();ledger.requireOpen(owner);
      if(settings.zaloLive && !clearing && !["sync","pause","disconnect","cancelLogin"].includes(b.action) && !settings.shopActive(owner))fail("shop_inactive",403);};
    check();
    const row=current(owner);
    if (b.action==="attention") {
      if(!row)return {connected:false};
      const inbox=store.inbox.attention(row);
      const held=db.prepare("SELECT id,orderId FROM zalo_shop_outbox WHERE endpoint=? AND status='unknown' ORDER BY created,rowid LIMIT 1").get(row.endpoint);
      const alert=held?.orderId==="answers";
      const pending=row.data.book.orders.filter(o=>o.paymentReview || (o.phase==="cancelled" && o.paid && !o.refunded) || (!o.contactExpired && o.hold));
      const queued=store.queuedCustomers(row);
      const blocked=queued.size && atLimit(row) ? row.data.book.orders.filter(o=>!o.contactExpired && queued.has(o.id) && !pending.includes(o)) : [];
      const first=pending.find(o=>o.paymentReview)??pending.find(o=>o.phase==="cancelled")??pending[0];
      const count=pending.length+blocked.length+(inbox?.n??0)+(alert?1:0);
      if(!first && alert)return {connected:true,thread:row.thread,count,kind:"question",topic:"answerReview",id:"YC-held-"+held.id};
      if(!first && !inbox && blocked.length)
        return {connected:true,thread:row.thread,count:blocked.length,kind:"order",topic:"sendLimit",id:blocked[0].id};
      const kind=first ? first.paymentReview?"payment":first.phase==="cancelled"?"refund":"order" : inbox?"question":undefined;
      // Only send a fixed category to notification surfaces, never message text.
      let topic;
      if(!first && inbox){
        const ticket=store.inbox.byId(row,inbox.id);
        const last=ticket?.messages.findLast(m=>m.from==="customer")?.text??"";
        topic=/\b(?:parking|park a car)\b|chỗ (?:đậu|đỗ|gửi) xe/iu.test(last)?"parking":ticket?.topic;
      }
      return {connected:true,thread:row.thread,count,kind,topic,id:first?.id??inbox?.id};
    }
    if (b.action==="sync") {
      if (!row) return off(configFor(owner));
      return b.thread===row.thread && b.revision===row.revision && !b.changePage ? {unchanged:true} : view(row,b.ticketPage,b.inventoryBefore,b.draftIds,b.thread===row.thread?b.focusTicket:undefined);
    }
    if (busy.has(owner)) fail("shop_busy");
    if(["cashierInvite","cashierPair","cashierForget","posMode","posPrint","posStart","posStop","posClaim","posVerify","posReceipt","saleClaim","saleVerify","saleReceipt","checkHandoff"].includes(b.action)){
      const update=ledger.tx(()=>{
        check();
        const fresh=current(owner);
        if(!fresh || b.thread!==fresh.thread || fresh.phase!=="active" || !fresh.data.book.shop.automatic)fail("shop_changed");
        const setup=b.action.startsWith("cashier") || ["posMode","posPrint"].includes(b.action) || b.action==="posStart" || b.action==="checkHandoff" || (b.action==="posStop" && b.proof===undefined);
        if(b.action==="saleVerify"){
          const verified=b.authority===fresh.data.authority && orderTransfer(fresh.data,b,clock())?.verified===true;
          return {updated:false,data:{verified,revision:fresh.revision}};
        }
        const transfer=b.action==="saleClaim" || b.action==="saleReceipt";
        if((setup || b.action==="saleClaim") && (b.revision!==fresh.revision || b.authority!==fresh.data.authority))fail("shop_changed");
        const result=b.action.startsWith("cashier")?cashier(fresh.data,b,clock()):b.action==="checkHandoff"?{changed:reconcileHandoff(fresh.data,b,clock())}:
          transfer?orderTransfer(fresh.data,b,clock(),(provider,store,remote)=>books.hasReceipt(owner,provider,store,remote)):
          station(fresh.data,b,clock(),fresh.thread);
        if(!result || (setup && !result.changed))fail("shop_changed");
        if(transfer || result.changed){
          if(setup)fresh.data.authority++;
          for(const order of result.skipped??[])books.handoff(fresh,order);
          const touched=b.action==="posClaim"?result.job?.order:b.action==="posReceipt"?fresh.data.printer?.last?.order:b.order;
          if(touched){
            const order=fresh.data.book.orders.find(o=>o.id===touched);
            books.handoff(fresh,order);
            if(transfer && result.released)delete order.sale;
          }
          store.save(fresh);
        }
        return {updated:transfer || result.changed,data:setup?{...view(fresh),...(result.code?{code:result.code}:{})}:transfer?result:b.action==="posVerify"?{verified:result.verified}:{job:result.job}};
      });
      if(update.updated)changed(owner);
      return update.data;
    }
    busy.add(owner);
    try {
      if (!row) return await enroll(owner,session,b,check);
      if (["reconnect","disconnect"].includes(b.action)) return await connection(owner,b,check);
      const result=ledger.tx(()=>{
        const fresh=requireVersion(owner,b);
        let extra;
        if(["ticketState","ticketReply"].includes(b.action)){
          updateTicket(store,fresh,b,clock());
          return view(fresh,b.ticketPage,undefined,b.draftIds);
        }
        const waiting=!fresh.data.book.shop.automatic;
        const prepared=waiting && fresh.data.authorization?.mode==="ready" && fresh.data.authorization.version===termsVersion;
        const pricing=prepared && ["importCatalog","addProduct"].includes(b.action);
        if(b.firstCatalog===true && !pricing)fail("shop_changed");
        if(waiting && !pricing && !["startSales","seller","pause","resolve","answers"].includes(b.action))fail("shop_consent");
        if (b.action==="startSales" || pricing){
          if(fresh.phase!=="active" || !waiting || b.consent!==true ||
              (!pricing && (b.termsVersion!==termsVersion || b.automation!==true)))fail("shop_consent");
          if(!pricing && b.whenPriced===true){
            if(b.shop!==undefined || prepared)fail("shop_consent");
            fresh.data.authorization={...fresh.data.authorization,version:termsVersion,mode:"ready",preparedAt:clock()};
          }else{
            const first=pricing?{products:b.action==="addProduct"?[b.product]:b.products,fee:b.fee===undefined?0:b.fee}:b.shop;
            fresh.data.book=newOrderBook(catalog(first));
            delivery.withdrawAnswers(fresh,fresh.data.answers);
            fresh.data.authorization={...fresh.data.authorization,version:termsVersion,salesAt:clock(),mode:"sales"};
          }
          fresh.data.authority++;
          store.save(fresh);
          store.publish(fresh,"Chủ cửa hàng",fresh.data.book.shop.automatic?"Đã lưu bảng giá. Ken tự nhận đơn mới khi khách xác nhận.":"Ken sẽ tự nhận đơn khi bạn lưu bảng giá.");
        } else if (b.action==="pause" && fresh.phase==="active") {
          delivery.abort(owner);
          fresh.data.authority++;
          stopPrinter(fresh);
          fresh.phase="paused";
          delivery.withdrawAnswers(fresh);
          store.cancelPending(fresh);
          store.save(fresh);
          store.publish(fresh,"Chủ cửa hàng","Tạm dừng nhận đơn. Đã hủy các tin chưa gửi.");
        } else if (b.action==="answers") {
          if(!settings.zaloInboxDesk || (b.automatic && settings.zaloInboxDesk!==true) ||
             (fresh.phase!=="active" && !(fresh.phase==="paused" && clearing)) ||
             b.consent!==true || b.authority!==fresh.data.authority)fail("shop_consent");
          fresh.data.answers=compileAnswers(b.text,b.automatic);
          fresh.data.authority++;
          delivery.withdrawAnswers(fresh,fresh.data.answers);
          store.publish(fresh,"Ken",fresh.data.answers?"Đã lưu câu trả lời cho khách.":"Đã xóa câu trả lời đã lưu.");
          store.save(fresh);
        } else if (b.action==="seller") {
          if(fresh.phase!=="active" || b.consent!==true)fail("shop_consent");
          try { fresh.data.seller=b.seller===null?undefined:merchant(b.seller); }
          catch { fail("invalid_seller",400); }
          fresh.data.authority++;
          store.publish(fresh,"Mẫu phiếu",fresh.data.seller?"Đã lưu thông tin bên bán.":"Đã ngừng dùng mẫu cho đơn mới.");
          store.save(fresh);
        } else if (b.action==="previewPaymentQr") {
          if (fresh.phase!=="active") fail("shop_changed");
          return {bits:previewTransfer(b.bits,b.decoded)};
        } else if (b.action==="paymentQr") {
          if (fresh.phase!=="active" && b.enabled!==false) fail("shop_changed");
          fresh.data.payment=paymentSettings(b);
          if(fresh.data.payment)books.enablePaymentCodes(fresh);
          fresh.data.authority++;
          store.publish(fresh,"QR thanh toán",fresh.data.payment?"Đã bật QR cho đơn hoàn tất còn phải thu.":"Đã tắt và xóa QR thanh toán.");
          store.save(fresh);
        } else if (b.action==="assign") {
          if (b.consent!==true || !["ken","sales","marketing"].includes(b.assistant) || fresh.phase!=="active") fail("shop_consent");
          fresh.data.authority++;
          fresh.data.assistant=b.assistant;
          store.publish(fresh,"Chủ cửa hàng","Phụ trách Zalo · "+({ken:"Ken",sales:"Bán hàng",marketing:"Marketing"})[b.assistant]);
          store.save(fresh);
        } else if (b.action==="inventory") {
          store.inventory.change(fresh,b);
          fresh.data.authority++;
          store.publish(fresh,"Kho","Đã cập nhật sổ kho.");
          store.save(fresh);
        } else if (b.action==="importCatalog") {
          if (fresh.phase!=="active" || b.consent!==true || !Array.isArray(b.products)) fail("shop_consent");
          const {book}=fresh.data;
          if (book.orders.some(o=>["missing","review","quote"].includes(o.phase))) fail("shop_prices_locked");
          const next=catalog({...book.shop,products:b.products},book.shop.products);
          if(b.pricesOnly===true){
            if(next.products.length!==book.shop.products.length)fail("shop_prices_locked");
            for(const p of next.products){
              const old=book.shop.products.find(item=>item.name===p.name && item.unit===p.unit);
              if(!old)fail("shop_prices_locked");
              p.limit=old.limit;
            }
          }
          store.inventory.catalog(fresh,next.products,b.pricesOnly===true?[]:b.products);
          const changed=book.orders.some(o=>o.phase!=="cancelled" && o.items.some(i=>!next.products.some(p=>p.name===i.name && p.unit===i.unit)));
          if (changed || next.products.some(p=>p.limit<used(book,p.name))) fail("shop_prices_locked");
          book.shop=next;
          delivery.withdrawAnswers(fresh,fresh.data.answers);
          fresh.data.authority++;
          store.publish(fresh,"Bảng giá","Đã lưu "+next.products.length+" mặt hàng. Giữ nguyên giá các đơn đã chốt.");
          store.save(fresh);
        } else if (b.action==="addProduct") {
          if (fresh.phase!=="active" || b.consent!==true) fail("shop_consent");
          const {book}=fresh.data;
          const next=catalog({...book.shop,products:[...book.shop.products,b.product]},book.shop.products);
          store.inventory.catalog(fresh,next.products);
          book.shop=next;
          delivery.withdrawAnswers(fresh,fresh.data.answers);
          const item=book.shop.products.at(-1);
          store.publish(fresh,"Cập nhật bảng hàng",item.name+" · "+item.price.toLocaleString("vi-VN")+" ₫ · "+item.limit+" "+(item.unit ?? "phần"));
          store.save(fresh);
        } else if (b.action==="newShift") {
          if (fresh.phase!=="active" || b.consent!==true) fail("shop_consent");
          const {book}=fresh.data,queue=store.queue(fresh);
          if (printerStatus(fresh.data,clock())?.waiting || book.orders.some(o=>needsReview(fresh.data,o,clock())))fail("handoff_unfinished");
          if (queue.pending || queue.deferred || queue.sending || queue.unknown || book.orders.some(o=>o.phase==="cancelled" ? o.paymentReview || (o.paid && !o.refunded) :
            (o.phase!=="done" || (b.carryDebt!==true && (o.paid ?? 0)+(o.settled ?? 0)!==o.total)))) fail("shop_unfinished");
          const completed=book.orders.filter(o=>o.phase==="done");
          const total=completed.reduce((n,o)=>n+o.total,0);
          const newBook=newOrderBook(catalog(store.inventory.carry(fresh,b)));
          newBook.sequence=book.sequence ?? book.orders.length;
          fresh.data.authority++;
          const at=clock();
          books.close(fresh,book.orders,at);
          fresh.data.book=newBook;
          fresh.since=clock();
          store.publish(fresh,"Mở ca mới",completed.length+" đơn hoàn tất · Tổng "+total.toLocaleString("vi-VN")+" ₫ · Còn thu "+completed.reduce((n,o)=>n+o.total-(o.paid||0)-(o.settled||0),0).toLocaleString("vi-VN")+" ₫.");
          store.save(fresh);
        } else if (b.action==="resolve") delivery.resolve(fresh,b);
        else extra=events.act(fresh,b);
        if(["inventory","newShift","importCatalog","addProduct","edit"].includes(b.action))store.inbox.care.restock(fresh);
        return {...view(fresh,b.ticketPage,undefined,b.draftIds),...extra};
      });
      delivery.start(owner);
      return result;
    } catch (e) {
      if (e instanceof Fault) throw e;
      fail("shop_unavailable",503);
    } finally {busy.delete(owner);changed(owner);}
  }
  const ingress=shopIngress((owner,jobs)=>ledger.tx(()=>{
    ledger.requireOpen(owner);
    const meta=store.header(owner);
    if (!meta || !allowed(owner,meta.bot)) fail("forbidden",403);
    const permitted=admitted(owner);
    let row,dirty=false;
    const batch=shopEvents({...store,atLimit,save(){dirty=true;}},clock,settings.zaloInboxDesk);
    const changes=jobs.map(({endpoint,phase,e,receivedAt})=>{
      if(meta.endpoint!==endpoint)fail("forbidden",403);
      const active=permitted && meta.phase==="active" && phase==="active";
      if(permitted && !active && meta.phase!=="paused" && phase!=="paused")return false;
      if(e.timestamp<clock()-900000 || e.timestamp>clock()+60000)return false;
      if((!active || e.timestamp<meta.since) && !privacyRequest(normalizeOrderText(e.text)))return false;
      if(store.replay(meta,e))return false;
      row??=current(owner);
      return batch.inbound(row,e,receivedAt);
    });
    if(dirty)store.save(row);
    return changes;
  }));
  async function webhook(req,path,json) {
    const endpoint=/^\/hooks\/zalo-shop\/([\w-]{32})$/.exec(path)?.[1];
    const auth=endpoint && store.authenticate(endpoint,req.headers["x-bot-api-secret-token"]);
    if (!auth || !enabled(auth.owner) || req.url!==path || req.method!=="POST") fail("forbidden",403);
    if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase()!=="application/json") fail("invalid_request",415);
    if (Number(req.headers["content-length"])>65536) fail("request_too_large",413);
    const receivedAt=Number.isSafeInteger(req.receivedAt)?Math.min(clock(),req.receivedAt):clock();
    const payload=await readObject(req,65536);
    const {owner}=auth;
    let e;
    try {e=normalizedOfficialText(auth.bot,payload);} catch {fail("invalid_request",400);}
    if(!e || !e.text.trim() || e.text.length>2000)return json(200,{});
    const updated=await ingress.submit(owner,{endpoint,phase:auth.phase,e,receivedAt});
    json(200,{});
    if (updated) {changed(owner);delivery.start(owner);}
  }
  function tick() {
    if (stopped) return;
    for (const [owner,p] of pending) if (p.expiry<=clock()) clear(owner);
    if (clock()>=nextPurge) {
      ledger.tx(store.prune);
      nextPurge=clock()+3600000;
    }
    for (const {owner} of db.prepare("SELECT DISTINCT owner FROM zalo_shops JOIN zalo_shop_outbox USING(endpoint) WHERE phase='active' AND status='pending' AND slot=?").all(slot)) delivery.start(owner);
  }
  function capability(owner) {
    if (!enabled(owner)) return {};
    const row=db.prepare("SELECT thread FROM zalo_shops WHERE owner=? AND slot=?").get(owner,slot);
    return {zaloShop:true,...(row?{zaloThread:row.thread}:{})};
  }
  return {enabled,capability,execute,webhook,tick,current,
    matchesLinkedToken(owner,token){
      const row=current(owner);
      return !!row && row.phase==="active" && store.token(row)===token;
    },
    unanswered:row=>store.inbox.attention(row)?.n??0,paid(row,order,amount) {
    syncOrderTicket(store,row,order,[],clock());
    store.publish(row,"Thu công nợ · "+order.id,"Đã ghi nhận thêm "+amount.toLocaleString("vi-VN")+" ₫.");
    store.save(row);
  },shutdown(){stopped=true;ingress.shutdown();delivery.shutdown();for (const owner of pending.keys()) clear(owner);}};
}
