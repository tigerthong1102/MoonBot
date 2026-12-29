import {normalizeOrderText,quantity,scaled,validQuantity} from "./zalo-units.ts";
import type { Product } from "./zalo-orders.ts";

export function isAcknowledgement(text:string){
  const words=text.normalize("NFC").toLowerCase().replace(/[.,!…]+/gu," ").replace(/\s+/g," ").trim();
  const match=/^(?:(dạ|vâng|ok|okay|da|vang) )?(ok|okay|c[aáả]m [ơo]n(?: (?:nhiều|nhieu))?|dạ|vâng|da|vang|thanks|thank you|👍[🏻-🏿]?)(?: (?:shop|bạn|ban|anh|chị|chi|em|ken))?(?: (ạ|a|nha|nhé|nhe))?(?: 👍[🏻-🏿]?)?$/u.exec(words);
  if(!match)return false;
  const [,prefix,answer,ending]=match;
  const possibleItemChange=!prefix && (answer==="da" || answer==="vang") && ["nha","nhé","nhe"].includes(ending);
  return !possibleItemChange;
}

// Only explicit replacements of a bare number in the same message can be
// simplified. Never discard a named product, payment, discount or instruction.
export function spokenRequest(input:string) {
  return input
    .replace(/^(?:cho|lấy|đặt) (?:mình |em )?\d{1,2}, (?:à |thôi )?(?:đổi lại|sửa lại) (?:chỉ )?lấy (?=\S)/iu,"")
    .replace(/^(?:giao|ship) (?:dùm|giúp)(?: mình| em)? /iu,"")
    .replace(/^(?:bán|lấy|cho|mua) (?:dùm|giúp)(?: mình| em)? /iu,"")
    .replace(/^bán (?:mình|em|cho mình|cho em) /iu,"")
    .replace(/^(?:mình|em|tôi) chốt (?=\d)/iu,"")
    .replace(/ tôi (?=tự lấy(?: nhé| nha)?[.!]?$)/iu," ")
    .replace(/,? (?:khỏi (?:ship|giao)[, ]+)?(?:(?:mình|em|tôi) )?(?:ghé|qua) lấy(?: tại (?:quầy|tiệm|quán)| sau)?(?: nhé| nha)?[.!]?$/iu," tự lấy")
    .replace(/,? gửi (?:chung )?(?:về|đến) (?=\d)/iu," giao ");
}

// Multiply only a stated per-package measure of a single named product.
// A bare bag count does not say how much it weighs.
export function packageRequest(main:string,products:Product[]):{text:string;instruction?:string} {
  const m=/^(?:(?:cho|mua|lay) )?(?:(?:minh|em|toi) )?([1-9]\d?) (tui|bao|hop|chai|goi) (.+?), moi \2 (\d{1,5}(?:[.,]\d{1,2})?\s*[a-z]+),?(?: tu lay)?$/.exec(main.trim());
  if(!m)return {text:addMeasures(main,products)};
  const item=products.find(p=>normalizeOrderText(p.name)===m[3]);
  if(!item?.unit || !["kg","lít","m"].includes(item.unit))return {text:main};
  const each=quantity(m[4],item.unit);
  const total=Number(m[1])*scaled(each)/1000;
  if(!validQuantity(total,item.unit))return {text:main};
  const label=({tui:"túi",bao:"bao",hop:"hộp",chai:"chai",goi:"gói"} as Record<string,string>)[m[2]];
  return {text:measuredText(total,item.unit)+" "+m[3],instruction:"Chia "+m[1]+" "+label+" × "+measuredText(each,item.unit)};
}

export function servicePriceQuestion(input:string,products:Product[]) {
  const q=/^(?:gia|bao gia) (.+?) cho (\d{1,2}|mot|hai|ba|bon|nam|sau|bay|tam|chin|muoi) nguoi (?:tong )?(?:bao nhieu|may tien)(?: a)?(?:\? (?:de |cho )(?:minh|em|toi) (?:hoi|xem|tinh) da)?$/.exec(input);
  if(!q)return;
  const choices=products.filter(p=>(" "+normalizeOrderText(p.name)+" ").includes(" "+q[1]+" "));
  if(choices.length!==1 || choices[0].unit!=="lần")return;
  const count=quantity(q[2],"lần");
  if(!validQuantity(count,"lần"))return;
  return count+" lan "+normalizeOrderText(choices[0].name)+" gia bao nhieu";
}

