import {askMeasure,catalogPage,chatLine,choiceQuestion,compactCounts,inlinePickup,isAcknowledgement,packageRequest,possibleItem,servicePriceQuestion,spokenRequest,trimChatEnding} from "./zalo-spoken.ts";
import { englishUnit,handoffUnit,lineAmount,normalizeOrderText,quantity,scaled,validQuantity,validStock,validUnit } from "./zalo-units.ts";
export { normalizeOrderText } from "./zalo-units.ts";
export interface Product { unit?: string; name: string; price: number; limit: number }
export interface Shop {
  products: Product[];
  fee: number;
  kitchen: string;
  driver: string;
  automatic: boolean;
}
export type Phase = "missing" | "quote" | "review" | "kitchen" | "shipping" | "done" | "cancelled";
export type Item = { unit?: string; name: string; count: number; price: number };
export type Order = {
  id: string; sender: string; customer: string; loose?: number; measure?: string; choices?: string[]; spelling?: string; items: Item[]; address: string; pickup: boolean;
  sample?: boolean; dispatched?: boolean; driverPaused?: boolean; kitchenPaused?: boolean; deliveryFailed?: boolean; reminded?: number; settled?: number;
  paid?: number; refunded?: boolean; paymentReview?: boolean; writtenOff?: boolean; deliveryReview?: boolean;
  instruction?: string; proposedAddress?: string; replyLanguage?: "en";
  fee: number; total: number; phase: Phase; revision: number; at: number; question: string; hold: string;
};
export type OrderEvent = { id: string; sender: string; customer: string; text: string; at: number; checkApproval?: boolean; checkPreparation?: boolean; checkPayment?: boolean };
export type Note = { id: string; order: string; to: "customer" | "kitchen" | "driver" | "inbound" | "owner"; text: string; target: string };
export type OrderBook = { driverRetries?: Record<string,string>; sequence?: number; shop: Shop; orders: Order[]; notes: Note[]; seen: string[]; duplicates: number; stale: number };
export type OrderAction = "ready" | "dispatch" | "delivered" | "cancel" | "resume";
const currency = new Intl.NumberFormat("vi-VN");
export const money = (amount: number) => currency.format(amount) + " ₫";
const englishMoney = (amount: number) => amount.toLocaleString("en-US")+" VND";
export const demoShop = (): Shop => ({
  products: [{ name:"Cơm gà", price:45000, limit:160 }, { name:"Cơm sườn", price:50000, limit:140 },
    { name:"Cơm chay", price:35000, limit:100 }, { name:"Trà tắc", price:15000, limit:200 }],
  kitchen:"Bếp chính", driver:"Đội giao hàng", fee:15000, automatic:true,
});
export function newOrderBook(shop: Shop = demoShop()): OrderBook {
  const keys = shop.products.map(item => normalizeOrderText(item.name));
  if (!keys.length || keys.length > 50 || new Set(keys).size !== keys.length ||
      shop.products.some(p => !validUnit(p.unit) || !/^[\p{L}0-9][\p{L}0-9 .'-]{0,47}$/u.test(p.name) || !Number.isInteger(p.price) ||
        p.price < 0 || p.price > 1e9 || !validStock(p.limit,p.unit)) ||
      !Number.isInteger(shop.fee) || shop.fee < 0 || shop.fee > 1e8 ||
      [shop.kitchen,shop.driver].some(s => !s.trim() || s.length>80 || /\p{C}/u.test(s)) ||
      normalizeOrderText(shop.kitchen) === normalizeOrderText(shop.driver)) throw Error("invalid-shop");
  return { shop:structuredClone(shop), orders:[], notes:[], seen:[], duplicates:0, stale:0 };
}

export const summary = (o: Order) => o.items.map(i => (i.count ? i.count.toLocaleString("vi-VN") : "?") + (i.unit?" "+i.unit:"") + " × " + i.name).join(", ");
export const confirmation = (o: Order) => "Chốt " + o.id + "-" + o.revision;
export const committed = (o: Order) => ["kitchen","shipping","done"].includes(o.phase);
export function used(book: OrderBook, name: string) {
  return book.orders.filter(committed).reduce((n,o) => n + scaled(o.items.find(i=>i.name===name)?.count ?? 0),0)/1000;
}
function note(b: OrderBook, o: Order, to: Note["to"], text: string) {
  const target = to==="kitchen" ? b.shop.kitchen : to==="driver" ? b.shop.driver : to==="owner" ? "Chủ cửa hàng" : o.sender;
  b.notes.push({id:o.id+"-"+o.revision+"-"+b.notes.length,order:o.id,to,target,text});
}
export function pauseKitchen(b:OrderBook,o:Order) {
  if(o.phase==="kitchen" && !o.kitchenPaused) {
    o.kitchenPaused=true;
    note(b,o,"kitchen","Tạm dừng "+o.id+". Chưa chuẩn bị hoặc giao hàng. Liên hệ chủ cửa hàng để kiểm tra.");
  }
}
function hold(b: OrderBook, o: Order, reason: string) {
  delete o.deliveryReview;
  o.revision++;
  o.proposedAddress=undefined;
  if(o.phase==="shipping" && !o.pickup && !o.driverPaused) {
    o.driverPaused=true;
    note(b,o,"driver","Tạm dừng "+o.id+". Chưa giao hàng hoặc thu tiền. Liên hệ chủ cửa hàng để kiểm tra.");
  }
  if (!committed(o)) o.phase = "review";
  o.hold = reason;
  o.question = "";
  note(b,o,"owner",reason);
}
export function holdPrivateChange(b:OrderBook,o:Order,financial:boolean) {
  if(financial)o.paymentReview=true;
  pauseKitchen(b,o);
  const reason=financial?"Khách nhắc thanh toán khi gửi thông tin riêng. Đối chiếu tiền và hỏi lại khách.":
    "Có thông tin riêng trong lúc xử lý đơn. Hỏi lại khách trước khi tiếp tục.";
  if(o.hold && o.deliveryReview){
    // Preserve the failed-delivery decision. For a pending address, use
    // hold() below to retire both the old proposal and its confirmation.
    o.revision++;
    note(b,o,"owner",reason);
    return;
  }
  hold(b,o,reason);
}
export function holdLateOrder(b:OrderBook,o:Order,text:string) {
  note(b,o,"inbound",text);
  if(mentionsPayment(text))o.paymentReview=true;
  hold(b,o,"Tin đến muộn hoặc trùng thời điểm. Kiểm tra nội dung mới và báo cho người đang xử lý trước khi tiếp tục.");
}
export function failedDelivery(b:OrderBook,o:Order) {
  if(o.phase!=="shipping" || o.pickup || (o.deliveryFailed && o.driverPaused))return false;
  const prior=o.hold;
  o.deliveryFailed=true;
  hold(b,o,"Tài xế báo giao không thành công. Kiểm tra với khách và tài xế trước khi giao lại hoặc nhận hàng trả về.");
  if(prior)o.hold=prior;
  else o.deliveryReview=true;
  return true;
}
export function cancelDriverRetry(b:OrderBook,o:Order) {
  if(o.phase!=="shipping" || o.pickup)return false;
  o.driverPaused=true;
  o.deliveryFailed=true;
  o.revision++;
  const reason="Đã hủy tin giao lại. Kiểm tra với tài xế trước khi giao lại hoặc nhận hàng trả về.";
  if(!o.hold) {
    o.deliveryReview=true;
    o.hold=reason;
  }
  note(b,o,"owner",reason);
  return true;
}
const withoutCourtesy=(text:string)=>text.normalize("NFC").replace(/\s+ạ(?=\s|[.!?,;]|$)/giu,"");
const explicitRestriction=/(?<!\p{L})(?:bỏ|bớt|miễn|k[ỵị])(?!\p{L})/iu;
function parse(text: string, products: Product[], pending?: Item, pickupReply=false, allowBare=false) {
  const raw = spokenRequest(withoutCourtesy(text).trim().replace(/\s+/g," "));
  const englishPickup=inlinePickup(normalizeOrderText(text),products);
  const normalized = normalizeOrderText(englishPickup ?? raw)
    .replace(/(?:^|,? )(?:(?:minh|mik|e|em) )?(?:ghe|qua|tu) lay(?: nha| nhe| a)?[.!]?$/," tu lay").trim();
  const match = /(?:^|[ ,;])(?:giao(?: den| toi| tai)?|ship(?: den| toi)?|dia chi|dc|gui toi)\s*[:.-]?\s+(.+)$/u.exec(normalized);
  let pickup = pickupReply || /\b(?:tu lay|den lay|toi lay|lay tai (?:quan|tiem)|mang ve)\b/.test(normalized);
  const address = match ? raw.slice(-match[1].length).trim().replace(/[.!]$/,"") : "";
  const packed=packageRequest(pickupReply ? "" : normalized.slice(0,match?.index ?? normalized.length),products);
  const main=packed.text;
  const items: Item[] = [];
  let conflict = false;
  const sorted=products.map(p=>({p,key:normalizeOrderText(p.name)})).sort((a,b)=>b.key.length-a.key.length);
  const hasCode=sorted.some(m=>/\d/.test(m.key) && main.includes(m.key));
  const expanded=hasCode?main:compactCounts(main);
  let parts=expanded.replace(/\b(?:va|kem them)\b/g,"+").split(/[+;]|(?<!\d),|,(?!\d)/);
  if(parts.length>1){
    const title=main.replace(/\s+(?:tu lay|den lay|toi lay|mang ve)[.!]*$/,"").trim();
    const bundle=sorted.some(({key,p})=>title===key ||
      (title.endsWith(" "+key) && quantity(title.slice(0,-key.length).trim(),p.unit)>0));
    if(bundle){conflict=true;parts=[];}
  }
  if(!hasCode && parts.length===1 && /\b[1-9]\d? [a-z ]+ [1-9]\d? [a-z]/.test(expanded)){
    const lines=expanded.trim().split(/ (?=[1-9]\d? [a-z])/);
    if(lines[0] && !/\d/.test(lines[0]) && lines.length>1)lines.splice(0,2,lines[0]+" "+lines[1]);
    if(lines.length>1 && lines.length<=5 && lines.every(line=>chatLine(line,sorted,false,false)?.hit))parts=lines;
  }
  let loose=0,measure:string|undefined,choices:string[]|undefined,instruction:string|undefined,spelling:string|undefined;
  for (const rawPart of parts) {
    const chat=chatLine(rawPart,sorted,allowBare && parts.length===1,parts.length===1);
    if(chat?.choices && parts.length===1){
      choices=chat.choices;spelling=chat.spelling;
      // "Pickup" can belong to the product name. With two plausible readings
      // ask for the exact item first and leave fulfillment undecided.
      if(englishPickup){
        const full=normalizeOrderText(text).replace(/(?:,? please)?[.!]*$/,"");
        const other=chatLine(full,sorted,false,true);
        const fullNames=other?.hit?[other.hit.p.name]:other?.choices;
        if(fullNames?.length){
          choices=[...new Set([...choices,...fullNames])];
          spelling=undefined;
          pickup=false;
        }
      }
      // Quote only the words that led to this suggestion. Keep the original
      // accents and case, never the rest of the message or a delivery address.
      if(spelling){
        const at=normalizeOrderText(raw).indexOf(spelling);
        const typed=at<0?"":raw.slice(at,at+spelling.length);
        if(normalizeOrderText(typed)===spelling)spelling=typed;
      }
      loose=chat.count;
      continue;
    }
    if(chat?.hit){
      const {p}=chat.hit;
      if(items.some(i=>i.name===p.name) || Number.isNaN(lineAmount(chat.count,p.price)))conflict=true;
      items.push({name:p.name,price:p.price,count:chat.count,...(p.unit?{unit:p.unit}:{})});
      instruction=chat.instruction;
      continue;
    }
    const part=" "+rawPart.trim().replace(/[!.]+$/,"")+" ";
    const hit=sorted.find(({key})=>part.includes(" "+key+" "));
    if (hit && /^\s*\d+(?:\s|$)/.test(part.slice(part.indexOf(" "+hit.key+" ")+hit.key.length+1))) conflict=true;
    const rest=hit?part.replace(" "+hit.key+" "," "):part;
    const n=quantity(rest,hit?.p.unit ?? (parts.length===1 && !hit?pending?.unit:undefined));
    if (Number.isNaN(n) || (hit && Number.isNaN(lineAmount(n,hit.p.price)))) conflict=true;
    if (!hit) {
      if (n && loose) conflict=true;
      if (n) {
        loose=n;
        const unit=/(suat|phan|hop|ly|cai|chai|goi)\b/.exec(rest)?.[1];
        if(unit)measure=n+" "+unit;
      }
      continue;
    }
    const {p}=hit;
    if (items.some(i=>i.name===p.name)) conflict=true;
    const draft=Number.isNaN(n)?quantity(part.slice(0,part.indexOf(" "+hit.key+" ")),p.unit):n;
    items.push({name:p.name,price:p.price,count:draft || 0,...(p.unit?{unit:p.unit}:{})});
  }
  // Preserve noun accents within exact menu names before accent folding.
  // “bò trứng” and “bỏ trứng” must never have the same interpretation.
  let preparationInput=raw.toLowerCase();
  for(const item of items){
    const name=item.name.normalize("NFC").toLowerCase();
    const qualified=name.replace(/(?<![\p{L}\p{N}])(?:bò|miến|bột)(?![\p{L}\p{N}])/gu,"ingredient");
    if(qualified!==name)preparationInput=preparationInput.replace(name,()=>qualified);
  }
  // The original spelling distinguishes the unit “ký” from the restriction “kỵ”.
  const prepText=normalizeOrderText(preparationInput).replace(
    /\b(\d{1,5}(?:[.,]\d{1,2})?|mot|hai|ba|bon|nam|sau|bay|tam|chin|muoi)\s*k[iy]\b/g,"$1 kg");
  const unhandled=instruction?prepText.replace(/\bit (?:da|duong)\b/,""):prepText;
  const preparation=hasPreparation(unhandled,raw);
  const unsafe=preparation || addressNeedsReview(address) || (loose && items.length) || (pickup && address) || (address && (products.some(p=>normalizeOrderText(address).includes(normalizeOrderText(p.name))) ||
      /\b(?:suat|phan|hop|them|gia|tien|dong|thay|luc|truoc|sau|khong|huy|doi|sua|di ung|ck|tra truoc|chuyen khoan|mien phi|ngay mai|gio)\b|\d(?:k\b|d\b|[.:]\d|h\d*)/.test(addressWords(address)))) ||
      /\b(?:huy|khong|di ung|chuyen khoan|mien phi|giam gia|ngay mai|hom sau)\b|[?₫]/.test(normalized) || /đổi/iu.test(raw);
  if(unsafe)conflict=true;
  const clarify=conflict && !unsafe && !pickup && (!address || validAddress(address)) ? askMeasure(main,products) : undefined;
  return { items, loose, measure, pickup, englishPickup:!!englishPickup, address, conflict, clarify, choices, instruction:packed.instruction ?? instruction, spelling };
}

export function catalogPurchase(text:string,products:Product[],mode:"exact"|"review"="exact") {
  const normalized=normalizeOrderText(text);
  const draft=parse(text,products);
  return (mode==="review" || !draft.conflict) && draft.items.length>0 &&
    draft.items.every(i=>i.count>0 && normalized.includes(normalizeOrderText(i.name)));
}

// Before reserving an order number, require evidence from the same parser that
// builds the quote. Unrecognised work belongs in the inbox, not in the ledger.
export function hasOrderDetails(raw:string,products:Product[],choiceOnly=false) {
  const text=normalizeOrderText(raw);
  const draft=parse(raw,products);
  if(choiceOnly)return !!(draft.choices?.length && draft.loose && !draft.conflict && !draft.instruction);
  if(draft.items.length || draft.choices?.length || draft.clarify)return true;
  // Only a stand-alone fulfilment choice starts a draft before a product.
  if(!draft.conflict && (draft.pickup && /^(?:(?:minh|mik|em|e|toi|anh|chi) )?(?:tu lay|den lay|toi lay|ghe lay|qua lay|lay tai (?:quan|tiem)|pickup|pick up|mang ve)(?: nhe| nha| a| please)?[.!]*$/.test(text) ||
    draft.address && /^(?:giao|ship|dia chi|dc|gui toi)\b/.test(text) && validAddress(draft.address)))return true;
  // An ambiguous bundle intentionally has no parsed lines. Keep it under
  // review instead of dropping a known catalog selection or a deposit dispute.
  if(draft.conflict && products.some(p=>(" "+text.replace(/[.,!?;]/g," ")+" ").includes(" "+normalizeOrderText(p.name)+" ")))return true;
  if(/\b(?:huy|cancel)\b/.test(text) && mentionsPayment(raw))return true;
  return !!(draft.loose && (!draft.conflict || draft.measure || draft.pickup ||
    (draft.address && validAddress(draft.address))));
}

const deliveryRecipient=/\bchuyen cho (?:bao ve|le tan)(?: nhe| nha| a)?(?=[.,;!?]|$)/;
export function hasPreparation(text:string,original?:string) {
  // Keep accented instructions such as “bỏ” distinct from catalog words
  // such as “bò”, even when a customer sends the instruction separately.
  if(original){
    const raw=original.normalize("NFC");
    if(explicitRestriction.test(raw) || /(?:^|[,;]\s*)(?:ít|để riêng|tách riêng|đừng cho|dị ứng)\s/iu.test(raw))return true;
  }
  return /\b(?:(?:khoi|cam|mien|tranh) (?:cho|bo|them|lay|can|dung|de|dau|lac|hanh|toi|ot|tom|hai san|sua|trung|gia|bot ngot|rau|hat)|(?:chua|de) [\w ]{1,40} rieng)\b/.test(text) ||
    /\b(?:k[iy] (?:ung|dau|bot|an)|chin ky|nau ky|tuyet doi cam|tuyet doi khong|(?:khong|ko|k) (?:duoc|the) (?:co|chua|lan)|must not contain|cannot be near|severe reaction)\b/.test(text) ||
    /\b(?:soc phan ve|phan ve|anaphyla\w*|epipen|(?:cannot|can['’]?t|must (?:not|never)) (?:eat|have|consume|touch|tolerate|contain)|(?:peanuts?|nuts?|dairy|milk|eggs?|gluten|soy|shellfish|sesame|wheat)[\s\p{Pd}]+free)\b/u.test(text) ||
    /\b(?:phan ung nang|kho tho|sung (?:moi|luoi|hong)|noi me day)\b/.test(text) ||
    /\b(?:dung|khoi|khong|ko|k) (?:co )?(?:rac|rai|phu|tron|nem|them|cho|dung|chua|bo|de|lan)\b/.test(text) ||
    /\b(?:cho (?:hanh|ot|rau|nuoc (?:sot|mam)|sot|gia vi) (?:ra )?rieng|tach (?:nuoc|sot|gia vi)|dan bep|lam chin (?:that )?ky)\b/.test(text) ||
    deliveryRecipient.test(text) ||
    /\b(?:k[iy]|(?:khong|ko|k)(?: duoc)?(?: co| lan)?) (?:dau phong|lac|toi|me|vung|hanh|trung|sua|gluten|hai san|dau nanh|bot mi|hat|tom|cua|muc|ca|thit|cay|mam)\b/.test(text) ||
    /\b(?:tranh|kieng|dung cho|khoi cho|without|avoid|skip) (?:the |any )?[a-z]{2,}\b/.test(text) ||
    /\bno (?!(?:thanks|thank you|problems?|worries|issues?|rush)\b)(?:the |any )?[a-z]{2,}\b/.test(text) ||
    /\b(?:an chay|i(?: am|['’]m) (?:vegan|vegetarian)|(?:do not|don['’]t) (?:put|add|include|use)|(?:khong|ko|k) (?:duoc |the )?(?:dung|an|cho|bo|them) [a-z]{2,})\b/.test(text) ||
    /\bdi[\s\p{Pd}.,/_]*ung\b/u.test(text) ||
    /\b(?:(?:man|nhay)[\s\p{Pd}]+cam|(?:khong|ko|k) dung nap|intoleran(?:t|ce)|allerg\w*)\b/u.test(text) ||
    /\b(?:bo|bot|it|nhieu|tach|de rieng|dung cho|khong lay|khong|ko|k)[\s\p{Pd}]+(?:dau phong|lac|dau|hanh|ot|duong|da|muoi|bot ngot|rau|sua|tieu|sot|nuoc mam|gia vi|trung|tom|hai san|gluten|hat)\b/u.test(text);
}

function paymentClaim(text:string) {
  return /\b(?:(?:dung|khoi|khong|mien|khoan|ko|k) (?:co |can |duoc )?thu (?:ho|tien|nua|cod)|(?:da |vua )?(?:bank|gui|chuyen) ?\d+(?:[.,]\d+)* ?(?:k|d|dong|nghin|ngan|trieu|vnd)|(?:do not|don['’]t) collect)\b/.test(text) ||
    /\b(?:c[.\s_-]+k|transferred|transferring|(?:sent|wired) (?:you )?(?:money|payment|[$₫]?\d+))\b/.test(text) ||
    /\b(?:ck|chuyen khoan|da tra|gui tien|thanh toan|tra truoc|coc|tra roi|da chuyen|tra du|hoan tien|paid|payment|transfer|deposit)\b/.test(text) ||
    /\bchuyen(?: (?:day du|du|roi|tien|xong|het|thanh cong|cho|qua (?:roi|bank|ngan hang|tai khoan|tk|momo))\b| ?\d)/.test(text) ||
    /\b(?:vua|moi) chuyen\b.{0,40}\broi\b/.test(text) ||
    /\b(?:quet (?:ma )?qr|tra (?:online|qua|bang)|(?:da|vua|moi) (?:bank|gui|tra) (?:xong|du|roi)|bank (?:xong|roi|du|\d+)|da bank)\b/.test(text) ||
    /\b(?:tien (?:da )?(?:vao|ve)|bien lai|giao dich thanh cong|gui du tien|nhan (?:du |duoc )?tien|thu (?:du |duoc )?tien roi)\b/.test(text);
}

// Money plus a completion marker in the same clause distinguishes a
// reported payment from giving the driver items or arranging future COD.
const paymentAmount=String.raw`(?:\d{1,3}(?:[., ]\d{3})+|\d{4,}|\d+(?:[.,]\d+)? ?(?:k|d|dong|vnd|nghin|ngan|trieu))`;
const collectionActor="(?:(?:anh|chi|ban) )?(?:tai xe|shipper|nguoi giao hang|ben giao hang|nguoi giao|giao hang|ship)";
const cashValue="(?:du |duoc )?(?:tien(?: mat)?|cod|phi|coc|"+paymentAmount+")";
const collect="(?:thu|lay|nhan)(?: (?:cua |tu )?(?:em|minh|toi|anh|chi|khach))?";
const tender="(?:gui|dua|tra|nop)(?: (?:cho )?"+collectionActor+")?";
const balanceTerms="(?:tra|thanh toan|ck|chuyen khoan|cod|gui sau)";
const remainingPayment=new RegExp("^(?:roi\\b[\\s,.;:!?]*)?(?:"+paymentAmount+" (?:phan )?con (?:lai|thieu|no)|"+
  "(?:phan )?con (?:lai |thieu |no )?(?:"+paymentAmount+"|(?:em |minh |toi )?"+balanceTerms+"))\\b");
const driverHandoff=new RegExp("\\b(?:"+collect+"|"+tender+")$");
const collectedByDriver=new RegExp("\\b"+collectionActor+" (?:da|vua|moi) "+collect+" "+cashValue+"\\b");
const tendered=new RegExp("\\b(?:da|vua|moi) "+tender+" "+cashValue+"\\b");
const completedCash=new RegExp("\\b(?:"+collectionActor+" "+collect+"|"+tender+") "+cashValue+
  "(?: ?(?:d|dong|vnd|₫))?(?: (?:cho |qua )?(?:"+collectionActor+"|shop|quan|momo|zalopay)| cua (?:em|minh|toi|anh|chi|khach))? (?:roi|xong)\\b");

// Ticket labels, prior messages and live orders must see the same payment
// evidence. Classify physical units before accent folding, never afterwards.
export function paymentText(raw:string) {
  // Join the verb and amount in receipts such as "chuyển: 60.000đ".
  // Keep numeric separators and the original (accented) item units.
  const source=raw.normalize("NFC").toLowerCase()
    .replace(/(\p{L})\s*[:：,–—-]+\s*(?=\d)/gu,"$1 ")
    .replace(/\s+/g," ");
  const text=source.replace(/(?<![\p{L}\p{N}])(\p{L}+) (?:(?:đủ|du|được|duoc|you) )?\d+(?:[., ]\d+)* ?(\p{L}+)(?![\p{L}\p{N}])/gu,
    (match,word,unit,offset)=>{
      const verb=normalizeOrderText(word);
      if(!/^(?:gui|thu|lay|nhan|tra|dua|nop|chuyen|sent|wired)$/.test(verb) &&
        !driverHandoff.test(normalizeOrderText(source.slice(Math.max(0,offset-72),offset+word.length))))return match;
      if(!handoffUnit(unit,verb==="sent" || verb==="wired"))return match;
      // An explicit money subject still stands when the next clause
      // starts with a quantity, even without sentence punctuation.
      const subject=normalizeOrderText(source.slice(Math.max(0,offset-72),offset)
        .replace(/(?<!\p{L})tiện(?!\p{L})/gu,"convenient"));
      if(/\b(?:tien(?: (?:hang|coc|ship|giao hang|com|don hang|an|nha|phi|dich vu|xe|do an|mon|nuoc))?|khoan nay)(?: (?:em|minh|anh|chi|toi|khach|shop|tai xe|shipper|da|moi|vua|thi)){0,4}$/.test(subject))return match;
      // A counter such as "phần" may describe a share of a payment. An
      // explicit balance or payment channel outweighs a possible item unit.
      if(normalizeOrderText(unit)==="phan"){
        const after=normalizeOrderText(source.slice(offset+match.length,offset+match.length+100)).replace(/^[\s,.;:!?]+/,"");
        if(remainingPayment.test(after))return match;
        const tail=after.split(/[.!?;,\n]/,1)[0];
        const balance=/^con (?:lai|thieu|no|phai tra)\b/.test(tail);
        const channel=/^(?:(?:qua|bang|vao|ve|den|toi|tu|tren) )?(?:momo|zalopay|ngan hang|tai khoan|chuyen khoan|ck|bank|vi dien tu)\b/;
        if(/^(?:tien|thanh toan|du no|no|con (?:no|phai tra)|coc|tra (?:truoc|sau))\b/.test(tail) || channel.test(tail) ||
          (balance && (/\d{4}|\d[., ]\d{3}/.test(match) ||
            /\b(?:tien|momo|zalopay|ngan hang|tai khoan|chuyen khoan|ck|bank|vi dien tu)\b/.test(tail))))return match;
      }
      return "items";
    });
  // Only join amounts across sentence breaks after classifying goods.
  // Otherwise "Tiền em đã chuyển. 2 phần..." becomes a handoff of food.
  const receipts=text.replace(/(\p{L})\s*[;.!?…]+\s*(?=\d)/gu,"$1 ");
  return normalizeOrderText(receipts.replace(/(?<![\p{L}\p{N}])cốc(?![\p{L}\p{N}])/gu,"cup"));
}

export function mentionsPayment(raw:string) {
  return paymentEvidence(paymentText(raw));
}

export function paymentEvidence(text:string) {
  if(/\b(?:da|vua|moi|tien|\d+(?: ?(?:k|d|dong|nghin|ngan|trieu|vnd))?) (?:chuyen cho|tra bang)\b/.test(text))return true;
  // A bare amount may be VND. Require a payment context so that a
  // street number, item count or future COD request is not a receipt.
  if(/\bgui (?:du |duoc )?(?:\d{4,}|\d{1,3}(?:[., ]\d{3})+)\b/.test(text) &&
    /\b(?:(?:da|vua|moi) gui|roi|momo|zalopay|ngan hang|tai khoan|bank)\b/.test(text))return true;
  if(collectedByDriver.test(text) || tendered.test(text) || completedCash.test(text))return true;
  if(/\b(?:tai xe|shipper|nguoi giao hang|ben giao hang) (?:da |vua |moi )?thu (?:du |duoc )?(?:\d[\d., ]*(?:k|d|dong|vnd|nghin|ngan|trieu)? )?roi\b/.test(text))return true;
  // A cash preference can be followed by evidence of a completed collection.
  if(/\b(?:tien mat|chuyen cho (?:le tan|bao ve))\b/.test(text)) {
    const collected=/\b(?:thu|nhan|lay) (?:du |duoc )?(?:\d[\d., ]*(?:k|d|dong|vnd|nghin|ngan|trieu)|\d{4,}|\d{1,3}(?:[., ]\d{3})+)\b/;
    const receipt=/\b(?:(?:da|vua|moi) (?:nhan|thu|lay) (?:du |duoc )?(?:tien|phi|cod|coc)|(?:thu|(?:tai xe|shipper|le tan|bao ve) (?:da |vua |moi )?(?:nhan|lay)) (?:du |duoc )?roi)\b/;
    if(collected.test(text) || receipt.test(text))return true;
  }
  const cash=/\btra bang tien mat(?: khi nhan(?: hang)?)?(?: nhe| nha| a)?(?=[.,;!?]|$)/;
  return paymentClaim(text.replace(deliveryRecipient," ").replace(cash," "));
}

function addressWords(address:string) {
  return normalizeOrderText(address)
    .replace(/\bly (?=(?:tu trong|thuong kiet|chinh thang|nam de|thai to)\b)/,"ly")
    .replace(/\bphan (?=(?:xich long|dang luu|dinh phung|van tri|boi chau|chu trinh|chau trinh)\b)/,"phan");
}

function addressNeedsReview(address:string) {
  if(!address)return false;
  const normalized=addressWords(address);
  if(hasPreparation(normalized) || paymentClaim(normalized))return true;
  if(/\b(?:thu ho|cod|(?:mai|toi|trua|chieu|sang) (?:giao|ship)|(?:giao|ship) (?:mai|sau)|tomorrow|tonight|(?:[01]?\d|2[0-3])\s*[ap]\.?m)\b/.test(normalized))return true;
  if(/\b(?:(?:khoan|chua|dung|tam ngung|ngung|hoan) (?:giao|ship|lam|gui|di|da)|tam dung|cho (?:em|minh|toi|anh|chi) (?:bao|goi|xac nhan)|moi (?:giao|ship|lam))\b/.test(normalized))return true;
  if(/\b(?:(?:sang|trua|chieu|toi|dem) (?:nay|mai)|hom nay|an (?:nhat|man|cay|it|kieng|chay)|trung (?:op la|chien|ran|luoc|long dao))\b/.test(normalized))return true;
  if(/\b(?:chay|di ?u(?:n|g|ng)|(?:em|be|minh|toi|con|khach) (?:an|bi|so|khong|k|ko)|allerg\w*|vegan|vegetarian|without|no (?:peanuts?|nuts?|shrimp))\b/.test(normalized))return true;
  if(/\b(?:dung (?:cho|bo|them|lay|dung|an|dau|lac|hanh|ot|toi|trung|sua|duong|da|cay|rau|muoi|sot|tieu|bot ngot)|het (?:bao )?nhieu|bao nhieu tien|may tien)\b/.test(normalized))return true;
  if(/\b\d+\s*(?:phut|tieng|gio|ngay nua|trua|sang nay|toi nay|chieu nay|mins?|minutes?|hours?|days?)\b/.test(normalized))return true;
  if(/\b(?:di ?ung|khoi (?:giao|ship)|tong (?:bn|bao|tien|cong)|(?:bo|bot|k|dung|tranh) (?:hat|trung|dau|lac|hanh|ot|toi|sua|duong|da|cay|rau|muoi|sot|tieu|bot ngot))\b/.test(normalized))return true;
  if(/\b(?:dia chi|nghin|ngan dong|trieu dong|free ship|freeship|het nhieu|bao nhieu|(?:k|ko|hong) (?:dc|duoc|an)|(?:hay|hoac|voi|va) \d+|(?:an|kieng|tranh) (?:lac|hat|dau phong))\b/.test(normalized))return true;
  if(/\s\d+(?:[.,]\d+)?\s*(?:kem|che|coca|pepsi|tra|ca phe|cf|com|banh|pho|bun|xoi|nuoc|suat|phan|ly|coc|hop|goi|chai|ga|suon|kg|tui|trung|eggs?)\b/.test(normalized))return true;
  if(/\b(?:kieng|ko|khg|khong|hong lay|k (?:lay|cho|co|an|dung|can|giao|mua)|(?:k|tru|tranh) (?:dau|lac|hanh|ot|toi|sua|duong|da|cay|rau|muoi|sot|tieu|bot ngot))\b/.test(normalized))return true;
  if(/(?:^|[\s,;])(?:bỏ|bớt|ít|nhớ|giúp|giùm|đừng|để riêng|tách|miễn|dị ứng|làm|đóng gói|bọc|nấu|rán|hâm|gói riêng|chiên|nướng|để sốt|để nước)(?=\s|$)/iu.test(address) ||
    /\b(?:di ung|de rieng|tach rieng|dung cho|lam (?:chin|ky|gion|tai|nong|nhat|cay|it|nhieu)|chin ky|nau ky|dong goi|boc ky|giu nong|it cay|nhieu ot|nho bo|xin bo|giup (?:em|minh|toi)|khong (?:lay|cho|bo))\b/.test(normalized) ||
    /(?:^|[,;]\s*)(?:phuong|quan|p\.?|q\.?)\s*\d+[a-z]?\s+(?!(?:quan|huyen|thanh pho|tp|tinh|q|ha noi|hcm|tphcm)\b)/.test(normalized))return true;
  return normalized.split(/[,;]/).slice(1).some(part=>
    !/^(?:(?:p|q|tp|h|tx)(?:\.\s*|\s+|(?=\d))(?:\d{1,3}|[a-z]+(?: [a-z]+){0,4})|(?:phuong|quan|huyen|xa|tinh|thanh pho|thi tran|thi xa|thon|ap|khu pho|to|tang|can ho|chung cu|toa) [a-z0-9.-]+(?: [a-z0-9.-]+){0,5}|ha noi|da nang|ho chi minh|hcm|tphcm|sai gon|hai phong|can tho)$/.test(part.trim()));
}

function validAddress(value: string) {
  const street = addressWords(value.split(",")[0]);
  return value.length>=6 && value.length<=180 && !addressNeedsReview(value) && !/\p{C}/u.test(value) &&
    /^(?:so )?\d+[a-z]?(?:[/-]\d+[a-z]?)*\s+(?!(?:quan|phuong|huyen|xa|tp|tinh|q|p|bo|bich|chai|thung|doi|ao|goi|coc|lo|hu|kg|ky|gam|lit|chiec|tam|to|ve|suat|phan|hop|ly|cai|tui|lan)\b)[a-z]{2,}(?:\s+[a-z\d.-]+)+$/.test(street) &&
    !/\b(?:chua ro|chua biet|khong|suat|hop|ly|cai|phan|huy|thay|doi|tra tien|mien phi)\b/.test(street);
}

function missing(o: Order) {
  const fields: string[] = [];
  const en=o.replyLanguage==="en";
  if (!o.items.length) fields.push(en?"the item":"món hoặc loại hàng");
  if ((!o.items.length && !o.loose) || o.items.some(i=>!i.count)) fields.push(en?"the quantity":"số lượng");
  if (!o.pickup && !o.address) fields.push(en?"a delivery address or reply “Pickup”":"địa chỉ gồm số nhà và tên đường hoặc ghi “tự lấy”");
  return fields;
}

function quote(b: OrderBook,o: Order,choices?:string[]) {
  o.hold = "";
  o.fee = o.pickup ? 0 : b.shop.fee;
  const total=o.items.reduce((sum,i)=>sum+lineAmount(i.count,i.price),0)+o.fee;
  if (!Number.isSafeInteger(total)) {o.total=0;return hold(b,o,"Thành tiền lẻ dưới một đồng. Kiểm tra quy cách trước khi báo giá.");}
  o.total=o.items.length && o.items.every(i=>i.count && i.price) ? total : 0;
  const fields=missing(o);
  if (o.items.some(i=>!i.price)) return hold(b,o,"Cửa hàng chưa đặt giá. Cần xác nhận giá trước khi báo khách.");
  if (o.items.some(i=>scaled(i.count)+scaled(used(b,i.name))>scaled(b.shop.products.find(p=>p.name===i.name)?.limit ?? 0)))
    return hold(b,o,"Không đủ số lượng còn bán. Hỏi khách trước khi đổi món.");
  if (choices && !o.items.length) {
    o.phase="missing";
    o.question=choiceQuestion(choices,o.loose,o.spelling,o.replyLanguage==="en");
  } else if (o.replyLanguage==="en" && fields.length) {
    o.phase="missing";
    o.question="Please send "+fields.join(", ")+".";
  } else if (o.replyLanguage==="en") {
    o.phase="quote";
    const items=o.items.map(i=>i.count.toLocaleString("en-US")+(i.unit?" "+englishUnit(i.unit,i.count):"")+" × "+i.name).join(", ");
    const delivery=o.pickup?"Pickup":o.address+" · Delivery "+englishMoney(o.fee);
    const paid=o.paid?" · Paid "+englishMoney(o.paid)+" · Due "+englishMoney(o.total-o.paid):"";
    o.question=items+(o.instruction?" · "+o.instruction:"")+" · "+delivery+" · Total "+englishMoney(o.total)+paid+
      ". Reply “Confirm "+o.id+"-"+o.revision+"” to confirm.";
  } else if (fields.length) {
    o.phase="missing";
    const prices=o.items.map(i=>i.name+" "+money(i.price)+(i.unit?"/"+i.unit:"")).join(", ");
    const subtotal=o.items.length && o.items.every(i=>i.count)?" · Tiền hàng "+money(o.total-o.fee):"";
    o.question=(prices?prices+subtotal+". ":"")+"Bạn cho mình xin thêm "+fields.join(", ")+" nhé.";
  } else {
    o.phase="quote";
    o.question=summary(o)+(o.instruction?" · "+o.instruction:"")+" · "+(o.pickup?"Tự lấy":o.address+" · Phí giao "+money(o.fee))+
      " · Tổng "+money(o.total)+(o.paid?" · Đã nhận "+money(o.paid)+" · Còn "+money(o.total-o.paid):"")+". Nếu đúng, bạn trả lời “"+confirmation(o)+"” nhé.";
  }
  note(b,o,"customer",o.question);
}

function holdOverpayment(b:OrderBook,o:Order) {
  o.paymentReview=true;
  hold(b,o,"Tiền đã nhận vượt tổng tiền đơn hàng. Cần đối soát trước khi tiếp tục.");
}

function kitchenSlip(o:Order) {
  return o.id+" · "+summary(o)+(o.instruction?" · "+o.instruction:"")+(o.pickup?" · Khách tự lấy":" · Giao tận nơi");
}
function resumeKitchen(b:OrderBook,o:Order) {
  if(o.phase==="kitchen" && o.kitchenPaused){
    delete o.kitchenPaused;
    note(b,o,"kitchen","Tiếp tục "+kitchenSlip(o));
  }
}

function confirm(b: OrderBook,o: Order) {
  if ((o.paid ?? 0)>o.total) return holdOverpayment(b,o);
  if (o.items.some(i=>scaled(i.count)+scaled(used(b,i.name))>scaled(b.shop.products.find(p=>p.name===i.name)?.limit ?? 0)))
    return hold(b,o,"Đã hết hàng trong lúc đợi khách chốt.");
  o.phase="kitchen";o.question="";o.revision++;
  delete o.kitchenPaused;
  note(b,o,"kitchen",kitchenSlip(o));
  note(b,o,"customer",o.replyLanguage==="en"?"Order "+o.id+" confirmed · "+englishMoney(o.total)+".":"Đã nhận đơn "+o.id+" · "+money(o.total)+".");
}

// A quantity edit can only replace one uncommitted line. A new quote invalidates
// the old confirmation code. Never infer a unit, a variant, a discount or a delivery change.
function reviseQuantity(b:OrderBook,o:Order,text:string) {
  if(o.phase!=="quote" || o.items.length!==1 || o.paid || o.paymentReview || o.instruction)return false;
  const match=/^(?:(?:cho|giup) (?:minh|em|toi) )?(doi thanh|sua thanh|doi so luong thanh|tang len|giam con|them) (.+)$/.exec(text);
  if(!match)return false;
  const item=o.items[0],name=normalizeOrderText(item.name);
  const entry=b.shop.products.find(p=>p.name===item.name);
  if(!entry || entry.price!==item.price || entry.unit!==item.unit)return false;
  const menu=b.shop.products.map(p=>({key:normalizeOrderText(p.name)}));
  const request=trimChatEnding(match[2].replace(/[.!]$/,"").trim(),menu);
  if(menu.some(({key})=>key.length>name.length && request.endsWith(" "+key)))return false;
  const raw=request.endsWith(" "+name)?request.slice(0,-name.length-1):request;
  const measure=/^(?:\d{1,5}(?:[.,]\d{1,2})?|mot|hai|ba|bon|nam|sau|bay|tam|chin|muoi)\s*([a-z]*)$/.exec(raw);
  if(!measure || (!item.unit && measure[1]))return false;
  const amount=quantity(raw,item.unit);
  if(!amount || (match[1]==="tang len" && amount<=item.count) || (match[1]==="giam con" && amount>=item.count))return false;
  const count=match[1]==="them"?(scaled(item.count)+scaled(amount))/1000:amount;
  if(!validQuantity(count,item.unit) || !Number.isSafeInteger(lineAmount(count,item.price))) return false;
  o.revision++;
  item.count=count;
  quote(b,o);
  return true;
}

// Receipts here represent simulated handoffs. They never authorize a call to a provider.
export function receiveOrder(b: OrderBook, e: OrderEvent): Order | undefined {
  if (!e.id || !e.sender || !e.text.trim() || e.text.length>2000 || !Number.isSafeInteger(e.at) || e.at<=0) throw Error("invalid-event");
  const key=JSON.stringify([e.sender,e.id]);
  if (b.seen.includes(key)) { b.duplicates++; return; }
  b.seen.push(key);
  const latest=b.orders.find(o=>o.sender===e.sender);
  if (latest && latest.at>=e.at) { b.stale++;return; }
  const text=normalizeOrderText(e.text).replace(/^confirm (dh\d+-\d+)$/,"chot $1");
  const isConfirm=/^chot dh\d+-\d+$/.test(text);
  const cancel=/^huy(?: don)?[.!]?$/.test(text) ||
    (latest?.phase==="missing" && latest.replyLanguage==="en" && /^cancel[.!]?$/.test(text));
  const ended=latest && ["done","cancelled"].includes(latest.phase);
  if ((!latest || ended) && (isConfirm || cancel || isAcknowledgement(e.text))) return;
  let o=latest;
  if (!o || ended) {
    b.sequence=(b.sequence ?? b.orders.length)+1;
    o={ id:"DH"+String(b.sequence).padStart(3,"0"), sender:e.sender,customer:e.customer,phase:"missing",
      address:"",items:[],pickup:false,fee:0,total:0,question:"",hold:"",revision:0,at:e.at };
    b.orders.unshift(o);
  }
  o.at=e.at;
  note(b,o,"inbound",e.text);
  if (o.revision && b.shop.automatic) {
    const answer=serviceAnswer(b,e.text,o);
    if (answer) {note(b,o,"customer",answer);return o;}
  }
  if (!o.revision) {
    const draft=parse(e.text,b.shop.products);
    if (draft.conflict || e.checkPayment || e.checkPreparation || !b.shop.automatic || draft.items.some(i=>!i.price)) {
      if (draft.items.length===new Set(draft.items.map(i=>i.name)).size) o.items=draft.items;
      if (!e.checkApproval && validAddress(draft.address) && !/\bda thu\b/.test(normalizeOrderText(draft.address))) o.address=draft.address;
      if (draft.pickup && !draft.address) o.pickup=true;
    }
  }
  if (e.checkPayment || mentionsPayment(e.text)) {
    o.paymentReview=true;
    hold(b,o,"Cần đối soát tiền đã nhận. Tin nhắn của khách chưa đủ để xác nhận thanh toán.");
    return o;
  }
  if(e.checkApproval) {
    hold(b,o,"Cần xác minh quyền phê duyệt trước khi xử lý yêu cầu.");
    return o;
  }
  if(e.checkPreparation) {
    hold(b,o,"Kiểm tra lưu ý về dị ứng, cách chuẩn bị hoặc giao hàng trong hội thoại trước khi chốt đơn.");
    return o;
  }
  if (committed(o)) {
    // A pure request to try again still needs owner confirmation. Do not
    // authorize a retry from a message with payment, address or item changes.
    if(o.deliveryReview && o.driverPaused && o.deliveryFailed &&
        /^(?:(?:em|minh|toi) (?:nghe may roi|(?:dang )?o nha roi)[,.]? )?(?:(?:shop|nho shop|nho shipper|please) )?(?:giao lai|ship lai|quay lai|try again|retry delivery|redeliver)(?: (?:giup|cho) (?:em|minh|toi))?(?: di)?(?: shop)?(?: nhe| a| please)?[.!]*$/.test(text)){
      o.revision++;
      note(b,o,"owner","Khách đề nghị giao lại. Kiểm tra với khách và tài xế trước khi tiếp tục.");
      return o;
    }
    if (o.proposedAddress && !o.paymentReview && text===normalizeOrderText(confirmation(o))) {
      resumeKitchen(b,o);
      o.address=o.proposedAddress;o.proposedAddress=undefined;o.hold="";o.question="";o.revision++;
      note(b,o,"customer","Đã đổi địa chỉ giao của "+o.id+" thành "+o.address+".");
      return o;
    }
    if (!isConfirm && !isAcknowledgement(e.text)) hold(b,o,"Khách nhắn sau khi đã chuyển việc. Kiểm tra trước khi tiếp tục.");
    return o;
  }
  if (cancel) { o.phase="cancelled";o.question="";if(!o.paymentReview)o.hold="";o.revision++;note(b,o,"customer",cancelledMessage(o));return o; }
  if (isConfirm) {
    if (o.phase==="quote" && !o.hold && text===normalizeOrderText(confirmation(o))) confirm(b,o);
    else if(o.phase==="quote" && !o.hold &&
        text.startsWith("chot "+o.id.toLowerCase()+"-") && Number(text.split("-")[1])<o.revision)
      note(b,o,"customer",(o.replyLanguage==="en"?"That code has expired. Please check the current quote. ":
        "Mã cũ đã hết hiệu lực. Bạn kiểm tra lại báo giá mới nhé. ")+o.question);
    else if(o.phase==="quote" && !o.hold)
      note(b,o,"customer",o.replyLanguage==="en"?"That code does not match. Please use the code on your latest quote.":
        "Mã chưa khớp. Bạn dùng mã trên báo giá mới nhất của mình nhé.");
    else note(b,o,"owner","Mã xác nhận không khớp với báo giá hiện tại.");
    return o;
  }
  if (!b.shop.automatic || o.hold) { hold(b,o,o.hold || "Chờ chủ cửa hàng kiểm tra."); return o; }
  if(o.phase==="quote" && !explicitRestriction.test(e.text.normalize("NFC")) &&
    reviseQuantity(b,o,normalizeOrderText(withoutCourtesy(e.text))))return o;
  const bareAddress=o.items.length && !o.address && /^\d+[\w/-]*\s+\p{L}{2,}/u.test(e.text.trim()) &&
    !/\b(?:(?:tu|den|toi|ghe|qua) lay|mang ve|lay tai (?:quan|tiem))\b/.test(text) &&
    !b.shop.products.some(i=>text.includes(normalizeOrderText(i.name))) && validAddress(e.text.trim()) && !possibleItem(text,b.shop.products);
  const pickupReply=o.phase==="missing" && !o.address && !o.pickup && o.items.length>0 && o.items.every(i=>i.count>0) &&
    /^pick[ -]?up(?:,? please)?[.!]*$/.test(text);
  const guessing=o.phase==="missing" && o.spelling && o.choices?.length===1 && !o.items.length &&
    !o.paid && !o.instruction && !o.measure && !o.paymentReview;
  const reply=withoutCourtesy(e.text).trim();
  const agrees=/^(?:đúng(?: rồi)?|dung roi|yes|that['’]s right)[.!]?$/iu.test(reply);
  // "Yes" cannot distinguish two products or authorize a sale.
  if(agrees && o.question && (o.phase==="quote" || (o.phase==="missing" && (o.choices?.length ?? 0)>1))){
    note(b,o,"customer",o.question);
    return o;
  }
  const correction=guessing && agrees ? o.choices?.[0] : undefined;
  if(guessing && /^(?:không(?: phải)?|khong(?: phai)?|ko|no|nope)[.!]?$/iu.test(reply)){
    // The customer rejected the interpretation. Do not silently reuse its
    // amount or delivery choice, or let a late "yes" confirm the old guess.
    o.spelling=undefined;o.choices=undefined;o.loose=undefined;
    o.address="";o.pickup=false;o.fee=0;o.total=0;o.revision++;
    o.question=o.replyLanguage==="en" || /^no/i.test(reply)
      ?"Please send the correct item and quantity, or reply “Cancel” to stop."
      :"Bạn gửi lại tên món và số lượng giúp mình nhé. Nếu không đặt nữa, nhắn “Hủy đơn”.";
    if(/^no/i.test(reply))o.replyLanguage="en";
    note(b,o,"customer",o.question);
    return o;
  }
  const replacement=guessing && /^(?:không(?: phải)?|khong(?: phai)?|ko|no)[,，]\s*(.+)$/iu.exec(reply)?.[1];
  const p=parse(correction || replacement || (bareAddress ? "giao "+e.text : e.text),b.shop.products,o.items.length===1?o.items[0]:undefined,pickupReply,!!o.loose && !o.items.length);
  if (o.phase==="quote" && quoteQuestion(text,o)) {
    note(b,o,"customer",o.items.map(i=>i.name+" "+money(i.price)+"/"+(i.unit ?? "phần")).join(", ")+". "+o.question);
    return o;
  }
  if (!o.revision && p.clarify) {
    o.revision++;
    o.address=p.address;
    o.items=[];
    o.loose=undefined;
    o.measure=p.clarify;
    o.question="Bạn muốn mua mặt hàng nào với số lượng này? Chỉ cần gửi tên hàng nhé.";
    note(b,o,"customer",o.question);return o;
  }
  if(o.measure && !p.conflict && p.items.length===1){
    const item=p.items[0];
    const count=quantity(o.measure,item.unit);
    if(!validQuantity(count,item.unit) || (item.count && item.count!==count))p.conflict=true;
    else item.count=count;
  }else if(o.measure && (p.items.length || p.loose))p.conflict=true;
  // Accept one exact alternative only as a fresh draft. Never carry an old
  // destination or quantity across a different product or an explicit “no”.
  if(guessing && !correction && !p.conflict && !p.choices && p.items.length===1 && !p.instruction &&
      (replacement || p.items[0].name!==o.choices?.[0] || (p.items[0].count && p.items[0].count!==o.loose)) &&
      (" "+normalizeOrderText(replacement || reply).replace(/[,，](?= |$)/g,"").replace(/[.!]+$/,"")+" ").includes(" "+normalizeOrderText(p.items[0].name)+" ")){
    o.choices=undefined;o.spelling=undefined;o.loose=undefined;o.address="";o.pickup=false;
  }else if(replacement)p.conflict=true;
  const offered=o.choices, amount=p.items[0]?.count || p.loose;
  if (offered && (p.conflict || p.items.length>1 || p.items.some(i=>!offered.includes(i.name)) ||
      (o.loose && amount && o.loose!==amount) || (p.choices && (o.loose || !p.loose || p.choices.some(name=>!offered.includes(name)))) ||
      (!p.items.length && (!p.address || o.address) && (!p.pickup || o.pickup) && (!p.loose || o.loose)))) {
    hold(b,o,"Khách chưa chọn rõ. Xác nhận lại mặt hàng và số lượng trước khi lên đơn. Các lựa chọn gồm "+offered.join(", ")+".");
    return o;
  }
  if (p.conflict || (p.choices && (o.items.length || o.measure || o.instruction)) ||
      (o.instruction?.startsWith("Chia ") && p.items.some(i=>i.count && i.count!==o.items[0]?.count)) ||
      (p.instruction && o.instruction && o.instruction!==p.instruction) || (p.address && o.pickup) || (p.pickup && o.address) ||
      (p.loose && o.items[0]?.count && p.loose!==o.items[0].count) || o.phase==="quote" || (p.items.length && o.items.length && (o.items.length!==1 || p.items.length!==1 || p.items[0].name!==o.items[0].name)) ||
      (p.address && o.address && o.address!==p.address) || (p.loose && !p.items.length && o.items.length>1)) {
    hold(b,o,"Tin có thay đổi, yêu cầu riêng hoặc chưa rõ. Cần kiểm tra.");return o;
  }
  if (p.items.length===1 && !p.items[0].count) p.items[0].count=o.loose || o.items[0]?.count || 0;
  if (o.paid) {
    const items=p.items.length?p.items:o.items;
    const fee=p.pickup || o.pickup ? 0 : b.shop.fee;
    const total=items.reduce((sum,i)=>sum+lineAmount(i.count,i.price),fee);
    if(!Number.isSafeInteger(total) || o.paid>total) {
      holdOverpayment(b,o);
      return o;
    }
  }
  o.revision++;
  if (p.items.length) {
    o.measure=undefined;
    o.items=p.items;
    o.loose=undefined;
  }
  if (!o.items.length && p.loose) {o.loose=p.loose;o.measure=p.measure;}
  if (p.loose && !p.items.length && o.items.length===1 && !o.items[0].count) o.items[0].count=p.loose;
  if (p.address && validAddress(p.address)) o.address=p.address;
  if (pickupReply || p.englishPickup) o.replyLanguage="en";
  if (p.pickup) {
    o.pickup=true;o.address="";
  }
  if(p.instruction)o.instruction=p.instruction;
  o.choices=o.items.length?undefined:p.choices ?? o.choices;
  o.spelling=o.items.length?undefined:p.choices?p.spelling:o.spelling;
  quote(b,o,o.choices);
  return o;
}

export function editOrder(b: OrderBook, id: string, revision: number, items: Item[], address: string, pickup: boolean, instruction = "", paid?: number) {
  const o=b.orders.find(order=>order.id===id);
  if (!o || committed(o) || o.phase==="cancelled" || o.revision!==revision || !items.length ||
      new Set(items.map(i=>i.name)).size!==items.length || items.some(i=>!b.shop.products.some(p=>p.name===i.name && p.price===i.price && p.price>0 && validQuantity(i.count,p.unit)))) return false;
  if (instruction.length>120 || /\p{C}|https?:|\d{6}/iu.test(instruction)) return false;
  if (!pickup && address.trim() && !validAddress(address.trim())) return false;
  const total=items.reduce((s,i)=>s+lineAmount(i.count,i.price),0)+(pickup?0:b.shop.fee);
  if (!Number.isSafeInteger(total)) return false;
  if (o.paymentReview && paid===undefined) return false;
  const verified=paid ?? o.paid ?? 0;
  if (!Number.isSafeInteger(verified) || verified<0 || verified>total) return false;
  if (paid!==undefined) note(b,o,"owner","Đã đối soát "+money(verified)+".");
  o.paid=verified;o.paymentReview=false;
  o.instruction=instruction.trim();
  o.loose=undefined;o.measure=undefined;o.choices=undefined;o.spelling=undefined;o.items=items.map(i=>({...i,unit:b.shop.products.find(p=>p.name===i.name)?.unit}));o.revision++;o.pickup=pickup;o.address=pickup?"":address.trim();
  quote(b,o);return true;
}

export function changeDestination(b: OrderBook,id: string,revision: number,address: string) {
  const o=b.orders.find(order=>order.id===id);
  if (!o || o.revision!==revision || o.phase!=="kitchen" || o.pickup || !o.hold ||
      !validAddress(address.trim()) || address.trim()===o.address) return false;
  if (o.paymentReview) return false;
  o.proposedAddress=address.trim();o.revision++;
  o.hold="Chờ khách xác nhận địa chỉ mới trước khi giao.";
  o.question=o.id+" · Giao đến "+o.proposedAddress+" · Tổng "+money(o.total)+". Nếu đúng, trả lời “"+confirmation(o)+"”.";
  note(b,o,"customer",o.question);
  return true;
}

export function collection(o:Order) {
  const balance=o.total-(o.paid ?? 0)-(o.settled ?? 0);
  if (balance<0) return "Cần đối soát tiền đã nhận, không thu thêm";
  return balance ? "Thu hộ "+money(balance) : "Đã trả đủ, không thu thêm";
}
export function reconcile(b:OrderBook,id:string,revision:number,paid:number) {
  const o=b.orders.find(entry=>entry.id===id);
  if (!o || o.revision!==revision || !o.paymentReview || (!committed(o) && o.phase!=="cancelled") || o.phase==="done" ||
      !Number.isSafeInteger(paid) || paid<0 || paid>(o.phase==="cancelled"?Math.max(o.total,1e9):o.total)) return false;
  // An older saved order can still have an obsolete address challenge.
  if(o.proposedAddress){o.proposedAddress=undefined;o.question="";}
  o.paid=paid;o.paymentReview=false;o.revision++;
  note(b,o,"owner","Đã đối soát "+money(paid)+".");
  if(o.phase==="cancelled"){o.hold="";return true;}
  if (o.phase==="shipping" && !o.pickup && !o.driverPaused) note(b,o,"driver","Cập nhật "+o.id+" · "+collection(o));
  o.hold="Đã đối soát. Xác minh các thay đổi khác trước khi tiếp tục.";
  return true;
}

function cancelledMessage(o:Order) {
  return o.replyLanguage==="en"?"Order "+o.id+" has been cancelled.":"Đã hủy đơn "+o.id+".";
}

export function stepOrder(b: OrderBook,id: string,revision: number,action: OrderAction,stopped=false,restocked=false) {
  const o=b.orders.find(order=>order.id===id);
  if (!o || o.revision!==revision || ["done","cancelled"].includes(o.phase)) return false;
  if (action!=="cancel" && (o.paid ?? 0)+(o.settled ?? 0)>o.total) return false;
  if (action==="resume" && o.hold && !o.paymentReview && !o.proposedAddress && committed(o)) {
    if(o.driverPaused && o.phase==="shipping" && !o.pickup) {
      delete o.driverPaused;
      // Without dispatch confirmation the driver can still be holding the goods.
      // Keep the return check required until dispatch or delivery is confirmed.
      if(o.dispatched)delete o.deliveryFailed;
      delete o.deliveryReview;
      note(b,o,"driver","Tiếp tục "+o.id+" · "+o.address+" · "+collection(o));
    }
    resumeKitchen(b,o);
    o.hold="";note(b,o,"owner","Chủ cửa hàng đã kiểm tra và cho tiếp tục.");
  } else if (action==="cancel" && (!o.dispatched || o.deliveryFailed) &&
      (o.phase!=="shipping" || o.pickup || (stopped && (!o.deliveryFailed || restocked)))) {
    if (o.phase==="kitchen") {delete o.kitchenPaused;note(b,o,"kitchen","Dừng đơn "+o.id);}
    if (o.phase==="shipping" && !o.pickup) {
      delete o.driverPaused;
      delete o.deliveryFailed;delete o.deliveryReview;
      note(b,o,"driver","Đã hủy "+o.id+". Không giao hàng, không thu tiền.");
    }
    o.phase="cancelled";o.proposedAddress=undefined;if(!o.paymentReview)o.hold="";o.question="";note(b,o,"customer",cancelledMessage(o));
  } else if (o.hold || o.paymentReview || o.proposedAddress) return false;
  else if (action==="ready" && o.phase==="kitchen") {
    o.phase="shipping";
    if (!o.pickup) note(b,o,"driver",o.id+" · "+o.address+" · "+collection(o));
    note(b,o,"customer",o.replyLanguage==="en"
      ?"Order "+o.id+(o.pickup?" is ready for pickup.":" is ready and awaiting delivery.")
      :o.pickup?"Đơn "+o.id+" đã sẵn sàng để lấy.":"Đơn "+o.id+" đã chuẩn bị xong, đang chờ giao.");
  } else if (action==="dispatch" && o.phase==="shipping" && !o.pickup && !o.dispatched) {
    delete o.deliveryFailed;
    o.dispatched=true;
    note(b,o,"customer",o.replyLanguage==="en"?"Order "+o.id+" is on the way.":"Đơn "+o.id+" đang trên đường giao đến bạn.");
  } else if (action==="delivered" && o.phase==="shipping") {
    delete o.deliveryFailed;
    o.phase="done";note(b,o,"customer",o.replyLanguage==="en"?"Order "+o.id+" is complete. Thank you!":"Đã hoàn tất đơn "+o.id+". Cảm ơn bạn!");
  } else return false;
  o.revision++;return true;
}

function quoteQuestion(text:string,o:Order) {
  if(!text.endsWith("?"))return false;
  const q=text.slice(0,-1).trim().replace(/,? (?:co )?tinh phi (?:ship|giao(?: hang)?) (?:khong|chua)$/,"");
  if(/^(?:tong(?: tien| cong)? |don nay |gia )?(?:bao nhieu(?: tien)?|may tien|gia sao)(?: vay| a)?$/.test(q))return true;
  return o.items.some(item=>{
    const name=normalizeOrderText(item.name), unit=normalizeOrderText(item.unit ?? "phần");
    if(!q.startsWith(name+" "))return false;
    const rest=q.slice(name.length+1).replace(/^gia /,"");
    return ["bao nhieu","bao nhieu tien","bao nhieu mot "+unit,"bao nhieu tien mot "+unit,"may tien"].includes(rest);
  });
}

// Narrow customer intents. Never change an order in response to a question.
function serviceQuery(input:string) {
  return normalizeOrderText(withoutCourtesy(input)).replace(/[.?!]+$/,"").trim()
    .replace(/^(?:cho (?:minh |mik |e |em |toi )?hoi|xin hoi) /,"")
    .replace(/ (?:bn|bnh|bnhiu|bao nhieu|nhieu|nhiu)(?: tien)?(?: vay| a| nhe)?$/," bao nhieu");
}
const statusQuery=/^(?:don(?: hang)?(?: cua (?:minh|toi|em))? (?:den dau|toi dau|xong chua|sao roi)|da giao chua|bao gio giao|kiem tra don|xem don)(?: roi| a| chua)?$/;
export const asksOrderStatus=(input:string)=>statusQuery.test(serviceQuery(input));
export function serviceAnswer(b:OrderBook,input:string,order?:Order,onShortage?:(product:Product,count:number)=>void) {
  if(explicitRestriction.test(input.normalize("NFC")))return;
  const q=serviceQuery(input);
  const menu=/^(?:(?:cho minh|cho em|xin|xem|gui minh) )?(?:thuc don|menu|bang gia|hom nay co gi|con mon gi|con hang gi|price list)(?: (?:trang|page) (\d{1,3}))?(?: nhe)?$/.exec(q);
  if (menu) {
    const taken=new Map<string,number>();
    for(const o of b.orders)if(committed(o))for(const i of o.items)taken.set(i.name,(taken.get(i.name) ?? 0)+scaled(i.count));
    const available=b.shop.products.filter(p=>p.price && (taken.get(p.name) ?? 0)<scaled(p.limit));
    const english=q.startsWith("price list") || q.startsWith("menu page");
    return catalogPage(available.map(p=>p.name+" "+(english?englishMoney(p.price):money(p.price))+
      (p.unit?"/"+(english?englishUnit(p.unit):p.unit):"")),Number(menu[1] ?? 1),english);
  }
  if (/^(?:phi giao(?: hang)?|phi ship|tien ship|ship)(?: bao nhieu| bao nhieu tien| may tien)?$/.test(q))
    return "Phí giao "+money(b.shop.fee)+" mỗi đơn. Khách tự lấy không mất phí.";
  if (statusQuery.test(q)) {
    if (!order) return "Chưa thấy đơn của bạn trong ca này.";
    if (order.hold) return order.id+" đang được cửa hàng kiểm tra.";
    return order.id+" · "+(order.question || ({review:"Đang kiểm tra.",kitchen:"Đang chuẩn bị hàng.",shipping:order.pickup?"Đã sẵn sàng để lấy.":order.dispatched?"Đang trên đường giao.":"Đã chuẩn bị xong, đang chờ giao.",done:"Đã hoàn tất.",cancelled:"Đã hủy.",missing:"Đang chờ thông tin.",quote:"Đang chờ xác nhận."})[order.phase]);
  }
  const asked=/^co du (.+) khong$/.exec(q)?.[1];
  for (const p of b.shop.products) {
    const name=normalizeOrderText(p.name);
    const rest=q.startsWith(name+" ")?q.slice(name.length+1):"";
    if(!rest && !asked?.endsWith(" "+name))continue;
    const unit=normalizeOrderText(p.unit ?? "phần");
    const stock=(scaled(p.limit)-scaled(used(b,p.name)))/1000;
    let prefix="",requested=0;
    if (asked?.endsWith(" "+name)) {
      const n=quantity(asked.slice(0,-name.length).trim(),p.unit);
      if(!n || !Number.isFinite(n)) continue;
      requested=n;
      prefix=stock>=n?"Đủ số lượng bạn hỏi. ":"Chưa đủ số lượng bạn hỏi. ";
    }
    if(prefix || ["con hang khong","con bao nhieu","con bao nhieu "+unit,"con may "+unit].includes(rest)){
      if(stock<=0 || stock<requested)onShortage?.(p,requested || 1);
      return prefix+p.name+" hiện còn "+stock.toLocaleString("vi-VN")+" "+(p.unit ?? "phần")+".";
    }
    if(["gia bao nhieu mot "+unit,"bao nhieu tien mot "+unit,"bao nhieu mot "+unit].includes(rest)){
      if(stock<=0)onShortage?.(p,1);
      return p.price?p.name+" "+money(p.price)+"/"+(p.unit ?? "phần")+(stock>0?".":" · Đã hết hàng."):"Cửa hàng cần xác nhận lại giá "+p.name+".";
    }
  }
  const englishPrice=/^(?:(?:please |can i get (?:a )?|what(?:'s| is) the )?(?:price|quote|cost) (?:for|of) |how much (?:is|are|for) )(.+)$/.exec(q);
  const priceQuery=englishPrice?"gia "+englishPrice[1]:q.replace(/^xin bao gia /,"bao gia ")
    .replace(/^(?:(?:minh|em|toi) )?(?:muon|can) (?:hoi|xin|bao) gia /,"gia ")
    .replace(/^(?:cho (?:minh|em|toi)|minh|em|toi) xin gia /,"gia ")
    .replace(/^(?:(?:khach|minh|em|toi|cho minh|cho em|cho toi) )?(?:chi )?hoi gia /,"gia ")
    .replace(/^((?:bao gia|xin gia|gia) .+?)(?:, ?| )(?:chua|khong) (?:dat|mua)(?: hang)?(?: dau| nhe| a)?$/,"$1");
  // A catalog name takes precedence over a possible conversation suffix.
  const question=priceQuery.replace(/^((?:bao gia|xin gia|gia) .+?) (?:hom nay|thoi|nhe|please)$/,
    (full:string,short:string)=>b.shop.products.some(p=>full.endsWith(" "+normalizeOrderText(p.name)))?full:short);
  const service=servicePriceQuestion(question,b.shop.products);
  const intent=service ?? question.replace(/ la bao nhieu\b/," bao nhieu").replace(/ het bao nhieu$/," bao nhieu");
  if (/^(?:gia |bao gia |xin gia )| (?:gia )?(?:bao nhieu|may tien|nhieu tien)(?: tien)?(?: vay| a| nhe)?$/.test(intent)) {
    const words=intent.replace(/^(?:gia |bao gia |xin gia )/,"").replace(/ (?:gia )?(?:bao nhieu|may tien|nhieu tien)(?: tien)?(?: vay| a| nhe)?$/,"");
    // Match price phrasing without accents, then parse the customer's own
    // spelling of the item. "Miến tôm" and "miễn tôm" fold to the same text.
    const source=withoutCourtesy(input).trim().replace(/\s+/g," ");
    const folded=normalizeOrderText(source);
    const ask=(text:string)=>{
      const start=folded.indexOf(text);
      const original=start<0?"":source.slice(start,start+text.length);
      return parse(normalizeOrderText(original)===text?original:text,b.shop.products,undefined,false,true);
    };
    let detail=ask(words);
    // A measured price enquiry may name several alternatives, never an order.
    const weight=detail.conflict && !detail.items.length && !detail.address &&
      /^((?:\d{1,5}(?:[.,]\d{1,2})?|mot)\s*(?:kg|ky|ki|kilo|g|gram|gam)) (.+)$/.exec(words);
    if(weight){
      const options=ask(weight[2]),count=quantity(weight[1],"kg");
      if(count>0 && !options.conflict && !options.loose && !options.address && !options.spelling &&
          options.choices?.every(name=>b.shop.products.find(p=>p.name===name)?.unit==="kg"))
        detail={...options,loose:count};
    }
    const fractionalPrice=(p:Product,available:number)=>p.unit && available>0 && available<1000 ?
      (englishPrice?p.name+" "+englishMoney(p.price)+"/"+englishUnit(p.unit)+" · Available "+(available/1000)+" "+englishUnit(p.unit):
        p.name+" "+money(p.price)+"/"+p.unit+" · Hiện còn "+(available/1000).toLocaleString("vi-VN")+" "+p.unit):undefined;
    if(englishPrice && !detail.conflict && detail.spelling && detail.choices)
      return "Did you mean "+detail.choices[0]+"? If so, ask “Price for "+detail.loose+" "+detail.choices[0]+"”.";
    if(!detail.conflict && detail.spelling && detail.choices)return "Bạn muốn hỏi giá "+detail.choices[0]+" phải không? (Mình hiểu “"+detail.spelling+"” là “"+detail.choices[0]+"”.) Nếu đúng, nhắn “Giá "+detail.loose+" "+detail.choices[0]+"” nhé.";
    if(!detail.conflict && detail.choices){
      const count=detail.loose || 1;
      return detail.choices.map(name=>{
        const p=b.shop.products.find(product=>product.name===name)!;
        const amount=lineAmount(count,p.price);
        if(!p.price || !Number.isSafeInteger(amount))return englishPrice?"Please check the price of "+name+" with the shop":"Cửa hàng cần xác nhận lại giá "+name;
        const available=scaled(p.limit)-scaled(used(b,name));
        const partial=!detail.loose && fractionalPrice(p,available);
        if(partial)return partial;
        const unit=p.unit?" "+(englishPrice?englishUnit(p.unit,count):p.unit):"";
        const label=count.toLocaleString(englishPrice?"en-US":"vi-VN")+unit+" "+name+" · ";
        if(scaled(count)>available)return label+(englishPrice?"Not enough in stock":"không đủ số lượng sẵn bán");
        return label+(englishPrice?englishMoney(amount):money(amount));
      }).join("\n");
    }
    const deliveryQuote=!!detail.address && !detail.pickup && !englishPrice && !service &&
      (!order || order.phase==="done" || order.phase==="cancelled") &&
      /^\d/.test(words) && / (?:het )?bao nhieu$/.test(q) &&
      validAddress(detail.address) && !mentionsPayment(input) && !hasPreparation(normalizeOrderText(input),input) &&
      !/\b(?:chot|dat|them|sua|huy|thieu|nham|doi|tam dung|khoan|khoi)\b/.test(q) &&
      !/\b(?:tra|kem|va|voi|cong|cung|lay|gui|xin|cho|bo|tang|goi|tinh|mua|giao|ship)\b|[+&]/.test(normalizeOrderText(detail.address));
    if (!detail.conflict && (!detail.address || deliveryQuote) && detail.items.length) {
      let total=0,complete=true;
      const lines:string[]=[];
      for (const item of detail.items) {
        const product=b.shop.products.find(p=>p.name===item.name)!;
        const available=scaled(product.limit)-scaled(used(b,item.name));
        const partial=!item.count && fractionalPrice(product,available);
        if (!item.price) lines.push(englishPrice?"Please check the price of "+item.name+" with the shop":"Cửa hàng cần xác nhận lại giá "+item.name);
        else if (partial) lines.push(partial);
        else if (scaled(item.count || 1)>available) {
          onShortage?.(product,item.count || 1);
          lines.push(item.name+(englishPrice?" · Not enough in stock":" không đủ số lượng sẵn bán"));
        }
        else {
          lines.push(englishPrice?(item.count||1).toLocaleString("en-US")+(item.unit?" "+englishUnit(item.unit,item.count||1):"")+" "+item.name+" × "+englishMoney(item.price):
            (item.count || 1).toLocaleString("vi-VN")+(item.unit?" "+item.unit:"")+" "+item.name+" × "+money(item.price));
          total+=lineAmount(item.count || 1,item.price);
          continue;
        }
        complete=false;
      }
      if (!complete) return lines.join(", ")+".";
      if(deliveryQuote && Number.isSafeInteger(total+b.shop.fee))
        return lines.join(", ")+" · Tiền hàng "+money(total)+" · Phí giao "+money(b.shop.fee)+
          " · Tổng "+money(total+b.shop.fee)+". Đây là báo giá, chưa lên đơn.";
      if (englishPrice && Number.isSafeInteger(total)) return lines.join(", ")+" · Subtotal "+englishMoney(total)+
        (service?".":detail.pickup?". Free pickup.":". Delivery "+englishMoney(b.shop.fee)+".");
      if (Number.isSafeInteger(total)) return lines.join(", ")+
        " · Tiền hàng "+money(total)+(service?".":detail.pickup?". Tự lấy miễn phí.":". Phí giao "+money(b.shop.fee)+".");
    }
  }
  for (const p of b.shop.products) {
    const name=normalizeOrderText(p.name);
    if (["gia "+name,name+" bao nhieu",name+" gia bao nhieu",name+" con khong","con "+name+" khong"].includes(q)) {
      if (used(b,p.name)>=p.limit) {onShortage?.(p,1);return p.name+" hiện đã hết.";}
      return p.price ? p.name+" còn bán, giá "+money(p.price)+" mỗi "+(p.unit ?? "phần")+"." : "Cửa hàng cần xác nhận lại giá "+p.name+".";
    }
  }
}

export function remind(b:OrderBook,o:Order) {
  if (!b.shop.automatic || !["missing","quote"].includes(o.phase) || o.hold || !o.question || o.reminded===o.revision) return false;
  o.reminded=o.revision;
  note(b,o,"customer",(o.replyLanguage==="en"?"Order reminder ":"Nhắc đơn ")+o.id+" · "+o.question);
  return true;
}

export function settle(b:OrderBook,o:Order,received:number) {
  if (o.phase!=="done" || o.hold || !Number.isSafeInteger(received) || received<=0 ||
      o.total-(o.paid ?? 0)-(o.settled ?? 0)!==received) return false;
  o.settled=(o.settled ?? 0)+received;
  o.revision++;
  note(b,o,"owner","Chủ cửa hàng đã đối soát đủ "+money(received)+".");
  return true;
}
