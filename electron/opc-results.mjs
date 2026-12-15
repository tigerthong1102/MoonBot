import {outsideBusinessLabel} from "../apps/ai-pilot/opc-roles.js";
import {salesActionsFor,specialistText} from "./opc-choices.mjs";
export function calendarDate(value) {
  const dates=value.matchAll(/\b(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/]\d{1,2}(?:[-/]\d{2,4})?)\b|ngày\s+\d{1,2}\s+tháng\s+\d/giu);
  for (const match of dates) {
    if (match[0]!=="24/7" || /(?:ngày|vào|trước|hạn|lúc|\bby|\bon|\buntil|\bdate|\bdeadline)\s*:?\s*$/iu.test(value.slice(0,match.index))) return true;
  }
  return false;
}


export function financeReview(fields,answer,warnings) {
  const t=specialistText(fields.locale);
  const truth=t("kenGoal.financeNet",{net:fields.net});
  const entry=fields.entries.find(item=>item.category===answer.basis);
  const question=answer.deliverable.trim();
  if (/[\p{N}$€₫%]/u.test(question)) warnings.push("amount");
  const incoming=fields.direction==="in";
  const valid=incoming?question==="payment":["invoice","receipt"].includes(question);
  if (!entry || !valid) warnings.push("unverified_reference");
  const evidence=incoming?t("kenGoal.financePayment"):
    question==="invoice"?t("kenGoal.financeInvoice"):t("kenGoal.financeReceipt");
  answer.deliverable=truth+(warnings.length?"":"\n"+evidence);
  answer.basis=entry?t("kenGoal.cash."+entry.category)+" · "+entry.amount:t("kenGoal.financeLedger");
  answer.next=incoming?t("kenGoal.financeDeposit"):t("kenGoal.financeCategory");
}

const currency=String.raw`(?:(?:[a-z]{1,3})?\p{Sc}|\b(?:USD|EUR|VND)(?!\p{L}))`;
const amount=String.raw`[-+−]?\p{Nd}+(?:[.,]\p{Nd}+)*(?:[ \t‐‑–-]*(?:thousand|million|billion|nghìn|ngàn|triệu|tỷ|tỉ|[kmb])(?!\p{L}))?`;
const moneyPattern=new RegExp(String.raw`[-+−]?${currency}[ \t]*${amount}|${amount}[ \t]*(?:\p{Sc}|(?:USD|EUR|VND|đồng|đ)(?!\p{L}))`,"giu");
const quantityPattern=/[-+−]?\p{Nd}+(?:[.,]\p{Nd}+)*(?:[ \t]*[%‰]|[ \t‐‑–-]*(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?|giây|phút|giờ|ngày|tuần|tháng|năm)(?!\p{L}))?/giu;

const figurePattern=new RegExp(moneyPattern.source+"|"+quantityPattern.source,"giu");
const normalizeFigure=n=>n.toLowerCase().replace(/[ \t]/gu,"").replace("−","-")
  .replace(/(\p{Nd})[‐‑–-]?(second|minute|hour|day|week|month|year)s?$/u,"$1$2");

function figures(text) {
  let next=1;
  const prose=text.normalize("NFKC").replace(/^[ \t]*([1-9]\d?)[.)][ \t]+(?=\S)/gmu,
    (marker,n)=>{
      if (Number(n)!==next) return marker;
      next++;
      return "";
    });
  return (prose.match(figurePattern)??[]).map(normalizeFigure);
}

export function unsupportedFigure(value,sources) {
  const supplied=new Set(sources.filter(text=>typeof text==="string").flatMap(figures));
  return figures(value).some(n=>!supplied.has(n));
}

