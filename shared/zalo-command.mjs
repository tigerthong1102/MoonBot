export function zaloSetupCommand(input) {
  if (typeof input!=="string" || input.length > 160 || /[\r\n]/.test(input)) return false;
  const text = input.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("đ", "d")
    .trim().replace(/[.!]+$/, "").replace(/\s+/g, " ");
  const request=text.replace(/^(?:ken|startup ?bot)(?: oi)?[, ]+/, "")
    .replace(/^(?:(?:toi|minh|em|anh|chi) (?:muon|can)|muon|can|lam on|giup (?:toi|minh)|vui long) /,"")
    .replace(/^(?:ken|startup ?bot) /,"")
    .replace(/^(?:hay )?(?:tu dong )?/,"").replace(/(?: (?:nhe|nha|di|voi|a)){1,2}$/,"")
    .replace(/ (?:cho|giup|ho) (?:toi|minh|em|anh|chi)$/,"");
  return /^(?:cai(?: dat)?|ket noi|gan|cam|them|tich hop)(?: (?:cho|giup|ho) (?:toi|minh|em|anh|chi))? (?:(?:startup ?bot|ken|bot) (?:vao|voi|tren|cho) )?zalo(?: bot)?(?: (?:voi|vao|tren|cho)(?: (?:startup ?bot|ken|bot|dien thoai))?)?$/.test(request)
    || /^(?:please )?(?:connect|install|add|set up) (?:startup ?bot (?:to|on|in) )?zalo(?: bot)?(?: to startup ?bot)?$/.test(text)
    || /^(?:conectar|instalar) (?:o )?(?:startupbot (?:ao|no) )?zalo$/.test(text)
    || text === "/zalo";
}

// Match an explicit owner request only. A navigation link may focus a format, never trigger a download.
const reportType=word=>({excel:"xlsx",word:"docx",note:"txt","ghi chu":"txt",xlm:"xml"})[word] || word;
// Preserve a misspelling across navigation. The receiving UI must ask
// before opening the ledger, even though the parser recognizes the alias.
export function zaloExportTarget(input,format) {
  return format==="xml" && /\bxlm\b/i.test(input)?"xlm":format;
}
export function zaloExportQuestion(english) {
  return english?"Did you mean to export an XML file? (I read “XLM” as “XML”.)":
    "Bạn muốn xuất tệp XML phải không? (Mình hiểu “XLM” là “XML”.)";
}
export function zaloReportCommand(input) {
  if (typeof input!=="string" || input.length>120 || /[\r\n]/.test(input)) return;
  const text=input.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replaceAll("đ","d").trim().replace(/[.!]+$/,"").replace(/\s+/g," ");
  const match=/^(?:(?:ken[, ]+)?(?:hay |giup toi )?)(?:xuat|luu) (?:so(?: van hanh)?|bao cao|don(?: hang)?|doanh thu|tong ket|bang ke)(?: tren| cua)? zalo(?: ra| thanh| vao| sang)?(?: file| tep)? (excel|word|ghi chu|note|txt|docx|xlsx|xml|xlm|pdf)(?: cho toi| giup toi| nhe)?$/.exec(text);
  if (match) return reportType(match[1]);
  const en=/^(?:ken[, ]+)?(?:export|save) (?:the )?zalo (?:report|orders|ledger|sales) (?:as|to) (excel|word|note|txt|docx|xlsx|xml|xlm|pdf)$/.exec(text);
  if(en)return reportType(en[1]);
}
export function zaloOrdersCommand(input) {
  if (typeof input!=="string" || input.length>120 || /[\r\n]/.test(input)) return false;
  const text=input.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replaceAll("đ","d").trim().replace(/[.!]+$/,"").replace(/\s+/g," ");
  const work=text.replace(/^ken(?: oi)?[, ]+/,"").replace(/^hom nay /,"").replace(/\?$/,"");
  if(/^(?:please )?(?:show|open|manage|review)(?: my)? zalo (?:orders|tasks)$/.test(work))return true;
  if(/^(?:zalo (?:co )?(?:viec gi can lam|can lam gi|viec can lam|don nao can xu ly)|(?:co )?(?:viec gi can lam|can lam gi|viec can lam|don nao can xu ly)(?: tren)? zalo)$/.test(work)) return true;
  return /^(?:(?:hay|giup toi) )?(?:mo|quan ly|xem|thu)(?: quay)? don(?: hang)?(?: tren| qua)? zalo$/.test(work);
}

