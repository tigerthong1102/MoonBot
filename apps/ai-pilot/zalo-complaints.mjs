import {englishUnit,hasNumericQuantity,normalizeOrderText} from "../../shared/zalo-units.ts";
import {hasPreparation,paymentEvidence,paymentText} from "../../shared/zalo-orders.ts";

// Only a shortfall describes the earlier trip. "Không giao dù ai gọi"
// still stops a delivery. Without accents require a quantity or unit.
function markShortfall(raw) {
  return raw.normalize("NFC").replace(
    /(?<!\p{L})(?:không|khong|ko|k|chưa|chua)\s+(?:(?:có|co)\s+)?(?:giao|ship|gửi|gui)\s+(đủ|du)(?!\p{L})/giu,
    (phrase,word,offset,text)=>{
      if(word.toLowerCase()==="đủ")return "giao thiếu";
      const tail=normalizeOrderText(text.slice(offset+phrase.length,offset+phrase.length+64));
      // In a stop request "ba goi" may mean "dad calls". A phone call
      // from a relative is not a count of missing packages.
      if(/^ba goi (?:dien|dt|den|toi|lai|cho|bao|giuc|hoi|nhac|may|tin|gi|nhe|nha|thi|cung|van|luc|ho|de)\b/.test(tail))return phrase;
      const amount=tail.match(/^\d+(?:[.,]\d+)?[a-z]*\b/)?.[0];
      const counted=/^(?:(?:(?:mot|hai|ba|bon|tu|nam|lam|sau|bay|tam|chin|muoi|tram|nghin|nua) ){1,6})?(?:hang|mon|suat|phan|so luong|hop|cai|kg|ky|ki|gam|gram|lit|chai|goi|tui|cuon|quyen|bo|thung|ly|chiec|san pham)\b/.test(tail);
      return (amount && hasNumericQuantity(amount)) || counted?"giao thiếu":phrase;
    });
}

