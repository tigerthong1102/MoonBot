import {unitLabel,periodLabel,shopText as tr} from "./zalo-language.js";
import { copyText } from "./clipboard-write.js";

const money=n=>n.toLocaleString(tr("vi-VN","en-US"))+" ₫";
function add(parent,tag,label,cls) {
  const node=document.createElement(tag);
  if (cls) node.className=cls;
  node.textContent=label;
  parent.append(node);
  return node;
}
const paths={
  close:"M6 6L18 18M6 18L18 6",
  print:"M6 8V3h12v5M6 17H3a1 1 0 0 1-1-1v-6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v6a1 1 0 0 1-1 1h-3M6 14h12v7H6zM17 11h1",
  copy:"M8 4V3a1 1 0 0 1 1-1h11a2 2 0 0 1 2 2v11a1 1 0 0 1-1 1h-2 M4 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2Z",
  share:"M12 15V2m-5 5 5-5 5 5M7 10H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2h-2",
  messages:"M5 3h14a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H9l-6 3v-4a3 3 0 0 1-1-2V6a3 3 0 0 1 3-3ZM7 9h10M7 13h6",
  refresh:"M21 3v6h-6M3 21v-6h6M21 9A9.5 9.5 0 0 0 4 7M3 15a9.5 9.5 0 0 0 17 2",
};
export function actionIcon(control,kind,ref="") {
  const label=control.textContent.trim()+(ref?" "+ref:"");
  control.title=label;control.setAttribute("aria-label",label);
  control.classList.add("zalo-action");control.dataset.icon=kind;
  const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
  for(const [key,value] of Object.entries({viewBox:"0 0 24 24",width:21,height:21,fill:"none",stroke:"currentColor",
    "stroke-width":1.8,"stroke-linecap":"round","stroke-linejoin":"round","aria-hidden":"true"}))svg.setAttribute(key,String(value));
  const path=document.createElementNS(svg.namespaceURI,"path");
  path.setAttribute("d",paths[kind]);svg.append(path);
  control.replaceChildren(svg);return control;
}
function button(row,kind,title,click) {
  const b=actionIcon(add(row,"button",title,"ui-button"),kind);
  b.type="button";
  b.onclick=click;
}
export function reportText(s) {
  const t=s.totals,store=s.book?s.accounts[0].name:tr("Tất cả cửa hàng","All shops");
  return [periodLabel(s),store+(s.asOf?" · "+s.asOf:""),
    t.finished+tr(" đơn hoàn tất"," completed orders"),tr("Tiền hàng ","Goods ")+money(t.goods)+tr(" · Phí giao "," · Delivery ")+money(t.fees),
    tr("Tổng đơn ","Order value ")+money(t.gross),tr("Đã nhận trong kỳ ","Received this period ")+money(t.received)+tr(" · Đã hoàn "," · Refunded ")+money(t.returned),
    ...(t.adjustment?[tr("Điều chỉnh ","Adjustment ")+money(t.adjustment)]:[]),tr("Thu ròng ","Net receipts ")+money(t.net),
    tr("Nợ đầu kỳ ","Opening balance ")+money(t.opening)+tr(" · Phát sinh "," · New ")+money(t.issued)+tr(" · Thu nợ "," · Collected ")+money(t.recovered),
    tr("Còn phải thu cuối kỳ ","Closing balance ")+money(t.unsettled),tr("Trả trước ","Deposits ")+money(t.advances)+tr(" · Cần hoàn "," · Refund due ")+money(t.refund),
    ...(t.cod?[tr("Chờ thu hộ khi giao ","To collect on delivery ")+money(t.cod)]:[]),
    ...(s.accounts.some(a=>a.legacy)?[tr("Sổ cũ có ngày ghi nhận ước tính.","Dates on migrated records are estimates.")]:[])].join("\n");
}
export function orderText(o,role="customer") {
  if(!o || o.hold || o.contactExpired || o.paymentReview || !["quote","kitchen","shipping","done"].includes(o.phase))return "";
  const paid=(o.paid || 0)+(o.settled || 0),due=o.total-paid;
  if(!Number.isSafeInteger(due) || due<0)return "";
  const items=o.items.map(i=>i.name+" × "+i.count.toLocaleString(tr("vi-VN","en-US"))+(i.unit?" "+unitLabel(i.unit,i.count):"")).join(", ");
  if(role==="kitchen")return o.phase!=="kitchen"?"":[tr("Chuẩn bị ","Prepare ")+o.id,items,
    ...(o.instruction?[tr("Kiểm tra lời dặn riêng trước khi làm.","Check the preparation notes first.")]:[]),
    o.pickup?tr("Khách tự lấy","Pickup"):tr("Giao hàng","Delivery")].join("\n");
  if(role==="driver")return o.phase!=="shipping" || o.pickup || !o.address?"":[tr("Giao đơn ","Deliver ")+o.id,o.address,
    due?tr("Thu hộ ","Collect ")+money(due):tr("Đã trả đủ, không thu thêm.","Paid in full. Do not collect.")].join("\n");
  if(role!=="customer")return "";
  const stage=({quote:tr("Báo giá ","Quote "),kitchen:tr("Đang chuẩn bị ","Preparing "),
    shipping:o.dispatched?tr("Đang giao ","Out for delivery "):tr("Đã chuẩn bị ","Ready "),done:tr("Đã hoàn tất ","Completed ")})[o.phase];
  return [stage+o.id,items,(o.pickup?tr("Tự lấy","Pickup"):tr("Phí giao ","Delivery ")+money(o.fee))+tr(" · Tổng "," · Total ")+money(o.total),
    ...(o.phase==="done" || paid?[tr("Đã nhận ","Received ")+money(paid)+tr(" · Còn thu "," · Balance ")+money(due)]:[]),
    ...(o.phase==="quote" && o.revision?[tr("Xác nhận bằng “Chốt ","Reply “Confirm ")+o.id+"-"+o.revision+"”"]:[])].join("\n");
}

