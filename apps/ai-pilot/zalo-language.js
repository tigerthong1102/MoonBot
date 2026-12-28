// Language follows the signed-in app. Keep product names and customer content unchanged.
export function shopText(vi,en) {
  const lang=globalThis.document?.documentElement.lang;
  return !lang || /^vi(?:-|$)/i.test(lang)?vi:en;
}
const t=shopText;
// Workers have no DOM. Always bind the document language to this individual export.
export const documentText=data=>(vi,en)=>data?.language==="en"?en:vi;
// Keep the Vietnamese unit as the stored catalog key across both languages.
const units={
  áo:"shirt",bộ:"set",bó:"bunch",bịch:"pouch",cái:"item",cành:"stem",cây:"stick",chai:"bottle",chiếc:"piece",
  chậu:"pot",cốc:"cup",cuốn:"roll",đôi:"pair",gói:"pack",hộp:"box",hũ:"jar",kg:"kg",lần:"session",
  lọ:"vial",lốc:"multipack",ly:"glass",lít:"liter",m:"m",ổ:"loaf",phần:"serving",quyển:"book",sợi:"strand",
  suất:"portion",tem:"stamp",thùng:"carton",túi:"bag",tấm:"panel",tờ:"sheet",vé:"ticket"
};
const englishUnits=new Map();
for(const [key,word] of Object.entries(units)){
  englishUnits.set(word,key);
  englishUnits.set(plural(word),key);
}
function plural(word){
  if(["kg","m"].includes(word))return word;
  if(word==="loaf")return "loaves";
  return word+(/(?:ch|ss|x)$/.test(word)?"es":"s");
}
export const catalogUnit=word=>englishUnits.get(word?.toLowerCase()) ?? word;
export function unitLabel(key,count=1,translate=t){
  if(!Object.hasOwn(units,key))return key;
  return translate(key,count===1?units[key]:plural(units[key]));
}
export const customerLabel=name=>name.replace(/^Khách (?=\d+$)/,t("Khách ","Customer "));
export function periodLabel(r){
  if(!r.period || r.period==="all")return t(r.label || "Toàn bộ thời gian","All time");
  return t(r.label || r.period,r.period);
}

// Presentation only. Use the original slot in API calls and XML identifiers.
export function shopLabel(slot,translate=t){
  if(/^shop(?:[2-9]|[1-9]\d+)$/.test(slot))return translate("Cửa hàng ","Shop ")+slot.slice(4);
  if(slot==="main")return translate("Cửa hàng chính","Main shop");
  if(slot==="self")return translate("Của tôi","My shop");
  return slot;
}
