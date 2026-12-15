import {references,validTitle,nation} from "./opc-place.js";
import {Fault} from "../apps/ai-pilot/ledger.mjs";

async function readAuthority(http,{id,url},signal,form) {
  const base={url,id,at:Date.now()};
  try {
    const response=await http(url,{redirect:"error",credentials:"omit",signal:AbortSignal.any([signal,AbortSignal.timeout(10000)])});
    if (response.status!==200 || !response.headers.get("content-type")?.includes("text/html")) return base;
    const chunks=[];
    let size=0;
    for await (const part of response.body) {
      size+=part.length;
      if (size>2500000) return base;
      chunks.push(part);
    }
    const html=Buffer.concat(chunks).toString().replace(/&#(\d{1,5});/g,(_,n)=>String.fromCharCode(Number(n)));
    const title=html.match(/<title[^>]*>([^<]{1,700})<\/title>/i)?.[1].trim();
    if (!title || !validTitle(id,title)) return base;
    const text=html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi," ").replace(/<[^>]+>/g," ").replace(/\s+/g," ");
    const marker={
      vn:/hộ kinh doanh/iu.test(form)?/Điều \d+\. Hồ sơ đăng ký hộ kinh doanh qua mạng thông tin điện tử/iu:/Điều \d+\. Hồ sơ đăng ký doanh nghiệp tư nhân, công ty hợp danh, công ty trách nhiệm hữu hạn, công ty cổ phần/iu,
      us:/The most common forms of business are [^.]{1,155}\./i,
      ca:/\bllc\b/i.test(form)?/A California LLC [^.]{1,145}\./i:null,
    }[id];
    return {...base,title:title.slice(0,210),excerpt:marker?text.match(marker)?.[0]:undefined};
  } catch { return base; }
}

export async function companyLocation(body,http,signal) {
  const formation=body.place?.formation??"unknown";
  if (!["unknown","registered","planned"].includes(formation)) throw new Fault(400,"opc_invalid");
  const values={formation};
  for (const key of ["country","state","city","form","operates"]) {
    const v=body.place?.[key];
    if (typeof v!=="string" || !v.trim() || v.length>90 || /[\p{Cc}\p{Cf}]/u.test(v)) throw new Fault(400,"opc_invalid");
    values[key]=v.trim().normalize("NFC");
  }
  const evidence=body.lookup===true?await Promise.all(references(values).map(source=>readAuthority(http,source,signal,values.form))):[];
  if (signal.aborted) throw new Fault(409,"opc_locked");
  return {...values,evidence};
}

export function localBrief(location,vi) {
  if (!location) return;
  const fresh=location.evidence.filter(row=>row.title && Date.now()-row.at<86400000 && row.at<=Date.now());
  const scope=nation(location.country);
  const check=scope==="VN"?(vi?"Đối chiếu loại hình với thủ tục đăng ký tại địa phương và nơi hoạt động.":"Check the chosen form against registration procedures at both locations."):
    scope==="US"?(vi?"Kiểm tra riêng hồ sơ thành lập tại bang, phân loại thuế và thủ tục tại thành phố hoạt động.":"Check state formation, tax classification and local operating requirements separately."):
    (vi?"Xin nguồn chính thức tại nơi đăng ký và nơi hoạt động trước khi kết luận.":"Request official formation and operating sources before drawing conclusions.");
  return {formation:location.formation,country:location.country,state:location.state,city:location.city,form:location.form,operates:location.operates,
    sources:fresh.map(({title,excerpt})=>({title,excerpt})),check};
}

export function requiresLocalReview(value) {
  const text=value.normalize("NFKC").replace(/\s+/gu," ");
  const formation=/\b(?:incorporate|register (?:a |the |your )?(?:company|business|corporation|llc)|form an? (?:llc|company))\b|(?:khởi tạo|đăng ký|thành lập|mở) (?:một )?(?:công ty|doanh nghiệp|hộ kinh doanh)/iu;
  const rules=/\b(?:filing fees?|filing deadlines?|business licen[sc]es?|permits?|registration (?:fees?|deadlines?)|tax(?:es|ation)?|statutes?|regulations?|legal requirements?)\b|(?:^|[^\p{L}])(?:lệ phí|thuế|giấy phép|quy định|pháp luật|thời hạn (?:nộp|đăng ký)|phí đăng ký)(?!\p{L})/iu;
  const obligation=/\b(?:must|requires?|required|mandatory|exempt|prohibited|legally)\b|(?:^|[^\p{L}])(?:phải|bắt buộc|miễn|cấm|yêu cầu)(?!\p{L})/iu;
  const filing=/\b(?:filings?|register|registration|licen[sc]e|comply)\b|đăng ký|nộp hồ sơ|kê khai|tuân thủ/iu;
  const legalFile=/\bfile\b/iu.test(text) && /\b(?:articles of (?:incorporation|organization)|annual reports?|file (?:an? |the |your )?(?:annual )?returns?|authorit(?:y|ies)|(?:with|to) (?:the )?(?:state|county|government)|registrar|secretary of state|incorporation|courts?|legal|laws?|llc|corporations?)\b/iu.test(text);
  if (formation.test(text) || (obligation.test(text) && (filing.test(text) || legalFile))) return true;
  if (!rules.test(text)) return false;
  const verification=/^(?:check|verify|confirm|ask|kiểm tra|xác minh|đối chiếu|hỏi) [^.!?;:]+[.?]?$/iu;
  return !verification.test(text) || obligation.test(text) || /[\p{N}\p{Sc}]|\b(?:pay|obtain|submit|due|owes?|is|are)\b|nộp|đóng/iu.test(text);
}
