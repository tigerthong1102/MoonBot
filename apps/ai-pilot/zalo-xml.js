import {documentText,unitLabel} from "./zalo-language.js";
import {slipItems} from "./zalo-voucher.js";
const text=value=>String(value).replace(/[^\t\n\r -\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu,"")
  .replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&apos;");
const fields=(row,names)=>names.filter(k=>row[k]!=null).map(k=>"<"+k+">"+text(row[k])+"</"+k+">").join("");
const keys=["finished","goods","fees","gross","verified","opening","issued","recovered","unsettled","advances","cod","refund","received","adjustment","returned","net"];
export function exportXml(data) {
  const tr=documentText(data);
  const lines=['<?xml version="1.0" encoding="UTF-8"?>','<startupbot version="1" currency="VND" timezone="Asia/Ho_Chi_Minh">',
    fields(data,["period","label","asOf"]),"<totals>"+fields(data.totals,keys)+"</totals>"];
  const d=data.design;
  if(d)lines.push("<presentation>",fields(d,["title","note","color","align"]),
    ...(d.logo?["<logo encoding=\"png-base64\">"+text(d.logo.split(",")[1])+"</logo>"]:[]),
    ...(d.rows??[]).map(row=>"<row>"+row.map(value=>"<cell>"+text(value)+"</cell>").join("")+"</row>"),"</presentation>");
  if(data.slip){
    const v=data.slip;
    lines.push("<slip>",fields(v,["kind","title","number","issued","sold","words","warning"]),
      "<seller>"+fields(v.seller,["kind","name","address","tax"])+"</seller>",
      "<buyer>"+fields(v.buyer,["name","address","tax"])+"</buyer>","</slip>");
  }
  const amounts=data.slip?slipItems(data):null;
  for (const a of data.accounts) {
    lines.push("<account>",fields(a,["name","slot","legacy"]),"<source>"+text(a.book?.slice(0,8) || a.slot)+"</source>",
      "<totals>"+fields(a.summary,keys)+"</totals>");
    for(const o of a.orders) {
      lines.push("<order>",fields(o.shift==="Chưa chốt ca"?{...o,shift:tr(o.shift,"Open shift")}:o,["id","phase","time","posted","estimated","manual","pickup","total","fee","paid","settled","due","refunded","shift"]));
      for(const [n,i] of o.items.entries()) lines.push("<item>"+fields({...i,unit:unitLabel(i.unit,1,tr)},["name","count","unit","price"])+
        (amounts?"<amount>"+amounts[n][5]+"</amount>":"")+"</item>");
      lines.push("</order>");
    }
    for(const c of a.closed) lines.push("<shift>"+fields(c,["time","count","gross","fees","verified","estimated"])+"</shift>");
    lines.push("</account>");
  }
  lines.push("</startupbot>");
  return new TextEncoder().encode(lines.join("\n"));
}