// Add two explicit measures only when the exact same product is repeated.
// A separate "1/2" could be a size, variant or date. Never infer its meaning.
function measuredText(total:number,unit:string){
  return unit==="kg"?scaled(total)+"g":unit==="lít"?scaled(total)+"ml":scaled(total)/10+"cm";
}

function addMeasures(main:string,products:Product[]) {
  const match=/^(?:(?:minh|em|toi) )?(?:mua |lay |cho )?(\d{1,4}\s*[a-z]+) (.+?) (?:voi |va )?them (1\/2|1\/4|3\/4)\s*([a-z]+) \2(?: luon)?(?: nhe)?[.!]?$/.exec(main.trim());
  if(!match)return main;
  const item=products.find(p=>normalizeOrderText(p.name)===match[2]);
  if(!item?.unit || !["kg","lít","m"].includes(item.unit))return main;
  const first=quantity(match[1],item.unit);
  const fraction=match[3]==="1/2"?"0.5":match[3]==="1/4"?"0.25":"0.75";
  const second=quantity(fraction+match[4],item.unit);
  const total=(scaled(first)+scaled(second))/1000;
  if(!validQuantity(total,item.unit))return main;
  const amount=measuredText(total,item.unit);
  return amount+" "+match[2];
}

export function askMeasure(main:string,products:Product[]) {
  const text=main.trim().replace(/,$/,"");
  if(/^\d{1,4}(?:[.,]\d{1,2})?\s*(kg|ky|lit|met|m|ml|gam|gram|g|cm)$/.test(text) &&
    products.some(p=>p.unit && quantity(text,p.unit)>0))return text;
}

export function compactCounts(text:string){
  return text.replace(/(^| )([1-9]\d?)(?=(?:com|tra|pho|banh|bun|ca phe|cf|bac xiu|ga|suon|ly|phan|suat)\b)/g,"$1$2 ");
}

function closeSpelling(typed:string,key:string){
  if(!/^[a-z ]{4,48}$/.test(key) || /\b(?:size|mau|co|ma|loai|ml|kg|gam|cm|mini|nho|lon|vua|s|m|l|xl|xxl)\b/.test(key))return false;
  const a=typed.split(" "),b=key.split(" ");
  if(a.length!==b.length)return false;
  const index=a.findIndex((word,i)=>word!==b[i]);
  if(index<0 || a.some((word,i)=>i!==index && word!==b[i]))return false;
  const x=a[index],y=b[index];
  if(Math.min(x.length,y.length)<2 || Math.abs(x.length-y.length)>1)return false;
  let i=0;
  while(i<Math.min(x.length,y.length) && x[i]===y[i])i++;
  if(x.length===y.length && x[i]===y[i+1] && x[i+1]===y[i] && x.slice(i+2)===y.slice(i+2))return true;
  // A doubled key is common on phones ("gàa"). Short substitutions
  // like ga/ca still must not turn into an inferred item.
  if(Math.max(x.length,y.length)<4)
    return x.length===y.length+1 && [...x].some((letter,j)=>j>0 && letter===x[j-1] && x.slice(0,j)+x.slice(j+1)===y);
  return x.slice(i+Number(x.length>=y.length))===y.slice(i+Number(y.length>=x.length));
}

export function choiceQuestion(choices:string[],count?:number,spelling?:string,en=false){
  if(en && choices.length===1 && spelling)
    return "Did you mean "+(count?count+" × ":"")+choices[0]+"? Reply “Yes” to see the price, or send the correct item and quantity.";
  if(en)return "Which did you mean: "+choices.slice(0,-1).join(", ")+" or "+choices.at(-1)+"? "+
    (count?"Quantity: "+count+".":"Please include the quantity.");
  if(choices.length===1 && spelling)
    return "Bạn muốn đặt "+(count?count+" × ":"")+choices[0]+" phải không? (Mình hiểu “"+spelling+"” là “"+choices[0]+"”.) Trả lời “Đúng rồi” để xem giá hoặc gửi lại tên món và số lượng.";
  return "Bạn chọn "+choices.slice(0,-1).join(", ")+" hay "+choices.at(-1)+"? "+
    (count?"Mình đã ghi số lượng "+count+".":"Bạn cho mình xin số lượng nữa nhé.");
}

