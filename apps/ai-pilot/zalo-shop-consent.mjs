import {forgetItems} from "./zalo-favorites.mjs";
import {randomBytes,randomUUID} from "node:crypto";
import { digest } from "./ledger-digest.mjs";

const lifetime=7*86400000;
const notice="Cửa hàng dùng StartupBot để nhận đơn tự động. Tin nhắn và thông tin giao nhận dùng để xử lý đơn, có thể chuyển cho bếp hoặc nơi giao hàng đã ghép. Liên hệ và chat được dọn sau 7 ngày. Sổ hàng và tiền lưu lâu dài. Trong 7 ngày, mình có thể gợi ý từ đơn đã giao và báo chủ khi hàng bạn hỏi có lại. Nhắn “Nhớ thông tin: Sở thích: …” để lưu riêng hoặc “Quên thông tin” để xóa. Muốn nhớ mặt hàng và số lượng lâu hơn, nhắn “Nhớ món 90 ngày”. Xóa gợi ý bằng “Quên món”. Không gửi mật khẩu, OTP hoặc nội dung trái phép. Nhắn “Đồng ý” nếu bạn cho phép xử lý, sau đó gửi yêu cầu. Nhắn “Dừng bot” để rút lại.";
export function cancelStockReply(store,row,customer){
  const ticket=store.inbox.find(row,customer);
  if(!ticket)return;
  let cancelled;
  const removed=store.cancelPending(row,ticket.id,payload=>{
    const alert=payload.replyScope?.stockAlert;
    if(!alert)return false;
    cancelled=alert;
    return true;
  });
  if(!removed)return;
  const updated=store.inbox.care.settleCancelledReminder(row,ticket,cancelled);
  if(updated && cancelled.mixed)
    store.publish(row,ticket.id,"Đã hủy tin nhắc hàng. Cần trả lời phần còn lại của khách.");
}

