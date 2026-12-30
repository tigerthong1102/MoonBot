import {operatorEvent} from "../business-api/operator.mjs";
import {prepareReceipt} from "../business-api/print-jobs.mjs";
import {careRequest} from "./zalo-care.mjs";
import {repeatQuote} from "./zalo-favorites.mjs";
import {complaint,namesClosedOrder,paymentForCompletedOrder} from "./zalo-complaints.mjs";
import {verificationHint} from "./zalo-work.mjs";
import {answerFor,autoTopic} from "./zalo-knowledge.mjs";
import {afterSaleFollowUp,captureTicket,fullShiftOrder,isAcknowledgement,needsOwnerReply,newOrderClause,syncOrderTicket,ticketMentionsPayment} from "./zalo-tickets.mjs";
import {admitCustomer,privacyRequest,withdrawsPermission,automaticLabel,contactDeadline,englishRequest} from "./zalo-shop-consent.mjs";
import { randomBytes, randomUUID } from "node:crypto";
import { digest } from "./ledger-digest.mjs";
import { Fault } from "./fault.mjs";
import { asksOrderStatus, failedDelivery, hasOrderDetails, hasPreparation, pauseKitchen, holdPrivateChange, holdLateOrder, changeDestination, editOrder, normalizeOrderText, receiveOrder, reconcile, money, serviceAnswer, settle, stepOrder } from "../../shared/zalo-orders.ts";

const phases={missing:"Chờ bổ sung",quote:"Chờ khách chốt",kitchen:"Chuẩn bị",shipping:"Chờ giao hoặc lấy",done:"Đã hoàn tất",cancelled:"Đã hủy",review:"Cần duyệt"};
const roleName={kitchen:"Nơi chuẩn bị",driver:"Bên giao hàng"};
const route=(sender,chat)=>JSON.stringify([sender,chat]);
const bad=()=>{throw new Fault(409,"shop_changed");};
const matches=(person,event)=>!!person && person.sender===event.senderId && person.chat===event.conversationId;

