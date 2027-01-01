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
// Strip balanced emphasis, including currency and scale suffixes. Operators and
// underscores inside a number or identifier must not join two figures.
function evidenceText(text) {
  return normalizeFigures(text).replace(/(\*\*|__|\*|_|\x60)([^\n]{1,200}?)\1/gu,(original,mark,inside,index,source)=>{
    const left=source[index-1]??"", right=source[index+original.length]??"";
    if (/\d/u.test(left) && /^\d/u.test(inside) || /\d/u.test(right) && /\d$/u.test(inside)) return original;
    if (mark.includes("_") && /[\p{L}\p{N}]/u.test(left) && /^[\p{L}\p{N}]/u.test(inside)) return original;
    return inside;
  });
}
export function figures(text) {
  return (evidenceText(text).match(writtenFigure) ?? []).map(value=>value.replaceAll(" ",""));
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
        !/(?:\d|\bin|\buse|\buses|\bcurrency(?: for (?:prices?|costs?|orders?))?|\bpricing|\bquote[ds]?)\s*[:=]?\s*[([]?\s*$/iu.test(context.slice(0,match.index)) &&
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
  const text=evidenceText(statement).trim();
  const code=/^(usd|eur|gbp|jpy|vnd) [0-9]+(?:[.,][0-9]+)? (?:cash|balance|budget|tiền mặt)(?!\p{L})/u.exec(text)?.[1];
  const aliases=new Map();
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
      if (role) aliases.set(match.index,code+value);
    }
  }
  return aliases;
}
// Bind explicit amounts as well as inferred ones. An option's price cannot
// be justified by a different option's price elsewhere in the same brief.
function moneyReferences(text) {
  const refs=[];
  for (const match of evidenceText(text).trim().matchAll(writtenFigure)) {
    const value=match[0].replaceAll(" ","");
    const before=match.input.slice(Math.max(0,match.index-120),match.index).trimEnd();
    const after=match.input.slice(match.index+match[0].length,match.index+match[0].length+100);
    const role=amountRole(before,after);
    const label=/(?:^|[^\p{L}\p{N}_-])([\p{L}\p{N}_-]+)(?: (?:order|option|plan))? (?:costs?|pays)$/u.exec(before)?.[1];
    const subject=label && !/^(?:it|that|the|this|an|order|buyer|customer|plan|option)$/u.test(label) ? label : undefined;
    refs.push({value,role,subject,index:match.index,after});
  }
  return refs;
}
// A reply can copy every amount correctly and still reverse the ranking.
// Compare direct claims only, on a common stated basis. A separate discount,
// exchange rate or longer horizon needs its own evidence.
const billingUnits=new Map([
  ["monthly","month"],["mo","month"],["months","month"],["tháng","month"],
  ["quarterly","quarter"],["qtr","quarter"],["quarters","quarter"],
  ["yearly","year"],["annually","year"],["annual","year"],["yr","year"],["annum","year"],["years","year"],["năm","year"],
  ["daily","day"],["days","day"],["ngày","day"],["weekly","week"],["weeks","week"],["wk","week"],["tuần","week"],
  ["one-time","once"],["one-off","once"],
]);
// Keep the complete denominator for restatements. Only collapse a calendar
// cycle when comparing like quantities, e.g. per user per year vs user/month.
function priceUnit(after,value) {
  // "$14 CAD per month" still has a billing cycle. Strip a locally
  // qualified symbol only for the unit parser. Keep it for currency checks.
  if (/^[$¥]/u.test(value)) after=after.replace(/^ *[a-z]{3}\b/u, word=>
    currencyCodes.has(word.trim().toUpperCase()) && !ambiguousCurrencyWord(word.trim()) ? "" : word);
  const units=[];
  let rest=after.replace(/^ once (?=(?:a|an|per|each) )/u," ");
  while (rest) {
    const quantity=/^ *(?:per |each |\/ *)(\d+)(?![\p{L}\d]|[.,]\d)(?: (?!and\b|or\b|but\b|per\b|each\b|vs\b|versus\b)(?:calendar )?([\p{L}-]+))?/u.exec(rest);
    const simple=/^ *(?:(?:per |an? |each |\/ *)(?:calendar )?([\p{L}-]+)|(monthly|quarterly|yearly|annually|daily|weekly|once|one-time|one-off))(?!\p{L})/u.exec(rest);
    const match=quantity??simple;
    if (!match) break;
    const name=quantity ? (quantity[2]??"unit") : (match[1]??match[2]);
    units.push((quantity ? quantity[1]+" " : "")+(billingUnits.get(name)??name));
    rest=rest.slice(match[0].length);
  }
  return units.sort().join("/");
}
function quoteCurrency(symbol,after,context) {
  if (symbol!=="$" && symbol!=="¥") return ({"€":"eur","£":"gbp","₫":"vnd"})[symbol]??symbol;
  // Prefer the denomination on the price itself. A budget elsewhere in the
  // brief cannot change it. Unqualified symbols with competing meanings are
  // not a basis for comparing ISO amounts.
  const explicit=/^ *([a-z]{3})\b/u.exec(after)?.[1];
  if (explicit && currencyCodes.has(explicit.toUpperCase()) && !ambiguousCurrencyWord(explicit)) return explicit;
  if (symbol==="$") return /\b(?:cad|aud|sgd|hkd|nzd|twd|mxn|ars|clp|bzd|bbd|bsd|jmd|nad|bnd|xcd)\b/iu.test(context) ? undefined : "usd";
  return /\b(?:cny|rmb|yuan)\b/iu.test(context) ? undefined : "jpy";
}
function quotedPrice(raw,unit,after,context) {
  const amount=/^(usd|eur|gbp|jpy|vnd|[$€£₫¥])(\d{1,12}(?:[.,]\d{1,2})?)$/u.exec(
    raw.replace(/^(\d+(?:[.,]\d+)?)(usd|eur|gbp|jpy|vnd|[$€£₫¥])$/u,"$2$1"));
  if (!amount) return;
  const currency=quoteCurrency(amount[1],after,context);
  if (!currency) return;
  // Keep exact integer ratios. Never compare a price per 100 with the
  // sticker price per 1000, or approximate days in a calendar month.
  let value=BigInt(Math.round(Number(amount[2].replace(",","."))*100)), divisor=1n;
  const parts=[];
  for (const term of unit.split("/")) {
    const [count,name]=term.includes(" ") ? term.split(" ") : ["1",term];
    divisor*=BigInt(count);
    if (divisor===0n) return;
    if (name==="month" || name==="quarter" || name==="year") {
      parts.push("year");
      value*=name==="month"?12n:name==="quarter"?4n:1n;
    } else if (name==="day" || name==="week") {
      parts.push("week");
      if (name==="day") value*=7n;
    } else parts.push(name||"once");
  }
  return {currency,basis:parts.sort().join("/"),value,divisor};
}
function contradictsPrice(text,bySubject) {
  const claims=evidenceText(text).split(/[;!。\n]|\.(?=\s|$)/u);
  const price=label=>bySubject.get(label);
  for (const clause of claims) {
    const m=/^(?:(?:the )?(?:order|option|plan) )?([\p{L}\p{N}_-]+) (?:(?:is|costs) (cheaper|less|less expensive|more expensive|more)|((?:rẻ|đắt) hơn))(?: (?:than |so với )?(?:(?:order|option|plan) )?([\p{L}\p{N}_-]+))?$/u.exec(clause.trim());
    if (!m) continue;
    const a=price(m[1]);
    if (!a) continue;
    let other=m[4];
    if (!other) {
      const keys=Array.from(bySubject.keys()).filter(key=>key!==m[1]);
      if (keys.length!==1) continue;
      other=keys[0];
    }
    const b=price(other);
    if (!b || a.currency!==b.currency || a.basis!==b.basis) continue;
    const higher=/^(?:more|đắt)/u.test(m[2] || m[3]);
    if (higher ? a.value*b.divisor<=b.value*a.divisor : a.value*b.divisor>=b.value*a.divisor) return true;
  }
  return false;
}