export function englishRequest(text){
  return /^(?:hi|hello|hey|i|we|what|please|can|how|do|could|price|quote|cost|thank|thanks|appointment|booking|is|are|when|where|refund|my|payment|help|need|would|opening hours|business hours|parking|address|location|notify me|let me know|suggest something|recommend something|stop stock alerts|the usual|same as last time|remember my details|remember my orders|forget my|repeat my last order|suggest my usual|order|pickup|pick up)\b/i.test(text.trim());
}
export function withdrawsPermission(text){
  return ["stop bot","withdraw consent","i do not agree","dung bot","rut lai dong y","khong dong y"].includes(text.replace(/^dong y cho bot xu ly don\s*:\s*/u,"").replace(/[.!]+$/u,""));
}
export function privacyRequest(normalized){
  return withdrawsPermission(normalized) || forgetItems(normalized.replace(/^dong y cho bot xu ly don\s*:\s*/u,""));
}
// Keep automated output identifiable without changing owner-authored messages.
export const automaticLabel="\n— Ken";
export function contactDeadline(row,customer) {
  if(!customer)return 0;
  const grant=row.data.grants?.[digest(JSON.stringify([row.endpoint,customer]))];
  return grant?.state==="allowed"?grant.expires:0;
}
export function pruneGrants(row,now) {
  let changed=false;
  for(const [key,value] of Object.entries(row.data.grants ?? {})) {
    if(value.expires<=now){delete row.data.grants[key];changed=true;}
  }
  for(const [key,at] of Object.entries(row.data.overflowStops??{})){
    if(at<now-900000){delete row.data.overflowStops[key];changed=true;}
  }
  if(row.data.overflowStopBefore<now-900000){delete row.data.overflowStopBefore;changed=true;}
  return changed;
}
// Only private conversations pass the adapter. A prefilled order may include a
// clear affirmative instruction. Ordinary order text by itself never counts.
export function admitCustomer(store,row,e,customer,normalized,now,sales,receivedAt) {
  const key=digest(JSON.stringify([row.endpoint,customer]));
  const grants=row.data.grants ??= {};
  const grant=grants[key]?.expires>now?grants[key]:undefined;
  const decision=normalized.replace(/[.!]+$/u,"");
  const prefilled=/^Đồng ý cho bot xử lý đơn[ \t]*:[ \t]*(.+)$/iu.exec(e.text.trim());
  // An inbox notice does not authorize permanent records or forwarding to a courier.
  // Legacy grants may refer to an inbox notice even when accepted after activation.
  const coversSales=grant?.scope==="sales";
  const needsUpgrade=sales && !coversSales;
  const privacy=grant?.notice??"privacy-"+key.slice(0,16);
  const pending=!!grant?.notice && ((grant?.state==="asked" && grant.scope===(sales?"sales":"inbox")) ||
    (needsUpgrade && grant?.state==="allowed" && grant.salesAskedAt!==undefined));
  const code=grant?.challenge;
  const tied=pending && !!code && ["dong y "+code,"i agree "+code].includes(decision);
  const agreeing=pending && (tied || ["dong y","toi dong y","i agree"].includes(decision));
  // A delayed reply may predate the notice. Only its fresh challenge can disambiguate clock skew.
  const cutoff=tied?receivedAt:Math.min(e.timestamp,receivedAt);
  const accept=!!prefilled || (agreeing && (!code || tied) &&
    store.acknowledged(row,privacy,"customer",e.conversationId,cutoff));
  const refuse=withdrawsPermission(normalized);
  const forget=forgetItems(normalized.replace(/^dong y cho bot xu ly don\s*:\s*/u,""));
  if(forget || refuse){
    store.favorites.forget(row,customer);
    store.scrubSuggestions(row,"favorites-"+key.slice(0,16));
    if(forget){
      cancelStockReply(store,row,customer);
      const clearProfile=normalized.includes("forget my profile") || normalized.includes("quen thong tin");
      store.inbox.care.clear(row,customer,clearProfile);
      if(grant)grant.eventTime=Math.max(grant.eventTime,e.timestamp);
      if(grant?.state==="allowed" && row.phase==="active")store.enqueue(row,"forgot-"+key.slice(0,16),"customer",e.conversationId,
        normalized.includes("forget my profile")?"Your profile, reminders and suggestions have been cleared.":
        normalized.includes("quen thong tin")?"Đã xóa hồ sơ, nhắc hàng và gợi ý.":
        normalized.includes("forget")?"Your saved suggestions have been cleared.":"Đã xóa gợi ý của bạn.",undefined,grant.expires);
      store.save(row);
      return false;
    }
  }
  if(grant && e.timestamp<grant.eventTime && !tied && !refuse)return false;
  const full=!grant && Object.keys(grants).length>=5000;
  if(full && !refuse)return false;
  if(refuse) {
    // Never let the admission cap prevent revoking an operator or scrubbing contact data.
    if(full){
      // A full directory must still remember opt-outs throughout the webhook
      // replay window. Only hashed keys and event times live in the shop vault.
      const stops=row.data.overflowStops??={};
      if(stops[key]!==undefined || Object.keys(stops).length<5000)
        stops[key]=Math.max(stops[key]??0,e.timestamp);
      else row.data.overflowStopBefore=Math.max(row.data.overflowStopBefore??0,e.timestamp);
    }else grants[key]={state:"stopped",at:now,eventTime:Math.max(e.timestamp,grant?.eventTime??0),expires:now+lifetime};
    store.cancelCustomer(row,e.conversationId);
    store.inbox.forget(row,customer);
    const orders=row.data.book.orders.filter(o=>o.sender===customer);
    const ids=new Set(orders.map(o=>o.id));
    row.data.book.notes=row.data.book.notes.filter(n=>!ids.has(n.order));
    for(const o of orders) {
      store.cancelPending(row,o.id);
      o.contactExpired=true;o.sender="";o.address="";o.instruction="";o.question="";delete o.proposedAddress;
      if(!["done","cancelled"].includes(o.phase)){
        o.hold="Khách đã dừng bot. Kiểm tra thủ công trước khi xử lý.";
        store.publish(row,o.id,o.hold);
        store.record(row,o);
      }else if(o.pos || o.sale)store.handoff(row,o);
      o.revision++;
    }
    store.save(row);return false;
  }
  const blockedAt=Math.max(row.data.overflowStops?.[key]??0,grant?0:row.data.overflowStopBefore??0);
  if(blockedAt && (e.timestamp<=blockedAt || !accept))return false;
  if(grant?.state==="stopped" && (!accept || e.timestamp<=grant.eventTime))return false;
  if(accept){
    if(row.data.overflowStops)delete row.data.overflowStops[key];
    const scope=prefilled || sales || coversSales?"sales":"inbox";
    if(grant?.state!=="allowed" || (!coversSales && scope==="sales"))
      grants[key]={state:"allowed",scope,at:now,eventTime:e.timestamp,expires:now+lifetime};
    store.cancelPending(row,privacy);
    if(prefilled)return prefilled[1];
    store.enqueue(row,"granted-"+key.slice(0,16),"customer",e.conversationId,decision.startsWith("i agree")?"Thank you. Please send your request now. You can send “Stop bot” at any time.":"Đã ghi nhận. Bạn gửi lại yêu cầu nhé. Có thể nhắn “Dừng bot” bất cứ lúc nào.",undefined,grants[key].expires);
    store.save(row);return false;
  }
  if(grant?.state==="allowed" && !needsUpgrade)return e.text;
  // If the reply raced the delivery receipt, ask again once without increasing access.
  const recent=pending && now-(grant.salesAskedAt??grant.at)<60000;
  if(recent && (!agreeing || grant.challenge))return false;
  if(grant?.state==="allowed"){
    // Keep the original ticket and its expiry while waiting for the customer.
    grant.salesAskedAt=now;
    grant.eventTime=e.timestamp;
  }else grants[key]={state:"asked",scope:sales?"sales":"inbox",at:now,eventTime:e.timestamp,expires:now+lifetime};
  // The short reply code binds an upgrade to the new notice, even if provider time is ahead.
  const challenge=agreeing || (sales && grant && !coversSales) || code?randomBytes(3).toString("hex"):undefined;
  grants[key].notice="privacy-"+randomUUID();
  grants[key].challenge=challenge;
  if(grant)store.cancelPending(row,privacy);
  const english=englishRequest(e.text);
  const shopNotice=english
    ?"The shop uses StartupBot for automated orders. Order and delivery details may be shared with its linked kitchen or courier. Chats and contacts expire after 7 days. Sales and payment records are kept long term. During this time I can suggest past purchases and alert the shop when an item you asked about returns. Send “Remember my details: Preference: …” to save a preference or “Forget my profile” to clear it. Send “Remember my orders for 90 days” to keep items and quantities for longer or “Forget my orders” to erase suggestions. Never send passwords, codes or illegal content. Reply “I agree”, then send your request. Send “Stop bot” to withdraw."
    :notice;
  const intro=sales?shopNotice:english
    ?"Hi, I’m Ken, the automated assistant. I can forward your request to the owner and keep the conversation for up to 7 days. Reply “I agree”, then send your question. Send “Stop bot” to withdraw. Never share passwords or verification codes."
    :"Chào bạn, mình là Ken, trợ lý tự động. Mình có thể chuyển yêu cầu cho chủ tài khoản và lưu trao đổi tối đa 7 ngày. Nếu đồng ý, bạn nhắn “Đồng ý”, rồi gửi câu hỏi. Nhắn “Dừng bot” để rút lại. Đừng gửi mật khẩu hoặc mã xác minh.";
  const disclosure=challenge?intro.replace("“Đồng ý”","“Đồng ý "+challenge+"”").replace("“I agree”","“I agree "+challenge+"”"):intro;
  store.enqueue(row,grants[key].notice,"customer",e.conversationId,disclosure,undefined,grants[key].expires);
  store.save(row);return false;
}