// Accent folding makes the polite “ạ” indistinguishable from a product suffix “A”.
export function trimChatEnding(text:string,menu:{key:string}[]){
  if(!/ (?:nha|nhe|a)$/.test(text) || menu.some(({key})=>text===key || text.endsWith(" "+key)))return text;
  return text.slice(0,text.lastIndexOf(" "));
}

export function chatLine(input:string,menu:{p:Product;key:string}[],allowBare:boolean,allowNote:boolean){
  const requestText=input.trim().replace(/[!.]+$/,"")
    .replace(/^(?:(?:cho|lay|dat|mua)(?: giup| dum)?(?: minh| mik| em| e| toi| t| a| anh| chi)?|(?:minh|mik|e|em|toi) (?:lay|dat|mua)) /,"")
    .replace(/ (?:tu lay|den lay|toi lay|mang ve|lay tai (?:quan|tiem))(?: nha| nhe| a)?$/,"");
  const line=trimChatEnding(requestText,menu)
    .replace(/^([a-z ]+) ([1-9]\d?) (suat|phan|ly|hop|cai)$/,"$2 $3 $1");
  let request=/^([1-9]\d?|mot|hai|ba|bon|nam|sau|bay|tam|chin|muoi) (.+)$/.exec(line);
  const fullName=request && menu.find(item=>item.key===line);
  if(fullName)return {hit:fullName,count:0};
  const partialName=request && menu.some(item=>(" "+item.key+" ").includes(" "+line+" "));
  if(partialName)request=null;
  if(!request && !partialName && !allowBare && !/^(?:cho|dat|lay|mua) /.test(input.trim()) &&
    !/^(?:cf|ca phe|bac xiu|com|ga|suon|pho|banh|bun|chay)\b/.test(line))return;
  if(!request && !line)return;
  const amount=request?.[1]??"";
  let words=request?.[2]??line;
  if(words.length<2 || words.length>68 || !/^[a-z0-9 ]+$/.test(words))return;
  const instruction=allowNote && !menu.some(m=>m.key===words) &&
    / it (da|duong)$/.exec(words)?.[1];
  if(instruction)words=words.slice(0,-(" it "+instruction).length);
  const unit=amount && !menu.some(m=>m.key===words) && /^(suat|phan|hop|ly|cai|chai|goi|cuon|quyen|bo|tui|o) (.+)$/.exec(words);
  const short=unit?unit[2]:words;
  const term=menu.some(m=>m.key===short)?short:short.replace(/^cf(?= |$)/,"ca phe");
  if(term.length<2 || /^(?:khong|ko|huy|doi|giam|gia|tien|tra|them|bot|it|nhieu|size|loai|lay|gui|giao|ship|co|con|nho|lon|vua|dung|ban|xin|mua|dat|nay|roi|da|giup|nong|lanh|duong|coc|mot|hai|ba|bon|nam|sau|bay|tam|chin|muoi|\d+)$/.test(term))return;
  const exact=menu.find(m=>m.key===term);
  const matches=exact?[exact]:menu.filter(m=>(" "+m.key+" ").includes(" "+term+" "));
  if(!exact && /\b(?:ko|k|doi|huy|giam|ship|tra tien|ck|them|bo|bot|di ung|dung|khong)\b/.test(term))return;
  const measure=amount+(unit?" "+unit[1]:"");
  if(!matches.length){
    if(!allowNote || instruction || !amount || term!==short || !/^[a-z ]{4,48}$/.test(term) ||
        /\b(?:gia|tien|coc|it|bot|chua|da|sai|hay|hoac|size|loai|mau|huy|het|giao|doi|lay|tra truoc|thanh toan)\b/.test(term))return;
    const near=menu.filter(m=>closeSpelling(term,m.key));
    if(near.length!==1)return;
    const p=near[0].p;
    if(p.unit && ["kg","lít","m"].includes(p.unit))return;
    const count=quantity(measure,p.unit);
    if(!validQuantity(count,p.unit))return;
    return {choices:[p.name],count,spelling:term};
  }
  const counts=matches.map(({p})=>quantity(measure,p.unit));
  if(counts.some(n=>!Number.isFinite(n) || n!==counts[0]))return;
  if(matches.length>1){
    if(instruction || matches.length>5 || matches.some(({p})=>p.unit!==matches[0].p.unit))return;
    return {choices:matches.map(m=>m.p.name),count:counts[0]};
  }
  const hit=matches[0];
  if(!exact && (/\d|\b(?:size|mau|co|ma|loai|ml|kg|gam|cm|mini|nho|lon|vua|s|m|l|xl|xxl)\b/.test(hit.key) ||
    hit.p.unit && ["kg","lít","m"].includes(hit.p.unit)))return;
  if(instruction && (!/^(?:bac xiu|ca phe|tra |sinh to |nuoc ep )/.test(hit.key) ||
    hit.p.unit && !["ly","cốc"].includes(hit.p.unit)))return;
  return {hit,count:counts[0],instruction:instruction==="da"?"Ít đá":instruction==="duong"?"Ít đường":undefined};
}

