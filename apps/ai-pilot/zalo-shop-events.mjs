import {operatorEvent} from "../business-api/operator.mjs";
import {prepareReceipt} from "../business-api/print-jobs.mjs";
import {repeatQuote} from "./zalo-favorites.mjs";
import {afterSaleFollowUp,captureTicket,fullShiftOrder,isAcknowledgement,needsOwnerReply,syncOrderTicket} from "./zalo-tickets.mjs";
import {admitCustomer,privacyRequest,withdrawsPermission,automaticLabel,contactDeadline,englishRequest} from "./zalo-shop-consent.mjs";
import { randomBytes, randomUUID } from "node:crypto";
import { digest } from "./ledger-digest.mjs";
import { Fault } from "./fault.mjs";
import { asksOrderStatus, holdLateOrder, changeDestination, editOrder, normalizeOrderText, receiveOrder, reconcile, money, serviceAnswer, settle, stepOrder } from "../../shared/zalo-orders.ts";

const phases={missing:"Chờ bổ sung",quote:"Chờ khách chốt",kitchen:"Chuẩn bị",shipping:"Chờ giao hoặc lấy",done:"Đã hoàn tất",cancelled:"Đã hủy",review:"Cần duyệt"};
const roleName={kitchen:"Nơi chuẩn bị",driver:"Bên giao hàng"};
const route=(sender,chat)=>JSON.stringify([sender,chat]);
const bad=()=>{throw new Fault(409,"shop_changed");};
const matches=(person,event)=>!!person && person.sender===event.senderId && person.chat===event.conversationId;

