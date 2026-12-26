import {documentText,unitLabel} from "./zalo-language.js";
// Sales and delivery slips for reconciliation only. Never infer VAT, cash or invoice status.
const digits=["không","một","hai","ba","bốn","năm","sáu","bảy","tám","chín"];
const groups=["","nghìn","triệu","tỷ","nghìn tỷ","triệu tỷ"];
export function dongWords(n) {
  if(!Number.isSafeInteger(n) || n<0)throw Error("invalid_amount");
  if(n===0)return "Không đồng";
  const parts=[];
  for(let k=0;n;k++,n=Math.floor(n/1000)){
    const chunk=n%1000;
    if(!chunk)continue;
    const h=Math.floor(chunk/100),t=Math.floor(chunk/10)%10,u=chunk%10;
    const words=[];
    if(h || n>=1000)words.push(digits[h],"trăm");
    if(t===1)words.push("mười");
    else if(t>1)words.push(digits[t],"mươi");
    else if(u && (h || n>=1000))words.push("lẻ");
    if(u)words.push(t>1 && u===1?"mốt":t && u===5?"lăm":digits[u]);
    if(k)words.push(groups[k]);
    parts.unshift(words.join(" "));
  }
  const words=parts.join(" ");
  return words[0].toUpperCase()+words.slice(1)+" đồng";
}
export function partyFields(raw,required=false) {
  const field=(key,max)=>{
    const v=raw?.[key] ?? "";
    if(typeof v!=="string" || v.length>max || /[\p{C}\p{Zl}\p{Zp}]/u.test(v)) throw Error("invalid_party");
    return v.trim().normalize("NFC");
  };
  const name=field("name",100),address=field("address",180),tax=field("tax",16);
  if((required && (!name || !address)) || (tax && !/^\d{10}(?:-?\d{3})?$|^\d{12}$/.test(tax)) ||
      (!name && (address || tax)))throw Error("invalid_party");
  return {name,address,tax};
}
export function merchant(raw) {
  if(!["household","company"].includes(raw?.kind))throw Error("invalid_party");
  const prefix=raw.prefix?.trim().toUpperCase() || "";
  if(!/^[A-Z0-9]{0,10}$/.test(prefix))throw Error("invalid_party");
  return {kind:raw.kind,prefix,...partyFields(raw,true)};
}
function amountWords(n){
  if(!Number.isSafeInteger(n) || n<0)throw Error("invalid_amount");
  if(!n)return "Zero dong";
  const small="zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
  const tens=["","","twenty","thirty","forty","fifty","sixty","seventy","eighty","ninety"];
  const scales=["","thousand","million","billion","trillion","quadrillion"];
  const parts=[];
  for(let k=0;n;k++,n=Math.floor(n/1000)){
    const chunk=n%1000;
    if(!chunk)continue;
    const h=Math.floor(chunk/100),r=chunk%100;
    const tail=r<20?small[r]:tens[Math.floor(r/10)]+(r%10?"-"+small[r%10]:"");
    parts.unshift([h?small[h]+" hundred":"",r?tail:"",scales[k]].filter(Boolean).join(" "));
  }
  const words=parts.join(" ");
  return words[0].toUpperCase()+words.slice(1)+" dong";
}
export const sellerType=(p,tr=documentText())=>({household:tr("Hộ kinh doanh","Household business"),company:tr("Doanh nghiệp","Company")})[p?.kind] || tr("Đơn vị bán hàng","Seller");
export function vietnameseSlip(s,o,details={},language="vi") {
  const tr=documentText({language});
  const seller=o.seller || (!o.completedAt && s.seller) || {name:"",address:"",tax:"",kind:"shop"};
  const buyer=partyFields(details.buyer);
  const delivery=details.type==="delivery";
  const kind=delivery?"PGH":"PBH",company=seller.kind==="company";
  const date=new Intl.DateTimeFormat(tr("vi-VN","en-GB"),{timeZone:"Asia/Ho_Chi_Minh",day:"2-digit",month:"2-digit",year:"numeric"});
  const sold=o.completedAt?date.format(o.completedAt):"";
  const issued=date.format(new Date());
  const number=[kind,seller.prefix || s.slot?.toUpperCase(),o.id].filter(Boolean).join("-");
  const signers=company?[tr("Người lập phiếu","Prepared by"),delivery?tr("Người giao hàng","Delivered by"):tr("Người bán hàng","Seller"),tr("Người mua hàng","Buyer"),tr("Người duyệt","Approved by")]:
    [tr("Người lập phiếu","Prepared by"),tr("Chủ hộ kinh doanh","Business owner"),delivery?tr("Người nhận hàng","Recipient"):tr("Người mua hàng","Buyer")];
  if(seller.kind==="shop")signers[1]=tr("Người bán hàng","Seller");
  if(company && delivery)signers[2]=tr("Người nhận hàng","Recipient");
  return {kind,title:delivery?tr("PHIẾU GIAO HÀNG","DELIVERY SLIP"):tr("PHIẾU BÁN HÀNG","SALES SLIP"),number,issued,sold,seller,buyer,
    sellerType:sellerType(seller,tr),signers,words:tr(dongWords,amountWords)(o.total),warning:tr("Phiếu đối chiếu nội bộ, không thay thế hóa đơn điện tử.","For internal reconciliation only. This slip does not replace an electronic invoice.")};
}
export const columns=["STT","Tên hàng hóa, dịch vụ","ĐVT","Số lượng","Đơn giá","Thành tiền"];
export const englishColumns=["No.","Item or service","Unit","Quantity","Unit price","Amount"];
export function slipItems(data) {
  const tr=documentText(data);
  const items=data.accounts[0].orders[0].items.map((i,index)=>{
    const numerator=BigInt(Math.round(i.count*1000))*BigInt(i.price);
    if(numerator%1000n!==0n)throw Error("invalid_amount");
    const amount=Number(numerator/1000n);
    if(!Number.isSafeInteger(amount) || amount<0)throw Error("invalid_amount");
    return [index+1,i.name,unitLabel(i.unit,1,tr) || tr("phần","serving"),i.count,i.price,amount];
  });
  const t=data.totals;
  if(items.reduce((sum,i)=>sum+i[5],0)!==t.goods || t.goods+t.fees!==t.gross ||
    t.unsettled<0 || t.gross-t.verified!==t.unsettled)throw Error("invalid_total");
  return items;
}
export function slipRows(data){
  const tr=documentText(data);
  const v=data.slip,o=data.accounts[0].orders[0],t=data.totals;
  if(data.design?.rows)return [[v.title],...data.design.rows,...(data.design.note?[[data.design.note]]:[]),[v.warning]];
  return [
    [v.title],[tr("Số phiếu","Slip number"),v.number],[tr("Ngày lập","Date issued"),v.issued],[tr("Mã đơn","Order ID"),o.id],...(v.sold?[[tr("Ngày hoàn tất","Completed"),v.sold]]:[]),
    [v.sellerType,v.seller.name],[tr("Địa chỉ bên bán","Seller address"),v.seller.address],[tr("Mã số thuế bên bán","Seller tax ID"),v.seller.tax],
    [tr("Người mua","Buyer"),v.buyer.name || "...................."],[tr("Địa chỉ bên mua","Buyer address"),v.buyer.address],[tr("Mã số thuế bên mua","Buyer tax ID"),v.buyer.tax],
    [tr("Giao nhận","Fulfillment"),o.pickup?tr("Khách tự lấy","Pickup"):tr("Giao hàng","Delivery")],[tr("Đơn vị tiền","Currency"),"VND"],tr(columns,englishColumns),...slipItems(data),
    [tr("Cộng tiền hàng","Subtotal"),t.goods],[tr("Phí giao hàng","Delivery fee"),t.fees],[tr("Tổng cộng","Total"),t.gross],[tr("Bằng chữ","In words"),v.words],
    [tr("Đã nhận","Received"),t.verified],[tr("Còn phải thu","Balance due"),t.unsettled],...(data.design?.note?[[data.design.note]]:[]),[v.warning],v.signers,v.signers.map(()=>tr("(Ký, ghi rõ họ tên)","(Signature and full name)"))
  ];
}
