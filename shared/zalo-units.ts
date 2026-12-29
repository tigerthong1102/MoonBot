const aliases:Record<string,Record<string,number>>={
  kg:{kg:1000,ky:1000,ki:1000,kilo:1000,g:1,gram:1,gam:1},
  "lít":{lit:1000,l:1000,ml:1},
  m:{m:1000,met:1000,cm:10},
};
const unitNames:Record<string,string>={
  áo:"shirt",bộ:"set",bó:"bunch",bịch:"pouch",cái:"item",cành:"stem",cây:"stick",chai:"bottle",chiếc:"piece",
  chậu:"pot",cốc:"cup",cuốn:"roll",đôi:"pair",gói:"pack",hộp:"box",hũ:"jar",kg:"kg",lần:"session",
  lọ:"vial",lốc:"multipack",ly:"glass",lít:"liter",m:"m",ổ:"loaf",phần:"serving",quyển:"book",sợi:"strand",
  suất:"portion",tem:"stamp",thùng:"carton",túi:"bag",tấm:"panel",tờ:"sheet",vé:"ticket",
};
const counts=Object.keys(unitNames);
export function englishUnit(unit:string,count=1){
  if(!Object.hasOwn(unitNames,unit))return unit;
  const word=unitNames[unit];
  if(count===1 || unit==="kg" || unit==="m")return word;
  return word==="loaf"?"loaves":word+(/(?:ch|ss|x)$/.test(word)?"es":"s");
}
const digits=["khong","mot","hai","ba","bon","nam","sau","bay","tam","chin","muoi"];
export const validUnit=(unit?:string)=>unit===undefined || counts.includes(unit);
export const normalizeOrderText=(s:string)=>s.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replaceAll("đ","d").replace(/\s+/g," ").trim();
// Enquiries may use compact measures such as "100tờ". Recognizing a
// quantity here does not authorize an order or convert between units.
const enquiryUnits=new Set([...counts.map(normalizeOrderText),...Object.values(aliases).flatMap(Object.keys),"pcs","gr","mg","mm"]);
const englishUnits=new Set(counts.flatMap(unit=>[englishUnit(unit),englishUnit(unit,2)]));
// Keep the original spelling for units that fold to prepositions. In
// "gửi 60000 về ngân hàng", "về" is not the catalogue unit "vé".
export function handoffUnit(word:string,english:boolean){
  // "lần" counts repetitions of the payment, not goods handed over.
  if(word==="lần" || word==="lan")return false;
  if(validUnit(word) || englishUnits.has(word))return true;
  // Unaccented "coc" might mean a deposit. Leave the amount intact
  // when the evidence does not identify a physical object.
  if(english || word==="ve" || word==="o" || word==="coc")return false;
  return enquiryUnits.has(word);
}
export function hasNumericQuantity(normalized:string) {
  for(const [,value,unit] of normalized.matchAll(/\b(\d+(?:[.,]\d+)?)([a-z]*)\b/g)){
    if((!unit || enquiryUnits.has(unit)) && Number(value.replace(",","."))>0)return true;
  }
  return false;
}
export const scaled=(n:number)=>Math.round(n*1000);
export function validStock(n:number,unit?:string) {
  return Number.isFinite(n) && n>=0 && n<=100000 &&
    (unit && Object.hasOwn(aliases,unit)?scaled(n)/1000===n:Number.isInteger(n));
}
export function lineAmount(count:number,price:number) {
  const value=scaled(count)*price;
  return Number.isSafeInteger(value) && value%1000===0 ? value/1000 : NaN;
}
export function validQuantity(n:number,unit?:string) {
  const max=unit && ["tờ","tem","tấm"].includes(unit)?5000:99;
  return n>0 && n<=max && (unit && Object.hasOwn(aliases,unit)?scaled(n)/1000===n:Number.isInteger(n));
}
export function quantity(input:string,unit?:string):number {
  const text=input.replace(/\b(?:tu lay|den lay|mang ve|lay tai (?:quan|tiem)|cho|minh|toi|em|anh|chi|dat|hang|mua|lay|xin|nhe|nha|a)\b/g," ")
    .trim().replace(/[!.]+$/,"").trim().replace(/\s+/g," ");
  if (!text) return 0;
  const half=/^(\d{1,2}|mot|hai|ba|bon|nam|sau|bay|tam|chin|muoi)\s*(kg|ky|ki|kilo|lit|l|m|met) ruoi$/.exec(text);
  if (half) {
    const base=quantity(half[1]+half[2],unit);
    return validQuantity(base+0.5,unit)?base+0.5:NaN;
  }
  const match=/^(?:(\d{1,5}(?:[.,]\d{1,2})?|mot|hai|ba|bon|nam|sau|bay|tam|chin|muoi)\s*)?([a-z]*)$/.exec(text);
  if (!match) return NaN;
  const [,token,suffix]=match;
  const n=!token?0:/^\d/.test(token)?Number(token.replace(",",".")):digits.indexOf(token);
  const measured=unit && Object.hasOwn(aliases,unit)?aliases[unit]:undefined;
  if (token && !n) return NaN;
  let result=n;
  if (suffix && measured) {
    if (!Object.hasOwn(measured,suffix) || (!token && measured[suffix]!==1000)) return NaN;
    const amount=scaled(n)*measured[suffix];
    if (amount%1000) return NaN;
    result=amount/1e6;
  } else if (suffix && !(unit ? suffix===normalizeOrderText(unit) : /^(?:suat|phan|hop|ly|cai|chai|goi)$/.test(suffix))) return NaN;
  return result && !validQuantity(result,unit)?NaN:result;
}