export function hasNewFigure(goal,reply,statement) {
  const source=figures(goal);
  const allowed=new Set(source);
  for (const value of source) {
    if (/(?:nghìn|ngàn|triệu|tỷ|tỉ)đồng$/u.test(value)) allowed.add(value.slice(0,-4));
  }
  const prose=reply.replace(/^[ \t]*(?:[1-5][.)]|(?:step|bước)[ \t]+[1-5][.):])[ \t]+/gimu,"");
  const proposed=moneyReferences(prose);
  // Enrich the exact occurrence that inherited the currency. A duration
  // cannot become a price because it shares a numeral with another order.
  const aliases=sharedCashAmounts(goal,statement);
  const roles=new Map(), bySubject=new Map(), prices=new Map(), terms=new Map();
  function record(map,key,value) {
    if (!map.has(key)) map.set(key,new Set());
    map.get(key).add(value);
  }
  const inherited=new Set();
  for (const {value,role,subject,index,after} of moneyReferences(statement)) {
    if (!role) continue;
    const alias=aliases.get(index);
    record(roles,value,role);
    if (alias) {
      record(roles,alias,role);
      inherited.add(alias+":"+role);
    }
    if (!subject) continue;
    const key=subject+":"+role;
    record(bySubject,key,value);
    if (alias) record(bySubject,key,alias);
    // Multiple quotes for one option need clarification, not a guess.
    if (role==="cost") {
      const unit=priceUnit(after,value);
      record(terms,key+":"+value,unit);
      if (alias) record(terms,key+":"+alias,unit);
      const price=quotedPrice(alias ?? value,unit,after,goal);
      const prior=prices.get(subject);
      if (!prices.has(subject)) prices.set(subject,price);
      else if (!price || prior?.currency!==price.currency || prior.basis!==price.basis || prior.value*price.divisor!==price.value*prior.divisor)
        prices.set(subject,undefined);
    }
  }
  for (const {value,role,subject,after} of proposed) {
    if (!allowed.has(value) && (!role || !inherited.has(value+":"+role) || conflictingUnits.test(prose))) return true;
    if (role && roles.has(value) && !roles.get(value).has(role)) return true;
    const matches=subject && bySubject.get(subject+":"+role);
    if (matches && !matches.has(value)) return true;
    // Quoting the right number with a different billing unit is still a
    // different offer. Compare the original terms before annualizing.
    if (matches && role==="cost") {
      const unit=priceUnit(after,value);
      if (unit && !terms.get(subject+":"+role+":"+value)?.has(unit)) return true;
    }
  }
  return prices.size>1 && contradictsPrice(prose,prices);
}
