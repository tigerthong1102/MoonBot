// Drafts for the owner. Do not send, learn, or copy customer text into a reply.
const fold=text=>text.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replaceAll("đ","d").trim();
// "Cần" folds to "can". Prefer the local intent over that ambiguous first word.
const english=text=>!/\b(dat ban|dat cho|dat lich|bao gia|khong|ko|giao hang|phi ship|dung chu|cho dau xe|gui xe|mau gi|kich co|ghe (cho )?(em be|tre em))\b/.test(text) &&
  (/^(?:(?:can|do) (?:i|you|we|he|she|they)|hi|hello|could|is|are|where|does|would|what|will)\b/.test(text) ||
   /\b(please|available|your|you|correct|right|parking|delivery|deliver|shipping|high ?chair|baby seat|appointment|reservation|how much|price|quote|colou?rs?|in stock)\b/.test(text));

// Keep only a short burst from the same customer. A detail can suppress a
// redundant question, never authorize sending a reply, a booking or a charge.
function recentDetails(turns){
  const parts=[];
  for(const turn of turns.slice(-3).reverse()){
    if(turn.from!=="customer" || typeof turn.text!=="string")break;
    parts.push(fold(turn.text.slice(0,220)));
  }
  return parts.reverse().join(" ");
}

export function replyOptions(ticket){
  if(!["open","working"].includes(ticket.state) || ticket.topic==="payment")return [];
  const turns=ticket.messages.filter(m=>["customer","owner"].includes(m.from));
  const last=turns.at(-1);
  if(last?.from!=="customer" || typeof last.text!=="string")return [];
  const q=fold(last.text);
  if(!q || q.length>220)return [];
  const details=recentDetails(turns);
  if(/\b(ck|chuyen khoan|da chuyen|chuyen xong|chuyen roi|thanh toan|tien|coc|da tra|tra roi|tra du|cong no|cod|deposit|pay|paid|payment|refund|bank|transfer|discount|giam gia|huy|cancel|otp|mat khau|password)\b/.test(details))return [];
  if(/\p{Sc}|\d\s*(?:k|d|vnd|usd|trieu|nghin|ngan)\b/u.test(details))return [];
  const en=english(q);
  const pair=(vi,us)=>en?us:vi;
  if((q.match(/\?/g)??[]).length>1 || /\b(and|va|nhung|but|or|hay|hoac)\b/.test(q))return [];
  if(/\b(ship|giao hang|delivery|shipping)\b/.test(q) && /\b(phi|gia|bao nhieu|mien phi|free|cost|fee|how much)\b/.test(q)){
    const check=pair("Mình kiểm tra phí giao hàng rồi báo lại bạn nhé.","I’ll check the delivery fee and get back to you.");
    if(/\b(?:giao (den|toi)|quan|phuong|huyen|district|deliver to|ship (den|toi|to))\s+\w|\b(?:dia chi|address)[: ]+\d/.test(details))return [check];
    return [pair("Bạn muốn giao đến khu vực nào ạ?","Which area should we deliver to?"),check];
  }
  if(/\b(parking|park a car|cho (dau|do|gui) xe|bai xe|gui xe)\b/.test(q) &&
     !/\b(phi|free|cost|price|bao nhieu|o dau|where|may gio)\b/.test(q)){
    return pair(["Dạ có chỗ để xe ạ.","Dạ hiện bên mình chưa có chỗ để xe ạ."],
      ["Yes, parking is available.","Sorry, we don’t have parking."]);
  }
  if(/\b(ghe (cho )?(em be|tre em)|cho ngoi (cho )?em be|high ?chair|baby seat)\b/.test(q)){
    return pair(["Dạ bên mình có ghế cho bé ạ.","Dạ bên mình chưa có ghế cho bé ạ."],
      ["Yes, we have a high chair.","Sorry, we don’t have a high chair."]);
  }
  if(/\b(dat cho|dat ban|dat lich|appointment|book a table|reservation)\b/.test(q)){
    if(/\b(bat buoc|need to book|need (?:a|an) (?:reservation|appointment)|required|require a reservation)\b/.test(q) ||
       (!en && /\b(co can|can (phai )?dat (ban|cho|lich) (truoc|khong|ko))\b/.test(q))){
      return pair(["Dạ bạn đặt trước giúp mình nhé.","Bạn có thể đến trực tiếp ạ."],
        ["Please book ahead.","You can come in without a reservation."]);
    }
    const day=/\b((hom|sang|trua|chieu|toi|dem) nay|mai|thu [2-7]|chu nhat|today|tonight|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{1,2}\/\d{1,2})\b/.test(details);
    const time=/\b\d{1,2}\s*(?:gio|h\d{0,2}|:\d{2}|am|pm)\b/.test(details);
    const check=pair("Mình kiểm tra lịch rồi báo lại bạn nhé.","Let me check availability and get back to you.");
    if(day && time)return [check];
    const ask=day?pair("Bạn muốn đặt lúc mấy giờ ạ?","What time would you prefer?"):
      time?pair("Bạn muốn đặt ngày nào ạ?","Which date would you prefer?"):
      pair("Bạn muốn đặt ngày nào, lúc mấy giờ ạ?","What date and time would you prefer?");
    return [ask,check];
  }
  if(/\b(size|kich co|mau nao|mau gi|colou?rs?)\b/.test(q)){
    if(/\b(?:size|co)\s*(?:x{0,3}[sml]|\d{1,3})\b/.test(details)){
      return [pair("Mình kiểm tra tồn kho rồi báo lại bạn nhé.","I’ll check stock and get back to you.")];
    }
    return pair(["Bạn muốn xem màu và kích cỡ nào ạ?","Bạn gửi giúp mình mã sản phẩm nhé."],
      ["Which color and size would you like?","Could you send the product code?"]);
  }
  if(/\b(ship|giao hang|giao den|deliver|delivery)\b/.test(q) && /\b(co|khong|ko|duoc|can|do|possible)\b/.test(q)){
    return pair(["Dạ bên mình có giao hàng ạ.","Dạ hiện bên mình chỉ nhận khách đến lấy ạ."],
      ["Yes, we offer delivery.","We currently offer pickup only."]);
  }
  if(/\b(dung (khong|ko|k|chu)|phai (khong|ko|k)|is that (correct|right))\b/.test(q)){
    if(/\d|\b(gia|price|total|phi|fee)\b/.test(details))return [];
    return pair(["Dạ đúng rồi ạ.","Chưa đúng ạ. Mình kiểm tra lại giúp bạn nhé."],
      ["Yes, that’s right.","Not quite. Let me check that for you."]);
  }
  if(/\b(bao gia|gia bao nhieu|how much|quote|price)\b/.test(q)){
    if(/\d/.test(details))return [pair("Mình kiểm tra giá rồi báo lại bạn nhé.","I’ll check the price and get back to you.")];
    return pair(["Bạn cần loại nào và số lượng bao nhiêu ạ?","Mình kiểm tra giá rồi báo lại bạn nhé."],
      ["Which item and quantity do you need?","I’ll check the price and get back to you."]);
  }
  return [];
}