export function shopEvents(store,clock,desk=false) {
  function emit(row,o,start,prompt,step) {
    const {book,roles}=row.data;
    // A status snapshot may include the old address and confirmation code.
    store.cancelPending(row,"status-"+o.id);
    if(o.phase==="done" && !o.completedAt) {
      o.completedAt=clock();
      store.favorites.completed(row,o);
      store.inventory.delivered(row,o);
      if(row.data.seller)o.seller={...row.data.seller};
    }
    store.record(row,o);
    const notes=book.notes.slice(start);
    if(!["ready","dispatch","delivered"].includes(step))syncOrderTicket(store,row,o,notes,clock());
    const reason=o.paymentReview?"Cần đối soát":o.hold?"Cần kiểm tra":
      o.phase==="missing" && !o.address && !o.pickup?"Chờ khách bổ sung địa chỉ hoặc chọn tự lấy":phases[o.phase];
    const messages=[];
    if (o.phase==="cancelled" || o.phase==="done" || (o.phase==="quote" && notes.some(n=>n.text===o.question))) store.cancelPending(row,o.id);
    else if (o.hold) store.holdPending(row,o.id);
    else store.releasePending(row,o.id);
    if (o.phase==="shipping") store.cancelRole(row,"kitchen",o.id);
    for (const n of notes) {
      if (!["customer","driver","kitchen"].includes(n.to)) continue;
      if (n.to==="driver") {
        store.cancelRole(row,"driver",o.id);
        if (!n.text.includes(o.address)) n.text+=" · "+o.address;
      }
      if (o.contactExpired) continue;
      const recipient=n.to==="customer" ? JSON.parse(o.sender)[1] : roles[n.to]?.chat;
      const label=n.to==="customer" ? "Khách" : roleName[n.to];
      if (recipient && n.text.length+(n.to==="customer"?automaticLabel.length:0)<=2000) {
        const paymentRef=n.to==="customer" && o.phase==="done" && !o.hold ? row.data.payment?.id : undefined;
        store.enqueue(row,o.id,n.to,recipient,n.text,paymentRef,contactDeadline(row,o.sender));
        messages.push(label+" · Đã xếp gửi");
      } else messages.push(label+" · Cần chuyển thủ công");
    }
    store.publish(row,prompt,[o.id+" · "+reason,o.total>0 && ["quote","kitchen","shipping","done"].includes(o.phase)?money(o.total):"",...messages].filter(Boolean).join("\n"));
    store.save(row);
  }
  function inbound(row,e,receivedAt=clock()) {
    const {roles,invitation,book}=row.data;
    const customer=route(e.senderId,e.conversationId);
    let text=normalizeOrderText(e.text);
    if(privacyRequest(text)){
      if(withdrawsPermission(text)){
        if(matches(row.data.operator,e))delete row.data.operator;
        if(matches(row.data.counterLink?.candidate,e))delete row.data.counterLink;
      }
      admitCustomer(store,row,e,customer,text,clock(),false,receivedAt);
      return true;
    }
    const counter=operatorEvent(row.data,e,receivedAt,clock(),text=>{
      store.enqueue(row,"-","customer",e.conversationId,text,undefined,clock()+300000);
    },order=>store.handoff(row,order),row.endpoint);
    if(counter!==undefined){
      if(counter)store.save(row);
      return counter;
    }
    if (e.text.startsWith("/") && !/^\/(?:huy|cancel)\b/.test(text)) {
      if (!invitation || invitation.expires<=clock() || invitation.candidate || digest(e.text.trim())!==invitation.digest ||
          Object.values(roles).some(p=>p.sender===e.senderId || p.chat===e.conversationId) ||
          book.orders.some(o=>o.sender===customer)) return false;
      invitation.candidate={sender:e.senderId,chat:e.conversationId};
      store.save(row);
      return true;
    }
    const role=Object.keys(roles).find(r=>matches(roles[r],e));
    const n=book.notes.length;
    if (role) {
      text=text.replace(/^ready /,"xong ").replace(/^dispatch /,"dang giao ").replace(/^delivered /,"da giao ");
      const match=(role==="kitchen"?/^xong (dh\d+)$/ : /^(?:dang giao|da giao) (dh\d+)$/).exec(text);
      const o=match && book.orders.find(o=>o.id===match[1].toUpperCase());
      const step=role==="kitchen"?"ready":text.startsWith("dang giao ")?"dispatch":"delivered";
      if (!o || e.timestamp<=Math.max(o.at,o.handoffAt ?? 0) || (role==="driver" && o.pickup) ||
          !store.acknowledged(row,o.id,role,e.conversationId,e.timestamp) ||
          !stepOrder(book,o.id,o.revision,step)) return false;
      o.handoffAt=e.timestamp;
      emit(row,o,n,roleName[role]+" · "+o.id,step);return true;
    }
    if (Object.values(roles).some(p=>p.sender===e.senderId || p.chat===e.conversationId) ||
        (invitation?.candidate && matches(invitation.candidate,e))) return false;
    // Neither provider clock skew nor a delayed batch may turn a prior enquiry into an order.
    const since=row.data.authorization?.salesAt;
    const sales=book.shop.automatic && (since===undefined || (receivedAt>since && e.timestamp>since));
    const admitted=admitCustomer(store,row,e,customer,text,clock(),sales,receivedAt);
    if(admitted===false)return true;
    if(!sales){
      captureTicket(store,row,customer,e,admitted,clock(),desk===true);return true;
    }
    e={...e,text:admitted};
    text=normalizeOrderText(admitted);
    const latest=book.orders.find(o=>o.sender===customer);
    const active=latest && !["done","cancelled"].includes(latest.phase);
    if((!active || latest.phase==="kitchen" || latest.phase==="shipping") && isAcknowledgement(text)){store.save(row);return true;}
    const hello=/^(?:chao|alo|xin chao|hi|hello|chao shop|shop oi)[!. ]*$/.test(text);
    const simultaneousQuestion=latest?.phase==="quote" && e.timestamp===latest.at && (hello || serviceAnswer(book,e.text,latest));
    if (latest && e.timestamp<=latest.at && !simultaneousQuestion) {
      if (!["done","cancelled"].includes(latest.phase)) {
        holdLateOrder(book,latest,e.text);
        emit(row,latest,n,"Tin đến muộn · "+latest.id);
        return true;
      }
      captureTicket(store,row,customer,e,admitted,clock(),false);return true;
    }
    const profile=row.data.assistant;
    const favorite=profile!=="marketing" && store.favorites.request(row,customer,text,hello,active,e.timestamp);
    if(favorite?.reply){
      if(store.recentAnswer(row,e.conversationId,favorite.reply)){store.save(row);return true;}
      if(desk && store.atLimit(row)){
        captureTicket(store,row,customer,e,admitted,clock(),false);return true;
      }
      const id="favorites-"+digest(JSON.stringify([row.endpoint,customer])).slice(0,16);
      const expires=Math.min(favorite.until??Infinity,contactDeadline(row,customer));
      store.enqueue(row,id,"customer",e.conversationId,favorite.reply,undefined,expires);
      store.publish(row,"Khách quay lại","Đã xếp gửi phản hồi.");
      store.save(row);return true;
    }
    const welcome=profile==="marketing"?"Chào bạn! Đây là bảng hàng hiện có. ":
      profile==="sales"?"Chào bạn! Bạn muốn đặt món nào? ":"Chào bạn, mình là Ken, trợ lý của cửa hàng. ";
    const englishHello=/^(?:hi|hello)[!. ]*$/.test(text);
    const info=book.shop.automatic && (englishHello ? "Hello! "+serviceAnswer(book,"price list",latest)
      : hello ? welcome+serviceAnswer(book,"menu",latest) : serviceAnswer(book,e.text,latest));
    if (info) {
      if(info.length+automaticLabel.length>2000){
        captureTicket(store,row,customer,e,admitted,clock(),desk===true && !store.atLimit(row));return true;
      }
      if(!store.recentAnswer(row,e.conversationId,info)) {
        if(desk && store.atLimit(row)){
          captureTicket(store,row,customer,e,admitted,clock(),false);return true;
        }
        // Sending a menu must not change the delivery status of a quote.
        const ref=latest && asksOrderStatus(e.text)?"status-"+latest.id:"-";
        store.enqueue(row,ref,"customer",e.conversationId,info,undefined,contactDeadline(row,customer));
        store.publish(row,"Khách hỏi thông tin","Đã xếp gửi phản hồi.");
      }
      store.save(row);return true;
    }
    if(afterSaleFollowUp(admitted,book.shop.products,active?latest.id:undefined)){
      captureTicket(store,row,customer,e,admitted,clock(),desk===true);
      return true;
    }
    if(!active && book.orders.length>=1000){
      const overflow=!!favorite?.items || fullShiftOrder(store,row,customer,admitted);
      captureTicket(store,row,customer,e,admitted,clock(),desk===true||(!desk&&overflow),{overflow});
      return true;
    }
    if(favorite?.items){
      const o=repeatQuote(book,e,customer,latest?.customer,favorite);
      emit(row,o,n,"Khách · "+o.id);
      return true;
    }
    if(desk && needsOwnerReply(store,row,customer,text,active)) {
      captureTicket(store,row,customer,e,admitted,clock(),desk===true);
      return true;
    }
    const intake=profile==="marketing" && (!latest || ["done","cancelled"].includes(latest.phase));
    const alreadyHeld=latest?.hold,quoted=latest?.phase==="quote";
    const o=receiveOrder(intake?{...book,shop:{...book.shop,automatic:false}}:book,{id:e.messageId,customer:latest?.customer || "Khách "+((book.sequence ?? 0)+1),
      sender:customer,text:e.text,at:e.timestamp});
    if (intake && o) book.sequence=Number(o.id.slice(2));
    book.seen.length=0;
    if (!o) return false;
    if(quoted && o.phase==="kitchen")prepareReceipt(row.data,o,clock(),e.timestamp,receivedAt);
    if(desk===true && o.hold && !alreadyHeld && !o.contactExpired && !book.notes.slice(n).some(note=>note.to==="customer")){
      const english=o.replyLanguage==="en" || englishRequest(admitted);
      const message=o.paymentReview
        ? (english?"I’ve asked the shop to verify the payment. It has not been confirmed.":"Mình đã chuyển chủ cửa hàng đối soát. Khoản thanh toán chưa được xác nhận.")
        : (english?"I’ve asked the shop to check your request.":"Mình đã chuyển yêu cầu cho chủ cửa hàng kiểm tra.");
      store.enqueue(row,"-","customer",e.conversationId,message,undefined,contactDeadline(row,customer));
    }
    emit(row,o,n,"Khách · "+o.id);
    return true;
  }
  function act(row,body) {
    const {book,roles,invitation}=row.data;
    if (row.phase!=="active") bad();
    if (["invite","approveRole","removeRole"].includes(body.action)) {
      if (!["driver","kitchen"].includes(body.role)) bad();
      if (body.action==="invite") {
        if (roles[body.role]) bad();
        const code="/startupbot "+randomBytes(16).toString("base64url");
        row.data.invitation={digest:digest(code),role:body.role,expires:clock()+300000,id:randomUUID()};
        store.save(row);
        return {code};
      }
      if (body.action==="approveRole") {
        if (body.consent!==true || roles[body.role] || !invitation?.candidate ||
            invitation.role!==body.role || invitation.expires<=clock()) bad();
        roles[body.role]=invitation.candidate;
      } else {
        if (!roles[body.role] || body.consent!==true) bad();
        store.cancelRole(row,body.role);
        delete roles[body.role];
      }
      row.data.authority++;
      delete row.data.invitation;
      store.save(row);return;
    }
    const o=book.orders.find(o=>o.id===body.id);
    if (!o || o.revision!==body.orderRevision) bad();
    if (body.action==="refund" && body.consent===true && o.phase==="cancelled" && !o.paymentReview && o.paid && !o.refunded &&
        body.amount===o.paid && (body.orderAt===undefined || body.orderAt===o.at) &&
        (body.authority===undefined || body.authority===row.data.authority)) {
      o.refunded=true;o.revision++;store.record(row,o);
      syncOrderTicket(store,row,o,[],clock());
      store.publish(row,"Chủ cửa hàng · "+o.id,"Đã xác nhận hoàn "+o.paid.toLocaleString("vi-VN")+" ₫.");
      store.save(row);return;
    }
    const n=book.notes.length;
    let ok=false;
    if (body.action==="step" && ["ready","dispatch","delivered","cancel","resume"].includes(body.step)) {
      if (["cancel","resume"].includes(body.step) && body.consent!==true) bad();
      ok=stepOrder(book,o.id,o.revision,body.step);
      if (ok && body.step==="delivered" && body.skipQr===true) o.skipQr=true;
    } else if (body.action==="edit" && Array.isArray(body.items) && body.items.length<=50 &&
        typeof body.pickup==="boolean" && typeof body.address==="string" && typeof body.instruction==="string" && body.consent===true) {
      const items=body.items.map(i=>({name:i?.name,count:i?.count,price:book.shop.products.find(p=>p.name===i?.name)?.price}));
      if(o.contactExpired || o.proposedAddress || store.unsettledSend(row,o.id))bad();
      if(o.phase==="kitchen") {
        if(body.stopped!==true || o.paymentReview || body.paid!==(o.paid ?? 0))bad();
        store.cancelPending(row,o.id);
        o.phase="review";
        store.publish(row,"Sửa đơn "+o.id,"Chủ đã xác nhận dừng phiếu cũ. Chờ khách chốt lại.");
      }
      ok=editOrder(book,o.id,o.revision,items,body.address,body.pickup,body.instruction,body.paid);
    } else if (body.action==="destination" && typeof body.address==="string") {
      ok=changeDestination(book,o.id,o.revision,body.address);
    } else if (body.action==="payment" && body.consent===true) {
      if(body.completedOnly && (o.phase!=="done" || o.paymentReview || o.at!==body.orderAt))bad();
      ok=o.phase==="done"?settle(book,o,body.amount):reconcile(book,o.id,o.revision,body.amount);
    }
    if (!ok) bad();
    o.handoffAt=Math.max(o.handoffAt ?? 0,clock());
    emit(row,o,n,"Chủ cửa hàng · "+o.id,body.action==="step"?body.step:undefined);
  }
  return {inbound,act};
}
