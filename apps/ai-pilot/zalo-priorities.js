import {unitLabel,shopText as tr} from "./zalo-language.js";
// Derived from the current snapshot. Preparing a handoff never dispatches it or marks money received.
const money=n=>n.toLocaleString(tr("vi-VN","en-US"))+" ₫";
export const remaining=o=>o.total-(o.paid || 0)-(o.settled || 0);
export function resumeHint(o,roles){
  if(o.deliveryFailed){
    if(o.contactExpired || !o.address)return tr("Không còn địa chỉ giao. Hãy kiểm tra với tài xế và xử lý hàng trả về.",
      "The address is no longer available. Check with the driver and handle the return.");
    if(!roles?.includes("driver"))return tr("Ghép lại tài xế trước khi giao lại.","Link the driver again before retrying delivery.");
  }
  if((o.paid??0)+(o.settled??0)>o.total)return tr("Kiểm tra khoản thu vượt tiền đơn.","Check the overpayment.");
  return tr("Chờ xác nhận gửi tin. Nếu chưa rõ, hãy đối chiếu nhật ký trước khi tiếp tục.",
    "Wait for send confirmation. If delivery is uncertain, check the activity log before resuming.");
}
export const awaitingMoney=o=>o.phase==="done" && remaining(o)>0;
const refund=o=>o.phase==="cancelled" && o.paid>0 && !o.refunded;
const making=o=>o.phase==="kitchen" && !o.hold;
const packing=o=>o.phase==="shipping" && !o.hold && !o.dispatched;

export function shiftTasks(orders) {
  const tasks=[];
  const add=(filter,selected,label)=>{if(selected.length)tasks.push({filter,count:selected.length,label});};
  const refunds=orders.filter(refund),debt=orders.filter(awaitingMoney);
  const review=orders.filter(o=>o.paymentReview || (o.hold && !refund(o) && !["done","cancelled"].includes(o.phase)));
  const ready=orders.filter(packing);
  const prep=orders.filter(making);
  const pickup=ready.filter(o=>o.pickup).length;
  add("refund",refunds,tr("Kiểm tra hoàn ","Check refund ")+money(refunds.reduce((s,o)=>s+o.paid,0)));
  add("review",review,tr("Duyệt yêu cầu của khách","Review customer requests"));
  if(ready.length) add("ready",ready,[pickup && pickup+tr(" đơn tự lấy"," for pickup"),ready.length-pickup && (ready.length-pickup)+tr(" đơn chờ giao"," ready for delivery")].filter(Boolean).join(" · "));
  add("kitchen",prep,tr("Chuẩn bị hàng","Prepare items"));
  add("debt",debt,tr("Đối soát ","Check payment ")+money(debt.reduce((s,o)=>s+remaining(o),0)));
  return tasks;
}
export const extraFilters={ready:packing,debt:awaitingMoney,refund};
export function pickSheet(orders) {
  const list=orders.filter(making).sort((a,b)=>a.at-b.at);
  if(!list.length)return "";
  const totals=new Map();
  for(const order of list)for(const item of order.items) {
    const id=JSON.stringify([item.name,item.unit]);
    const row=totals.get(id) ?? {name:item.name,unit:item.unit,amount:0};
    row.amount+=Math.round(item.count*1000);
    totals.set(id,row);
  }
  // A preparation team needs quantities and order IDs, never customer or payment details.
  return [tr("Phiếu chuẩn bị · ","Preparation list · ")+list.length+tr(" đơn",list.length===1?" order":" orders"),
    ...Array.from(totals.values(),i=>i.name+" × "+(i.amount/1000).toLocaleString(tr("vi-VN","en-US"))+(i.unit?" "+unitLabel(i.unit,i.amount/1000):"")),
    "",...list.map(o=>o.id+" · "+o.items.map(i=>i.name+" × "+i.count.toLocaleString(tr("vi-VN","en-US"))+(i.unit?" "+unitLabel(i.unit,i.count):"")).join(", ")+
      (o.instruction?tr(" · Xem ghi chú riêng trước khi làm"," · Check individual instructions"):""))].join("\n");
}
export function paymentDraft(o) {
  if(!awaitingMoney(o) || o.paymentReview || o.hold || o.contactExpired)return "";
  const received=(o.paid || 0)+(o.settled || 0);
  return tr("Chào bạn, mình xin đối chiếu đơn ","Hello, could we check the payment for order ")+o.id+tr(" tổng "," with a total of ")+money(o.total)+
    (received?tr(", cửa hàng đã ghi nhận ",". We have recorded ")+money(received):"")+tr(". Số tiền còn chờ đối chiếu là ",". The remaining balance to verify is ")+money(remaining(o))+
    tr(". Nếu bạn đã thanh toán, cho mình xin thời điểm giao dịch để kiểm tra nhé. Cảm ơn bạn!",". If you have already paid, please tell us the transaction time so we can check. Thank you!");
}
