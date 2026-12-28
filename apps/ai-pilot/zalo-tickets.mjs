import {englishRequest,contactDeadline,automaticLabel} from "./zalo-shop-consent.mjs";
import {randomBytes} from "node:crypto";
import {digest} from "./ledger-digest.mjs";
import {Fault} from "./fault.mjs";
import {catalogPurchase} from "../../shared/zalo-orders.ts";
import {hasNumericQuantity,normalizeOrderText,quantity} from "../../shared/zalo-units.ts";
export {isAcknowledgement} from "../../shared/zalo-spoken.ts";

const historicalPurchase=/\b(?:da dat|da mua|hom (?:qua|kia|truoc)|(?:don|lan|tuan|thang) truoc|don cu|yesterday|last (?:week|month)|previous order)\b/;

function newOrderClause(text,products){
  // “DH001 cho 2 cơm” describes the old order. Split at an unpunctuated
  // reference only when the next words can start a new request.
  const clauses=text.split(/[;!?]|(?<!\d)[.,]|[.,](?!\d)|\b(?:va|roi|and|then)\b|(?<=\bdh\d+) (?!cho (?!minh |em |toi |them |xin ))/);
  return clauses.some(part=>{
    if(historicalPurchase.test(part) || /\bdh\d+\b/.test(part))return false;
    const request=/^(?:(?:xin|cho|minh|em|toi|muon|please|i|want to|would like to|i['’]d like to) )*(?:dat|cho|mua|lay|doi sang|doi thanh|order|buy|reorder) (?:them |lai )?(.+)$/.exec(part.trim());
    if(!request)return false;
    const item=request[1].replace(/ (?:nhe|nha|a|please)$/,"")
      .replace(/ (?:(?:giao|ship|deliver) )?(?:luc|at) \d{1,2}(?::\d\d|h\d{0,2}| gio| ?[ap]m)?$/,"")
      .replace(/ deliver(?: to)? (?=\d)/," giao ");
    return catalogPurchase(item,products,"review");
  });
}

function topic(text){
  const value=normalizeOrderText(text).replace(/[?!.,:;？]+/gu," ");
  if(/(?:^| )(khieu nai|doi tra|hoan tien|huy don|cancel (?:my |the )?order|complaint|refund|return)(?: |$)/.test(value))return "support";
  const price=/\b(?:gia|price|quote|pricing|quotation)\b/.test(value);
  const booking=/\b(?:dat lich|lich hen|lich trong|hen (?:gap|tu van|vao|luc|ngay)|book|booking|appointment|schedule)\b/.test(value);
  const money=booking||/\b(?:bao gia|hoi gia|xin gia|price|quote|pricing|quotation)\b/.test(value)?value.replace(/\b(?:chua (?:thanh toan|chuyen khoan)|(?:not|haven['’]t|hasn['’]t) paid)\b/g," "):value;
  if(/\b(?:thanh toan|chuyen khoan|ck|da chuyen|chuyen roi|da gui tien|da tra|tra roi|tra du|cong no|payment|paid|transfer|deposit)\b/.test(money) ||
      /\bcọc\b/iu.test(text.normalize("NFC")) || /\bcoc (?:\d|don\b|dh\d|roi\b)/.test(money))return "payment";
  if(booking)return "booking";
  if(price)return "price";
  return "message";
}
export function afterSaleFollowUp(raw,products,activeId){
  const text=normalizeOrderText(raw);
  const category=topic(raw);
  if(category!=="payment" && category!=="support")return false;
  const refs=text.match(/\bdh\d+\b/g);
  if(!activeId && (category==="support" || refs || historicalPurchase.test(text))){
    if(category==="support" && !refs && !historicalPurchase.test(text) && catalogPurchase(text,products))return false;
    return !newOrderClause(text,products);
  }
  if(category==="support")return false;
  // A customer-supplied reference never identifies an order to update.
  if(refs && activeId){
    if(refs.length!==1 || refs[0]===activeId.toLowerCase())return false;
    // Only a standalone payment note may bypass the active order. A reference
    // to a previous order must never hide a cancellation, allergy or edit.
    return /^(?:(?:minh|em|toi|da|i|already) )*(?:ck|chuyen khoan|chuyen|thanh toan|tra|paid|payment|transfer) (?:(?:cho|don|for|order) )*dh\d+(?: roi)?(?: a| nhe)?[.!]*$/.test(text);
  }
  if(activeId || /\b(?:dat(?! coc\b)|mua|tu lay|den lay|buy|pick[ -]?up|(?:huy|doi|them|bot) \d+|(?:giao|ship|deliver)(?: den| toi| to)? (?:so )?\d[\d/-]* [a-z]{2,})\b/.test(text))return false;
  // A product name or a shipping fee can describe a payment. Keep a quantity
  // with its product on the order-review path, without treating a price as one.
  return !products.some(p=>{
    const index=text.indexOf(normalizeOrderText(p.name));
    if(index<=0)return false;
    const before=text.slice(0,index).trim().split(" ");
    return [1,2,3].some(n=>n<=before.length && quantity(before.slice(-n).join(" "),p.unit)>0);
  });
}
function asksPrice(raw,text,products,unit){
  if(/\b(?:bao gia|xin gia|gia (?:bao nhieu|the nao|sao|may|ra sao|tinh|het|la)|price|quote|pricing)\b/.test(text))return true;
  // Keep the original accent for price words after an address. Match product
  // spans without accents so a second price word stays available to the enquiry.
  const words=raw.normalize("NFC").toLowerCase().replace(/[?!:;？]|(?<!\d)[.,]|[.,](?!\d)/gu," ").trim().split(/\s+/);
  const keys=words.map(normalizeOrderText);
  const names=products.filter(name=>name.split(" ").includes("gia")).map(name=>name.split(" ")).sort((a,b)=>b.length-a.length);
  let address=false;
  for(let i=0;i<keys.length;i++){
    const key=keys[i];
    if(["giao","ship","deliver","address"].includes(key) || (key==="dia" && keys[i+1]==="chi"))address=true;
    const product=names.find(parts=>parts.every((part,n)=>part===keys[i+n]));
    const measured=product?.length===1 && [1,2,3].some(n=>i>=n && quantity(keys.slice(i-n,i).join(" "),unit)>0);
    if(product && (product.length>1 || measured || /^(?:dat|mua|lay)$/.test(keys[i-1]))){
      i+=product.length-1;
      continue;
    }
    if(key==="gia" && (!address || words[i]==="giá"))return true;
  }
  return false;
}
export function fullShiftOrder(store,row,customer,raw){
  const text=normalizeOrderText(raw);
  const category=topic(text);
  if(category==="support")return catalogPurchase(text,row.data.book.shop.products);
  if(category==="payment"||category==="booking")return false;
  const products=row.data.book.shop.products.map(p=>normalizeOrderText(p.name)).filter(Boolean);
  const named=products.some(name=>text.includes(name));
  if(category==="price"){
    const unit=row.data.book.shop.products.find(p=>normalizeOrderText(p.name)==="gia")?.unit;
    if(asksPrice(raw,text,products,unit))return false;
  }
  if(named || /\b(?:dat|mua|tu lay|den lay|giao|ship|order|buy|deliver|pick ?up)\b/.test(text))return true;
  const item=store.inbox.find(row,customer);
  return item?.topic==="capacity" && item.state!=="closed" &&
    /\b(?:lay|phan|suat|don hang|dia chi|luc|thay doi|doi sang|them|bot|instead|change|portion|address|at \d+)\b|^\d/.test(text);
}
export function needsOwnerReply(store,row,customer,text,active){
  if(!active && /\b(?:doi tra|khieu nai)\b/.test(text) && catalogPurchase(text,row.data.book.shop.products))return false;
  // Do not treat the word "hồi" in a product name as an enquiry. Keep changes,
  // payment claims and safety instructions on the order for reconciliation.
  if(active){
    const query=text.replace(/[.?!？]+$/u,"").trim().replace(/^(?:cho (?:em|minh) (?:hoi|xin)|xin hoi|cho hoi|xin) /,"");
    return /^(?:(?:quan|shop|ben minh|cua hang|o day) )?(?:co )?(?:cho ngoi(?: cho em be)?|ghe em be|cho dau xe|cho de xe|(?:mat khau |pass )?wi-?fi|nha ve sinh)(?: o day| cua quan)?(?: khong| ko| k| o dau| la gi)?(?: a| nhe| voi)?$/.test(query) ||
      /^(?:(?:do you have|is there|where is|what is) )?(?:a |the )?(?:parking|high chair|wheelchair|wi-?fi(?: password)?)(?: please)?$/.test(query);
  }
  if(/[?？]/u.test(text) || /\b(?:cho hoi|minh hoi|xin hoi|tu van|co the|can ho tro|khieu nai|bao hanh|doi tra|dat lich|lich trong|hen tu van|appointment|help|can you|can i|do you)\b/.test(text) ||
     /\b(?:khong|duoc khong|co ko|ko|khong a|duoc ko|may gio|o dau|the nao|bao gio)[.! ]*$/.test(text) ||
     /^(?:how|when|is there|where|does|could you|what)\b/.test(text))return true;
  if(row.data.book.shop.products.some(p=>text.includes(normalizeOrderText(p.name))))return false;
  const item=store.inbox.find(row,customer);
  return !!item && item.state!=="closed" && !/^(?:ok|cam on|da|vang|thanks|thank you)[.! ]*$/.test(text);
}
function bookingReply(text,en){
  const day=/\b(?:hom nay|mai|ngay kia|thu (?:hai|ba|tu|nam|sau|bay|[2-7])|chu nhat|ngay \d{1,2}|today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?)\b/.test(text);
  const time=/\b(?:[01]?\d|2[0-3])(?:\s*(?:gio|h)(?:\s*[0-5]?\d)?|:[0-5]\d|\s*(?:am|pm))\b|\b(?:noon|midnight)\b/.test(text);
  if(day&&time)return en?"The owner will check availability. Your appointment is not confirmed yet.":
    "Chủ cửa hàng sẽ kiểm tra khung giờ bạn hỏi. Lịch hẹn này chưa được xác nhận.";
  if(day)return en?"What time would suit you? The owner will confirm availability.":"Bạn muốn hẹn lúc mấy giờ? Chủ cửa hàng sẽ kiểm tra lịch.";
  if(time)return en?"Which date would suit you? The owner will confirm availability.":"Bạn muốn hẹn vào ngày nào? Chủ cửa hàng sẽ kiểm tra lịch.";
  return en?"What date and time would suit you? The owner will confirm availability.":"Bạn muốn hẹn vào ngày và giờ nào? Chủ cửa hàng sẽ kiểm tra lịch.";
}

function priceReply(text,en,raw){
  const detail=text.replace(/\b(?:xin|cho|minh|em|toi|anh|chi|shop|bao|hoi|gia|giup|voi|nhe|a|duoc|khong|co|the|nao|nhieu|may|tien|can|i|get|have|please|send|me|price|quote|pricing|quotation|for|how|much|is|it|you|give)\b/g," ").replace(/[^a-z0-9]+/g," ").trim();
  if(!detail)return en?"Which product or service and quantity do you need? The owner will confirm the price.":
    "Bạn cần báo giá sản phẩm hay dịch vụ nào, số lượng bao nhiêu? Chủ cửa hàng sẽ xác nhận giá với bạn.";
  // Ignore size, SKU and format numbers such as “size 42”, “A4” and “SB27-M3”.
  const amounts=normalizeOrderText(raw.normalize("NFC").replace(/(?:^|\s)cỡ\s*[:#-]?\s*\d+(?:[.,]\d+)?\b/giu," "))
    .replace(/\b(?:size|ma|model|sku|kho)\s*[:#-]?\s*\d+(?:[.,]\d+)?\b/g," ");
  const count=hasNumericQuantity(amounts)||/\b(?:mot|hai|ba|bon|sau|bay|tam|chin|muoi|tram|one|two|three|four|five|six|seven|eight|nine|ten|dozen)\b/.test(amounts)||/(?:^|\s)năm\s/iu.test(raw);
  if(!count)
    return en?"What quantity do you need? The owner will confirm the price.":"Bạn cần số lượng bao nhiêu? Chủ cửa hàng sẽ xác nhận giá với bạn.";
  return en?"The owner will review your request and send a quote. This is not an order confirmation.":
    "Chủ cửa hàng sẽ kiểm tra yêu cầu và gửi báo giá cho bạn. Đây chưa phải là xác nhận đơn hàng.";
}

function acknowledgement(category,raw,en){
  const text=normalizeOrderText(raw);
  if(category==="booking")return bookingReply(text,en);
  if(category==="price")return priceReply(text,en,raw);
  if(category==="capacity")return en?"This shift is full. Your order has not been confirmed. The shop will review your request.":
    "Ca này đã đủ đơn. Cửa hàng chưa xác nhận đơn mới của bạn. Vui lòng chờ cửa hàng phản hồi.";
  if(category==="payment")return en?"Your payment question is with the owner. Receipt of funds has not been confirmed.":
    "Ken đã chuyển yêu cầu thanh toán để chủ cửa hàng kiểm tra. Tin nhắn này chưa xác nhận tiền về.";
  if(category==="support")return en?"I have flagged your request for review. Please share the order reference if available.":
    "Ken đã chuyển yêu cầu để chủ cửa hàng kiểm tra. Nếu có mã đơn, bạn gửi thêm mã giúp mình nhé.";
  return en?"I’m Ken, the automated assistant. I’ve received your message for the owner.":"Mình là Ken, trợ lý tự động. Mình đã nhận tin và chuyển cho chủ cửa hàng.";
}

// Continue only a question Ken actually asked in this open, private conversation.
// Reuse customer details for a reply, never as an instruction to book, charge or order.
function continuation(item,text,category,now,at){
  if(category!=="message" || item.state!=="open" || now-item.updated>1800000 ||
    !["booking","price"].includes(item.topic) || item.messages.at(-1)?.from!=="ken")return;
  const prev=item.messages.at(-2);
  if(prev?.from!=="customer" || prev.at>=at || topic(prev.text)!==item.topic)return;
  const raw=normalizeOrderText(text).replace(/[.!]+$/,"");
  const en=englishRequest(prev.text)||/^(?:quote|quotation|pricing|book a|schedule a)\b/i.test(prev.text.trim());
  const question=acknowledgement(item.topic,prev.text,en);
  if(question!==item.messages.at(-1).text || !question.includes("?"))return;
  if(item.topic==="booking"){
    if(!/^(?:(?:luc|vao|at|on) )?(?:[0-2]?\d(?:(?::|h| gio)\s*[0-5]?\d?| ?[ap]m)(?: ?[ap]m)?|mai|ngay mai|hom nay|thu [2-7]|chu nhat|today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?: nhe| a| please)?$/.test(raw))return;
  }else{
    const amount=raw.replace(/^(?:lay|can|so luong|quantity) /,"").replace(/ (?:nhe|a|please)$/,"").replace(/^(\d+(?:[.,]\d+)?) +/,"$1");
    if(!/^(?:What quantity|Bạn cần số lượng)/.test(question) ||
      !/^\d{1,5}(?:[.,]\d{1,3})?[a-z]*$/.test(amount) ||
      (!hasNumericQuantity(amount) && !/^[1-9]\d{0,4}(?:pieces|units)$/.test(amount)))return;
  }
  const reply=acknowledgement(item.topic,prev.text+" "+text,en);
  if(!reply.includes("?"))return reply;
}

// Keep only order references and two flags with the encrypted reply. A later
// question from the same buyer must not change what this reply referred to.
function replyScope(question="",reply="",order){
  const text=normalizeOrderText(question+" "+reply);
  const orders=[...new Set(text.match(/\bdh\d+\b/g)??[])];
  if(order && !orders.includes(order.toLowerCase()))orders.push(order.toLowerCase());
  const financial=topic(question)==="payment" || topic(reply)==="payment" ||
    /\b(?:hoan tien|nhan (?:duoc |du )?tien|thu tien|tra lai tien|refund(?:ed|s)?|money back|received (?:the )?money)\b/.test(text);
  const sale=orders.length>0 || /\b(?:don|dat hang|chot|chuan bi|giao hang|ship|tu lay|order|preparing|delivering|pickup|delivery)\b/.test(text);
  return {orders,financial,sale};
}

function previousScope(item,text){
  // Earlier queues did not include a scope. Match the original exchange,
  // never a question that arrived after the reply was queued.
  const i=item.messages.findLastIndex(m=>m.from!=="customer" && (m.text===text || m.text+automaticLabel===text));
  const question=i<0?undefined:item.messages.slice(0,i).findLast(m=>m.from==="customer");
  return replyScope(question?.text,text,question?.order);
}

// A sale can change the conversation without taking the inbox route.
// Keep the owner's draft bound to exactly what they read, across devices.
export function syncOrderTicket(store,row,order,notes,now){
  if(!order.sender || order.contactExpired)return;
  const item=store.inbox.find(row,order.sender);
  if(!item)return;
  const incoming=notes.some(n=>n.order===order.id && n.to==="inbound");
  const changed=incoming || notes.some(n=>n.order===order.id && n.to==="customer");
  const applies=scope=>!scope.orders.length || scope.orders.includes(order.id.toLowerCase());
  const cancelled=store.cancelPending(row,item.id,payload=>{
    const scope=payload.replyScope ?? previousScope(item,payload.text);
    return applies(scope) && (scope.financial || (changed && scope.sale));
  });
  if(cancelled){
    item.state="open";
    item.updated=now;
  }else if(!incoming){
    const question=item.messages.findLast(m=>m.from==="customer");
    const scope=replyScope(question?.text,item.messages.at(-1)?.text,question?.order);
    if(!applies(scope) || (!scope.financial && !changed))return;
  }
  if(item.state==="closed")return;
  for(const message of notes){
    if(message.order===order.id && message.to==="inbound"){
      item.messages.push({from:"customer",text:message.text,at:order.at,order:order.id});
      item.updated=now;
    }
  }
  item.messages=item.messages.slice(-24);
  item.version++;
  store.inbox.put(row,item);
}

export function captureTicket(store,row,customer,e,text,now,automatic,{overflow=false}={}){
  const item=store.inbox.find(row,customer)??{id:"YC-"+randomBytes(8).toString("hex"),customer,version:0,messages:[]};
  const category=overflow?"capacity":topic(text),previous=item.updated;
  const english=englishRequest(text)||/^(?:quote|quotation|pricing|book a|schedule a)\b/i.test(text.trim());
  const followup=automatic && continuation(item,text,category,now,e.timestamp);
  item.messages.push({from:"customer",text,at:e.timestamp});
  if(automatic&&(followup||!previous||now-previous>=60000||item.state==="closed"||item.topic!==category)){
    const reply=followup||acknowledgement(category,text,english);
    store.enqueue(row,item.id,"customer",e.conversationId,reply,undefined,contactDeadline(row,customer),false,replyScope(text,reply));
    item.messages.push({from:"ken",text:reply,at:now});
  }
  item.messages=item.messages.slice(-24);
  item.state="open";item.updated=now;if(!followup)item.topic=category;item.version++;
  store.inbox.put(row,item);
  if(overflow)store.publish(row,"Cần xử lý ngoài ca",item.id);
  else store.publish(row,item.id,"Đã tiếp nhận tin nhắn riêng.");
  store.save(row);
}
export function updateTicket(store,row,b,now){
  const item=store.inbox.byId(row,b.id);
  if(!item||b.authority!==row.data.authority||item.version!==b.ticketVersion||row.phase!=="active")throw new Fault(409,"shop_changed");
  const key=digest(JSON.stringify([row.endpoint,item.customer]));
  const grant=row.data.grants?.[key];
  if(grant?.state!=="allowed"||grant.expires<=now)throw new Fault(409,"shop_changed");
  if(b.action==="ticketReply"){
    const text=typeof b.text==="string"?b.text.trim():"";
    if(b.consent!==true||!text||text.length>1500||item.state==="closed"||store.unsettledSend(row,item.id))throw new Fault(409,"shop_changed");
    const chat=JSON.parse(item.customer)[1];
    const question=item.messages.findLast(m=>m.from==="customer");
    store.enqueue(row,item.id,"customer",chat,text,undefined,grant.expires,true,replyScope(question?.text,text,question?.order));
    item.messages.push({from:"owner",text,at:now});
    item.messages=item.messages.slice(-24);
    item.state="waiting";
  }else{
    if(!["open","working","closed"].includes(b.state)||b.state===item.state)throw new Fault(409,"shop_changed");
    item.state=b.state;
  }
  item.version++;
  item.updated=now;
  store.inbox.put(row,item);
  store.publish(row,item.id,b.action==="ticketReply"?"Đã xếp gửi phản hồi của chủ cửa hàng.":"Đã đổi trạng thái yêu cầu.");
  store.save(row);
}