export function possibleItem(text:string,products:Product[]){
  const first=/^\d+ ([a-z]+) /.exec(text)?.[1];
  if(!first)return false;
  if(/^\d+ (?:banh|nuoc|bun|chao|com|xoi|mi|hu tieu|pho (?:ga|bo|tai)|pizza|ga|suon|tra|sinh to|cf|ca phe|cafe|bac xiu|bia|sua|kem|che|do an|do uong)\b/.test(text))return true;
  const menu=products.map(p=>({p,key:normalizeOrderText(p.name)}));
  if(chatLine(text,menu,false,true))return true;
  return !/^(?:duong|hem|ngo|ngach)$/.test(first) && menu.some(({key})=>(" "+key+" ").includes(" "+first+" "));
}
export function inlinePickup(text:string,products:Product[]) {
  const match=/^([1-9]\d{0,4}) (.+?)(?:, ?| )pick[ -]?up(?:,? please)?[.!]*$/.exec(text);
  if(!match)return;
  const full=text.replace(/(?:,? please)?[.!]*$/,"");
  const names=[text,full,full.slice(match[1].length+1)];
  if(products.some(p=>names.includes(normalizeOrderText(p.name))))return;
  const item=products.find(p=>normalizeOrderText(p.name)===match[2]);
  if(item && validQuantity(Number(match[1]),item.unit))return match[1]+" "+item.name+" tự lấy";
  if(!item){
    const line=match[1]+" "+match[2];
    const guess=chatLine(line,products.map(p=>({p,key:normalizeOrderText(p.name)})),false,true);
    if(guess?.choices?.length)return line+" tự lấy";
  }
}

const catalogContentLimit = 1750;
const catalogSeparator = " · ";
export function catalogPage(lines: string[], requested: number, english: boolean) {
  if (!lines.length) return english ? "No items are available right now." : "Hiện chưa có mặt hàng sẵn bán.";
  const pages: string[] = [];
  let page = "";
  for (const line of lines) {
    if (page && page.length + catalogSeparator.length + line.length > catalogContentLimit) {
      pages.push(page);
      page = "";
    }
    page += (page ? catalogSeparator : "") + line;
  }
  pages.push(page);
  const current = Math.min(pages.length, Math.max(1, requested));
  const title = pages.length === 1 ? "" : (english ? "Price list " : "Bảng giá ") + current + "/" + pages.length + "\n";
  const more = current < pages.length
    ? (english ? "Reply “Price list page " + (current + 1) + "” for more." : "Nhắn “Bảng giá trang " + (current + 1) + "” để xem tiếp.")
    : (english ? "For pickup, send the quantity and exact item name followed by “pickup”. For delivery, send the quantity and item name, then your address in a separate message." : "Gửi số lượng, tên hàng và địa chỉ hoặc ghi “tự lấy” nhé.");
  return title + pages[current - 1] + ". " + more;
}
