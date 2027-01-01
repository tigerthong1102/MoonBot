import {ambiguousCurrencyWord} from "./ken-arithmetic.mjs";
const scale="nghìn|ngàn|triệu|tỷ|tỉ|thousand|million|billion|trillion|[kmb]";
const unit="đồng|vnd|vnđ|usd|eur|gbp|jpy|dollars?|euros?|giờ|ngày|tuần|tháng|năm|hours?|days?|weeks?|months?|years?|h";
const number=/[+\-−]?[ \t]?(?:(?:\p{Sc}|usd|eur|vnd|vnđ|gbp|jpy)[ \t]?)?[+\-−]?[ \t]?[.,]?\p{Nd}+(?:[.,]\p{Nd}+)*/u;
const suffix=String.raw`(?:[ \t]?(?:${scale})(?!\p{L}))?(?:[ \t]?(?:[%‰\p{Sc}]|(?:${unit})(?!\p{L})))?`;
const writtenFigure=new RegExp(number.source+suffix,"giu");
export function normalizeFigures(text) {
  return text.normalize("NFKC").toLowerCase().replace(/[ \t]+/gu," ").replace(/−/gu,"-")
    .replace(/([0-9])[ ‐‑-](hour|day|week|month|year)s?(?![\p{L}\p{N}])/gu,"$1 $2s");
}
export function figures(text) {
  return (normalizeFigures(text).match(writtenFigure) ?? []).map(value=>value.replaceAll(" ",""));
}
const currencyCodes=new Set(Intl.supportedValuesOf?.("currency") ?? []);
const conflictingUnits=/(?<!\p{L})(?:nghìn|ngàn|triệu|tỷ|tỉ|thousands?|millions?|billions?|trillions?|dollars?|euros?|pounds?|yen|yên nhật|vnđ|yuan|renminbi|rmb|rupees?|francs?|pesos?|baht|nhân dân tệ|tệ|đô la|bảng anh|credits?|points?|tokens?|shares?|miles?|usdt|usdc|btc|eth|tín dụng|điểm|cổ phiếu|đơn vị)(?!\p{L})|\p{Sc}|\d\s*đồng/iu;
function singleDenomination(context,code) {
  if (!currencyCodes.size || conflictingUnits.test(context)) return false;
  if (/\b(?:invoice|vendor|supplier|seller|customer|order|prices?|quotes?) (?:uses?|accepts?|denominated in|payable in)\b/iu.test(context)) return false;
  if (/(?<!\p{L})(?:prices?|amounts?|fees?|costs?|rates?|paid|quoted|priced|measured|denominated|invoiced|billed|payable)\s+(?:(?:are|is|all)\s+)*in\s+\p{L}|(?:tính|ghi|báo giá) bằng|(?:currency|currencies|loại tiền)\s*(?:[:=]|(?:is|are|was|will be|là)(?![\p{L}\p{M}\p{N}]))/iu.test(context)) return false;
  if (/(?:\d\s*|\bin\s+|\bkorean\s+)won(?!\p{L})|(?<!\p{L})won\s*\d/iu.test(context)) return false;
  for (const match of context.matchAll(/(?<!\p{L})[a-z]{3}(?!\p{L})/giu)) {
    const token=match[0];
    if (token.toLowerCase()===code || !currencyCodes.has(token.toUpperCase())) continue;
    // Context distinguishes common words and names from ISO codes.
    if (token!==token.toUpperCase() && ambiguousCurrencyWord(token) &&
        !/(?:\d|\bin|\buse|\buses|\bcurrency[:=]?|\bpricing|\bquote[ds]?)\s*$/iu.test(context.slice(0,match.index)) &&
        !/^\s*\d/u.test(context.slice(match.index+3))) continue;
    return false;
  }
  return true;
}

