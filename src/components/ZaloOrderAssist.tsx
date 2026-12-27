import { useState } from "react";
import { money, newOrderBook, receiveOrder, summary, type Product } from "../../shared/zalo-orders";

type Rates = { products: Product[]; fee: number };

// One source at a time. Neither demo prices nor simulated receipts can reach the real reply field.
function calculate(text:string,rates:Rates) {
  if (text.length>2000 || !text.trim()) return;
  const b=newOrderBook({...rates,automatic:true,kitchen:"A",driver:"B"});
  const o=receiveOrder(b,{text,id:"source",sender:"source",customer:"",at:1});
  if (!o || o.hold || !o.items.length) return;
  if (o.phase==="missing") return o.question;
  if (o.phase!=="quote") return;
  return summary(o)+" · "+(o.pickup?"Tự lấy":o.address+" · Phí giao "+money(o.fee))+
    " · Tổng "+money(o.total)+". Bạn xác nhận giúp mình đơn này nhé.";
}

function readRates(lines:string,fee:string):Rates|undefined {
  const products:Product[]=[];
  for (const line of lines.trim().split("\n")) {
    const entry=/^(.{1,48}?)\s+([1-9]\d{0,8})$/u.exec(line.trim());
    if (!entry) return;
    products.push({name:entry[1],price:Number(entry[2]),limit:99});
  }
  if (!/^\d{1,8}$/.test(fee)) return;
  try {
    const rates={products,fee:Number(fee)};
    newOrderBook({...rates,automatic:true,kitchen:"A",driver:"B"});
    return rates;
  } catch { return; }
}

export function ZaloOrderAssist({ source, useDraft }: { source?: string; useDraft:(text:string)=>void }) {
  const [rates,save]=useState<Rates>();
  const [error,fail]=useState(false);
  const suggestion=source && rates ? calculate(source,rates) : undefined;
  return <details className="grid min-w-0 gap-2 text-sm" lang="vi">
    <summary className="min-h-11 cursor-pointer py-3 font-medium">Tính đơn từ tin nhắn · Không dùng AI</summary>
    <p className="text-ink-secondary">Chỉ tính theo một tin đang mở. Giá dùng trong phiên này. Kiểm tra tồn kho và nội dung trước khi duyệt gửi.</p>
    {rates ? <div className="grid gap-2">
      <p>{rates.products.map(p=>p.name+" "+money(p.price)).join(" · ")} · Phí giao {money(rates.fee)}</p>
      {source && (suggestion ? <>
        <p className="break-words" data-zalo-quote="">{suggestion}</p>
        <button type="button" className="ui-button min-h-11" onClick={()=>useDraft(suggestion)}>Dùng làm bản nháp</button>
      </> : <p>Chưa đủ rõ để tính an toàn. Hãy kiểm tra tin và soạn trả lời.</p>)}
      <button type="button" className="ui-button min-h-11" onClick={()=>save(undefined)}>Xóa bảng giá phiên này</button>
    </div> : <form className="grid gap-2" autoComplete="off" onSubmit={event=>{
      event.preventDefault();
      const f=new FormData(event.currentTarget);
      const next=readRates(String(f.get("rates")),String(f.get("fee")));
      fail(!next);if (next) save(next);
    }}>
      <label className="grid gap-1">Mỗi dòng một tên hàng và giá bằng đồng, ví dụ “Cơm gà 45000”
        <textarea rows={3} maxLength={3000} name="rates" required spellCheck={false} className="rounded-md border border-ink-secondary bg-card p-2 text-[16px]"/></label>
      <label className="grid gap-1">Phí giao mỗi đơn (đ)
        <input type="number" name="fee" min="0" max="99999999" required className="min-h-11 rounded-md border border-ink-secondary bg-card p-2 text-[16px]"/></label>
      {error && <p role="alert">Nhập tối đa 50 tên khác nhau và giá nguyên dương, không dùng dấu phân cách hàng nghìn.</p>}
      <button className="ui-button min-h-11">Áp dụng bảng giá</button>
    </form>}
  </details>;
}
