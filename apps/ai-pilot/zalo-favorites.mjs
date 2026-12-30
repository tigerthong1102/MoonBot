import {createHmac} from "node:crypto";
import {digest} from "./ledger-digest.mjs";
import {open,seal} from "./ledger-seal.mjs";
import {editOrder,money,used} from "../../shared/zalo-orders.ts";
import {englishUnit,lineAmount,scaled,validQuantity} from "../../shared/zalo-units.ts";

const day=86400000;
const keyFor=(row,customer)=>JSON.stringify([row.endpoint,customer]);
const scope=(row,peer)=>JSON.stringify(["zalo-favorites-v1",row.owner,row.slot,row.bot,row.endpoint,peer]);
export function forgetItems(text){
  return /^(?:quen thong tin|forget my profile|quen mon|quen don quen|xoa goi y|forget my orders|forget my usual)[.!]*$/.test(text);
}
const remember=/^(?:nho mon 90 ngay|nho don quen 90 ngay|remember my orders for 90 days)[.!]*$/;
const again=/^(?:(?:cho|dat|lay|gui)(?: minh| em| anh| chi| toi)? (?:dat |lay )?|minh dat |em dat )?(?:nhu cu|nhu hom truoc|nhu lan truoc|nhu moi khi|mon quen|don quen|dat lai don truoc|the usual|my usual|same as last time|repeat my last order)(?: (tu lay|den lay|pick up|pickup))?(?: (?:nhe|nha|a|please))?[.!]*$/;
const suggest=/^(?:goi y|goi y mon quen|minh hay mua gi|lan truoc minh mua gi|don lan truoc|what do i usually buy|what did i order last time|suggest my usual)[?!.]*$/;
const english=text=>/\b(?:usual|hello|hi|hey|my|last|orders|what)\b/.test(text);
const eligible=o=>o.phase==="done" && !o.hold && !o.refunded && !o.paymentReview && !o.sample &&
  !o.contactExpired && o.items.length>0 && o.items.length<=12;
const basket=o=>({id:o.id,items:o.items.map(({name,count,unit})=>({name,count,unit}))});

