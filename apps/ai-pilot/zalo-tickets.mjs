import {englishRequest,contactDeadline} from "./zalo-shop-consent.mjs";
import {randomBytes} from "node:crypto";
import {digest} from "./ledger-digest.mjs";
import {Fault} from "./fault.mjs";
import {normalizeOrderText,quantity} from "../../shared/zalo-units.ts";

function topic(text){
  const value=normalizeOrderText(text).replace(/[?!.,:;？]+/gu," ");
  if(/(?:^| )(khieu nai|doi tra|hoan tien|complaint|refund|return)(?: |$)/.test(value))return "support";
  if(/(?:^| )(thanh toan|chuyen khoan|cong no|payment|paid|transfer)(?: |$)/.test(value))return "payment";
  if(/(?:^| )(dat lich|lich hen|book|appointment|schedule)(?: |$)/.test(value))return "booking";
  if(/(?:^| )(gia|bao gia|price|quote|pricing)(?: |$)/.test(value))return "price";
  return "message";
}
export function isAcknowledgement(text){
  const words=text.replace(/[.,!…]+/gu," ").replace(/\s+/g," ").trim();
  return /^(?:(?:da|vang|ok|okay) )?(?:ok|okay|cam on|cam on nhieu|da|vang|thanks|thank you|👍[🏻-🏿]?)(?: (?:shop|ban|anh|chi|em|ken))?(?: (?:a|nha|nhe))?(?: 👍[🏻-🏿]?)?$/u.test(words);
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
  if(category==="support"||category==="payment"||category==="booking")return false;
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
  // Do not treat the word "hồi" in a product name as an enquiry. Keep changes,
  // payment claims and safety instructions on the order for reconciliation.
  if(active){
    return /\b(?:cho ngoi|ghe em be|cho dau xe|cho de xe|wifi|nha ve sinh|parking|high chair|wheelchair)\b/.test(text) &&
      !/\d|\b(?:huy|doi|them|bot|bo|tra|giao|ck|thanh toan|chuyen|coc|di ung|cancel|change|paid|allergies)\b/.test(text);
  }
  if(/[?？]/u.test(text) || /\b(?:cho hoi|minh hoi|xin hoi|tu van|co the|can ho tro|khieu nai|bao hanh|doi tra|dat lich|help|can you|can i|do you)\b/.test(text) ||
     /\b(?:khong|duoc khong|co ko|ko|khong a|duoc ko|may gio|o dau|the nao|bao gio)[.! ]*$/.test(text) ||
     /^(?:how|when|is there|where|does|could you|what)\b/.test(text))return true;
  if(row.data.book.shop.products.some(p=>text.includes(normalizeOrderText(p.name))))return false;
  const item=store.inbox.find(row,customer);
  return !!item && item.state!=="closed" && !/^(?:ok|cam on|da|vang|thanks|thank you)[.! ]*$/.test(text);
}
export function captureTicket(store,row,customer,e,text,now,automatic,{overflow=false}={}){
  const item=store.inbox.find(row,customer)??{id:"YC-"+randomBytes(8).toString("hex"),customer,version:0,messages:[]};
  const category=overflow?"capacity":topic(text),previous=item.updated;
  const english=englishRequest(text);
  const message=english?
    {support:"I have flagged your request for review. Please share the order reference if available.",payment:"Your payment question is with the owner. Receipt of funds has not been confirmed.",booking:"What date and time would suit you? The owner will confirm availability.",price:"Which product or service and quantity do you need? The owner will confirm the price.",message:"I’m Ken, the automated assistant. I’ve received your message for the owner."}:
    {support:"Ken đã chuyển yêu cầu để chủ cửa hàng kiểm tra. Nếu có mã đơn, bạn gửi thêm mã giúp mình nhé.",payment:"Ken đã chuyển yêu cầu thanh toán để chủ cửa hàng kiểm tra. Tin nhắn này chưa xác nhận tiền về.",booking:"Bạn muốn hẹn vào ngày và giờ nào? Chủ cửa hàng sẽ xác nhận lịch với bạn.",price:"Bạn cần báo giá sản phẩm hay dịch vụ nào, số lượng bao nhiêu? Chủ cửa hàng sẽ xác nhận giá với bạn.",message:"Mình là Ken, trợ lý tự động. Mình đã nhận tin và chuyển cho chủ cửa hàng."};
  item.messages.push({from:"customer",text,at:e.timestamp});
  if(automatic&&(!previous||now-previous>=60000||item.state==="closed"||item.topic!==category)){
    const reply=overflow?(english
      ?"This shift is full. Your order has not been confirmed. The shop will review your request."
      :"Ca này đã đủ đơn. Cửa hàng chưa xác nhận đơn mới của bạn. Vui lòng chờ cửa hàng phản hồi."):message[category];
    store.enqueue(row,item.id,"customer",e.conversationId,reply,undefined,english,contactDeadline(row,customer));
    item.messages.push({from:"ken",text:reply,at:now});
  }
  item.messages=item.messages.slice(-24);
  item.state="open";item.updated=now;item.topic=category;item.version++;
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
    store.enqueue(row,item.id,"customer",chat,text,undefined,englishRequest(text),grant.expires);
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
