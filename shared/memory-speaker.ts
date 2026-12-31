export const customerStatement=/(?:^|[\r\n\f\u2028\u2029“"«»;；,，.!?。！？:]|[ \t]+(?:and|và)[ \t]+)\s*(?:(?:#{1,6}|[-+>•]|\d{1,6}[.)])[ \t]+)?(?:(?:(?:the|a) )?(?:customer|buyer|client)\s+(?:(?:claims?|says?|wrote)\b|(?:requests?|e-?mail|message)(?=\s*:))|khách(?: hàng)?\s+(?:nói|yêu cầu|cho rằng))/iu;
export const ownerLabel=/^(?:(?:#{1,6}|[-+>•]|\d{1,6}[.)])[ \t]+)?(?:chủ|người bán|owner|seller|policy|chính sách)\s*[:：]/iu;

export function ownerLines(value:string) {
  let paragraph=false;
  let closing="";
  const owned:string[]=[];
  for (const raw of value.split(/\r\n?|[\n\f\u2028\u2029]/u)) {
    let line=raw;
    if (!closing && paragraph && (!line.trim() || /^\s*#{1,6}\s/u.test(line) || ownerLabel.test(line.trimStart()))) paragraph=false;
    while (true) {
      if (!closing && !paragraph) {
        const claim=customerStatement.exec(line);
        if (!claim) { owned.push(line); break; }
        const prefix=line.slice(0,claim.index).trimEnd();
        if (prefix) owned.push(prefix);
        const wrapped=/^["“«]/u.test(claim[0]);
        line=line.slice(claim.index+(wrapped ? 0 : claim[0].length)).trimEnd();
        paragraph=!wrapped && !/["“«]/u.test(line) && !/[.!?。！？;；]$/u.test(line);
      }
      if (paragraph && !closing && /^\s*["“«]/u.test(line)) paragraph=false;
      let resumed=false;
      for (const mark of line.matchAll(/["“”«».!?。！？;；,，—–-]/gu)) {
        const char=mark[0];
        if (!closing && /[.!?。！？;；,，—–-]/u.test(char)) {
          const next=line.slice(mark.index+1).trimStart();
          if (ownerLabel.test(next)) {
            paragraph=false;
            line=next;
            resumed=true;
            break;
          }
        } else if (!closing) {
          closing=char==="“" ? "”" : char==="«" ? "»" : char==='"' ? '"' : "";
        } else if (char===closing) {
          closing="";
          const tail=line.slice(mark.index+1).replace(/^[\s;；,，.!?。！？:：—–-]+/u,"");
          if (ownerLabel.test(tail)) {
            line=tail;
            paragraph=false;
            resumed=true;
            break;
          }
        }
      }
      if (!resumed) break;
    }
  }
  return owned.join("\n").trim();
}

export const cost=/(?<!\p{L})giá\s+mua(?!\p{L})/iu;
export function priceLine(line:string) {
  return line.normalize("NFC").replace(/(?<![\p{L}\p{N}])[*_]+|[*_]+(?![\p{L}\p{N}])/gu,"").trim();
}
export function priceTitle(line:string) {
  return priceLine(line).replace(/^(?:(?:[-+>•]|\d{1,6}[.)])[ \t]+)+/u,"");
}

export const saleTitle=/^(?:#{1,6}\s*)?(?:(?:bảng\s+)?giá\s+bán(?!\p{L})|bán\s*[:：]|(?:sale|selling|retail)\s+prices?\b)/iu;
export const planSaleTitle=/^(?:gói|goi|plan|tier|model|series|sku)\s+(?:[a-z]|\d+)\s*[:：-]?\s+(?:giá\s+)?bán(?!\p{L})/iu;
export const saleColumn=/^\|?\s*["“]?(?:(?:tên\s+)?(?:gói|sản phẩm)|plan|tier|model|series|sku)["”]?\s*[,，;；|\t](?:.*[,，;；|\t])?\s*["“]?\s*giá\s+bán(?!\p{L})/iu;
export const mixedPriceTitle=/(?<!\p{L})giá\s+(?:mua\s*(?:và|hay|hoặc|so với|[&/,，;；|–—-])\s*(?:giá\s+)?bán|bán\s*(?:và|hay|hoặc|so với|[&/,，;；|–—-])\s*(?:giá\s+)?mua)(?!\p{L})/iu;

const internalCost=/(?<!\p{L})(?:giá\s+(?:vốn|nội\s+bộ)|internal\s+(?:cost|price)|cost\s+price)(?!\p{L})|[(（]\s*nội\s+bộ\s*[)）]/iu;
export function withoutInternalPrices(text:string, priceEvidence:(line:string)=>boolean) {
  // Project a paired row as one offer. Splitting at the comma first would
  // lose the customer, product and plan attached to the purchase amount.
  const original=text.normalize("NFC");
  const normalized=original.replace(
    /^([^\r\n\f\u2028\u2029:：,，;；]{1,160}[:：])[ \t]*(?:giá[ \t]+(?:mua|vốn|nội[ \t]+bộ)|internal[ \t]+(?:cost|price)|cost[ \t]+price)[ \t]*[:：]?[ \t]*(?:(?:[a-z]{3}|\p{Sc})[ \t]*)?[0-9][0-9.,]*[ \t]*(?:[a-z]{3}|\p{Sc}|đồng|đ)?[ \t]*(?:[,，;；·/][ \t]*|và[ \t]+|[.。][ \t]+|[.。]?[\r\n\f\u2028\u2029]+[ \t]*)(?=(?:giá[ \t]+bán|(?:sale|selling|retail)[ \t]+prices?)(?!\p{L}))/gimu,
    "$1\n");
  if (!internalCost.test(normalized)) return normalized===original ? text : normalized;
  // Keep an independent public sentence or amount outside a private annotation.
  return normalized.replace(/^(\s*(?:gói|goi|plan|tier|model|series|sku)\s+(?:[a-z]|\d+)\s*[:：]\s*)giá\s+(?:vốn|nội\s+bộ)(?=[^,，;；\n]*[,，;；]\s*giá\s+bán(?!\p{L}))/gimu,"$1Giá mua").split(/\r\n?|[\n\f\u2028\u2029]/u).flatMap(line=>
    internalCost.test(line) ? line.split(/(?<=[.!?。！？])\s+|[;；]\s*|[,，]\s*(?=(?:giá\s+bán|(?:sale|selling|retail)\s+prices?|(?:giá\s+(?:vốn|nội\s+bộ)|internal\s+(?:price|cost)|cost\s+price))(?!\p{L}))/iu) : [line])
    .map(part=>{
      if (!internalCost.test(part)) return part;
      const publicPart=part.replace(/[ \t]*[(（]\s*(?:giá\s+(?:vốn|nội\s+bộ)|internal\s+(?:price|cost)|cost\s+price)(?!\p{L})[^()（）]*\d[^()（）]*[)）]/giu,"");
      if (!internalCost.test(publicPart) && priceEvidence(publicPart)) return publicPart;
      // Preserve the private section boundary for amounts on subsequent rows.
      return "Giá mua:";
    }).join("\n").trim();
}

export const allPlans=/(?<!\p{L})(?:(?:tất\s+cả(?:\s+các)?|mọi)\s+gói|all\s+(?:plans|tiers|packages))(?![\p{L}\p{N}])/iu;
export const bothPlans=/(?:^\s*(?:both|cả\s+(?:hai|2))|(?<!\p{L})(?:cả\s+(?:hai|2)\s+gói|both\s+(?:plans|tiers|packages)))(?![\p{L}\p{N}])/iu;
export const sheetTitle=/^(?:(?:monthly|annual|yearly)\s+(?:prices?|pricing|rates?|fees?)|giá (?:hàng|mỗi) (?:tháng|năm))\s*:$/iu;
export const currencyLine=/^\s*(?:(?:all\s+)?(?:(?:prices?|fees?|costs?|rates?|amounts?|pricing)\s+(?:(?:are|is|shown|quoted|listed)\s+)*|(?:billed|charged|invoiced|payable|quoted)\s+)?in\s+|currency\s*[:=]\s*|(?:giá|thanh toán)\s+bằng\s+)([a-z]{3})\s*[:.]?\s*$/u;

// Several private quotes for the same plan can share one note. A heading
// owns its continuation lines, including the amount below a client name.
export function clientOffers(text:string, recipient:(s:string)=>string|undefined,
    hasPlan:(s:string)=>boolean) {
  function context(line:string) {
    const value=priceTitle(line).toLowerCase();
    if (sheetTitle.test(value)) return "rate";
    if (currencyLine.test(value)) return "currency";
    if (allPlans.test(value) || bothPlans.test(value) ||
        /\b(?:both|all)\s+(?:prices?|offers?|quotes?|rates?|fees?)\b|(?:mọi|tất cả(?: các)?) (?:báo giá|mức giá|ưu đãi)/u.test(value)) return "shared";
  }
  const lines=text.split(/(?:[\r\n\f\u2028\u2029]+|(?<=[.!?。！？;；])\s+)/u);
  const rows:{index:number;client:string;subject:string}[]=[];
  for (const [index,line] of lines.entries()) {
    const client=recipient(line);
    if (!client) continue;
    let next=index+1;
    while (next<lines.length && (!lines[next].trim() || ["rate","currency"].includes(context(lines[next]) ?? ""))) next++;
    if (hasPlan(line)) rows.push({index,client,subject:line});
    else if (!/[.,，;；!?。！？]$/u.test(priceTitle(line)) && next<lines.length && hasPlan(lines[next]) && !recipient(lines[next])) rows.push({index,client,subject:lines[next]});
  }
  const multiple=new Set(rows.map(row=>row.client)).size>1;
  const heading=rows.some(row=>row.subject!==lines[row.index]);
  return { multiple, inline:rows.some(row=>row.subject===lines[row.index]),
    select(wanted:string|undefined, relevant?:(line:string)=>boolean) {
      if (!multiple && !heading) return text;
      // Inline labels own a row. Separate client headings own all following
      // plans until the next client. Public plans outside those blocks stay public.
      const scoped=!relevant || rows.some((row,i)=>row.subject===lines[row.index] ? relevant(row.subject) :
        lines.slice(row.index+1,rows[i+1]?.index).some(relevant));
      const starts=new Map(rows.map(row=>[row.index,row]));
      let headings=new Map<string,number>();
      let defaults:Map<string,number>|undefined;
      let lastPlan=-1;
      const selected=new Set<number>();
      let active:typeof rows[number]|undefined;
      let applies=true;
      for (const [index,line] of lines.entries()) {
        const kind=context(line);
        if (kind==="currency" || kind==="rate") {
          headings.set(kind,index);
          continue;
        }
        const start=starts.get(index);
        const named=hasPlan(line);
        if (start) {
          // Headers above the sheet are shared. A rate or currency introduced
          // inside one customer's block must end with that customer.
          defaults ??= new Map(headings);
          if (active && active.subject!==lines[active.index]) {
            const fresh=[...headings].filter(([,i])=>i>lastPlan);
            headings=new Map([...defaults,...fresh]);
          }
          active=start;
          applies=true;
        }
        else if (named && active && active.subject===lines[active.index]) active=undefined;
        const allowed=!active || (scoped && active.client===wanted);
        if (named) {
          lastPlan=index;
          applies=!relevant || relevant(line);
          if (allowed && applies) for (const heading of headings.values()) selected.add(heading);
        }
        const grouped=active && active.subject!==lines[active.index];
        if ((allowed && applies) || (kind==="shared" && (!grouped || allowed) && !recipient(line))) selected.add(index);
      }
      const result=lines.filter((_,index)=>selected.has(index));
      if (relevant && !result.some(relevant)) return "";
      return result.join("\n").trim();
    }
  };
}

// The recipient of an instruction is not a product in the requested quote.
export function priceRequestParts(request:string, directed:boolean, priceText:RegExp) {
  if (!directed) return [request];
  const parts=request.split(/\s+(?:và|hay|hoặc)\s+|(?<!\p{N})[,;/&+]|[,;/&+](?!\p{N})/iu);
  if (!priceText.test(request)) return parts;
  parts[0]=parts[0].replace(/^(?:nhắn|dặn)\s+(?:cho\s+)?(?:khách(?:\s+hàng)?|(?:đội|nhóm)(?:\s+kinh\s+doanh)?)\s+(?=giá\s+bán(?!\p{L}))/iu,"");
  for (const [index,part] of parts.entries()) {
    const prefix=part.split(/(?:^|\s+)cho\s+khách(?!\p{L})/iu,1)[0];
    if (prefix===part) continue;
    const suffix=part.slice(prefix.length);
    const message=/(?:^|\s)(?:biết|rằng)\s+/iu.exec(suffix);
    const next=suffix.search(priceText);
    if (message && (next<0 || message.index<next)) parts[index]=prefix+" "+suffix.slice(message.index+message[0].length);
    else if (next>=0) parts[index]=prefix+" "+suffix.slice(next);
    else if (index>0 || priceText.test(prefix)) parts[index]=prefix;
  }
  return parts;
}

// An isolated capacity note is evidence that a request cannot be fulfilled.
// Never reinterpret an unrelated price band or a private customer condition.
export function exceedsPlanCapacity(text:string, counts?:ReadonlySet<string>) {
  if (!counts?.size) return false;
  const limit=/^(?:plan|tier|model|series|sku|gói|goi)\s+(?:[a-z]|[0-9]+)\s*[:：]?\s*(?:supports?\s+)?(?:tối đa|đến|up to|at most|maximum(?: of)?)\s+([0-9]{1,7})[\s-]+(?:users?|seats?|người(?:\s+dùng)?)[.。]?$/iu.exec(priceTitle(text));
  return !!limit && [...counts].every(n=>Number(n)>Number(limit[1]));
}