export function complaint(text,products=[]) {
  let q=normalizeOrderText(markShortfall(text).replace(/(?<!\p{L})chị (?=nhận |có |thấy |được )/giu,"khách ")
    .replace(/(?<!\p{L})hoãn(?!\p{L})/giu,"dời").replace(/(?<!\p{L})bí đỏ(?!\p{L})/giu,"rau"))
    .replace(/\bnhan \d{1,2}:\d{2}\b/g,"nhan luc hen")
    .replace(/[?!.,:;？]+/g," ").replace(/\s+/g," ").trim();
  if(refundRequest(q))return "refund";
  if(/(?<!\p{L})(?:trả lại|trả hàng|gửi trả|đổi trả|(?:muon|xin|gui) tra lai|tra hang)(?!\p{L})(?!\s+(?:tiền|tien|cọc|coc)(?!\p{L}))/iu.test(text.normalize("NFC")) ||
     /\breturn (?:this|my|the|an?) (?:order|item|product)\b/.test(q))return "service";
  // Without accents "bí đỏ" can mean "bị đổ". Only disambiguate a single
  // matching menu item in an order or a price/availability enquiry.
  if(/\bbi do\b/i.test(text) && q.match(/\bbi do\b/g)?.length===1 &&
     /^(?:\d|(?:cho|dat|lay|mua|gia|bao gia|con|xin gia|hoi gia) )|\b(?:dat|mua|lay|hoi gia|xin gia|tu lay|bao nhieu|con khong|con hang khong)\b/.test(q) &&
     products.some(p=>/(?<!\p{L})bí đỏ(?!\p{L})/iu.test(p.name.normalize("NFC")) &&
       (" "+q+" ").includes(" "+normalizeOrderText(p.name)+" ")))q=q.replace(/\bbi do\b/,"rau");
  if(/\b(?:sai|nham) (?:dia chi|noi (?:giao|nhan)|nha|nguoi nhan)\b|\bwrong address\b/.test(q))return "delivery";
  if(/\b(?:oi thiu|bi oi|bi chua|het han su dung|qua han su dung|hu hong)\b/.test(q))return "service";
  // Do not compare a work request such as "chỉ có 2 hợp đồng cần dịch"
  // against a past sale. Accent folding alone cannot distinguish "hộp".
  q=q.replace(/\bchi co \d+ (?:nguoi|khach|ban|be|hop dong|may can sua|ho so|tai lieu)\b/g," ");
  if(/^(?:dh\d+ )?(?:thieu|con thieu|bi thieu) \S/.test(q) ||
     /\b\d+ .{0,45}\b(?:ma|nhung|shipper|ben giao hang) (?:shop |ben ban |shipper )?(?:chi )?(?:giao|gui|dua|mang den) (?:co |duoc )?\d+\b/.test(q) ||
     /\b(?:ordered \d+ (?:but )?(?:received|got) \d+|only \d+ of \d+ (?:arrived|delivered)|(?:received|got) \d+ instead of \d+|items? (?:were|was) missing)\b/.test(q) ||
     /\b(?:dat|mua) \d+.{0,35} nhan (?:duoc )?\d+\b(?! (?:gio|h|am|pm)\b)/.test(q) ||
     /\b(?:giao|nhan|gui|ship|soan|dong) (?:bi )?(?:thua|du)\b/.test(q) &&
       /(?<!\p{L})(?:dư|thừa|thua)(?!\p{L})/iu.test(text.normalize("NFC")) ||
     /\b\d+ .{1,45} (?:ma|nhung|but) (?:chi |only )?(?:nhan|got|received) (?:duoc )?\d+\b/.test(q) ||
     /\b(?:received|got|delivered) (?:\d+ )?(?:extra|too many)\b/.test(q))return "quantity";
  if(/\b(?:giao|gui|nhan|ship|dem|mang|dong|soan) (?:bi )?(?:thieu|nham|sai)\b|\b(?:sai|nham|thieu) (?:mon|hang|so luong|san pham|size|mau|phan|suat|hop|\d+)\b/.test(q.replace(/\b(?:khong|ko|k) (?:he )?thieu\b/g,"")) ||
     /\b(?:chi (?:co|nhan(?: duoc)?|thay|duoc)|(?:nhan|giao|gui|thay) (?:duoc )?(?:co|moi)|mo ra co|sao co) (?:\d+|mot|hai|ba|bon|nam)(?:\b|hop|suat|phan)/.test(q) ||
     /\b(?:dat|mua|ghi) \d+.{0,45}\b(?:ma|nhung) (?:chi )?(?:co |giao |gui |nhan |duoc ){0,3}\d+\b/.test(q) ||
     /\b(?:only (?:got|received|sent|delivered)|wrong (?:item|order|size|quantity)|missing (?:item|order)|items? (?:short|missing))\b/.test(q))return "quantity";
  if(/\b(?:(?:chua|khong|ko|k) (?:he )?nhan (?:duoc|hang|don)|(?:chua|khong) (?:thay|co) (?:don|hang)|not delivered|never (?:arrived|received)|didn['’]t (?:arrive|receive))\b/.test(q) ||
     /^(?:don )?hang (?:cua (?:toi|minh|em) )?dau(?: roi)?$/.test(q.trim()))return "delivery";
  if(/\b(?:lua dao|boc phot|noi lao|lam an nhu|that vong|do qua|qua te|te vai|do an do|ban do deu|hang gia mao|bi hong|bi do|bi thiu|bi moc|bi vo|bi ro ri|khong an duoc|scam(?:mer)?|terrible (?:food|service)|spoiled|damaged)\b/.test(q) ||
     /(?:^| )(?:dm|dmm|dcm|dit me|du ma|con me|fuck|shit|idiot)(?: |$)/.test(q))return "service";
}

function refundRequest(q) {
  return /\b(?:tien hoan|hoan (?:giup|lai|cho|tien|vao|qua|ve|gap|ngay)|tra lai tien|chuyen (?:tra|lai) (?:giup|cho|vao|qua|ve|tien)|refund|money back)\b/.test(q) ||
    /\b(?:hoan|chuyen (?:tra|lai)) \d/.test(q);
}

const alternateDestination=/\b(?:(?:tai khoan|tk|stk|so the|vi) (?:cua )?(?:moi|khac|vo|chong|ban|anh trai|em gai|nguoi khac)|(?:new|different|another) (?:bank )?account)\b/;

// A receipt code can narrow this conversation's matches, never widen them.
function lookup(raw,book,customer,at,financial) {
  const q=normalizeOrderText(raw);
  const refs=q.match(/\bdh[ -]?\d+\b/g);
  const code=refs?.length===1 && refs[0].replace(/[ -]/,"").toUpperCase();
  const historical=/\b(?:don (?:hang )?(?:cu|truoc)|hom (?:qua|kia|truoc)|(?:ca|lan|tuan|thang) truoc|yesterday|previous|last (?:week|month|order)|old order)\b/.test(q);
  const ambiguous=/\bdh(?:\b|\d)/.test(q.replace(/\bdh[ -]?\d+\b/,"")) || /\b(?:ma don|don so|order number|order no)\b/.test(q) && !code;
  if(ambiguous || (!code && (financial || historical || book.sequence>book.orders.length)))
    return {refs:refs || ambiguous};
  const orders=book.orders.filter(o=>o.sender===customer && !o.sample && !o.contactExpired &&
    o.at<=at && (!refs || code===o.id));
  return {refs,match:orders.length===1 ? orders[0] : undefined};
}

export function paymentForCompletedOrder(raw,book,customer,at) {
  const q=normalizeOrderText(raw);
  const reference=/\bdh[ -]?\d+\b/;
  if(!reference.test(q))return false;
  // Require a single payment statement, not merely a reference somewhere
  // in a message that may also describe the next purchase.
  const claim=/\b(?:hoan (?:lai )?tien|tra lai tien|chuyen khoan|chuyen|ck|thanh toan|tra tien|bank|refund|paid|payment|transferred|transfer)\b/;
  if(!claim.test(q))return false;
  const rest=q.replace(reference," ").replace(claim," ")
    .replace(/\b\d+(?:[.,]\d+)*\s*(?:k|vnd|d|dong|nghin|ngan|trieu)\b|\b\d+(?:[.,]\d+)*\s*₫/," ")
    .replace(/\b(?:toi|minh|em|anh|chi|shop|da|xin|cho|giup|don|hang|ma|roi|nhe|nha|a|i|have|already|please|for|my|the|order)\b/g," ");
  if(!/^[\s.,!?:]*$/.test(rest))return false;
  return lookup(raw,book,customer,at,true).match?.phase==="done";
}

export function namesClosedOrder(raw,book,customer,at) {
  // A message may dispute a past order AND ask us to stop a different one.
  // Never let the past reference hide a current delivery or payment change.
  const q=normalizeOrderText(markShortfall(raw).replace(/(?<!\p{L})hoãn(?!\p{L})/giu,"postpone")
    .replace(/(?<!\p{L})chở(?!\p{L})/giu,"mang")
    .replace(/(?<!\p{L})đúng(?=\s+đơn(?!\p{L}))/giu,"correct")
    .replace(/[\r\n]+/g,"; ")).replace(/\b(?:da|bi) huy\b/g,"cancelled")
    // Resolve references to a day against the closest explicit date.
    .replace(/\bhom do\b/g,(term,offset,text)=>{
      const days=text.slice(0,offset).match(/\b(?:hom qua|hom kia|hom truoc|lan truoc|hom nay|ngay kia|mai|tuan sau|ngay mai)\b/g);
      return /^(?:hom qua|hom kia|hom truoc|lan truoc)$/.test(days?.at(-1))?"hom qua":term;
    })
    // Exclude reported speech and elapsed waits, not a later request
    // appended to the same message.
    .replace(/\b(?:da|vua|tung) (?:phai )?(?:doi|cho)(?: them)? (?=(?:\d+|mot|hai|ba) ?(?:phut|gio|tieng|ngay|p|ph|h|min(?:ute)?s?)\b)/g,"waited ")
    .replace(/\b(?:da|vua|tung) (?:bao|keu|nho|goi|nhan|yeu cau|cho) (?:anh )?(?:tai xe|shipper) (?:quay (?:lai|ve|dau|xe)|tro ve|vong lai|dung xe)\b/g,
      (verb,offset,text)=>{
        // A current order can follow yesterday's complaint in one sentence.
        // “con tôi” and “còn ở nhà” alone do not identify a new trip.
        const context=text.slice(0,offset)
          .split(/[.;!?]|\b(?:hom nay|bay gio|hien gio|hien tai|(?<!\b\d{1,2} )gio|luc nay|bua nay|nhung|(?:sang|trua|chieu|toi|dem) nay)\b/)
          .at(-1);
        // The closest date and the order number anchor the reported trip.
        // Only a new subject *after* that anchor can introduce a separate
        // recall. “Và hàng bị đổ” is a detail, not a second delivery.
        const history=context.split(/\b(?:hom qua|hom kia|hom truoc|lan truoc|lan do)\b/);
        if(history.length===1)return verb;
        const tail=history.at(-1).split(/\bdh[ -]?\d+\b/).at(-1);
        const contrast=/\b(?:con|rieng|trong khi|doi voi|ve phan|sang|voi|va) (?:(?:ve|doi voi|cai|ma|phan|rieng) )?(?:don|chuyen|lan|kien|goi|phieu|cuoc)\b(?! (?:do|ay|cu|truoc)\b)/;
        const newTrip=/\b(?:don(?: hang)?|chuyen(?: hang)?|lan) (?:(?:cua )?(?:em|minh|toi|anh|chi|shop|khach) )?(?:(?:vua(?: moi)?|moi(?: vua)?) (?:dat|chot|goi|tao)|nay|moi|hien tai)\b/;
        // Transit is a separate subject only at a clause boundary. In
        // “giao thiếu khi kiện hàng đang trên đường” it describes that trip.
        const inTransit=/(?:,\s*|\b(?:con|rieng|voi|va) )(?:hang|cai|don|chuyen|kien|goi|phieu|cuoc)\b(?! (?:do|ay|cu|truoc)\b)[^,;.!?]{0,48}\bdang (?:giao|di|tren duong|toi|den|van chuyen)\b/;
        return contrast.test(tail)||newTrip.test(tail)||inTransit.test(tail)?verb:"recalled";
      })
    // Only mask the verb tied to a past trip. A second instruction in
    // the same message must still reach the current delivery checks.
    .replace(/\b(?:hom qua|hom kia|hom truoc|lan truoc|lan do)\b[ ,:]+(?:tai xe |shipper )?(?:da )?(?:giao|ship|gui|mang|dua|dem) (?=(?:den|toi|tai|sang|ve|qua) (?:\d|dia chi))/g,
      (verb,offset,text)=>{
        const detail=text.slice(offset+verb.length).split(/[.,;!?&]/,1)[0];
        return /\b(?:giup|dum|ho em|ho minh|nhe|thay vi)\b/.test(detail)?verb:"past-trip ";
      });
  const current=/\b(?:(?:don (?:hang )?|chuyen |lan )(?:(?:ke |tiep )?sau|moi|nay|hom nay|hien tai|dang|vua|thu (?:hai|2)|khac)|(?:current|new|next|other|second|pending|ongoing|today['’]s) (?:order|delivery|one)|dang giao|dang ship|in transit|on the way)\b/;
  const pause=/\b(?:khoi|dung|khoan|hoan|chua|khong|ko|k) (?:(?:co|can|voi|duoc) )?(?:(?:di )?(?:giao|ship|gui|thu)|lam|bep|nau|chuan bi)\b/;
  const change=/\b(?:huy|ngung|dung cho|doi (?:sang|dia chi)|tu lay|mien thu|cancel|stop|(?:do not|don['’]t) (?:collect|cook|prepare|send|deliver|ship|make|proceed with (?:the )?(?:delivery|shipment|collection))|hold delivery|put (?:this|it) on hold|change (?:my )?address|switch to pickup)\b/;
  const instruction=/\b(?:deliver|dispatch|(?:send|ship) (?:it |this (?:one|order) )?to|(?:giao|ship|gui|chuyen) (?:den|toi|tai|sang|ve|qua|luc|\d+)|them|bot|doi|thay|bo)\b/;
  // Look for the instruction itself. "Hàng đang trên đường" may just be
  // the customer's description of what happened during yesterday's trip.
  const directive=q.replace(/[\s,;:.!?…–—-]+/g," ");
  const waitForApproval=/\b(?:cho|doi) (?:.{0,48}\b(?:roi moi|moi duoc|roi hay|roi|moi|hay)|(?:(?:em|minh|toi|anh|chi|khach) )?(?:xac nhan|dong y|(?:nhan|bao|goi|phan hoi) lai)\b.{0,45}) (?:di )?(?:giao|ship|gui|mang|thu)\b/;
  const reschedule=/\b(?:giao|ship|gui|mang|thu) (?:lai )?(?:hang |don )?(?:sau|truoc|muon hon|tre hon|som hon|luc)\b/;
  const recall=/\b(?:quay (?:lai|ve|dau|xe)|tro ve|vong lai|dung xe)\b/;
  // Scope time markers to the instruction. A polite ending can also
  // accompany an account of a completed trip.
  const pastTrip=/\b(?:hom qua|hom kia|hom truoc|lan truoc|lan do|cach day|(?:da|vua) (?:giao|ship|nhan hang|quay|tro ve|vong lai|dung xe)|(?:tai xe|shipper) (?:\w+ ){0,4}(?:da|vua) (?:den|toi)|(?:toi|em|minh) nhan hang luc|yesterday|ago|arrived|received)\b/;
  const explicit=/\b(?:yeu cau|vui long|lam on|giup|dum|hay|ngay lap tuc|ngay bay gio)\b/;
  const clauses=q.split(/[,;!?&]|\.(?!\d)|\b(?:va|con|nhung|tuy nhien|and|but|also)\b(?= )|(?=\b(?:hom nay|bay gio|hien gio|luc nay)\b)|\b(?:nen|sau do|bua nay)\b|(?<!\b\d{1,2} )(?=\bgio (?:em |toi |minh )?(?:giao|ship|gui|mang|dung|khoan|tu choi|khong|bao|keu|nho|vui long)\b)|\broi (?=(?:bao|keu|nho|dung|khoan|hay|vui long|khong|toi|em|minh)\b)/);
  const destinationChange=/\b(?:(?:dia chi|dia diem|cho nhan|noi nhan|nha|cho) (?:moi|khac)|(?:chuyen|doi) (?:nha|cho o|dia diem)|(?:change|different|new) (?:my |the )?(?:address|location))\b/;
  // A separate instruction can change fulfillment without naming the
  // active order. Recognize independent time and delivery signals in either
  // order rather than requiring one particular wording or word order.
  const travel=/\b(?:giao|ship|gui|mang|nhan hang|tai xe|shipper|chuyen hang|deliver|delivery|driver|courier|dispatch)\b/;
  const timing=/\b(?:mai|ngay kia|hom khac|luc khac|khi khac|lan khac|ti nua|lat nua|chieu nay|toi nay|hom nay|sang nay|tuan sau|som hon|tre hon|ngay mai|tomorrow|later|another day|tonight|next week|\d{1,2}(?:[:h]\d{2}|h| ?(?:gio|phut|tieng|minutes?|hours?|am|pm)))\b/;
  const refusal=/\b(?:(?:dung|khoan|tam dung|ngung|khoi|chua|khong|ko|k|mien|tu choi|thoi) (?:(?:co|can|duoc|cho|cu|goi|bao|them|den) ){0,3}(?:tai xe|shipper|nhan(?: hang| don)? nua|thu|(?:lay|nhan) tien|giao nua)|(?:refuse|decline|won['’]t accept|can['’]t receive) (?:the |this |my )?(?:package|order|delivery))\b/;
  if(clauses.some(part=>{
    // An account of a past trip can introduce a new instruction in the
    // very same sentence. Keep explicit refusals and recalls actionable.
    if(/\b(?:khong|ko|k|tu choi) nhan(?: hang| don)? nua\b/.test(part))return true;
    if(/\b(?:tu choi nhan|khong nhan) (?:hang|don) dang (?:toi|den|giao)\b/.test(part))return true;
    if(/\b(?:dung|khoan|khoi) (?:cu|goi|bao|keu) (?:tai xe|shipper)\b/.test(part))return true;
    if(recall.test(part) && /\b(?:bao|keu|nho|goi|vui long|yeu cau|nhan|hay|cho) (?:anh )?(?:tai xe|shipper) (?:quay|tro ve|vong lai|dung xe)\b/.test(part))return true;
    if(pastTrip.test(part))return false;
    // A complaint can be followed by a stop request without a second ID.
    // Keep a report of receiving the correct order ("đúng đơn") distinct.
    if(/(?<!\b(?:da|vua|tung|giao|nhan) )\bdung (?:het (?:cac )?|tat ca (?:cac )?|cac )?don\b(?! (?:do|ay|cu|truoc|dh[ -]?\d+)\b)/.test(part) ||
      /\bdung (?:co )?(?:tiep tuc (?:giao|ship|gui|thu)|chuyen hang)\b/.test(part))return true;
    if(/\b(?:(?:khong|ko|k) lay|(?:dung|khoi) (?:qua|den|toi)) nua\b/.test(part))return true;
    if(destinationChange.test(part) || refusal.test(part) || /\btu choi nhan (?:hang|don)\b/.test(part))return true;
    if(!/\bdh[ -]?\d+\b/.test(part) && /\b(?:tu choi|khong|ko|k) nhan hang\b(?! (?:du|thieu|dung))/.test(part))return true;
    if(!travel.test(part))return false;
    const recap=/\b(?:giao|ship|nhan) (?:bi )?(?:nham|sai|thieu|thua|tre|muon|cham|du)\b/.test(part);
    const scheduled=timing.test(part.replace(/\bpho mai\b/g,"cheese"));
    const requested=explicit.test(part) || /\b(?:nhe|chuyen sang|hen lai|please|nha)\b/.test(part);
    // A timestamp attached to the referenced order only describes that
    // trip. An independent request may lack punctuation or an order ID.
    if(/\bdh[ -]?\d+\b/.test(part)){
      return /\b(?:giao|ship|gui|mang|deliver) (?:lai |vao |ngay |sang )*(?:mai|ngay kia|hom khac|tuan sau|tomorrow|later)\b/.test(part) ||
        (scheduled && requested && /\b(?:thieu|nham|sai|wrong|missing)\b.*\b(?:giao|ship|gui|mang|deliver)\b/.test(part));
    }
    return recap ? scheduled && requested : scheduled || requested;
  }))return false;
  if(clauses.some(part=>recall.test(part) && !pastTrip.test(part) &&
    (explicit.test(part) || /\b(?:nhe|nha|thi|keu|bao|nho|ngay|tai xe|shipper)\b/.test(part))))return false;
  if(current.test(q) || waitForApproval.test(directive) || pause.test(directive.replace(/\b(?:hay|nen) /g,"")) || change.test(q) || hasPreparation(q,raw))return false;
  const scheduleRequest=part=>reschedule.test(part) && !pastTrip.test(part) &&
    (explicit.test(part) || !/\bhon gio hen\b/.test(part) || /\bhon gio hen (?:\d+|mot|hai|ba) (?:gio|tieng|phut)\b/.test(part));
  if(clauses.some(part=>scheduleRequest(part) && (explicit.test(part)||/\b(?:nhe|nha)\b/.test(part))))return false;
  const logistics=/\b(?:delivery|deliver|shipping|shipment|dispatch|driver|courier|order|parcel|drop[ -]?off|address|collect|collection|giao|ship|tai xe|shipper|chuyen giao|dia chi|thu tien|thu ho|cod)\b/;
  // A delivery delay can describe the old order. Require a request or an
  // object after an ambiguous verb before interrupting another delivery.
  const intervention=/\b(?:halt|suspend|postpone|defer|reschedule|reroute|redirect|intercept|call off|tam dung|tam ngung|dung lai|hoan (?:viec )?(?:giao|ship|chuyen|don|thu)|doi gio|doi lich|chuyen huong)\b/;
  const request=/\b(?:(?:please|kindly|can you|could you|ask (?:the )?(?:driver|courier) to) (?:delay|pause|hold|wait)|(?:delay|pause|hold|wait) (?:the|this|my|that|any|it|delivery|shipping|shipment|parcel|dispatch|collection|drop[ -]?off|off|before|until)|on hold|(?:dung|khoi|khoan|chua|khong) (?:mang|dua|dem|cho hang|xuat phat)|(?:tai xe|shipper) (?:cho|doi)|(?:cho|doi) (?:mot |1 )?(?:chut|lat|ti|ty|xiu))\b/;
  if(request.test(q))return false;
  if(/\b(?:(?:khoan|dung|khoi) (?:voi )?di|(?:goi|nho|bao|keu|nhan) (?:tai xe|shipper) (?:quay lai|quay ve|dung|khoan))\b/.test(q))return false;
  // "Chở" was normalized to "mang" above. Keep explicit requests and new
  // destinations separate from reports such as "tài xế chở nhầm hàng".
  if(/\b(?:nho|hay|vui long|bao|keu|nhan) (?:tai xe |shipper )?(?:mang|dua|dem)\b/.test(q))return false;
  // A bare destination is an instruction at the start of a new clause.
  // An address embedded in the old trip description belongs to that trip.
  const destination=/\b(?:mang|dua|dem|giao|ship|gui|chuyen) (?:hang |don |don hang |giup (?:em|minh|anh|chi) )?(?:den|toi|tai|sang|ve|qua) (?:\d|dia chi)/g;
  for(const move of q.matchAll(destination)){
    const prefix=q.slice(0,move.index);
    const suffix=q.slice(move.index+move[0].length).split(/[.,;!?&]/,1)[0];
    const clause=prefix.split(/[,;!?&]|\.(?!\d)|\b(?:con|nhung|tuy nhien)\b/).at(-1);
    if(!/\bdh[ -]?\d+\b/.test(clause) || /\b(?:giao|ship|gui|nhan) (?:bi )?(?:thieu|nham|sai)\b/.test(clause) ||
      /\b(?:gio|gio thi|hom nay) (?:tai xe |shipper )?$/.test(prefix) ||
      /\b(?:giup|dum|ho em|ho minh|nhe|thay vi)\b/.test(suffix))return false;
  }
  if(intervention.test(q) && logistics.test(q))return false;
  if(/\b(?:send|ship|deliver) (?:it|this one|this order|the new one) to\b|\b(?:giao|ship|gui) (?:don nay |mon nay )?(?:sang|thay|ve|toi|den|tai) (?:\d|dia chi)|\b(?:gio|hay|nho|vui long) (?:giao|ship|gui) (?:\d|den|sang|toi|ve|tai)\b/.test(q))return false;
  // A refund request alone belongs to the referenced order. A separate payment
  // claim can affect collection even without punctuation between the two.
  if(paymentEvidence(paymentText(raw).replace(/\bhoan tien\b/g," ")))return false;
  // Keep line breaks as clause boundaries. Also check instructions joined
  // to the reference without punctuation, in either order.
  if(clauses.some(part=>!/\bdh[ -]?\d+\b/.test(part) && (instruction.test(part) || intervention.test(part) || scheduleRequest(part) ||
    /\b(?:delivery|shipment|courier|driver|drop[ -]?off|address) (?:to|at|instead|should|must|needs?)\b/.test(part))))return false;
  const {match}=lookup(raw,book,customer,at,true);
  return match?.phase==="done" || match?.phase==="cancelled";
}

function listedItem(item,en) {
  const unit=item.unit?" "+(en?englishUnit(item.unit,item.count):item.unit):"";
  return item.count.toLocaleString(en?"en-US":"vi-VN")+unit+" × "+item.name;
}

export function complaintReply(raw,kind,en,book,customer,at) {
  const {refs,match}=lookup(raw,book,customer,at,kind==="refund");
  const prefix=en?"I’ve sent your concern to the shop for review.":"Mình đã chuyển phản ánh cho chủ cửa hàng kiểm tra.";
  if(!match || match.phase!=="done") {
    if(refs || kind==="service")return prefix;
    return prefix+(en?" Which order was this?":" Bạn cho mình xin mã đơn cần kiểm tra nhé.");
  }
  if(kind==="quantity") {
    const item=match.items.length===1 && match.items[0];
    const record=item ? (en?"Order "+match.id+" lists ":"Phiếu "+match.id+" ghi ")+listedItem(item,en)+". " : "";
    return record+(en?"I’ve asked the shop to check what was packed and what you received.":
      "Mình đã nhờ chủ cửa hàng đối chiếu phần đã đóng gói với phần bạn thực nhận.");
  }
  if(kind==="delivery" && !match.pickup)return en?"I’ve asked the shop to check the handoff with the driver.":"Mình đã nhờ chủ cửa hàng kiểm tra lại việc bàn giao với bên giao hàng.";
  return prefix;
}

export function ticketPaymentText(raw){
  // A bare number can be a transfer amount even without a currency suffix.
  // Exempt physical handoffs only when an object is actually named.
  return paymentText(raw).replace(/\bchuyen (?:(?:cho|giup|qua) (?:[a-z]+ ){0,4}|\d+ )(?=(?:(?:bo|tap|chiec|cai) )?(?:ho so|chia khoa|giay to|tai lieu|buu kien|goi hang|thung hang|kien hang|ban ve)\b)/g," ");
}

// A private, live comparison. Never persist a risk label or turn this into a reply.
export function ownerCheck(item,book) {
  if(item.state==="closed" || !book || !item.customer)return;
  const question=item.messages.findLast(m=>m.from==="customer");
  if(!question)return;
  let raw=question.text;
  const index=item.messages.indexOf(question);
  const prompt=item.messages[index-1],prior=item.messages[index-2];
  if(/^(?:don |order )?dh[ -]?\d+[.!]?$/i.test(normalizeOrderText(raw)) &&
    prompt?.from==="ken" && /(?:xin mã đơn cần kiểm tra nhé\.|Which order was this\?)$/.test(prompt.text) &&
    prior?.from==="customer" && prior.at<question.at && question.at-prior.at<=1800000) {
    raw=prior.text+" "+raw;
  }
  const kind=complaint(raw);
  const q=normalizeOrderText(raw);
  const refund=kind==="refund" || /\b(?:hoan tien|refund)\b/.test(q);
  const payment=item.topic==="payment" || /\b(?:bien lai|da ck|da tra tien|da chuyen|da bank|da thanh toan|paid)\b/.test(ticketPaymentText(raw));
  if(!kind && !payment)return;
  const {refs,match}=lookup(raw,book,item.customer,question.at,refund||payment);
  const vi=[],en=[];
  function add(a,b){vi.push(a);en.push(b);}
  if(!match) {
    if(refs)add("Chưa khớp mã với một đơn duy nhất trong hội thoại này. Xác minh mã trước khi xử lý.",
      "No unique order matches this code in this conversation. Verify the reference first.");
    else add("Chưa xác định được đơn. Hỏi mã đơn trước khi xử lý.","Order unclear. Ask for the order reference first.");
  } else {
    const listed=locale=>match.items.length ? " · "+match.items.slice(0,3)
      .map(i=>listedItem(i,locale==="en-US")).join(", ")+(match.items.length>3?"…":"") : "";
    const state=match.phase==="done"?["đã hoàn tất","completed"]:match.phase==="cancelled"?["đã hủy","cancelled"]:["chưa hoàn tất","not completed"];
    add(match.id+" · "+state[0]+listed("vi-VN")+".",match.id+" · "+state[1]+listed("en-US")+".");
    if(refund || payment) {
      const paid=(match.paid??0)+(match.settled??0);
      if(match.refunded)add("Sổ ghi đã hoàn tiền. Kiểm tra để tránh hoàn hai lần.","Refund already recorded. Check for a duplicate refund.");
      else add("Sổ ghi đã thu "+paid.toLocaleString("vi-VN")+" ₫. Đối chiếu giao dịch gốc hoặc tiền thu hộ.",
        "Recorded receipts total "+paid.toLocaleString("en-US")+" VND. Verify the original transaction or cash on delivery.");
    }
  }
  if(kind==="quantity" || kind==="delivery" || (refund && /\b(?:thieu|nham|missing|wrong)\b/.test(q)))
    add("Phiếu chưa chứng minh đã giao đủ. Kiểm tra đóng gói và bàn giao.","An order record cannot prove what arrived. Check packing and handoff.");
  if(refund && alternateDestination.test(q))
    add("Khách nhắc đến tài khoản khác. Đối chiếu với nơi gửi tiền ban đầu trước khi hoàn.",
      "A different account was mentioned. Verify it against the original payment source before refunding.");
  else if(refund)add("Xác minh người trả và nơi nhận tiền hoàn trước khi chuyển.","Verify the original payer and refund destination before sending money.");
  else if(payment && !match)add("Kiểm tra tiền về trực tiếp trong sổ hoặc tại ngân hàng.","Verify receipt in the ledger or with the bank.");
  return {vi:vi.join(" "),en:en.join(" ")};
}