// A figure inferred from the opening denomination keeps its financial role.
// Require evidence for each mention, even if the same number appears twice.
function amountRole(before,after) {
  const left=before.replace(/ (?:is|of|là)$/u,"");
  if (/(?<!\p{L})(?:payroll costs?|chi phí lương)$/u.test(left)) return "payroll";
  if (/(?<!\p{L})(?:costs?|spend|chi phí|thanh toán)$/u.test(left) || /^ (?:costs?|chi phí)(?!\p{L})/u.test(after)) return "cost";
  if (/(?<!\p{L})(?:payroll|lương)$/u.test(left) || /^ (?:payroll|lương)(?!\p{L})/u.test(after)) return "payroll";
  if (/(?<!\p{L})(?:floor|dự phòng)$/u.test(left) || /^ (?:floor|cash floor|dự phòng)(?!\p{L})/u.test(after)) return "floor";
  if (/(?<!\p{L})(?:deposit|đặt cọc)$/u.test(left) || /^ (?:deposit|đặt cọc)(?!\p{L})/u.test(after)) return "deposit";
  if (/(?<!\p{L})(?:pays|wait for|receive)$/u.test(left)) return "payout";
  if (/^ (?:restricted|bị phong tỏa)(?!\p{L})/u.test(after)) return "restricted";
}
function sharedCashAmounts(facts,statement) {
  const text=normalizeFigures(statement).trim();
  const code=/^(usd|eur|gbp|jpy|vnd) [0-9]+(?:[.,][0-9]+)? (?:cash|balance|budget|tiền mặt)(?!\p{L})/u.exec(text)?.[1];
  const aliases=new Set();
  if (!code || /[\r\n\p{Zl}\p{Zp}]/u.test(text) || !singleDenomination(facts.normalize("NFKC"),code)) return aliases;
  for (const match of text.matchAll(writtenFigure)) {
    const value=match[0].trim();
    if (!/^[0-9]+(?:[.,][0-9]+)?$/u.test(value)) continue;
    const before=text.slice(0,match.index).trimEnd();
    const after=text.slice(match.index+match[0].length);
    const end=/^(?: (?:now|today|tomorrow))?(?:$|[.!?,;](?!\p{N}))/u.test(after);
    const money=/(?<!\p{L})(?:costs?|payroll|cash floor|deposit of|chi phí|lương|dự phòng|đặt cọc)$/u.test(before);
    const payout=/(?<!\p{L})pays$/u.test(before) && (end || /^ in \d+ (?:days|weeks|months|years)(?:$|[.!?,;](?!\p{N}))/u.test(after));
    const floor=/(?<!\p{L})(?:cash|payroll) \d+(?:[.,]\d+)?(?: today| tomorrow)?, floor$/u.test(before) && end;
    const deposit=/(?<!\p{L})deposit of$/u.test(before) && /^ is (?:only )?(?:a screenshot|unverified|pending|unconfirmed)(?:$|[.!?,;])/u.test(after);
    const restricted=/(?:cash|balance|tiền mặt) (?:incl|including|trong đó)$/u.test(before) &&
      /^ (?:restricted(?: funds)?|bị phong tỏa)(?:$|[.,;!])/u.test(after);
    if ((money && end) || payout || floor || deposit || restricted) {
      const role=amountRole(before,after);
      if (role) aliases.add(code+value+":"+role);
    }
  }
  return aliases;
}
// Bind explicit amounts as well as inferred ones. An option's price cannot
// be justified by a different option's price elsewhere in the same brief.
function moneyReferences(text) {
  const refs=[];
  for (const match of normalizeFigures(text).replace(/\*{1,2}|__|`/gu,"").matchAll(writtenFigure)) {
    const value=match[0].replaceAll(" ","");
    const before=match.input.slice(Math.max(0,match.index-120),match.index).trimEnd();
    const after=match.input.slice(match.index+match[0].length,match.index+match[0].length+100);
    const role=amountRole(before,after);
    const label=/(?:^|[^\p{L}\p{N}_-])([\p{L}\p{N}_-]+)(?: (?:order|option|plan))? (?:costs?|pays)$/u.exec(before)?.[1];
    const subject=label && !/^(?:it|that|the|this|an|order|buyer|customer|plan|option)$/u.test(label) ? label : undefined;
    refs.push({value,role,subject});
  }
  return refs;
}
export function hasNewFigure(goal,reply,statement) {
  const source=figures(goal);
  const allowed=new Set(source);
  for (const value of source) {
    if (/(?:nghìn|ngàn|triệu|tỷ|tỉ)đồng$/u.test(value)) allowed.add(value.slice(0,-4));
  }
  const prose=reply.replace(/^[ \t]*(?:[1-5][.)]|(?:step|bước)[ \t]+[1-5][.):])[ \t]+/gimu,"");
  const proposed=moneyReferences(prose);
  const inferred=proposed.some(({value})=>!allowed.has(value));
  const aliases=inferred || proposed.some(({value})=>/^[a-z]{3}\d/u.test(value)) ? sharedCashAmounts(goal,statement) : new Set();
  if (inferred && (!aliases.size || conflictingUnits.test(prose))) return true;
  const roles=new Map(), bySubject=new Map();
  for (const {value,role,subject} of moneyReferences(statement)) {
    if (!role) continue;
    if (!roles.has(value)) roles.set(value,new Set());
    roles.get(value).add(role);
    if (!subject) continue;
    const key=subject+":"+role;
    if (!bySubject.has(key)) bySubject.set(key,new Set());
    bySubject.get(key).add(value);
  }
  for (const {value,role,subject} of proposed) {
    const implicit=!allowed.has(value);
    if (implicit && (!role || !aliases.has(value+":"+role))) return true;
    const raw=implicit ? value.slice(3) : value;
    if (role && roles.has(raw) && !roles.get(raw).has(role)) return true;
    const prices=subject && bySubject.get(subject+":"+role);
    if (prices && !prices.has(raw)) {
      // A different option can explicitly use the exact same amount as
      // this option's inherited price. Resolve the latter independently.
      if (implicit || !prices.has(value.slice(3)) || !aliases.has(value+":"+role) || conflictingUnits.test(prose)) return true;
    }
  }
  return false;
}