export function shopEvents(store,clock,desk=false) {
  function emit(row,o,start,prompt,step,retry=false) {
    const {book,roles}=row.data;
    if(book.driverRetries && (o.phase!=="shipping" || step==="dispatch"))delete book.driverRetries[o.id];
    if(o.hold && o.phase==="kitchen" && !o.kitchenPaused && roles.kitchen &&
      store.kitchenStarted(row,o.id,roles.kitchen.chat))pauseKitchen(book,o);
    // A status snapshot may include the old address and confirmation code.
    store.cancelPending(row,"status-"+o.id,o.paymentReview?payload=>!payload.replyScope?.paymentNotice:undefined);
    if(o.phase==="kitchen")store.cancelPending(row,o.id,({replyScope,text})=>{
      if(replyScope?.addressRevision!==undefined)
        return !o.proposedAddress || replyScope.addressRevision!==o.revision;
      return text.startsWith(o.id+" · Giao đến ") && text.includes(". Nếu đúng, trả lời “") &&
        (!o.proposedAddress || text!==o.question+automaticLabel);
    });
    if(o.phase==="done" && !o.completedAt) {
      o.completedAt=clock();
      store.favorites.completed(row,o);
      store.inventory.delivered(row,o);
      if(row.data.seller)o.seller={...row.data.seller};
    }
    if(o.phase==="cancelled")store.inbox.care.restock(row);
    store.record(row,o);
    const notes=book.notes.slice(start);
    if(!["ready","dispatch","delivered"].includes(step))syncOrderTicket(store,row,o,notes,clock());
    const reason=o.paymentReview?"Cần đối soát":o.hold?"Cần kiểm tra":
      o.phase==="missing" && !o.address && !o.pickup?"Chờ khách bổ sung địa chỉ hoặc chọn tự lấy":phases[o.phase];
    const messages=[];
    if (o.phase==="cancelled" || o.phase==="done" || (o.phase==="quote" && notes.some(n=>n.text===o.question))) store.cancelPending(row,o.id);
    else if (o.hold) store.holdPending(row,o.id,o.driverPaused,o.kitchenPaused);
    else store.releasePending(row,o.id);
    if (o.phase==="shipping") store.cancelRole(row,"kitchen",o.id);
    for (const n of notes) {
      if (!["customer","driver","kitchen"].includes(n.to)) continue;
      if (n.to==="kitchen" && roles.kitchen)store.cancelRole(row,"kitchen",o.id);
      if (n.to==="driver") {
        store.cancelRole(row,"driver",o.id);
        if (!o.driverPaused && o.phase!=="cancelled" && !n.text.includes(o.address)) n.text+=" · "+o.address;
      }
      if (o.contactExpired) continue;
      const recipient=n.to==="customer" ? JSON.parse(o.sender)[1] : roles[n.to]?.chat;
      const label=n.to==="customer" ? "Khách" : roleName[n.to];
      if (recipient && n.text.length+(n.to==="customer"?automaticLabel.length:0)<=2000) {
        const paymentRef=n.to==="customer" && o.phase==="done" && !o.hold ? row.data.payment?.id : undefined;
        const challenge=n.to==="customer" && o.proposedAddress && n.text===o.question;
        const id=store.enqueue(row,o.id,n.to,recipient,n.text,paymentRef,contactDeadline(row,o.sender),false,
          challenge?{addressRevision:o.revision}:undefined);
        if(retry && n.to==="driver")(book.driverRetries??={})[o.id]=id;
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
      const failed=role==="driver" && /^(?:khach (?:khong nhan(?: hang)?|khong nghe may|tu choi|bom(?: hang)?)|bom(?: hang)?|giao (?:that bai|khong thanh cong)|khong giao duoc|failed|refused) (dh\d+)[.!]?$/.exec(text);
      const match=failed || (role==="kitchen"?/^xong (dh\d+)$/ : /^(?:dang giao|da giao) (dh\d+)$/).exec(text);
      const o=match && book.orders.find(o=>o.id===match[1].toUpperCase());
      const step=failed?"failed":role==="kitchen"?"ready":text.startsWith("dang giao ")?"dispatch":"delivered";
      const pausedFailure=!!(failed && o?.driverPaused);
      if (!o || e.timestamp<=(o.handoffAt ?? 0) || (!pausedFailure && e.timestamp<=o.at) || (role==="driver" && o.pickup) ||
          !store.acknowledged(row,o.id,role,e.conversationId,e.timestamp,pausedFailure) ||
          !(failed ? !o.contactExpired && failedDelivery(book,o) : stepOrder(book,o.id,o.revision,step))) return false;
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
    function tryGuide() {
      const guide=row.data.answers;
      if(!guide || !desk)return false;
      const answer=answerFor(guide,admitted,book.shop.products);
      if(!answer)return false;
      const open=store.inbox.find(row,customer);
      if(desk!==true || !guide.automatic || !autoTopic(admitted) || store.atLimit(row) || (open && open.state!=="closed")){
        captureTicket(store,row,customer,e,admitted,clock(),false);
      }else{
        if(!store.recentAnswer(row,e.conversationId,answer,admitted)){
          store.enqueue(row,"answers","customer",e.conversationId,answer,undefined,contactDeadline(row,customer),
            false,{guide:{customer,question:admitted,at:e.timestamp}});
          store.publish(row,"Ken","Đã xếp gửi câu trả lời đã duyệt.");
        }
        store.save(row);
      }
      return true;
    }
    const privateSummary=financial=>financial?"[Đã ẩn thông tin riêng · Cần kiểm tra thanh toán]":
      "[Đã ẩn thông tin riêng · Cần hỏi lại yêu cầu của khách]";
    if(!sales){
      if(/^(?:nho thong tin|remember my details)(?:\s*:|$)/.test(normalizeOrderText(admitted))){
        const mixed=careRequest(admitted,book);
        if(mixed?.privateConflict){
          const summary=privateSummary(mixed.financial);
          captureTicket(store,row,customer,{...e,text:summary},summary,clock(),false);
        }
        if(desk===true && !store.atLimit(row))store.enqueue(row,"-","customer",e.conversationId,englishRequest(admitted)
          ?"This chat does not save profiles. Please send your question separately."
          :"Cuộc trò chuyện này chưa lưu hồ sơ. Bạn gửi riêng câu hỏi nhé.",undefined,contactDeadline(row,customer));
        store.save(row);return true;
      }
      if(tryGuide())return true;
      captureTicket(store,row,customer,e,admitted,clock(),desk===true);return true;
    }
    e={...e,text:admitted};
    text=normalizeOrderText(admitted);
    const latest=book.orders.find(o=>o.sender===customer);
    const active=latest && !["done","cancelled"].includes(latest.phase);
    const care=store.inbox.care;
    const request=careRequest(admitted,book,()=>care.read(row,customer),active);
    if(request?.privateConflict){
      if(active){
        holdPrivateChange(book,latest,request.financial);
        emit(row,latest,n,"Cần kiểm tra · "+latest.id);
      }else{
        const summary=privateSummary(request.financial);
        captureTicket(store,row,customer,{...e,text:summary},summary,clock(),false);
      }
      const notice=request.english
        ?"I did not save these details. Please send your order request separately for the shop to check."
        :"Mình chưa lưu hồ sơ. Bạn gửi riêng yêu cầu về đơn để cửa hàng kiểm tra nhé.";
      if(!store.atLimit(row) && !store.recentAnswer(row,e.conversationId,notice))
        store.enqueue(row,"-","customer",e.conversationId,notice,undefined,contactDeadline(row,customer));
      store.save(row);return true;
    }
    if(request && (!request.review || !active)){
      if(request.review){
        if(request.general && tryGuide())return true;
        captureTicket(store,row,customer,e,admitted,clock(),desk===true && !store.atLimit(row),{unclearStock:!request.general});
        return true;
      }
      let reply=request.reply;
      const id="favorites-"+digest(JSON.stringify([row.endpoint,customer])).slice(0,16);
      if(request.cancel && care.stop(row,customer,e.timestamp,store)){
        // Don't tell the customer every alert was stopped after a newer opt-in.
        store.save(row);return true;
      }
      if((request.watch || request.satisfied) && care.cancelled(row,customer,e.timestamp)){store.save(row);return true;}
      const saved=(request.card || request.watch || request.satisfied)?care.remember(row,customer,e,request):true;
      if(saved==="stale"){store.save(row);return true;}
      if(!saved){
        reply=/^(?:please |notify |let me )/.test(text)?"You have five pending reminders. Send “Stop stock alerts” to clear them.":
          "Bạn đã có 5 lời nhắc. Nhắn “Hủy nhắc hàng” để xóa trước khi thêm mới.";
      }
      const coverage=saved && (request.watch || request.satisfied)
        ?care.replaceQuantity(row,customer,request,e.timestamp,store.cancelPending):undefined;
      // A stock denial from the shop overrides the recorded quantity. Let
      // the owner reconcile the discrepancy before Ken promises availability.
      if(saved==="review" || coverage?.review){
        const id=care.reviewStock(row,customer,e,request.satisfied,true);
        if(typeof id==="string")store.publish(row,id,"Cần đối chiếu tồn kho trước khi trả lời.");
        store.save(row);return true;
      }
      if(coverage?.covered){store.save(row);return true;}
      if(request.satisfied && desk && store.atLimit(row)){
        captureTicket(store,row,customer,e,admitted,clock(),false);
        return true;
      }
      if(!store.recentAnswer(row,e.conversationId,reply) && !(desk && store.atLimit(row))){
        const scope=request.satisfied?{stockAlert:{customer,items:[{...request.satisfied,explicit:true,
          at:e.timestamp,text:admitted.slice(0,300),ready:true}]}}:request.watch?{watch:{...request.watch,explicit:true,at:e.timestamp}}:
          request.recommendation?{recommendation:{customer,question:admitted}}:undefined;
        if(coverage?.fallbackFor)scope.stockAlert.fallbackFor=coverage.fallbackFor;
        store.enqueue(row,id,"customer",e.conversationId,reply,undefined,contactDeadline(row,customer),false,scope);
      }
      store.save(row);return true;
    }
    const excess=/(?<!\p{L})dư(?!\p{L})/iu.test(admitted.normalize("NFC"));
    if(!excess && latest?.phase==="done" && latest.items.length===1){
      const item=latest.items[0];
      const receipt=text.replace(/^(?:toi|minh|em|chi|anh) /,"").replace(/[.! ]+$/,"");
      const words=receipt.replace(/[,.! ]+cam on(?: shop| ban)?(?: nhe| nha| a)?$/,"").replace(/ roi$/,"");
      const quantity=String(item.count);
      const name=normalizeOrderText(item.name);
      const units=item.unit?["",normalizeOrderText(item.unit)]:["","phan","suat"];
      if(units.some(unit=>{
        const line=[quantity,unit,name].filter(Boolean).join(" ");
        return words==="da nhan du "+line || words==="nhan du "+line || words==="da nhan "+line ||
          words==="da nhan duoc "+line || (words==="nhan "+line && receipt.includes("cam on"));
      })){
        store.save(row);return true;
      }
    }
    if(!excess && latest?.phase==="done" && /^(?:(?:minh|toi|em|da) )?(?:da )?(?:giao|nhan) du(?: hang| roi)?(?:[, .!]+khong thieu (?:gi|(?:1|mot) mon nao))?(?:[, .!]+cam on(?: shop)?)?[. !]*$/.test(text)) {
      store.save(row);return true;
    }
    if((!active || latest.phase==="kitchen" || latest.phase==="shipping") && isAcknowledgement(admitted)){store.save(row);return true;}
    const hello=/^(?:chao|alo|xin chao|hi|hello|chao shop|shop oi)[!. ]*$/.test(text);
    const simultaneousQuestion=latest?.phase==="quote" && e.timestamp===latest.at && (hello || serviceAnswer(book,e.text,latest));
    if(active && /\bdh[ -]?\d+\b/.test(text) && namesClosedOrder(admitted,book,customer,e.timestamp)){
      const issue=complaint(admitted);
      if(issue){
        captureTicket(store,row,customer,e,admitted,clock(),desk===true && !store.atLimit(row),{issue});
        return true;
      }
    }
    if (latest && e.timestamp<=latest.at && !simultaneousQuestion) {
      if (!["done","cancelled"].includes(latest.phase)) {
        holdLateOrder(book,latest,e.text);
        emit(row,latest,n,"Tin đến muộn · "+latest.id);
        return true;
      }
      captureTicket(store,row,customer,e,admitted,clock(),false);return true;
    }
    if(!active) {
      const issue=complaint(admitted,book.shop.products);
      if(issue && !(issue==="refund" && newOrderClause(text,book.shop.products))) {
        captureTicket(store,row,customer,e,admitted,clock(),desk===true && !store.atLimit(row),{issue});
        return true;
      }
    }
    const profile=row.data.assistant;
    let denials;
    const disputed=item=>(denials??=care.read(row,customer)?.denials??[])
      .some(w=>w.name===item.name && w.unit===item.unit);
    const favorite=profile!=="marketing" && store.favorites.request(row,customer,text,hello,active,e.timestamp,disputed);
    if(favorite?.reply){
      if(store.recentAnswer(row,e.conversationId,favorite.reply)){store.save(row);return true;}
      if(desk && store.atLimit(row)){
        captureTicket(store,row,customer,e,admitted,clock(),false);return true;
      }
      const id="favorites-"+digest(JSON.stringify([row.endpoint,customer])).slice(0,16);
      const expires=Math.min(favorite.until??Infinity,contactDeadline(row,customer));
      store.enqueue(row,id,"customer",e.conversationId,favorite.reply,undefined,expires,false,
        favorite.suggestion?{favorite:{customer,text,hello,at:e.timestamp}}:undefined);
      store.publish(row,"Khách quay lại","Đã xếp gửi phản hồi.");
      store.save(row);return true;
    }
    const welcome=profile==="marketing"?"Chào bạn! Đây là bảng hàng hiện có. ":
      profile==="sales"?"Chào bạn! Bạn muốn đặt món nào? ":"Chào bạn, mình là Ken, trợ lý của cửa hàng. ";
    const englishHello=/^(?:hi|hello)[!. ]*$/.test(text);
    const shortages=[];
    let availability;
    const status=latest && asksOrderStatus(e.text);
    const checking=status && latest.phase==="quote" && latest.items.some(disputed);
    const info=book.shop.automatic && (checking?latest.id+" đang được cửa hàng kiểm tra tồn kho.":
      englishHello ? "Hello! "+serviceAnswer(book,"price list",latest)
      : hello ? welcome+serviceAnswer(book,"menu",latest) : serviceAnswer(book,e.text,latest,(p,count)=>{
        if(!active && p.price && shortages.length<5)shortages.push({name:p.name,unit:p.unit,count});
      },(p,count,kind,short)=>{availability={name:p.name,unit:p.unit,count,kind,short};}));
    if (info) {
      const query=availability && {customer,question:e.text,at:e.timestamp,name:availability.name,unit:availability.unit};
      const ref=query?"stock-"+digest(JSON.stringify([customer,query.name,query.unit,availability.kind])).slice(0,16):
        status?"status-"+latest.id:"-";
      // Different quantities can produce identical text now and opposite
      // answers at dispatch. Keep the newest pending question, not its answer.
      if(query){
        let stale=false;
        store.cancelPending(row,ref,payload=>{
          if(payload.replyScope?.stockQuery?.at>query.at){stale=true;return false;}
          return true;
        });
        if(stale){store.save(row);return true;}
      }
      const review=availability && !availability.short && care.reviewStock(row,customer,e,
        {name:query.name,unit:query.unit,count:availability.count,exact:availability.kind==="count"},false);
      if(review){
        if(typeof review==="string")store.publish(row,review,"Cần đối chiếu tồn kho trước khi trả lời.");
        store.save(row);return true;
      }
      if(shortages.length)care.remember(row,customer,e,undefined,shortages);
      if(info.length+automaticLabel.length>2000){
        captureTicket(store,row,customer,e,admitted,clock(),desk===true && !store.atLimit(row));return true;
      }
      if(!store.recentAnswer(row,e.conversationId,info)) {
        if(desk && store.atLimit(row)){
          captureTicket(store,row,customer,e,admitted,clock(),false);return true;
        }
        store.enqueue(row,ref,"customer",e.conversationId,info,undefined,contactDeadline(row,customer),false,
          query?{stockQuery:query}:undefined);
        store.publish(row,"Khách hỏi thông tin","Đã xếp gửi phản hồi.");
      }
      store.save(row);return true;
    }
    if(afterSaleFollowUp(admitted,book.shop.products,active?latest.id:undefined)){
      captureTicket(store,row,customer,e,admitted,clock(),desk===true);
      return true;
    }
    const confirmation=!active && /^(?:chot|confirm) (dh\d+)-\d+$/.exec(text);
    if(confirmation && !book.orders.some(o=>o.sender===customer && o.id.toLowerCase()===confirmation[1])){
      captureTicket(store,row,customer,e,admitted,clock(),desk===true && !store.atLimit(row));
      return true;
    }
    if(!active && book.orders.length>=1000){
      const overflow=!!favorite?.items || fullShiftOrder(store,row,customer,admitted);
      captureTicket(store,row,customer,e,admitted,clock(),desk===true||(!desk&&overflow),{overflow});
      return true;
    }
    if(active && autoTopic(admitted) && tryGuide())return true;
    const ticket=!active && store.inbox.find(row,customer);
    const pending=ticket && ticket.state!=="closed"?ticket:undefined;
    const unresolved=pending?.messages.filter(m=>!m.resolved)??[];
    const turns=unresolved.filter(m=>m.from==="customer");
    const prior=turns.map(m=>m.text);
    const checkPreparation=unresolved.length>=24 || (prior.length>0 && hasPreparation(normalizeOrderText(prior.join(" ")),prior.join("; ")));
    const relevant=turns.filter(m=>!paymentForCompletedOrder(m.text,book,customer,m.at));
    const checkPayment=(pending?.topic==="payment" && relevant.at(-1)===turns.at(-1)) ||
      (relevant.length>0 && ticketMentionsPayment(relevant.map(m=>m.text).join(" ")));
    const checkApproval=!!verificationHint(admitted) || prior.some(message=>verificationHint(message));
    if(favorite?.items && !checkPreparation && !checkPayment && !checkApproval){
      const o=repeatQuote(book,e,customer,latest?.customer,favorite);
      emit(row,o,n,"Khách · "+o.id);
      return true;
    }
    if(desk && !favorite?.items && (needsOwnerReply(store,row,customer,text,active) ||
      (!active && !hasOrderDetails(admitted,book.shop.products)))) {
      if(!active && tryGuide())return true;
      captureTicket(store,row,customer,e,admitted,clock(),desk===true);
      return true;
    }
    const intake=profile==="marketing" && (!latest || ["done","cancelled"].includes(latest.phase));
    const alreadyHeld=latest?.hold,quoted=latest?.phase==="quote";
    const o=receiveOrder(intake?{...book,shop:{...book.shop,automatic:false}}:book,{id:e.messageId,customer:latest?.customer || "Khách "+((book.sequence ?? 0)+1),
      sender:customer,text:e.text,at:e.timestamp,checkPreparation,checkPayment,checkApproval},disputed);
    if (intake && o) book.sequence=Number(o.id.slice(2));
    book.seen.length=0;
    if (!o) return false;
    if(quoted && o.phase==="kitchen"){
      care.fulfill(row,o.sender,o.items,store.cancelPending);
      prepareReceipt(row.data,o,clock(),e.timestamp,receivedAt);
    }
    const acknowledge=desk===true && o.hold && !alreadyHeld && !o.contactExpired && !book.notes.slice(n).some(note=>note.to==="customer");
    emit(row,o,n,"Khách · "+o.id);
    if(acknowledge){
      const english=o.replyLanguage==="en" || englishRequest(admitted);
      const message=o.paymentReview
        ? (english?"I’ve asked the shop to verify the payment. It has not been confirmed.":"Mình đã chuyển chủ cửa hàng đối soát. Khoản thanh toán chưa được xác nhận.")
        : (english?"I’ve asked the shop to check your request.":"Mình đã chuyển yêu cầu cho chủ cửa hàng kiểm tra.");
      store.enqueue(row,"status-"+o.id,"customer",e.conversationId,message,undefined,contactDeadline(row,customer),false,
        o.paymentReview?{paymentNotice:true}:undefined);
    }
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
    const retry=body.action==="step" && body.step==="resume" && o.driverPaused && o.deliveryFailed;
    if (body.action==="step" && ["ready","dispatch","delivered","cancel","resume"].includes(body.step)) {
      if(body.step==="resume" && !store.canResume(row,o))bad();
      if (["cancel","resume"].includes(body.step) && body.consent!==true) bad();
      if (body.step==="cancel" && body.stopped===true && (o.phase!=="shipping" || o.pickup ||
        (body.orderAt!==undefined && body.orderAt!==o.at))) bad();
      const writeOff=body.writeOff===true;
      if(writeOff && (body.step!=="cancel" || !o.deliveryFailed || body.restocked===true ||
        body.stopped!==true || body.orderAt!==o.at || body.authority!==row.data.authority))bad();
      if(body.retryDelivery && (!o.deliveryFailed || body.step!=="resume" || o.contactExpired ||
        !o.driverPaused || o.phase!=="shipping" || o.pickup || body.orderAt!==o.at ||
        body.authority!==row.data.authority || !o.deliveryReview))bad();
      ok=stepOrder(book,o.id,o.revision,body.step,body.stopped===true,body.restocked===true || writeOff);
      if(ok && writeOff) {
        store.inventory.writeOff(row,o);
        store.publish(row,o.id,"Chủ đã xác nhận toàn bộ hàng trả về không thể bán lại. Đã ghi giảm kho.");
      }
      if (ok && body.step==="delivered" && body.skipQr===true) o.skipQr=true;
    } else if (body.action==="edit" && Array.isArray(body.items) && body.items.length<=50 &&
        typeof body.pickup==="boolean" && typeof body.address==="string" && typeof body.instruction==="string" && body.consent===true) {
      const items=body.items.map(i=>({name:i?.name,count:i?.count,price:book.shop.products.find(p=>p.name===i?.name)?.price}));
      if(o.contactExpired || o.proposedAddress || store.unsettledSend(row,o.id))bad();
      if(o.phase==="kitchen") {
        if(body.stopped!==true || o.paymentReview || body.paid!==(o.paid ?? 0))bad();
        store.cancelPending(row,o.id);
        delete o.kitchenPaused;
        o.phase="review";
        store.publish(row,"Sửa đơn "+o.id,"Chủ đã xác nhận dừng phiếu cũ. Chờ khách chốt lại.");
      }
      ok=editOrder(book,o.id,o.revision,items,body.address,body.pickup,body.instruction,body.paid);
      // An edit may replace the missing item, but must not send an unusable code.
      if(ok && store.inbox.care.disputedQuotes(row,[o]).has(o.id))bad();
    } else if (body.action==="destination" && typeof body.address==="string") {
      if(o.kitchenPaused && store.unsettledSend(row,o.id))bad();
      ok=changeDestination(book,o.id,o.revision,body.address);
    } else if (body.action==="payment" && body.consent===true) {
      if(body.completedOnly && (o.phase!=="done" || o.paymentReview || o.at!==body.orderAt))bad();
      ok=o.phase==="done"?settle(book,o,body.amount):reconcile(book,o.id,o.revision,body.amount);
    }
    if (!ok) bad();
    if (!(body.action==="payment" && o.phase==="shipping" && o.driverPaused))
      o.handoffAt=Math.max(o.handoffAt ?? 0,clock());
    emit(row,o,n,"Chủ cửa hàng · "+o.id,body.action==="step"?body.step:undefined,retry);
  }
  return {inbound,act};
}
