import { committed, confirmation, money, remind, stepOrder, used, type Order, type OrderBook } from "./zalo-orders.ts";
import { sampleMessage, supplement } from "./zalo-order-samples.ts";

export const outstanding = (o: Order) => o.total-(o.paid ?? 0)-(o.settled ?? 0);
const sum=(orders:Order[],amount:(o: Order)=>number)=>orders.reduce((s,o)=>s+amount(o),0);

export function shiftReport(b:OrderBook) {
  const finished=b.orders.filter(o=>o.phase==="done");
  const kitchen=b.orders.filter(o=>o.phase==="kitchen" && !o.hold);
  const shipping=b.orders.filter(o=>o.phase==="shipping" && !o.hold && !o.pickup);
  const review=b.orders.filter(o=>o.hold);
  const open=b.orders.filter(o=>committed(o) && o.phase!=="done");
  const confirmed=b.orders.filter(committed);
  const refunds=b.orders.filter(o=>o.phase==="cancelled" && o.paid && !o.refunded);
  const stock=b.shop.products.map(p=>({
    name:p.name,remaining:Math.round((p.limit-used(b,p.name))*1000)/1000,
    prepare:sum(kitchen,o=>Math.round((o.items.find(i=>i.name===p.name)?.count ?? 0)*1000))/1000,
    sold:sum(finished,o=>Math.round((o.items.find(i=>i.name===p.name)?.count ?? 0)*1000))/1000,
  }));
  const delivery=shipping.map(o=>({id:o.id,address:o.address,amount:outstanding(o)}));
  const unpaid=finished.filter(o=>outstanding(o)>0);
  const gross=sum(finished,o=>o.total);
  const fees=sum(finished,o=>o.fee);
  const goods=gross-fees;
  const verified=sum(finished,o=>o.total-outstanding(o));
  const unsettled=sum(unpaid,outstanding);
  const cod=sum(shipping,outstanding);
  const advances=sum(open,o=>o.paid ?? 0);
  const refund=sum(refunds,o=>o.paid ?? 0);
  const totals=[
    ["Hàng đã giao hoặc đã lấy",goods],["Phí giao của đơn hoàn tất",fees],["Tổng đơn hoàn tất",gross],
    ["Đã đối soát trên đơn hoàn tất",verified],["Còn phải đối soát",unsettled],
    ["Đã nhận trước trên đơn đang làm",advances],["Đang giao cần thu hộ",cod],
    ["Đơn hủy có tiền cần kiểm tra",refund],
  ] as const;
  const messages=b.notes.filter(n=>["kitchen","driver","customer"].includes(n.to)).length;
  return {stock,delivery,review,unpaid,refunds,finished,confirmed,kitchen,shipping,totals,messages,gross,fees,goods,verified,unsettled,cod,advances,refund};
}

export function shiftText(b:OrderBook,mode:"report"|"kitchen"|"delivery"|"stock"|"review"="report") {
  const r=shiftReport(b);
  if (mode==="kitchen") return b.shop.kitchen+" · "+r.kitchen.length+" đơn\n"+
    r.stock.filter(p=>p.prepare).map(p=>p.name+" × "+p.prepare).join("\n")+
    r.kitchen.filter(o=>o.instruction).map(o=>"\n"+o.id+" · "+o.instruction).join("");
  if (mode==="stock") return r.stock.map(p=>p.name+" · Còn "+p.remaining+" · Đã giao "+p.sold).join("\n");
  if (mode==="delivery") return b.shop.driver+" · "+r.shipping.length+" đơn · Thu hộ "+money(r.cod)+"\n"+
    r.delivery.map(d=>d.id+" · "+d.address+" · "+money(d.amount)).join("\n");
  if (mode==="review") return r.review.map(o=>o.id+" · "+o.hold).join("\n") || "Không có đơn cần duyệt.";
  return b.orders.length+" đơn · "+r.confirmed.length+" đã chốt · "+r.finished.length+" hoàn tất · "+r.review.length+" cần duyệt\n"+
    r.totals.map(([label,amount])=>label+" · "+money(amount)).join("\n")+"\n"+r.messages+" tin mẫu · 0 lượt gọi AI";
}

export function remindWaiting(b:OrderBook) {
  return b.orders.filter(o=>remind(b,o)).length;
}

// Explicitly simulated counterparties only. A newly typed order is never self-confirmed.
export function runLunch(b:OrderBook) {
  const n=b.notes.length;
  for (const o of [...b.orders].reverse()) {
    if (!o.sample || o.hold) continue;
    if (o.phase==="missing") {
      const text=supplement(b,o);
      if (text) sampleMessage(b,text,o);
    }
    if (o.phase==="quote") sampleMessage(b,confirmation(o),o);
    if (o.phase==="kitchen") stepOrder(b,o.id,o.revision,"ready");
    if (o.phase==="shipping") stepOrder(b,o.id,o.revision,"delivered");
  }
  return b.notes.length-n;
}