const oneDay=86400000;
const localDay=n=>new Date(n+7*3600000).toISOString().slice(0,10);
const pad=n=>String(n).padStart(2,"0");
export function businessPeriod(input="all",now=Date.now()) {
  const today=localDay(now),[y,m]=today.split("-").map(Number);
  const last=new Date(Date.UTC(y,m-2,1)).toISOString().slice(0,7);
  const relative=new Map([["today",today],["yesterday",localDay(now-oneDay)],["month",today.slice(0,7)],
    ["last-month",last],["year",today.slice(0,4)],["last-year",String(y-1)]]);
  const value=relative.get(input) ?? input;
  if(value==="all") return {key:"all",label:"Toàn bộ thời gian",start:0,end:now+1,today};
  if(typeof value!=="string" || !/^20\d\d(?:-\d\d(?:-\d\d)?)?$/.test(value)) return;
  const [year,month=1,day=1]=value.split("-").map(Number);
  const start=Date.UTC(year,month-1,day)-7*3600000;
  if(localDay(start).slice(0,value.length)!==value || start>now) return;
  const end=value.length===10?start+oneDay:Date.UTC(year+(value.length===4?1:0),value.length===4?0:month,1)-7*3600000;
  const label=value.length===10?"Ngày "+pad(day)+"/"+pad(month)+"/"+year:value.length===7?"Tháng "+pad(month)+"/"+year:"Năm "+year;
  return {key:value,label,start,end:Math.min(now+1,end),today};
}

const relativePeriod=new Map([["hom nay","today"],["hom qua","yesterday"],["thang nay","month"],["thang truoc","last-month"],["thang vua roi","last-month"],
    ["nam nay","year"],["nam ngoai","last-year"],["nam truoc","last-year"],["tu truoc den nay","all"],["tat ca","all"],["toan bo","all"]]);

// A short reconciliation question opens one period, with no model or mutation.
// Reject a second date, unknown clauses and requests to contact a customer.
function salesQuestion(text,now){
  const en=/^how much (?:did i (?:sell|collect)|is outstanding|have i (?:sold|collected)) on zalo (today|yesterday|this month|last month|this year|last year)$/.exec(text);
  if(en){
    const period=({"this month":"month","last month":"last-month","this year":"year","last year":"last-year"})[en[1]]??en[1];
    return {period:businessPeriod(period,now).key};
  }
  const vn=text.replace(/(?:^| )(?:tren )?zalo(?= |$)/," ").trim().replace(/ +/g," ");
  const when=/(?:^| )(hom nay|hom qua|thang nay|thang truoc|nam nay|nam ngoai)(?= |$)/.exec(vn);
  if(!when)return;
  const rest=vn.replace(when[0]," ").trim().replace(/ +/g," ");
  const parts=rest.replaceAll("khach con no","con no").split(/ (?:va )?(?=(?:con (?:no|phai thu)|da thu) )/);
  if(parts.length>3 || !parts.every(part=>/^(?:ban(?: duoc)?|thu(?: duoc| ve)?|da thu|con no|con phai thu|doanh thu)(?: la)? (?:bao nhieu|may dong)(?: tien)?$/.test(part)))return;
  return {period:businessPeriod(relativePeriod.get(when[1]),now).key};
}