// Separate sealed records keep individual favorites off the hot shop row, out of sync
// and out of the permanent financial journal. Never copy addresses, notes or payments.
export function favoriteStore(db,key,clock){
  db.exec("CREATE TABLE IF NOT EXISTS zalo_favorites("+
    "endpoint TEXT NOT NULL REFERENCES zalo_shops(endpoint) ON DELETE CASCADE,"+
    "peer TEXT NOT NULL,expires INTEGER NOT NULL,content BLOB NOT NULL,PRIMARY KEY(endpoint,peer));"+
    "CREATE INDEX IF NOT EXISTS zalo_favorite_expiry ON zalo_favorites(expires);");
  const peer=(row,customer)=>createHmac("sha256",key).update(keyFor(row,customer)).digest("hex");
  const permission=(row,customer)=>{
    const grant=row.data.grants?.[digest(keyFor(row,customer))];
    if(grant?.state==="allowed" && grant.scope==="sales" && grant.expires>clock())return grant;
  };
  function load(row,customer){
    const id=peer(row,customer);
    const record=db.prepare("SELECT content FROM zalo_favorites WHERE endpoint=? AND peer=? AND expires>?").get(row.endpoint,id,clock());
    if(record)return JSON.parse(open(key,scope(row,id),record.content));
    const grant=permission(row,customer);
    // A shop upgraded during a shift may already have completed, permitted orders.
    const previous=row.data.book.orders.filter(o=>o.sender===customer && eligible(o) && o.completedAt>=grant.at)
      .sort((a,b)=>b.completedAt-a.completedAt);
    return {recent:previous.slice(0,12).map(basket)};
  }
  function write(row,customer,state,expires){
    const id=peer(row,customer);
    db.prepare("INSERT INTO zalo_favorites(endpoint,peer,expires,content) VALUES(?,?,?,?) "+
      "ON CONFLICT(endpoint,peer) DO UPDATE SET expires=excluded.expires,content=excluded.content")
      .run(row.endpoint,id,expires,seal(key,scope(row,id),JSON.stringify(state)));
  }
  function forget(row,customer){
    const grant=row.data.grants?.[digest(keyFor(row,customer))];
    if(grant)grant.noSuggestions=true;
    db.prepare("DELETE FROM zalo_favorites WHERE endpoint=? AND peer=?").run(row.endpoint,peer(row,customer));
  }
  function completed(row,o){
    const grant=o.sender && permission(row,o.sender);
    if(!grant || grant.noSuggestions || !eligible(o))return;
    const state=load(row,o.sender);
    state.recent=[basket(o),...state.recent.filter(b=>b.id!==o.id)].slice(0,12);
    write(row,o.sender,state,state.until??grant.expires);
  }
  function request(row,customer,text,hello,active,timestamp,disputed){
    if(!hello && !again.test(text) && !suggest.test(text) && !remember.test(text))return;
    const grant=permission(row,customer);
    if(!grant)return;
    const en=english(text);
    if(remember.test(text)){
      const state=grant.noSuggestions?{recent:[]}:load(row,customer);
      delete grant.noSuggestions;
      grant.eventTime=Math.max(grant.eventTime,timestamp);
      state.until=clock()+90*day;
      write(row,customer,state,state.until);
      return {reply:en?"I’ll remember item names and quantities for 90 days. Send “Forget my orders” to erase them.":
        "Mình sẽ nhớ mặt hàng và số lượng trong 90 ngày. Nhắn “Quên món” để xóa gợi ý."};
    }
    const repeat=again.exec(text);
    const reply=(vi,eng)=>({reply:en?eng:vi});
    if(active)return hello?undefined:reply("Bạn đang có đơn chưa xong. Mình chưa tạo đơn khác.",
      "You have an open order. I haven’t started another one.");
    const {recent,until}=grant.noSuggestions?{recent:[]}:load(row,customer);
    if(!recent.length)return hello?undefined:reply("Mình chưa có đơn đã giao để gợi ý. Bạn gửi tên hàng và số lượng nhé.",
      "I don’t have a completed order to suggest yet. What items and quantities would you like?");
    const counts=new Map();
    for(const entry of [...recent].reverse()){
      const fingerprint=JSON.stringify(entry.items.map(i=>[i.name,i.unit,i.count]).sort((a,b)=>a[0].localeCompare(b[0])));
      entry.times=(counts.get(fingerprint)??0)+1;
      counts.set(fingerprint,entry.times);
    }
    const last=/\b(?:lan truoc|hom truoc|don truoc|last)\b/.test(text);
    const favorite=last?recent[0]:recent.reduce((best,x)=>x.times>best.times?x:best);
    if(hello && favorite.times<2)return;
    const {book}=row.data,items=[];
    let total=0;
    for(const line of favorite.items){
      const p=book.shop.products.find(p=>p.name===line.name && p.unit===line.unit);
      const amount=p && lineAmount(line.count,p.price);
      if(!p?.price || disputed?.(line) || !validQuantity(line.count,p.unit) || !Number.isSafeInteger(amount) ||
        scaled(used(book,p.name))+scaled(line.count)>scaled(p.limit))
        return hello?undefined:reply("Đơn cũ có hàng không còn bán đủ hoặc đã đổi quy cách. Bạn nhắn “Bảng giá” để chọn lại nhé.",
          "The previous items are unavailable in those quantities or units. Send “Menu” to choose again.");
      total+=amount;
      items.push({...line,price:p.price});
    }
    if(repeat)return {items,pickup:!!repeat[1],en};
    const list=basketText(items,en);
    const label=last||favorite.times===1?"Lần trước bạn mua":"Bạn hay mua";
    const subject=last||favorite.times===1?"Last time you ordered":"You often order";
    return {until,suggestion:true,...reply(label+" "+list+". Giá hiện tại "+money(total)+", chưa tính phí giao. Muốn đặt lại, nhắn “"+
      (last?"Như lần trước":"Như cũ")+"” hoặc “Quên món” để xóa gợi ý.",
      subject+" "+list+". Currently "+total.toLocaleString("en-US")+" VND before delivery. Send “"+
      (last?"Same as last time":"The usual")+"” to reorder or “Forget my orders” to clear suggestions.")};
  }
  return {completed,forget,request,prune:()=>db.prepare("DELETE FROM zalo_favorites WHERE expires<=?").run(clock())};
}

function basketText(items,en){
  return items.map(i=>i.count.toLocaleString(en?"en-US":"vi-VN")+
    (i.unit?" "+(en?englishUnit(i.unit,i.count):i.unit):"")+" × "+i.name).join(", ");
}

// Only called for an unambiguous repeat request, never a greeting or an active order.
// Use the same validated quote path as an owner edit. No stock is committed here.
export function repeatQuote(book,e,sender,name,{items,pickup,en}){
  const sequence=(book.sequence??book.orders.length)+1;
  const id="DH"+String(sequence).padStart(3,"0");
  const order={id,sender,customer:name||"Khách "+sequence,phase:"missing",address:"",items:[],pickup:false,
    fee:0,total:0,question:"",hold:"",revision:0,at:e.timestamp,...(en?{replyLanguage:"en"}:{})};
  book.sequence=sequence;
  book.orders.unshift(order);
  book.notes.push({id:id+"-0-"+book.notes.length,order:id,to:"inbound",target:sender,text:e.text});
  if(!editOrder(book,id,0,items,"",pickup))throw Error("invalid-repeat");
  if(!order.hold){
    const lines=basketText(items,en);
    const amount=(order.total-order.fee).toLocaleString("en-US")+" VND";
    order.question=en?lines+" · "+amount+". Previous notes do not carry over. "+(pickup
      ?"Pickup. Reply “Confirm "+id+"-"+order.revision+"” to confirm.":"Please send a delivery address or reply “Pickup”."):
      (pickup?"":lines+". ")+"Đơn mới không kèm ghi chú cũ. "+order.question;
    book.notes.at(-1).text=order.question;
  }
  return order;
}