function outsideLocation(value,location) {
  if (!location) return value;
  let text=value.normalize("NFKC").toLowerCase();
  for (const field of ["country","state","city","form","operates"]) {
    const label=location[field]?.normalize("NFKC").toLowerCase().trim();
    if (!label || !/\p{L}/u.test(label) || !/\p{Nd}/u.test(label)) continue;
    text=text.replaceAll(label,(match,index,input)=>{
      const left=input.slice(0,index),right=input.slice(index+match.length);
      return /[\p{L}\p{N}]$/u.test(left) || /^[\p{L}\p{N}]|^[.,]\d/u.test(right)?match:" ";
    });
  }
  return text;
}

function changedWeekdayBoundary(answer, request) {
  if (!request) return false;
  function* mentions(text) {
    const normalized = text.normalize("NFC").toLowerCase().replace(/[^\S\n]+/gu," ");
    const weekdays = /(?<![\p{L}\p{N}])(?:(before|after|trước|sau) )?(thứ (?:hai|ba|tư|năm|sáu|bảy|[2-7])|chủ nhật|(?:mon|tues|wednes|thurs|fri|satur|sun)day)(?![\p{L}\p{N}])/gu;
    let start = 0;
    for (const match of normalized.matchAll(weekdays)) {
      const task = normalized.slice(start,match.index).split(/[;.!?,\n]|(?:^| )(?:and|then|và|rồi) /u).at(-1)
        .trim().replace(/^(?:correction|update|đính chính|cập nhật)[: ]+/u,"").replace(/ (?:on|by|vào)$/u,"");
      yield {task, edge:match[1] ?? "", day:match[2]};
      start = match.index + match[0].length;
    }
  }
  const supplied = new Map();
  for (const {task,edge,day} of mentions(request)) {
    if (!supplied.has(day)) supplied.set(day,new Map());
    supplied.get(day).set(task,edge);
  }
  for (const {task,edge,day} of mentions(answer)) {
    const tasks = supplied.get(day);
    if (!tasks) continue;
    if (tasks.has(task) ? tasks.get(task)!==edge : [...tasks.values()].some(boundary=>boundary!==edge)) return true;
  }
  return false;
}

export function unrequestedN8n(value,goal,product,businessType) {
  return /n8n/i.test(value) && !/n8n/i.test(goal+" "+product) &&
    /n8n/i.test(outsideBusinessLabel(value,businessType));
}

export function reviewAdvice({answer},vi,offer,goal,profile,outcome,ownerRequest=goal,location,{allowBudget=true,businessType}={}) {
  const sources=outcome?[]:[goal,profile.product,profile.audience];
  const unsupported=value=>offer(value) || changedWeekdayBoundary(value,ownerRequest) || unsupportedFigure(outsideBusinessLabel(outcome?value:outsideLocation(value,location),businessType),sources) || /(?:…|\.{3})\s*$/u.test(value);
  const commercialClaim=/(?:^|[^\p{L}])(?:offer(?:ing|ed|s)?|charg(?:e|es|ed|ing)|quot(?:e|es|ed|ing)|sell(?:s|ing)?|sold|pric(?:e|es|ed|ing)|revenue|profit|doanh thu|lợi nhuận|bán|báo giá|chào giá|thu phí|giá bán)(?!\p{L})/iu;
  const budgets=new Set(allowBudget && !outcome && ownerRequest && !commercialClaim.test(answer)?figures(ownerRequest):[]);
  const summary=reviewNarrative({decision:answer},vi,unsupported,goal,profile,{checkedPercentages:true,budgets,ownerRequest,businessType});
  if (summary.replaced) summary.decision=vi?
    "Ken đã ẩn câu trả lời vì chưa thể xác minh nội dung. Hãy bổ sung dữ kiện hoặc yêu cầu Ken so sánh các phương án bằng lời.":
    "Ken hid this answer because it could not be verified. Add supporting facts or ask for a qualitative comparison.";
  return summary;
}

