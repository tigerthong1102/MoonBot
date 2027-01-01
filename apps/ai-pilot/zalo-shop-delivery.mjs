import {serviceAnswer} from "../../shared/zalo-orders.ts";
import { paymentPhoto } from "./zalo-payment.mjs";
import {available,careRequest,stockAmount} from "./zalo-care.mjs";
import { Fault } from "./fault.mjs";
import {answerFor,autoTopic} from "./zalo-knowledge.mjs";
import {automaticLabel,contactDeadline} from "./zalo-shop-consent.mjs";
import {captureTicket} from "./zalo-tickets.mjs";

export function shopDelivery({store,ledger,slot,provider,clock,enabled,allowed,limit,plan=()=>false,answersAllowed=()=>false,changed,background,parallel=1,perSecond}) {
  const {db}=ledger;
  if(!Number.isSafeInteger(parallel) || parallel<1 || parallel>16 ||
      (perSecond!==undefined && (!Number.isSafeInteger(perSecond) || perSecond<1 || perSecond>9999)))
    throw Error("Invalid Zalo delivery limits");
  const running=new Map(),wake=new Map();
  let stopped=false;
  // Opening a new channel must not mark a different bot’s in-flight sends as uncertain.
  db.prepare("UPDATE zalo_shop_outbox SET status='unknown' WHERE status='sending' "+
    "AND endpoint IN (SELECT endpoint FROM zalo_shops WHERE slot=?)").run(slot);
  const blocked=db.prepare("SELECT 1 FROM zalo_shop_outbox WHERE endpoint=? AND status IN ('unknown','sending') LIMIT 1");
  const queue=db.prepare("SELECT rowid AS position,* FROM zalo_shop_outbox WHERE endpoint=? AND status='pending' ORDER BY rowid LIMIT ?");
  const recent=db.prepare("SELECT count(*) n,min(attempted) oldest FROM zalo_shop_outbox WHERE endpoint=? AND attempted>?");
  const reserve=db.prepare("UPDATE zalo_shop_outbox SET status='sending',attempted=? WHERE id=? AND status='pending'");
  const record=db.prepare("UPDATE zalo_shop_outbox SET status=?,sentAt=?,attempted=max(attempted,?),receipt=CASE WHEN expires>? THEN ? ELSE NULL END WHERE id=? AND status='sending'");
  function recoverAnswer(row,request,position,target=store) {
    if(!request || !(contactDeadline(row,request.customer)>clock()))return false;
    captureTicket(target,row,request.customer,{timestamp:request.at},request.question,clock(),false,{recovered:position});
    return true;
  }
  function withdrawAnswers(row,next) {
    const batch={...store,save(){}};
    store.cancelPending(row,"answers",(payload,position)=>{
      const request=payload.replyScope?.guide;
      if(!request || !(payload.expires>clock()) || !(contactDeadline(row,request.customer)>clock()))return true;
      const updated=next?.automatic && autoTopic(request.question) && answerFor(next,request.question,row.data.book.shop.products);
      if(updated && payload.text===updated+automaticLabel)return false;
      recoverAnswer(row,request,position,batch);
      return true;
    });
  }
  // A direct stock question is not a reminder. Recalculate the same product
  // before dispatch, even when the new count still covers the requested amount.
  function currentStockAnswer(row,query){
    let match;
    const answer=serviceAnswer(row.data.book,query.question,undefined,undefined,(product,_count,_kind,short)=>{
      if(product.name===query.name && product.unit===query.unit)match={short};
    });
    if(!match || !answer || answer.length+automaticLabel.length>2000)return;
    if(!match.short && store.inbox.care.read(row,query.customer)?.denials?.some(w=>
      w.name===query.name && w.unit===query.unit))return;
    return answer+automaticLabel;
  }
  function claim(owner) {
    if (stopped || !enabled(owner)) return;
    const meta=store.header(owner);
    if (!meta || meta.phase!=="active" || !allowed(owner,meta.bot) || blocked.get(meta.endpoint)) return;
    ledger.requireOpen(owner);
    const items=queue.all(meta.endpoint,parallel);
    if(!items.length)return;
    let size=parallel;
    if(perSecond){
      const now=clock(),{n,oldest}=recent.get(meta.endpoint,now-1000);
      if(n>=perSecond) return {wait:Math.max(1,Math.min(1000,oldest+1001-now))};
      size=Math.min(size,perSecond-n);
    }
    const batch=[],peers=new Set(),orders=new Set();
    let used,full;
    for(const item of items) {
      const payload=store.unpack(meta,item);
      const {recipient,paymentRef,sendLimit,providerPlan,expires,replyScope}=payload;
      let {text}=payload;
      // Ordering barriers include staff handoffs, payment QR and legacy records.
      // Concurrent requests may only concern distinct customers and distinct orders.
      const independent=item.role==="customer" && !paymentRef && Number.isSafeInteger(sendLimit);
      const order=item.orderId.startsWith("DH") ? item.orderId : undefined;
      if(batch.length && (!independent || peers.has(recipient) || (order && orders.has(order))))break;
      const stock=replyScope?.stockAlert;
      const query=replyScope?.stockQuery;
      const recommendation=replyScope?.recommendation;
      const favorite=replyScope?.favorite;
      const row=independent && !stock && !query && !recommendation && !favorite?meta:(full??=store.load(owner));
      if(stock?.fallbackFor && db.prepare("SELECT 1 FROM zalo_shop_outbox WHERE endpoint=? AND id=? AND contact=? "+
        "AND status IN ('sent','resolved')").get(item.endpoint,stock.fallbackFor,item.contact)){
        if(batch.length)break;
        db.prepare("UPDATE zalo_shop_outbox SET status='cancelled',content=x'',receipt=NULL,contact=NULL,expires=NULL "+
          "WHERE id=? AND status='pending'").run(item.id);
        store.touch(row);
        return {cancelled:true};
      }
      const disabled=item.orderId==="answers" && !answersAllowed();
      const contactValid=Number.isSafeInteger(expires) && expires>clock();
      const agedOut=clock()-item.created>15*60000;
      if (disabled || !contactValid || agedOut || (item.role!=="customer" && row.data.roles[item.role]?.chat!==recipient)) {
        if(batch.length)break;
        const expiredDriverStop=item.role==="driver" && expires>clock() && row.data.roles.driver?.chat===recipient &&
          text.startsWith("Tạm dừng "+item.orderId+".") && store.acknowledged(row,item.orderId,"driver",recipient,clock(),true);
        db.prepare("UPDATE zalo_shop_outbox SET status='cancelled',content=x'',receipt=NULL,contact=NULL,expires=NULL,expiredDriverStop=? WHERE id=?")
          .run(expiredDriverStop?1:null,item.id);
        if(stock && agedOut && contactValid)store.inbox.care.recoverStock(row,stock,item.orderId);
        store.publish(row,item.orderId,disabled?"Đã tắt tự trả lời. Kiểm tra câu hỏi trong hộp thư.":"Đã giữ tin quá hạn hoặc nơi nhận đã thay đổi. Cần kiểm tra.");
        if(item.role==="driver" && row.data.book.driverRetries?.[item.orderId]===item.id)store.save(row);
        else if(!contactValid || !(query || replyScope?.guide) ||
          !recoverAnswer(query?row:store.load(owner),query??replyScope.guide,item.position))store.touch(row);
        return {cancelled:true};
      }
      if(query){
        text=currentStockAnswer(row,query);
        if(!text){
          if(batch.length)break;
          store.cancelPending(row,item.orderId);
          if(!recoverAnswer(row,query,item.position))store.touch(row);
          return {cancelled:true};
        }
      }
      if(recommendation || favorite){
        const customer=(recommendation??favorite).customer;
        const state=store.inbox.care.read(row,customer);
        const fresh=favorite?store.favorites.request(row,customer,favorite.text,favorite.hello,
          row.data.book.orders.some(o=>o.sender===customer && !["cancelled","done"].includes(o.phase)),favorite.at,
          line=>state?.denials?.some(w=>w.name===line.name && w.unit===line.unit)):
          state?.card?.taste && careRequest(recommendation.question,row.data.book,()=>state);
        if(!fresh?.reply){
          if(batch.length)break;
          store.cancelPending(row,item.orderId,(_payload,position)=>position===item.position);
          store.touch(row);
          return {cancelled:true};
        }
        text=fresh.reply+automaticLabel;
      }
      if(stock?.items?.some(w=>w.ready!==!!available(row.data.book,w) ||
        (w.reported!==undefined && w.reported!==stockAmount(row.data.book,w)))){
        if(batch.length)break;
        db.prepare("UPDATE zalo_shop_outbox SET status='cancelled',content=x'',receipt=NULL,contact=NULL,expires=NULL WHERE id=? AND status='pending'")
          .run(item.id);
        store.inbox.care.recoverStock(row,stock,item.orderId);
        store.publish(row,item.orderId,"Tồn kho đã thay đổi. Chưa gửi phản hồi. Kiểm tra lại trong hộp thư.");
        store.touch(row);
        return {cancelled:true};
      }
      if(!plan(owner,independent?providerPlan:row.data.authorization?.providerPlan)){
        used??=store.daily(meta);
        if(used+batch.length>=Math.min(limit(owner),row.data?.limit ?? sendLimit))break;
      }
      if(text!==payload.text)store.refreshReply(row,item,{...payload,text});
      if(!reserve.run(clock(),item.id).changes)throw new Fault(409,"shop_changed");
      batch.push({recipient,text,item,photo:paymentRef?paymentPhoto(row,item,recipient,paymentRef,text):undefined});
      peers.add(recipient);
      if(order)orders.add(order);
      if(!independent || batch.length===size)break;
    }
    if(batch.length)return {batch,endpoint:meta.endpoint,token:store.token(meta)};
  }
  async function deliver(owner,group,work,signal) {
    let receipt,dispatched;
    try {
      const request=provider.send(group.token,work.recipient,work.text,signal,work.photo);
      dispatched=clock();
      receipt=await request;
    } catch { receipt=null; }
    if(stopped)return false;
    ledger.tx(()=>{
      const row=store.header(owner);
      if (!row || row.endpoint!==group.endpoint) return;
      const now=clock();
      if(!record.run(receipt?"sent":"unknown",receipt?now:null,dispatched ?? now,now,receipt ?? null,work.item.id).changes)return;
      if (work.photo && receipt)
        store.publish(row,work.item.orderId,"Zalo đã nhận tin kèm QR thanh toán cho khách. Chưa xác nhận tiền về.");
      if (!receipt) store.publish(row,work.item.orderId,(work.photo?"Chưa rõ kết quả gửi QR.":"Chưa rõ kết quả gửi.")+" Đã dừng hàng đợi để đối chiếu, không gửi lại.");
      store.touch(row);
    });
    return !!receipt;
  }
  async function drain(owner,signal) {
    for (let i=0;i<32 && !signal.aborted;) {
      const group=ledger.tx(()=>claim(owner));
      if (!group) return;
      if (group.wait) {
        const timer=setTimeout(()=>{wake.delete(owner);start(owner);},group.wait);
        timer.unref();
        wake.set(owner,timer);
        return;
      }
      if (group.cancelled) { i++;changed(owner);continue; }
      const results=await Promise.all(group.batch.map(work=>deliver(owner,group,work,signal)));
      if(stopped)return;
      changed(owner);
      if(results.includes(false))return;
      i+=group.batch.length;
    }
    if(!signal.aborted)setImmediate(()=>start(owner));
  }
  function start(owner) {
    if (stopped || wake.has(owner) || running.has(owner)) return;
    const controller=new AbortController();
    running.set(owner,controller);
    const pending=drain(owner,controller.signal).catch(()=>{}).finally(()=>running.delete(owner));
    background?.(pending);
  }
  function resolve(row,body) {
    if (body.consent!==true || !["received","cancel"].includes(body.verdict)) throw new Fault(400,"invalid_confirmation");
    const held=store.view(row).held;
    if (!held || body.id!==held.id) throw new Fault(409,"shop_changed");
    db.prepare("UPDATE zalo_shop_outbox SET status=? WHERE endpoint=? AND id=? AND status='unknown'").run(body.verdict==="received"?"resolved":"cancelled",row.endpoint,held.id);
    if (body.verdict==="cancel" && held.orderId==="answers") {
      const item=db.prepare("SELECT rowid AS position,id,content FROM zalo_shop_outbox WHERE endpoint=? AND id=?").get(row.endpoint,held.id);
      const request=item?.content?.byteLength ? store.unpack(row,item).replyScope?.guide : undefined;
      recoverAnswer(row,request,item?.position);
    } else if (body.verdict==="cancel" && !held.orderId.startsWith("stock-") && !["-","full"].includes(held.orderId)) {
      const order=/^(?:status-)?(DH\d{3,12})$/.exec(held.orderId)?.[1];
      store.cancelPending(row,order ?? held.orderId);
      if(order)store.cancelPending(row,"status-"+order);
    }
    const stock=held.orderId.startsWith("stock-");
    store.publish(row,stock?"Khách hỏi tồn kho":held.orderId,body.verdict==="received"?"Chủ đã kiểm tra bên nhận có tin.":
      stock || held.orderId==="answers"?"Chủ đã dừng câu trả lời này.":"Chủ đã hủy các tin còn chờ của đơn này.");
    store.save(row);
  }
  return {start,resolve,withdrawAnswers,abort(owner){clearTimeout(wake.get(owner));wake.delete(owner);running.get(owner)?.abort();},
    shutdown(){stopped=true;for(const timer of wake.values())clearTimeout(timer);wake.clear();for(const c of running.values()) c.abort();}};
}
