import {AI_TWIN_LESSON_ANSWER_MAX,AI_TWIN_LESSON_QUESTION_MAX,AI_TWIN_LESSON_ALIAS_MAX} from "../../shared/ai-twin.ts";
import {normalizeOrderText} from "../../shared/zalo-units.ts";
import {hasOrderDetails,hasPreparation,mentionsPayment} from "../../shared/zalo-orders.ts";
import {complaint} from "./zalo-complaints.mjs";
import {verificationHint} from "./zalo-work.mjs";
import {Fault} from "./fault.mjs";

// Compile only answers explicitly approved for customers. No file content is
// interpreted as instructions, permissions, prices or executable actions.
export function questionKey(raw) {
  // Strip the polite word before folding accents. In an unaccented
  // message, a final A may identify a shop, location or entrance.
  const plain=raw.normalize("NFC").trim().replace(/[.!?？]+$/g,"").trim().replace(/\s+ạ$/iu,"");
  const q=normalizeOrderText(plain)
    .replace(/^(?:shop oi[, ]+|xin hoi |cho (?:minh|toi|em) hoi |please )/,"");
  return q.replace(/ (?:nhe|nha|voi|please)$/,"").trim();
}
const key=questionKey;
function safe(text) {
  return !mentionsPayment(text) && !complaint(text) && !verificationHint(text) &&
    !/\b(?:dh\d+|chot|huy|xac nhan|dat hang|dat lich|doi tra|don hang|thanh tien|con hang|het hang|ton kho|bao gia|gia bao nhieu|gia tien|mat khau|otp|password|confirm|cancel|order|refund|payment|price|in stock|sold out)\b/.test(key(text));
}