export function zaloFinanceCommand(input,now=Date.now()) {
  if(typeof input!=="string" || input.length>200 || /[\r\n]/.test(input)) return;
  const text=input.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replaceAll("đ","d").trim()
    .replace(/[,.!?]+$/,"").replace(/[,;:]+/g," ").replace(/\s+/g," ")
    .replace(/^ken(?: oi)? /,"").replace(/^(?:hay |vui long |lam on )/,"")
    .replace(/^(?:cho (?:toi|minh) (?:biet |xem |hoi )?|giup (?:toi|minh) )/,"")
    .replace(/ (?:nhe|giup toi|cho toi|giup minh|cho minh)$/,"");
  // Everyday owner questions open the ledger only. No collections, sends or shift changes.
  const quick=salesQuestion(text,now);
  if(quick)return quick;
  const daily=/^(?:hom nay |zalo hom nay )?(?:ban duoc bao nhieu(?: tien)?|thu duoc bao nhieu(?: tien)?|da thu bao nhieu(?: tien)?|ai con no(?: tien)?|con bao nhieu tien (?:can hoan|thu ho|coc|chua thu)|doi soat cuoi ngay|xem so cuoi ngay)(?: (?:tren )?zalo)?(?: hom nay)?$/.test(text);
  if(daily && /\b(?:zalo|hom nay|cuoi ngay)\b/.test(text))return {period:localDay(now)};
  if(/^(?:who still owes me on zalo|show (?:my )?zalo (?:deposits|refunds|cash on delivery) today)$/.test(text))return {period:localDay(now)};
  const query=/^(?:(?:show|check|summarize|export)(?: my)? )?zalo (?:revenue|sales|receivables|outstanding payments)(?: for)?(?: (today|yesterday|this month|last month|this year|last year|all time|20\d\d(?:-\d\d(?:-\d\d)?)?))?(?: (?:as|to) (excel|word|pdf|txt|xml|xlm|docx|xlsx))?$/.exec(text);
  if(query) {
    const key=({"this month":"month","last month":"last-month","this year":"year","last year":"last-year","all time":"all"})[query[1]] ?? query[1] ?? "all";
    return {period:businessPeriod(key,now)?.key ?? "invalid",format:query[2]?reportType(query[2]):undefined};
  }
  if(!/^(?:zalo |xuat |luu |xem |kiem tra |bao cao |tinh |tong ket |tong hop |thong ke |tong |doanh thu|cong no|khach (?:con )?no|tien (?:da thu|hang)|da thu|con phai thu|hom nay |hom qua |thang |nam )/.test(text)) return;
  let rest=text,format;
  const file=/^(?:xuat|luu) (.+?) (?:ra |vao |thanh |sang )?(?:file |tep )?(excel|word|xlsx|docx|txt|ghi chu|note|pdf|xml|xlm)$/.exec(rest);
  if(file) {
    rest=file[1];format=reportType(file[2]);
  }
  const date=/(?:^| )((?:ngay )?\d{1,2}[/-]\d{1,2}[/-]20\d\d|(?:thang )?\d{1,2}(?:[/-]| nam | )20\d\d|(?:nam )?20\d\d(?:-\d\d(?:-\d\d)?)?|ngay hom nay|ngay hom qua|hom nay|hom qua|thang nay|thang truoc|thang vua roi|nam nay|nam ngoai|nam truoc|tu truoc den nay|tat ca|toan bo|thang \d{1,2})(?= |$)/.exec(rest);
  if(date) rest=rest.replace(date[0]," ").trim().replace(/\s+/g," ");
  rest=rest.replace(/^(?:xem |kiem tra |bao cao |tinh |tong ket |tong hop |thong ke |tong )/,"")
    .replace(/ (?:tren |cua )?zalo\b/,"").replace(/^(?:zalo |tong )/,"")
    .replace(/ (?:la )?(?:bao nhieu|bao nhieu tien|the nao|may tien|duoc bao nhieu)$/,"").replace(/ (?:trong|vao|den|cua|cho|tinh den)$/,"");
  if(!/^(?:doanh thu|tien hang|tien da thu|da thu|cong no|khach (?:con )?no|con phai thu|no phai thu)(?: (?:va )?(?:doanh thu|cong no|tien da thu|da thu|con phai thu))*$/.test(rest) &&
     !(date && /^(?:so|so van hanh|bao cao|don hang|tong ket)$/.test(rest))) return;
  const d=date?.[1]?.replace(/^ngay /,"") || "toan bo";
  let period=relativePeriod.get(d);
  if (!period) {
    const val=d.replace(/^(?:nam|thang) /,"").replace(" nam "," ");
    const fields=val.split(/[ /-]/);
    period=/^20\d\d/.test(val)?val:(fields.length===1?localDay(now).slice(0,4)+"-"+pad(val):fields.reverse().map(pad).join("-"));
  }
  return {period:businessPeriod(period,now)?.key ?? "invalid",format};
}

// The bot can request a preview with only an order ID and the recipient's role.
// Never pass the conversation, credentials or customer directory to a model.
export function slipRequest(value) {
  if(typeof value!=="string" || value.length>130 || /[\r\n]/.test(value))return;
  const q=value.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replaceAll("đ","d")
    .trim().replace(/\s+/g," ").replace(/^ken(?: oi)?[, ]+/,"").replace(/[.!]$/,"");
  const m=/^(?:(?:soan|tao|chia se|gui|chuyen tiep) (?:phieu|don)(?: zalo)?|(?:draft|prepare|share|send) (?:zalo )?(?:slip|order)) (dh\d{3,9})(?: (?:cho|for|to) (khach|khach hang|bep|kho|shipper|tai xe|customer|kitchen|warehouse|driver))?(?: (?:qua |tren )?zalo)?$/.exec(q);
  if(!m)return;
  const role=({bep:"kitchen",kho:"kitchen",kitchen:"kitchen",warehouse:"kitchen",shipper:"driver","tai xe":"driver",driver:"driver"})[m[2]] ?? "customer";
  return {order:m[1].toUpperCase(),role};
}
