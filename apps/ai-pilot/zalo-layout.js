import {documentText} from "./zalo-language.js";
// Editable presentation never changes the source ledger or the payment request.
export const logoWidth=160,logoHeight=64;
export const blankLayout=()=>({logo:"",title:"",note:"",body:"",color:"#06574f",align:"left"});
export function layoutFields(input){
  const invalid=()=>{throw Error("invalid_layout");};
  if(!input || typeof input!=="object" || Array.isArray(input))invalid();
  const layout=blankLayout();
  for(const [key,max] of [["title",65],["note",240],["body",2400],["logo",54616],["color",7],["align",6]]) {
    if(input[key]===undefined)continue;
    const s=input[key];
    if(typeof s!=="string" || s.length>max || /[\p{C}\p{Zl}\p{Zp}]/u.test(key==="body"?s.replaceAll("\n",""):s))invalid();
    layout[key]=s.trim().normalize("NFC");
  }
  const {logo,color,align,body}=layout;
  // Fixed-size raw RGBA pixels only. Never accept URLs, image containers, HTML or SVG as logos.
  if(logo && (!/^[A-Za-z0-9+/]{54614}==$/.test(logo) || atob(logo).length!==logoWidth*logoHeight*4))invalid();
  if(!/^#[0-9a-f]{6}$/i.test(color) || !["left","center","right"].includes(align))invalid();
  if(body.split("\n").length>65 || (body.match(/{{/g)||[]).length>64 || (body.match(/{{hang_hoa}}/g)||[]).length>1)invalid();
  return layout;
}
export const original=f=>Object.entries(blankLayout()).every(([k,v])=>f[k]===v);
export const example=(order,language="vi")=>language==="en"?(order?
  "{{ben_ban}}\n{{dia_chi}}\nTax ID | {{mst}}\nSlip number | {{so_phieu}}\nDate issued | {{ngay}}\nBuyer | {{ben_mua}}\n{{hang_hoa}}\nGoods | {{tien_hang}}\nDelivery fee | {{phi_giao}}\nTotal | {{tong}}\nIn words | {{bang_chu}}\nReceived | {{da_thu}}\nBalance due | {{con_thu}}\n\nPrepared by | Recipient":
  "Reporting period | {{ky}}\nShop | {{cua_hang}}\nCompleted orders | {{so_don}}\nGoods | {{tien_hang}}\nDelivery fees | {{phi_giao}}\nOrder value | {{tong}}\nReceived this period | {{da_thu}}\nRefunded | {{da_hoan}}\nNet receipts | {{thu_rong}}\nOpening balance | {{no_dau}}\nPayment due | {{con_thu}}"):order?
  "{{ben_ban}}\n{{dia_chi}}\nMã số thuế | {{mst}}\nSố phiếu | {{so_phieu}}\nNgày lập | {{ngay}}\nNgười mua | {{ben_mua}}\n{{hang_hoa}}\nTiền hàng | {{tien_hang}}\nPhí giao | {{phi_giao}}\nTổng cộng | {{tong}}\nBằng chữ | {{bang_chu}}\nĐã nhận | {{da_thu}}\nCòn phải thu | {{con_thu}}\n\nNgười lập phiếu | Người nhận hàng":
  "Kỳ báo cáo | {{ky}}\nCửa hàng | {{cua_hang}}\nĐơn hoàn tất | {{so_don}}\nTiền hàng | {{tien_hang}}\nPhí giao | {{phi_giao}}\nTổng đơn | {{tong}}\nTiền nhận trong kỳ | {{da_thu}}\nĐã hoàn | {{da_hoan}}\nThu ròng | {{thu_rong}}\nNợ đầu kỳ | {{no_dau}}\nCòn phải thu | {{con_thu}}";
export function values(data) {
  const tr=documentText(data);
  const amount=n=>n.toLocaleString(tr("vi-VN","en-US"))+" ₫";
  const t=data.totals,v=data.slip;
  return {ngay:v?v.issued:data.asOf,tien_hang:amount(t.goods),phi_giao:amount(t.fees),tong:amount(t.gross),
    da_thu:amount(v?t.verified:t.received),con_thu:amount(t.unsettled),...(v?{
      ma_don:data.accounts[0].orders[0].id,so_phieu:v.number,ben_ban:v.seller.name,dia_chi:v.seller.address,mst:v.seller.tax,
      ben_mua:v.buyer.name,dia_chi_mua:v.buyer.address,mst_mua:v.buyer.tax,bang_chu:v.words,hang_hoa:""
    }:{ky:data.label,cua_hang:data.book?data.accounts[0].name:tr("Tất cả cửa hàng","All shops"),so_don:t.finished,da_hoan:amount(t.returned),thu_rong:amount(t.net),no_dau:amount(t.opening)})};
}
export function present(data,input,png,items) {
  const f=layoutFields(input);
  if(original(f))return data;
  const v=data.slip,fields=values(data);
  const expand=line=>line.replace(/\{\{([^{}]+)\}\}/gu,(_,name)=>{
    if(!Object.hasOwn(fields,name) || name==="hang_hoa")throw Error("unknown_field");
    return fields[name]??"";
  });
  const title=f.title || v?.title || documentText(data)("Doanh thu và công nợ","Sales and receivables");
  const itemAt=v && f.body?f.body.split("\n").findIndex(line=>line.trim()==="{{hang_hoa}}"):-1;
  const rows=f.body?f.body.split("\n").flatMap(line=>{
    if(v && line.trim()==="{{hang_hoa}}")return items(data);
    return [line.split("|").map(x=>expand(x.trim()))];
  }):null;
  if(rows?.some(r=>r.length>6))throw Error("invalid_layout");
  return {...data,design:{title,rows,itemAt,note:expand(f.note),logo:png,color:f.color,align:f.align},
    ...(v?{slip:{...v,title}}:{})};
}