// Public answers are for stable facts. Payments, quotes, order state and
// inventory must come from their respective workflows at reply time.
const month="(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const namedDate=new RegExp("\\b(?:"+month+"\\.? \\d{1,2}(?:st|nd|rd|th)?|\\d{1,2}(?:st|nd|rd|th)? (?:of )?"+month+")\\b");
function scheduleDate(value) {
  // Recognize full dates before masking time ranges such as 9-5.
  if(/\b(?:\d{4}[./-]\d{1,2}[./-]\d{1,2}|(?:\d{1,2}[./-]){2}\d{2,4})\b/.test(value))return true;
  if(/\b(?:nghi|dong cua|closed|shut) (?:vao |tu |den |on |from |until )?(?:ngay )?\d{1,2}[/-]\d{1,2}\b/.test(value))return true;
  const dates=value.replace(/\b(?:duong|pho|so|hem) \d{1,2}\/\d{1,2}\b/g,"street")
    .replace(/\b24\/7\b(?!\/)/g,"always")
    .replace(/\b(?:[01]?\d|2[0-3])(?::[0-5]\d)?-(?:[01]?\d|2[0-3])(?::[0-5]\d)?\b/g,"hours");
  return /\b(?:(?:0?[1-9]|[12]\d|3[01])[/-](?:0?[1-9]|1[0-2])|(?:0?[1-9]|1[0-2])[/-](?:0?[1-9]|[12]\d|3[01])|(?:19|20)\d{2}[-/]\d{1,2}[-/]\d{1,2}|tet|quoc khanh|mung \d{1,2}|christmas|new year['’]?s? (?:day|eve))\b/.test(dates);
}
const scheduleTopic=/\b(?:nghi|dong cua|mo cua|mo lai|gio (?:lam viec|hoat dong|mo|dong)|open(?:ing|s)?|clos(?:e[ds]?|ing)|shut|reopen(?:s|ing)?|hours|holiday)\b/;
function temporarySchedule(schedule) {
  if(scheduleDate(schedule) || namedDate.test(schedule))return true;
  // A relative announcement expires even if the owner did not specify
  // a date. Never turn an interruption into the shop's recurring hours.
  // "Mai" can also be a shop name, and "mốt" folds to the number one.
  if(/(?:^|[.!?;] )(?:mai\b|mot[, ]+(?:co|shop|quan|tiem|ben|cua hang|mo|dong|nghi|may gio|gio mo|gio dong|luc)\b)/.test(schedule) ||
    /\b(?:ngay|vao) (?:mai|mot)\b|\b(?:nghi|mo cua|dong cua|sang|trua|chieu|toi) (?:mai|mot)(?:$|[.!?,]| (?:shop|quan|tiem|co|mo|dong|nghi|may gio)\b)/.test(schedule))return true;
  if(/\b(?:tam thoi|cho den khi|until further notice|for the time being|for the rest of (?:the|this) (?:day|week|month|year)|indefinitely)\b/.test(schedule))return true;
  if(/\b(?:(?:nghi(?: ban)?|dong cua|khong mo cua) (?:do|vi|de)|(?:closed|shut|not open) (?:because|due to|owing to|for the next|for the holidays)|(?:opening|closing) (?:is )?delayed)\b/.test(schedule))return true;
  if(disrupted(schedule))return true;
  return expiringHours(schedule);
}
function disrupted(schedule) {
  // Identify service names before deciding whether repairs describe
  // an interruption. Apply this to facilities such as parking too.
  const weekday="(?:mon|tues|wednes|thurs|fri|satur|sun)day";
  const recurring=/\b(?:daily|every (?:day|weekday|weekend)|weekdays|weekends)\b/.test(schedule) ||
    new RegExp("\\b(?:every "+weekday+"|"+weekday+"s|"+weekday+"(?: (?:through|to) | *[-–—] *)"+weekday+")\\b").test(schedule);
  const business=schedule
    .replace(/\b(?:repairs?|maintenance|renovation) (?:shop|store|desk|counter|cent(?:er|re)|services?|business|company)\b|\b(?:cua hang|tiem|quay|trung tam|cong ty) (?:sua chua|bao tri)\b/g,"shop")
    .replace(/\bopen for (?:repairs?|maintenance) (?=(?:from|until|at|every|daily|on|between)\b)/g,match=>
      recurring &&
        !/\b(?:not|only|until (?:mon|tues|wednes|thurs|fri|satur|sun)day|will be|temporar(?:y|ily))\b/.test(schedule)?"open ":match)
    .replace(/\b(opening|closing) (time|hours?) for (?:repairs?|maintenance)\b/g,"$1 $2")
    .replace(/\b(?:phone|auto|car|bike|computer|laptop|watch|shoe|device) repairs?\b/g,"service");
  const interruption=/\b(?:nghi|ngung|tam dung|dong cua|khong mo cua|mo lai|tre|muon|thay doi|sau khi|dang|close[ds]?|closing|shut|under|after|during|until|will be|in progress|suspended|not open|delay(?:ed)?|postponed|changed|cancelled|late|early|reopen(?:s|ing)?|due to|because of)\b/;
  const work=/\b(?:sua chua|sua quan|sua tiem|bao tri|cai tao|nang cap|renovations?|maintenance|remodeling|repairs?|refurbishment)\b/;
  return interruption.test(business) && work.test(business);
}
function expiringHours(schedule){
  // Only allow durations that describe a repeating interval. "Every
  // day" can describe hours in a day but cannot cancel a multi-day expiry.
  if(/\b(?:for (?:the )?next|over the next|(?:in|within) (?:the )?next|trong (?:vai|\d+) (?:ngay|tuan|thang) toi)\b/.test(schedule))return true;
  const count="(?:\\d+(?:[.,]\\d+)?|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|several|a few|few|half an?|vai|mot|hai|ba|bon|tu|nam|sau|bay|tam|chin|muoi|nua)";
  const units="(minutes?|mins?|hours?|days?|weeks?|months?|phut|gio|tieng|ngay|hom|bua|tuan|thang)";
  const duration=new RegExp("\\b(in|for|after|within|until|sau|trong|con|nghi) "+count+" ?"+units+"\\b","g");
  if(new RegExp("\\btrong vong\\b(?! "+count+" ?"+units+"\\b)").test(schedule))return true;
  const periods=schedule.replace(/\btrong vong\b/g,"trong");
  for(const match of periods.matchAll(duration)){
    if(!["for","trong","nghi"].includes(match[1]))return true;
    // A regular lunch break can be joined to the daily opening hours.
    // Do not carry a frequency across a new sentence or an exception.
    const parts=/[.!?;]|\b(?:but|however|except|nhung|tru|rieng|tuy nhien)\b/;
    const next=/\b(?:then|afterwards|followed by|roi|sau do|tiep do)\b/;
    const prior=periods.slice(0,match.index).split(parts).at(-1).trim();
    const after=periods.slice(match.index+match[0].length).split(parts)[0].split(next)[0].trim();
    // A regular opening may set the frequency of a lunch break that follows.
    // A future opening never makes an earlier closure permanent.
    const tail=prior.split(next).at(-1).trim();
    const daypart=/\b(?:noon|lunch(?:time)?|morning|afternoon|evening|night|sang|trua|chieu|buoi toi)\b/;
    const before=daypart.test(tail+" "+after)?prior:tail;
    if(/^(?:only|thoi(?! gian)|duy nhat)\b/.test(after))return true;
    const clause=before+" "+after;
    const adjacent=!/\b(?:and|va)\b|[–—]/.test(clause) || daypart.test(clause)
      ?clause:before.split(" ").slice(-3).join(" ")+" "+after.split(" ").slice(0,3).join(" ");
    const daily=/\b(?:daily|cac ngay trong tuan|every (?:day|morning|afternoon|evening|night|weekday|weekend|(?:mon|tues|wednes|thurs|fri|satur|sun)day)|(?:hang|moi) (?:ngay|sang|chieu|toi))\b/.test(adjacent);
    const weekly=/\b(?:weekly|every week|(?:hang|moi) tuan)\b/.test(adjacent);
    if(weekly && /^(?:days?|ngay)$/.test(match[2]))continue;
    if(!(daily || weekly) || !/^(?:minutes?|mins?|hours?|phut|gio|tieng)$/.test(match[2]))return true;
  }
  return false;
}
function temporary(value) {
  // A date may precede the closure or follow it. Keep 24/7 and street
  // numbers out of the date check for ordinary hours and directions.
  const schedule=value.replace(/\b(?:duong|pho|so|hem) \d{1,2}\/\d{1,2}\b/g,"street");
  if(/\b(?:ngay|dated?|on) \d{1,2}[./-]\d{1,2}\b/.test(schedule))return true;
  if(/\b(?:den|toi) khi co thong bao moi\b|\bdang mo(?:$|[.!?,]| (?:nhe|nha|a|khong|ko)\b)/.test(value))return true;
  if(scheduleTopic.test(schedule)?temporarySchedule(schedule):disrupted(schedule))return true;
  if(/\b(?:(?:sang|trua|chieu|toi|dem) nay|(?:this|next|last) (?:morning|noon|afternoon|evening|night))\b/.test(value))return true;
  if(/\b(?:open(?:ing)?|clos(?:e[ds]?|ing)|shut|reopen(?:s|ing)?|hours|holiday)\b/.test(value) &&
    (namedDate.test(value) ||
    /\b\d{4}-\d{1,2}-\d{1,2}\b/.test(value)))return true;
  if(/\b(?:nghi|dong cua|mo cua|mo lai|gio lam viec)\b/.test(value) && /\b(?:ngay )?\d{1,2} thang \d{1,2}\b/.test(value))return true;
  // Live opening status is different from a recurring schedule, even when
  // the saved reply is just "Yes" or "Có".
  if(/\b(?:(?:dang|vua|moi|van|da|sap) (?:mo|dong) cua|(?:mo|dong) cua (?:chua|roi)|(?:still|already|just|recently) (?:open|opened|closed)|(?:open|closed) (?:yet|for the day))\b/.test(value))return true;
  if(/\b(?:(?:this|this coming|next|last) (?:week|weekend|month|year|(?:mon|tues|wednes|thurs|fri|satur|sun)day)|(?:tuan|thang|nam|thu (?:hai|ba|tu|nam|sau|bay|[2-7])|chu nhat) (?:nay|toi|sau|vua roi))\b/.test(value))return true;
  // Match dates only with an opening or closure, not in street names.
  if(/\b(?:nghi(?: ban)?|dong cua|mo cua|mo lai) (?:(?:tu |den |toi |vao )?ngay \d{1,2}|(?:den|toi) (?:thu|chu nhat))\b/.test(schedule))return true;
  if(/\b(?:closed|shut|reopen(?:s|ing)?) (?:until|through|till|(?:on |from )?\d{1,2}[/-]\d{1,2})\b/.test(value))return true;
  // "Bãi xe trong sân" is a location. "Bãi xe đang trống" is live availability.
  if(/\b(?:fully booked|at capacity|booked (?:out|up)|(?:cho (?:dau|do|gui) xe|bai xe|cho ngoi) (?:da )?het)\b/.test(value))return true;
  if(/\b(?:dang|tam) (?:nghi|ngung|dung) (?:ban|phuc vu)\b/.test(value))return true;
  if(/\b(?:bai (?:giu |gui |dau |do )?xe|cho (?:gui|dau|do) xe|cho ngoi|ban|ghe) trong(?:$|[?!.,]|\s+(?:khong|ko|k|chua|roi|nhe|a)\b)/.test(value))return true;
  if(/\b(?:(?:open|empty|unoccupied) (?:parking )?(?:spaces?|spots?|seats?|tables?|slots?)|(?:spaces?|spots?|seats?|tables?|slots?) (?:are |is )?(?:all )?(?:empty|open|unoccupied))\b/.test(value))return true;
  if(/\b(?:bai (?:giu |gui |dau |do )?xe|cho (?:gui|dau|do) xe|cho ngoi|ban|ghe) (?:(?:da |vua |dang )?(?:kin|day|chat)|dang trong)\b/.test(value))return true;
  if(/\b(?:trong (?:vai |it )?cho|kin (?:roi|ban|ghe)|co nguoi dat|khong nhan them khach)\b/.test(value))return true;
  if(/\b(?:cho ngoi|du cho|co cho)\b/.test(value) && /\b(?:luc|vao) \d{1,2}(?:h\d{0,2}|:| gio)/.test(value))return true;
  if(/\b(?:spaces?|spots?|seats?|tables?|slots?|parking(?: lot| area)?) (?:are |is )?(?:(?:all|completely|fully) )?(?:taken|occupied|packed)\b/.test(value))return true;
  if(/\bno (?:free )?(?:parking )?(?:spaces?|spots?|seats?|tables?|slots?)\b/.test(value))return true;
  return /\b(?:dang (?:kin|day|het|dong cua|sua chua)|(?:sang|trua|chieu|toi) mai|cuoi tuan nay|ngay kia|this weekend|this week|at the moment|at present|for now|as of|now|today|tonight|tomorrow|currently|right away|temporarily|hom nay|ngay mai|hien tai|bay gio|luc nay|tuan nay|cho trong|het cho|kin cho|day cho|full|vacant|available|remaining|spaces? left|closed for repairs)\b/.test(value);
}
function staticAnswer(text) {
  if(/[\p{Cc}\p{Cf}]/u.test(text) || !safe(text))return false;
  // Keep the distinction between the name Gia and the word “giá” until
  // street names have been recognized. Continue to check the full answer.
  const street=text.normalize("NFC").replace(/((?:\d+[A-Za-z]?|[Đđ]ường|[Pp]hố)(?:\s+\p{Lu}\p{L}*){0,3}\s+)Gia(?=\s+\p{Lu})/gu,"$1G.");
  const value=normalizeOrderText(street);
  if(temporary(value))return false;
  if(/\b(?:don|nhan hang|da nhan|da xac nhan|dang giao|tren duong|da gui|ship|giao hang|giao den|phi giao|gia (?!dinh|cong|han)|bao gia|dat cho|giu cho|xac nhan lich|hang ve|co hang|on (?:its|the) way|received|delivery|stock|booked|reserved|available|costs?)\b/.test(value))return false;
  if(/%|\b(?:hom nay|hom qua|ngay mai|tuan nay|bay gio|luc nay|hien tai|vua het|ban het|het hang|kin cho|day cho|trong cho|trong (?:\d+|mot|hai|ba|bon|nam) cho|uu dai|giam gia|khuyen mai|today|tomorrow|yesterday|tonight|this week|right now|currently|full|vacant|remain|discount|promotion)\b/.test(value))return false;
  // Availability is transient, even if its quantity is written out or
  // attached to the unit. Never answer it from a saved public lesson.
  if(/\b(?:con(?! (?:hem|duong|ngo|pho)\b)|hien co|chi co|het cho|het suat|tam het|remaining|sold out)\b|\d\s*(?:suat|cho|cai|phan|san pham|seats?|units?|portions?)\b/.test(value))return false;
  if(/\b(?:only|few|one|two|three|some|none|slots?|spots?|\d+)\b[^.!?]{0,36}\bleft\b/.test(value))return false;
  if(/\b(?:het (?:tuan|thang|ngay)|(?:tuan|thang|chieu|toi|sang|trua) nay|tam (?:dung|dong|nghi)|da day|da kin|het (?:bai|ve|lich)|(?:no )?(?:spaces?|places?|tickets?|tables?) left|this (?:morning|evening|month|afternoon)|temporarily|until further notice)\b/.test(value))return false;
  const nonPhone=value.replace(/(?:^|\s)(?:0|\+84)(?:[. -]?\d){9,10}(?=\s|[.!?]?$)/g," ");
  if(/\d[., ]\d{3}\b|\b\d{5,7}\b|\b(?:het|ghe trong|cho trong|trong ghe|da ngung|tam nghi|ngung ban|ban sach|no longer|ran out|fully booked|out of)\b/.test(nonPhone))return false;
  return !/(?:\d[\d., ]*\s*(?:k\b|vnd\b|d\b|dong\b|nghin\b|ngan\b|trieu\b|usd\b)|[$₫€]|\b(?:da nhan tien|da nhan coc|da giao|da dat|da gui hang|paid|delivered|shipped|confirmed|refunded)\b)/.test(value);
}

export function compileAnswers(text,automatic) {
  const bad=()=>{throw new Fault(400,"invalid_answers");};
  if(typeof text!=="string" || text.length>6000 || typeof automatic!=="boolean")bad();
  text=text.replace(/^\uFEFF/,"").replace(/\r\n?/g,"\n").trim();
  if(!text)return;
  const entries=new Map();
  for(const line of text.split("\n").filter(s=>s.trim())) {
    const i=line.search(/[=\t]/);
    if(i<1)bad();
    const answer=line.slice(i+1).trim();
    if(!answer || answer.length>AI_TWIN_LESSON_ANSWER_MAX || !staticAnswer(answer))bad();
    const aliases=line.slice(0,i).split("|");
    if(aliases.length>AI_TWIN_LESSON_ALIAS_MAX+1)bad();
    for(const alias of aliases) {
      const q=key(alias);
      if(q.length<3 || alias.trim().length>AI_TWIN_LESSON_QUESTION_MAX || entries.size>=100 || entries.has(q) || /[\p{Cc}\p{Cf}]/u.test(alias) || !safe(alias))bad();
      if(scheduleTopic.test(q) && temporarySchedule(normalizeOrderText(answer)))bad();
      entries.set(q,answer);
    }
  }
  return {text,automatic,entries:[...entries],keyVersion:2};
}

// Only the existence, location or permanent facilities of a parking area
// are evergreen. Treat unrecognized wording as a request for the owner.
function parkingFact(q) {
  if(!/\b(?:parking|(?:dau|do|gui) xe|bai xe)\b/.test(q))return true;
  return /^(?:cho hoi )?(?:(?:shop|quan|ben minh) )?(?:co )?(?:(?:(?:cho|bai) )?(?:dau|do|gui)|bai) xe(?: (?:may|o to))?(?: (?:khong|ko|k|o dau|o cho nao|mien phi khong))?$/.test(q) ||
    /^(?:is there|do you (?:have|offer|provide)|where is|where's) (?:the |any )?(?:free |secure |covered )?parking(?: lot| area)?$/.test(q) ||
    /^(?:the )?(?:free |covered )?parking(?: lot| area)?$/.test(q) ||
    /^how secure is (?:the |your )?parking(?: lot| area)?$/.test(q) ||
    /^is (?:the |your )?parking(?: lot| area)? (?:free|secure|covered|(?:on|to) the (?:left|right)(?: of the (?:shop|entrance|store))?)$/.test(q);
}

function seatingFact(q) {
  if(!/\bcho ngoi\b/.test(q))return true;
  // A standing yes about seating says nothing about room for a particular party.
  return /^(?:cho hoi )?(?:(?:shop|quan|ben minh) )?(?:co )?cho ngoi(?: (?:cho em be|trong nha|ngoai troi|tai cho))?(?: (?:khong|ko|k|o dau))?$/.test(q);
}

export function autoTopic(text) {
  // Only stable public subjects may bypass owner review. A matching lesson
  // alone does not turn an arbitrary request into an automatic action.
  const q=key(text).replace(/\bcua hang\b/g,"shop");
  if(hasPreparation(q) || temporary(q) || !parkingFact(q) || !seatingFact(q) || /\b(?:da |dang )?(?:kin|day) chua\b/.test(q))return false;
  // Do not use a standing answer as a promise to reserve a space or seat.
  if(/\bsecure\b/.test(q) && !/\bparking\b/.test(q))return false;
  const request=q.replace(/\b(?:on|to) (?:the )?left\b/g," ");
  if(/\b(?:reserve|reservation|hold|save|keep|left|available|availability|remaining|how many|giu cho|giu giup|giu dum|xep cho|giu ho|cho trong|bao nhieu cho|may cho)\b/.test(request))return false;
  // Fixed opening hours can be answered from lessons. Live availability cannot.
  if(/\b(?:(?:mo|dong) cua|open|close|closed)\b/.test(q) &&
    !/\b(?:gio (?:mo|dong)|(?:mo|dong) cua (?:luc nao|may gio|tu may gio|den may gio)|thu (?:hai|ba|tu|nam|sau|bay|[2-7])|chu nhat|hang ngay|cuoi tuan|(?:opening|closing|business) hours|what time|when do(?:es)?|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|weekends?|weekdays?|daily)\b/.test(q))return false;
  return /\b(?:gio (?:mo|dong|lam viec|hoat dong)|(?:mo|dong) cua|dia chi|dia diem|o dau|lien he|so dien thoai|hotline|gui xe|dau xe|cho ngoi|loi vao|website|email|opening hours|business hours|open|close|parking|address|located|location|contact|phone number)\b/.test(q) &&
    !/\b(?:giao|hang|phi|ship|dat|mua|tra|doi|doi lich|hen|chuyen|gui tien|nhan|con|don|gia|delivery|pickup|buy|book|appointment|change|my|our|your order)\b/.test(q);
}

function matchingLesson(guide,query) {
  if(guide.keyVersion || !guide.text)return guide.entries.find(([q])=>q===query);
  // Re-key legacy aliases independently, from the owner's approved text.
  // A withdrawn schedule must not disable an unrelated address or hotline.
  let match;
  for(const line of guide.text.split("\n")){
    const i=line.search(/[=\t]/);
    if(i<1 || !line.slice(0,i).split("|").some(alias=>key(alias)===query))continue;
    if(match)return;
    match=[query,line.slice(i+1).trim()];
  }
  return match;
}

export function answerFor(guide,text,products=[]) {
  if(!guide || !text || text.length>AI_TWIN_LESSON_QUESTION_MAX)return;
  const query=key(text);
  const entry=matchingLesson(guide,query);
  if(!entry || !safe(text) || !staticAnswer(entry[1]))return;
  if(scheduleTopic.test(query) && temporarySchedule(normalizeOrderText(entry[1])))return;
  if(products.length && hasOrderDetails(text,products))return;
  return entry[1];
}
