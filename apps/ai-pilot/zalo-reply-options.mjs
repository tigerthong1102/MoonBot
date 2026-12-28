// Drafts for the owner. Do not send, learn, or copy customer text into a reply.
const fold=text=>text.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replaceAll("đ","d").trim();
// "Cần" folds to "can". Prefer the local intent over that ambiguous first word.
const english=text=>!/\b(dat ban|dat cho|dat lich|bao gia|khong|ko|giao hang|dung chu|cho dau xe|gui xe|mau gi|kich co)\b/.test(text) &&
  (/^(?:hi|hello|can|could|is|are|where|does|do|would|what|will)\b/.test(text) ||
   /\b(please|available|your|you|correct|right|parking|delivery|deliver|high ?chair|baby seat|appointment|reservation|how much|price|quote|colou?rs?)\b/.test(text));

export function replyOptions(ticket){
  if(!["open","working"].includes(ticket.state))return [];
  const turns=ticket.messages.filter(m=>["customer","owner"].includes(m.from));
  const last=turns.at(-1);
  if(last?.from!=="customer" || typeof last.text!=="string")return [];
  const q=fold(last.text);
  if(!q || q.length>220 || /\b(ck|chuyen khoan|thanh toan|tien|coc|da tra|cod|deposit|pay|paid|payment|refund|bank|transfer|discount|giam gia|huy|cancel|otp|mat khau|password)\b/.test(q))return [];
  if(/\p{Sc}|\d\s*(?:k|d|vnd|usd|trieu|nghin|ngan)\b/u.test(q))return [];
  const en=english(q);
  const pair=(vi,us)=>en?us:vi;
  if((q.match(/\?/g)??[]).length>1 || /\b(and|va|nhung|but)\b/.test(q))return [];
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
    if(/\b(bat buoc|need|require|required)\b/.test(q) || (!en && /\bcan\b/.test(q))){
      return pair(["Dạ bạn đặt trước giúp mình nhé.","Bạn có thể đến trực tiếp ạ."],
        ["Please book ahead.","You can come in without a reservation."]);
    }
    return pair(["Bạn muốn đặt ngày nào, lúc mấy giờ ạ?","Mình kiểm tra lịch rồi báo lại bạn nhé."],
      ["What date and time would you prefer?","Let me check availability and get back to you."]);
  }
  if(/\b(size|kich co|mau nao|mau gi|colou?rs?)\b/.test(q)){
    return pair(["Bạn muốn xem màu và kích cỡ nào ạ?","Bạn gửi giúp mình mã sản phẩm nhé."],
      ["Which color and size would you like?","Could you send the product code?"]);
  }
  if(/\b(ship|giao hang|giao den|deliver|delivery)\b/.test(q) && /\b(co|khong|ko|duoc|can|do|possible)\b/.test(q)){
    return pair(["Dạ bên mình có giao hàng ạ.","Dạ hiện bên mình chỉ nhận khách đến lấy ạ."],
      ["Yes, we offer delivery.","We currently offer pickup only."]);
  }
  if(/\b(dung (khong|ko|k|chu)|phai (khong|ko|k)|is that (correct|right))\b/.test(q)){
    if(/\d|\b(gia|price|total|phi|fee)\b/.test(q))return [];
    return pair(["Dạ đúng rồi ạ.","Chưa đúng ạ. Mình kiểm tra lại giúp bạn nhé."],
      ["Yes, that’s right.","Not quite. Let me check that for you."]);
  }
  if(/\b(bao gia|gia bao nhieu|how much|quote|price)\b/.test(q)){
    return pair(["Bạn cần loại nào và số lượng bao nhiêu ạ?","Mình kiểm tra giá rồi báo lại bạn nhé."],
      ["Which item and quantity do you need?","I’ll check the price and get back to you."]);
  }
  return [];
}
