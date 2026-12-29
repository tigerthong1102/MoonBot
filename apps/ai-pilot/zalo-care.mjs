import {normalizeOrderText as fold,money,used,mentionsPayment} from "../../shared/zalo-orders.ts";
import {quantity,scaled,englishUnit,handoffUnit} from "../../shared/zalo-units.ts";

// Only an explicit instruction can populate the customer card. Do not mine
// delivery notes, guess a person's identity, or insert these fields in orders.
const fields=new Map([["ten","name"],["name","name"],["tuoi","age"],["age","age"],
  ["sdt","phone"],["so dien thoai","phone"],["phone","phone"],["dia chi","address"],
  ["address","address"],["so thich","taste"],["mon thich","taste"],["preference","taste"]]);
const validators={
  name:/^[\p{L}\p{M}][\p{L}\p{M} .’'-]{0,59}$/u,
  age:/^(?:1[89]|[2-9]\d|1[01]\d|120)$/,
  phone:/^(?:0|\+84)[35789]\d{8}$/,
  address:/^[\p{L}\p{M}\d ,./#()-]{4,140}$/u,
  taste:/^[\p{L}\p{M}][\p{L}\p{M} ,.'’-]{0,79}$/u,
};
function profile(input){
  const result={};
  for(const pair of input.split(/[;\n]/)){
    const pos=pair.indexOf(":");
    const field=fields.get(fold(pair.slice(0,pos)));
    if(pos<1 || !field || result[field])return;
    const raw=pair.slice(pos+1).normalize("NFC").trim();
    const value=field==="phone"?raw.replace(/[ .-]/g,""):raw;
    if(!validators[field].test(value))return;
    result[field]=value;
  }
  return result;
}
const label=(item,en)=>item.count.toLocaleString(en?"en-US":"vi-VN")+" "+
  (item.unit?(en?englishUnit(item.unit,item.count):item.unit)+" ":"")+item.name;
export function stockAmount(book,item){
  const p=book.shop.products.find(p=>p.name===item.name && p.unit===item.unit);
  return p?(scaled(p.limit)-scaled(used(book,p.name)))/1000:null;
}
export function available(book,item){
  const p=book.shop.products.find(p=>p.name===item.name && p.unit===item.unit);
  return p?.price && scaled(p.limit)-scaled(used(book,p.name))>=scaled(item.count)?p:undefined;
}
function exactItem(words,products){
  const matches=[];
  for(const p of products){
    const name=fold(p.name);
    if(words===name)matches.push({name:p.name,unit:p.unit,count:1});
    else if(words.endsWith(" "+name)){
      const prefix=words.slice(0,-name.length).trim();
      if(/\b(?:dat|lay|mua|gui|giao|khong|huy|chot)\b/.test(prefix))continue;
      const count=quantity(prefix,p.unit);
      if(count>0)matches.push({name:p.name,unit:p.unit,count});
    }
  }
  if(matches.length===1)return matches[0];
}
export function careRequest(input,book,read,active=false){
  const text=fold(input).replace(/[.!? ]+$/,"");
  const english=/^(?:please |remember |notify |let me |stop |recommend |suggest |my )/.test(text);
  if(/^(?:(?:thoi )?khong can (?:nhac|bao)(?: nua)?|huy (?:nhac|bao) hang|stop stock alerts)(?: nhe| nha| a| please)?$/.test(text))
    return {cancel:true,reply:english?"Stock reminders stopped.":"Đã hủy nhắc hàng."};
  if(/^(?:nho thong tin|remember my details)(?:\s*:|$)/.test(text)){
    // Field values can contain commands too, even without punctuation.
    // Do not preserve any part of a mixed profile or present it as an address.
    const card=input.includes(":") && profile(input.slice(input.indexOf(":")+1).trim());
    const signals=input.normalize("NFC").replace(/thanh\s+toàn(?!\p{L})/giu,"name")
      .replace(/(\bpreference\s*:\s*)(?:home\s+)?delivery\.?(?=[ \t]*(?:;|\n|$))/gi,"$1choice");
    const financial=mentionsPayment(signals) || /\b(?:chuyen khoan|thanh toan|tien coc|da ck|refund|payment|paid|deposit)\b/.test(fold(signals));
    if(financial || /\b(?:huy don|huy giao|dung giao|dung ship|khoan giao|khong (?:giao|lay|nhan)|tam dung|doi dia chi|doi don|quay (?:ve|dau)|tai xe|di ung|cancel|hold|stop|delivery|deliver|allergic|allergy|change my|do not|don['’]t)\b/.test(fold(signals)))
      return {privateConflict:true,financial,english};
    const nameWords=card?.name && fold(card.name.replace(/(?:^| )(?:Nhân|Trà|Hoàn|Nhàn|Tiến|Tiên)(?= |$)/gu," name"));
    const nameOnly=card?.name && /^(?:\p{Lu}\p{Ll}+\s*){1,5}$/u.test(card.name) &&
      !/(?:^| )(?:Hủy|Huỷ|Dừng|Đừng)(?: |$)/u.test(card.name) &&
      !/\b(?:huy|dung|ngung|doi|tra|hoan|nhan) (?:ngay|lai|nua|hang|don|tien|giup|di|nhe|ship|xe)\b/.test(nameWords) &&
      !/\b(?:giao|ship|hoan|nhan|tra|doi|ngung|tu choi|return|postpone|delay|refuse|reject|order)\b/.test(nameWords);
    const choice=card?.taste && (/^(?:home delivery|delivery|pickup|pick up|tu lay|giao hang)\.?$/.test(fold(card.taste)) ||
      book.shop.products.some(p=>p.name.normalize("NFC").toLowerCase()===card.taste.toLowerCase()));
    if(active && (!card || card.address || (card.name && !nameOnly) || (card.taste && !choice)))
      return {privateConflict:true,financial:false,english};
    if(!card)return {reply:english?"Use one or more fields, like “Remember my details: Name: Mai; Preference: Tea”.":"Gửi từng mục cần nhớ, ví dụ “Nhớ thông tin: Tên: Mai; Sở thích: Cơm gà”."};
    return {card,reply:english?"Saved for this conversation only, up to 7 days. Send “Forget my profile” to clear your details and suggestions.":
      "Đã nhớ cho cuộc trò chuyện này, tối đa 7 ngày. Nhắn “Gợi ý theo sở thích” để xem món hoặc “Quên thông tin” để xóa hồ sơ và gợi ý."};
  }
  if(/^(?:goi y(?: mon)? theo so thich|goi y|recommend something|suggest something|my preferences)$/.test(text)){
    const current=read();
    const tastes=current?.card?.taste?.split(",").map(fold);
    if(!tastes && text==="goi y")return;
    const options=(tastes??[]).map(name=>exactItem(name,book.shop.products))
      .filter(item=>item && !current.denials?.some(w=>w.name===item.name && w.unit===item.unit))
      .map(item=>available(book,item)).filter(Boolean).slice(0,3);
    if(options.length)return {recommendation:true,reply:(english?"Based on your preferences: ":"Theo sở thích của bạn, hiện còn ")+
      options.map(p=>p.name+" "+(english?p.price.toLocaleString("en-US")+" VND":money(p.price))+
        (p.unit?"/"+(english?englishUnit(p.unit):p.unit):"")).join(", ")+(english?". No order placed.":". Chưa đặt hàng.")};
    if(tastes)return {recommendation:true,reply:english?"No exact match in stock. Send “Price list” for other options.":
      "Chưa có món sẵn bán khớp sở thích. Nhắn “Thực đơn” để xem món khác."};
    return {reply:english?"Send “Remember my details: Preference: Tea” with your favourite item.":
      "Nhắn tên món bạn thích, ví dụ “Nhớ thông tin: Sở thích: Cơm gà”."};
  }
  const words=text.replace(/^(?:shop oi |shop |please )/,"").replace(/ (?:nhe|nha|a|please)$/,"");
  const target=/^(?:(?:khi nao|luc nao|bao gio|khi) )?co (?:lai )?(?:du )?(.+?)(?: lai)?(?:,)? (?:thi )?(?:bao|nhac|nhan)(?: cho)? (?:em|minh|toi|anh|chi)$/.exec(words)?.[1] ??
    /^(.+?) (?:het (?:hang )?roi )?(?:thi )?(?:khi (?:nao )?)?co lai (?:thi )?(?:bao|nhac|nhan)(?: cho)? (?:em|minh|toi|anh|chi)$/.exec(words)?.[1] ??
    /^(?:bao|nhac|nhan)(?: cho)? (?:em|minh|toi|anh|chi) khi (?:nao )?co (?:lai )?(?:du )?(.+?)(?: lai)?$/.exec(words)?.[1] ??
    /^(?:notify me|let me know) when (.+?) (?:is |are )?(?:back )?in stock$/.exec(words)?.[1];
  if(!target && !/\b(?:khi nao co|khi co lai|bao (?:em|minh|toi) khi co|notify me when|let me know when)\b/.test(words))return;
  const item=target && exactItem(target,book.shop.products);
  if(!item){
    const other=!target || /^(?:lich (?:hen|trong)|ban trong|cho trong|(?:bang )?gia moi|gio (?:mo|dong) cua|nguoi giao|tai xe|the (?:den|toi|ghe|qua|nhan|lay|giao|ship|tu van|dat|doi|tra|goi|gap|lien he))\b/.test(target);
    return other?{review:true,general:true}:{review:true};
  }
  const product=available(book,item);
  const title=label(item,english);
  if(product)return {satisfied:item,reply:english?"In stock now: "+title+". No reservation made.":"Hiện có đủ "+title+". Chưa giữ hàng."};
  return {watch:item,reply:english?"I’ll alert the shop when there’s enough stock for "+title+" during this chat (up to 7 days). No reservation. Send “Stop stock alerts” to cancel.":
    "Mình sẽ báo chủ khi có đủ "+title+" trong thời hạn trò chuyện, tối đa 7 ngày. Chưa giữ hàng. Nhắn “Hủy nhắc hàng” để dừng."};
}

// Resolve whole product names before parsing the predicate. In particular,
// "không còn" (out of stock) and "không cồn" (alcohol-free) fold identically.
function stockClauses(text,item,items,allowUnnamed){
  const name=fold(item.name);
  const names=[...new Set([name,...items.map(w=>fold(w.name))].filter(Boolean))].sort((a,b)=>b.length-a.length);
  const results=[];
  const message=text.normalize("NFC").replace(/(?<!\p{L})dạ[ \t]+bạn(?!\p{L})/giu,"vâng");
  for(const sentence of message.split(/[!;\n]|(?<!\d)\.|\.(?!\d)/).map(fold)){
    if(/,\s*(?:dung khong|phai khong|right)\b/.test(sentence))continue;
    // Keep a list of subjects across commas until its predicate arrives.
    let subjects=[],intro=true,previous=false;
    for(const part of sentence.split(/(?<!\d),|,(?!\d)/)){
      let words=part.trim();
      if(!words || /^(?:da|vang|yes|okay|ok)$/.test(words))continue;
      const unnamed=allowUnnamed && intro;
      intro=false;
      // A condition also governs its consequence after the comma. Stop
      // there, keeping any independent stock report earlier in the sentence.
      if(/\b(?:neu|if|whether|khi nao)\b/.test(words))break;
      if(/[?？]|\b(?:thi bao|hay khong|hoac)\b/.test(words)){
        subjects=[];previous=false;continue;
      }
      const head=()=>names.find(n=>words===n || words.startsWith(n+" ") || words.startsWith(n+":"));
      while(!head()){
        const next=words.replace(/^(?:da(?! (?:ban|dat|mua)\b)|vang|yes|ben (?:em|anh|chi|minh)|shop|mon|ca|both|the|nhung|ma|tuy nhien|but) /,"");
        if(next===words)break;
        words=next;
      }
      if(!head() && words.startsWith("con ") && names.some(n=>words.startsWith("con "+n+" ")))words=words.slice(4);
      // The monitored noun may come last in an explicitly plural subject.
      if(!head() && /\b(?:deu|are)\b/.test(words)){
        const tail=words.split(/\s+(?:and|va)\s+/).at(-1);
        if(names.some(n=>tail.startsWith(n+" ")))words=tail;
      }
      // In "bên chị hết cơm gà rồi", the product follows the verb.
      const inverted=!head() && /^(?:(?:da |vua )?(?:het|chua co|khong con|khong co|co san|con hang)) /.exec(words);
      if(inverted)words=words.slice(inverted[0].length);
      while(words){
        const product=head();
        if(!product)break;
        subjects.push(product);
        words=words.slice(product.length).replace(/^:? */,"");
        if(!/^(?:va|and) /.test(words))break;
        words=words.replace(/^(?:va|and) /,"");
        // A shop can include a second product that was not in this alert.
        // Only share its predicate with the first when it is explicitly plural.
        if(!head())words=words.replace(/^[\p{L}\p{N} ]{1,80}? (?=(?:deu|are) )/u,"");
      }
      if(!words && subjects.length && !inverted)continue;
      // A limiting clause can override the opening "in stock". Keep it
      // attached only when it starts with a predicate, not another product.
      const allocated=/^(.{1,32}?) (?:khach )?da (?:co (?:khach|nguoi) )?(?:dat|mua|ban)\b/.exec(words);
      const continuation=/^(?:chua du|khong du|khong ban|ngung ban|not enough|chi (?:co|du|con)|con|only|just \d+)\b/.test(words) ||
        /^(?:(?:(?:co )?(?:khach|nguoi) )?(?:da )?(?:dat het|dat truoc|mua het|ban het)|da (?:ban|dat|mua)|co (?:khach|nguoi) (?:dat|mua)|(?:(?:all|one|two|both|some|\d+)(?: is| are)? )?(?:already )?(?:reserved|sold))\b/.test(words) ||
        (allocated && quantity(allocated[1],item.unit)>0);
      const applies=subjects.length?subjects.includes(name):unnamed || (previous && continuation);
      previous=applies;
      if(applies)results.push({words:(inverted?inverted[0]+words:words).trim()});
      subjects=[];
    }
  }
  return results;
}

export function stockReplyStatus(text,answer,item,items,allowUnnamed=items.length===1){
  const result=stockStatement(text,answer,item,items,allowUnnamed);
  // A different amount is not a duplicate of the customer's exact request.
  if(result?.status==="confirmed" && result.count!==undefined && result.count!==item.count)return;
  return result?.status;
}

// Keep the amount the shop actually stated for the final delivery check.
export function stockStatement(text,answer,item,items,allowUnnamed){
  if(!text?.trim())return;
  if(text.trim()===answer)return {status:"confirmed"};
  const review={status:"review"};
  let result;
  for(const {words} of stockClauses(text,item,items,allowUnnamed)){
    if(/^da (?:ban|dat|mua)\b/.test(words))return review;
    const predicate=words.replace(/^(?:is |are |deu |da |vua |hien |nhung )+(?:both )?/,"")
      .replace(/(?:^| and )sold (?:by (?:the )?([a-z]+)|individually|separately)$/,
        (phrase,unit)=>!unit || handoffUnit(unit,true) || /^(?:weight|volume|length|unit|kilogram|kilo|pound|gram|litre|meter|metre|dozen)$/.test(unit)?"":phrase);
    const denial=/^(?:het|chua (?:co|du)|khong (?:co|con|du)|sold out|out of stock|unavailable|not (?:available|in stock|enough))\b/.exec(predicate);
    if(denial){
      const rest=predicate.slice(denial[0].length).trim();
      if(denial[0]==="not enough")return review;
      if(denial[0].endsWith(" du") && quantity(rest.replace(/ roi\b.*$/,""),item.unit)>0)return review;
      if(!rest || /^(?:roi|hang|nhe|nha|a|ban|em|anh|chi|nen|vi|today|now|until|and|so)\b/.test(rest))return review;
      continue;
    }
    if(/\b(?:ngay mai|hom sau|tuan sau|tomorrow|next week)\b/.test(predicate))continue;
    if(/\b(?:khong du|chua du|khong ban|ngung ban|not enough|da (?:dat|ban|mua)|co (?:khach|nguoi) (?:dat|mua)|dat truoc|dat het|mua het|ban het|reserved|sold)\b/.test(predicate))return review;
    if(/\b(?:khong|chua|not|no)\b/.test(predicate))continue;
    // An unnamed reply must start with the predicate. Otherwise a stock
    // count for a different, untracked product can clear this item's denial.
    const match=/^(?:co (?:lai |hang |du )?roi|co du|con du|ve roi|co san|san hang|con hang|(?:back )?in stock|available)\b/.exec(predicate);
    const rest=match?predicate.slice(match[0].length).trim():predicate;
    // All stock confirmations share one parser for the limiting clause.
    const tail=rest.replace(/^(?:nhung|ma|tuy nhien|but) /,"");
    const limited=/^(?:chi (?:co|du|con)|con dung|only|just(?= \d)) (.+)$/.exec(tail);
    const amount=words=>quantity(words.replace(/ (?:roi|thoi|left)\b.*$/,""),item.unit);
    if(limited){
      const count=amount(limited[1]);
      if(!count || count<item.count)return review;
      if(item.explicit)result={status:"confirmed",count};
      continue;
    }
    if(!item.explicit)continue;
    const bare=/^(?:co|con)(?: du)? (.+)$/.exec(tail);
    const stated=bare && amount(bare[1]);
    if(stated>0){
      if(stated<item.count)return review;
      result={status:"confirmed",count:stated};
      continue;
    }
    if(!match)continue;
    const count=amount(rest);
    if(count>0){
      if(count<item.count)return review;
      result={status:"confirmed",count};
    }else if(!match[0].endsWith(" du") && !rest.replace(/\b(?:ban|em|anh|chi|nhe|nha|a|roi|now)\b/g,"").trim()){
      result??={status:"confirmed"};
    }
  }
  return result;
}

export function careHint(state,book){
  if(!state)return;
  const card=state.card;
  function render(en){
    const hints=[];
    for(const w of state.denials??[])if(available(book,w)){
      const amount=w.count.toLocaleString(en?"en-US":"vi-VN")+(w.unit?" "+(en?englishUnit(w.unit,w.count):w.unit):"");
      hints.push(en?w.name+" · Requested quantity: "+amount+". You reported a shortage, but inventory shows enough. Please check the count.":
        w.name+" · Khách cần "+amount+". Bạn báo không đủ nhưng sổ kho ghi đủ. Hãy kiểm tra lại.");
    }
    for(const w of state.watches.filter(w=>w.notified)){
      if(state.denials?.some(d=>d.name===w.name && d.unit===w.unit))continue;
      const title=label(w,en);
      if(!available(book,w))hints.push(en?title+" is no longer available in full.":title+" hiện không còn đủ.");
      else if(w.explicit)hints.push(en?"In stock. Customer requested a reminder for "+title+".":"Đã đủ "+title+". Khách đã nhờ báo khi có hàng.");
      else hints.push(en?"Now available: "+title+". Enquiry only, no contact requested.":"Đã có "+title+". Khách chỉ hỏi, chưa yêu cầu liên hệ.");
    }
    if(card){
      const details=[card.name,card.age && card.age+(en?" years old":" tuổi"),card.phone,card.address,card.taste && (en?"Likes: ":"Thích ")+card.taste];
      hints.push((en?"Customer-provided details: ":"Khách tự khai: ")+details.filter(Boolean).join(" · ")+(en?". Confirm before use.":". Hỏi lại trước khi dùng."));
    }
    return hints.join(" ");
  }
  const vi=render(false);
  if(vi)return {vi,en:render(true)};
}