export function shareOrder(parent,o,role="customer") {
  const choices=[["customer",tr("Khách hàng","Customer")],["kitchen",tr("Bếp hoặc kho","Kitchen or warehouse")],["driver",tr("Tài xế","Driver")]]
    .filter(([key])=>orderText(o,key));
  if(!choices.length)return;
  const label=add(parent,"label",tr("Phiếu dành cho","Prepare for"));
  const select=add(label,"select","");
  for(const [value,title] of choices) {
    const item=add(select,"option",title);item.value=value;
  }
  const body=add(parent,"div","");
  const drafts=new Map();
  let previous;
  function draw(){
    const current=body.querySelector("textarea");
    if(current)drafts.set(previous,current.value);
    body.replaceChildren();
    const selected=select.value;
    previous=selected;
    if(!selected)return;
    const text=orderText(o,selected);
    if(!text)return;
    if(selected==="driver")add(body,"small",tr("Có địa chỉ giao. Chỉ chia sẻ với tài xế được giao đơn.","Includes the delivery address. Share only with the assigned driver."));
    const receipt=o.delivery?.[selected];
    if(receipt && ["sent","resolved","sending","pending","unknown"].includes(receipt)) {
      add(body,"small",["sent","resolved"].includes(receipt)
        ?tr("Đã có biên nhận gửi cho bên này. Kiểm tra trước khi chuyển tiếp.","A previous message has a receipt. Check before forwarding.")
        :tr("Tin đang chờ hoặc cần đối chiếu. Tránh gửi trùng.","A message is pending or unverified. Avoid duplicate sends."));
    }
    shareText(body,drafts.get(selected) ?? text,tr("Xem và sửa phiếu","Preview and edit slip"),true);
  }
  select.onchange=draw;
  select.value=role;
  if(!choices.some(([key])=>key===role)){
    select.selectedIndex=-1;
    add(body,"small",tr("Đơn chưa ở bước phù hợp với người nhận này. Chưa gửi tin.","The order is not ready for this recipient. Nothing sent."));
  }else draw();
}
export function shareText(parent,text,label=tr("Soạn để chuyển tiếp","Edit before forwarding"),preview=false,compact=false) {
  const row=add(parent,"div","","controls zalo-share");
  const edit=add(parent,"details","");
  if(compact)edit.remove();
  add(edit,"summary",label);
  const area=add(edit,"textarea","");
  area.setAttribute("aria-label",tr("Nội dung chuyển tiếp","Forwarded text"));
  area.rows=preview?Math.min(7,text.split("\n").length+2):7;area.value=text;
  if(preview){
    edit.open=true;
    const length=add(edit,"small","");
    function count(){
      const n=area.value.length;
      length.textContent=n>2000?tr("Dài hơn 2.000 ký tự. Rút gọn trước khi gửi qua API của bot.","Over 2,000 characters. Shorten before using the Bot API."):
        tr("Chưa gửi. Chọn đúng người nhận khi chia sẻ.","Not sent. Choose the right recipient when sharing.");
    }
    area.oninput=count;count();
  }
  add(edit,"small",tr("Có thể sửa hoặc dán thêm trước khi gửi. Sổ gốc sẽ không thay đổi.","Edit or paste text before sharing. The original record stays unchanged."));
  parent.append(row);
  const feedback=add(parent,"small","");
  feedback.setAttribute("role","status");
  const content=()=>row.closest('[data-stale="true"]')?"":area.value.trim();
  async function copy(forward) {
    const value=content();
    if (value && await copyText(value)==="copied") {
      feedback.textContent=forward?tr("Đã sao chép. Dán vào Zalo hoặc ứng dụng muốn chuyển tiếp.","Copied. Paste into Zalo or another app."):tr("Đã sao chép. Bạn có thể dán vào tin nhắn hoặc ghi chú.","Copied. Paste into a message or note.");
      return;
    }
    if (!row.isConnected || row.parentNode!==parent || row.closest('[data-stale="true"]')) return;
    if(!edit.isConnected)parent.insertBefore(edit,row);
    edit.open=true;area.focus();area.select();
    feedback.textContent=value?tr("Hãy chọn Sao chép trong trình đơn của thiết bị.","Choose Copy in your device menu."):tr("Nhập nội dung trước khi chia sẻ.","Enter text before sharing.");
  }
  button(row,"copy",tr("Sao chép","Copy"),()=>copy(false));
  button(row,"share",tr("Chia sẻ","Share"),async()=>{
    const value=content();
    if(!value || typeof navigator.share!=="function") return copy(true);
    feedback.textContent="";
    try {await navigator.share({text:value});}
    catch(e) {
      if(e.name!=="AbortError") feedback.textContent=tr("Chưa mở được chia sẻ. Hãy sao chép rồi dán vào nơi muốn gửi.","Sharing is unavailable. Copy the text and paste it into your preferred app.");
    }
  });
}