function requestsRecords(value) {
  const text=value.normalize("NFKC").toLowerCase()
    .replace(/\b(?:does|do|did|can|will|would|could|may|might) not provide\b|\b(?:doesn't|don't|didn't|cannot|can't) provide\b|(?:không|chưa) cung cấp/gu," ");
  return /\b(?:upload|share|send|attach|forward|submit|email|paste|provide)\b|(?:^|[^\p{L}])(?:gửi|đính kèm|tải lên|chia sẻ|cung cấp|chuyển tiếp|dán|nộp)(?!\p{L})/u.test(text) &&
    /\b(?:records?|receipts?|invoices?|ledgers?|documents?|files?|statements?|copies|copy|screenshots?|figures|it|them|these|those)\b|chứng từ|sổ sách|sổ (?:cái|gốc|quỹ)|hoá đơn|hóa đơn|biên lai|thu chi|bản sao|tài liệu|tệp|sao kê|số liệu|dữ liệu|hồ sơ|ảnh chụp|chúng|cho tôi/u.test(text);
}

export function reviewSummary(summary,vi,offer,goal,profile,roles,businessType) {
  const actions=salesActionsFor(roles,profile.quote);
  if (actions) return actions.resolve(summary,profile.locale??(vi?"vi":"en"));
  return reviewNarrative(summary,vi,offer,goal,profile,{roles,businessType});
}

export function reviewNarrative(summary,vi,offer,goal,{product,customer,name,locale},{checkedPercentages=false,budgets,ownerRequest,businessType,roles=[]}={}) {
  const replaced=[];
  const t=specialistText(locale??(vi?"vi":"en"));
  const fallback={
    decision:t("kenGoal.fallbackDecision"),
    risks:t("kenGoal.fallbackRisks"),
    next:t("kenGoal.fallbackNext"),
  };
  const buyer=customer?.normalize("NFC").toLowerCase();
  const company=name?.normalize("NFC").toLowerCase();
  const words=value=>value.split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(" ");
  const namesBuyer=text=>buyer && words(buyer) && (" "+words(text)+" ").includes(" "+words(buyer)+" ");
  const requested=ownerRequest && namesBuyer(ownerRequest.normalize("NFC").toLowerCase());
  for (const [key,value] of Object.entries(summary)) {
    const lower=value.normalize("NFC").toLowerCase();
    const withoutCompany=company && company!==buyer?lower.replaceAll(company," "):lower;
    const mentionsCustomer=!requested && namesBuyer(withoutCompany);
    const checked=budgets?.size?value.normalize("NFKC").replace(moneyPattern,
      token=>budgets.has(normalizeFigure(token))?" ":token):value;
    const amounts=checkedPercentages?checked.normalize("NFKC").replace(/(\p{Nd})[ \t]*%/gu,"$1"):checked;
    if ((roles.includes("finance") && requestsRecords(value)) || mentionsCustomer || /verifiedQuote|needsRevision/i.test(value) || offer(value) || calendarDate(value) || unrequestedN8n(value,goal,product,businessType) ||
        amounts.search(moneyPattern)>=0 || /[$€₫%]|\b(?:USD|EUR|VND)\b|\d\s*(?:triệu|đồng)/iu.test(amounts)) {
      replaced.push(key);
      summary[key]=fallback[key];
    }
  }
  return replaced.length?{...summary,replaced}:summary;
}

export function reviewInput({key,exact,deliverable,basis,warnings,topic,pending,otherChecks,ownerRevision,proposedTest}) {
  const notice=warnings?.length?{needsRevision:warnings}:{};
  if (key==="operations" && proposedTest && !warnings?.length) return {key,proposedTest};
  if (key==="draft" && ownerRevision && !warnings?.length) return {key,deliverable,ownerRevision};
  if (key==="sales") return {key,...notice,...(!warnings?.length && topic && pending?{topic,pending,...(otherChecks?.length?{otherChecks}:{})}:{}),...(exact?{verifiedQuote:exact}:{})};
  // Never include reconciled amounts or locally rendered finance prose in the CEO prompt.
  if (key==="finance") return {key,...notice,separateReview:true};
  return warnings?.length?{key,...notice}:{key,deliverable,basis};
}
