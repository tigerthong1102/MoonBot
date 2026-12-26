import {normalizeOrderText,quantity,scaled,validQuantity} from "./zalo-units.ts";
import type { Product } from "./zalo-orders.ts";

// Only explicit replacements of a bare number in the same message can be
// simplified. Never discard a named product, payment, discount or instruction.
export function spokenRequest(input:string) {
  return input
    .replace(/^(?:cho|lấy|đặt) (?:mình |em )?\d{1,2}, (?:à |thôi )?(?:đổi lại|sửa lại) (?:chỉ )?lấy (?=\S)/iu,"")
    .replace(/^(?:giao|ship) (?:dùm|giúp)(?: mình| em)? /iu,"")
    .replace(/^(?:bán|lấy|cho|mua) (?:dùm|giúp)(?: mình| em)? /iu,"")
    .replace(/^bán (?:mình|em|cho mình|cho em) /iu,"")
    .replace(/^(?:mình|em|tôi) chốt (?=\d)/iu,"")
    .replace(/,? (?:khỏi (?:ship|giao)[, ]+)?(?:(?:mình|em|tôi) )?(?:ghé|qua) lấy(?: tại (?:quầy|tiệm|quán)| sau)?(?: nhé| nha)?[.!]?$/iu," tự lấy")
    .replace(/,? gửi (?:chung )?(?:về|đến) (?=\d)/iu," giao ");
}

// Multiply only a stated per-package measure of a single named product.
// A bare bag count does not say how much it weighs.
export function packageRequest(main:string,products:Product[]) {
  const m=/^(?:(?:cho|mua|lay) )?(?:(?:minh|em|toi) )?([1-9]\d?) (tui|bao|hop|chai|goi) (.+?), moi \2 (\d{1,5}(?:[.,]\d{1,2})?\s*[a-z]+),?$/.exec(main.trim());
  if(!m)return addMeasures(main,products);
  const item=products.find(p=>normalizeOrderText(p.name)===m[3]);
  if(!item?.unit || !["kg","lít","m"].includes(item.unit))return main;
  const each=quantity(m[4],item.unit);
  const total=Number(m[1])*scaled(each)/1000;
  if(!validQuantity(total,item.unit))return main;
  return measuredText(total,item.unit)+" "+m[3];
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
