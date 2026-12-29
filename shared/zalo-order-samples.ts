import { confirmation, newOrderBook, receiveOrder, stepOrder, type OrderBook, type Order } from "./zalo-orders.ts";

export function sampleMessage(b: OrderBook, text: string, o?: Order, name?: string) {
  const n=b.seen.length+1;
  return receiveOrder(b,{ id:"m"+n,sender:o?.sender ?? "demo-"+n, customer:o?.customer ?? (name || "Khách "+n),text,at:n });
}

export function lunchShift() {
  const b=newOrderBook();
  const names=["Hà","Nam","Chi","Khôi","Minh","Lan","Tùng","An","Vy","Linh"];
  for (let i=99;i>=0;i--) {
    const kind=i%10, name=names[Math.floor(i/10)]+" · "+(100-i);
    const address="giao "+(100-i)+" Đường mẫu, Quận "+(i%7+1);
    const item=b.shop.products[i%3].name;
    const text=kind===0 ? "Đặt 2 "+item : kind===1 ? item+", "+address
      : kind===2 ? "Đặt 2 suất, "+address : kind===3 ? "1 "+item+" không hành, "+address
      : (i%3+1)+" "+item+(i%4===0?" + 1 Trà tắc":"")+", "+address;
    const o=sampleMessage(b,text,undefined,name)!;
    o.sample=true;
    if (kind>=5) sampleMessage(b,confirmation(o),o);
    if (kind>=8) stepOrder(b,o.id,o.revision,"ready");
    if (kind===9) stepOrder(b,o.id,o.revision,"delivered");
  }
  return b;
}
export function supplement(b: OrderBook,o: Order) {
  if (o.items.length>1 && o.items.some(i=>!i.count)) return "";
  const item=o.items.length ? (o.items[0].count ? "" : "2 suất") : (o.loose ? "" : "2 ")+b.shop.products[0].name;
  return [item,o.address || o.pickup ? "" : "giao 12 Đường mẫu, Quận 1"].filter(Boolean).join(", ");
}
