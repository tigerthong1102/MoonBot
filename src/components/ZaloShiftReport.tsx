import { Select } from "./Select";
import { useState } from "react";
import { money, settle, summary, type OrderBook } from "../../shared/zalo-orders";
import { outstanding, remindWaiting, runLunch, shiftReport, shiftText } from "../../shared/zalo-shift";

function ledger(book:OrderBook) {
  // Only fixed labels, generated IDs and numeric fields go into the download.
  const rows=[["Mã","Trạng thái","Giữ","Tổng báo giá","Phí giao","Đã đối soát","Còn đối soát đơn xong","Hủy có tiền cần kiểm tra"]];
  for (const o of book.orders) {
    const value=["quote","kitchen","shipping","done"].includes(o.phase);
    rows.push([o.id,o.phase,o.hold?"Có":"",value?String(o.total):"",value?String(o.fee):"",
      String((o.paid ?? 0)+(o.settled ?? 0)),o.phase==="done"?String(outstanding(o)):"",o.phase==="cancelled"?String(o.paid ?? 0):""]);
  }
  const link=document.createElement("a");
  link.href=URL.createObjectURL(new Blob(["\ufeff"+rows.map(row=>row.join(",")).join("\r\n")],{type:"text/csv;charset=utf-8"}));
  link.download="startupbot-ca-thu.csv";link.click();
  window.setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}

type Props={book:OrderBook;update:(book:OrderBook)=>void;open:(id?:string)=>void};
export function ZaloShiftReport({book,update,open}:Props) {
  const r=shiftReport(book);
  const [status,notify]=useState("");
  const [cash,select]=useState("");
  const [mode,show]=useState<"report"|"kitchen"|"delivery"|"stock"|"review">("report");
  const selected=r.unpaid.find(o=>o.id===cash);
  const waiting=book.orders.filter(o=>!o.hold && o.question && o.reminded!==o.revision);
  const simulatable=book.orders.filter(o=>o.sample && !o.hold && !["cancelled","done"].includes(o.phase));
  return <div className="zo-stack">
    <div className="zo-between"><h4>Sổ ca · {r.finished.length}/{book.orders.length} đơn hoàn tất</h4>
      <button type="button" onClick={()=>open()}>← Quay lại quầy</button></div>
    <div className="zo-columns">
      <div className="zo-panel zo-stack">
        <h4>Việc tự động</h4>
        <p>Đã tạo {r.messages} tin gửi thử cho khách, nơi chuẩn bị và đội giao hàng bằng quy tắc, không gọi AI.</p>
        <div className="zo-line">
          <button type="button" className="zo-primary" disabled={!simulatable.length} onClick={()=>{
            const b=structuredClone(book);
            const count=runLunch(b);update(b);
            notify("Đã chạy thử đến cuối ca · "+count+" sự kiện mới. Giữ riêng đơn cần duyệt và đơn tự nhập.");
          }}>Chạy tiếp {simulatable.length} đơn mẫu</button>
          <button type="button" disabled={!book.shop.automatic || !waiting.length} onClick={()=>{
            const b=structuredClone(book);
            const count=remindWaiting(b);update(b);notify("Đã nhắc thử "+count+" khách. Mỗi yêu cầu chỉ nhắc một lần.");
          }}>Nhắc thử {waiting.length} khách</button>
        </div>
        <p className="zo-muted">Chạy tiếp sẽ giả lập khách bổ sung, chốt đơn, bếp làm xong và giao hàng. Không tự xác nhận tiền đã về.</p>
        {status && <p role="status" className="zo-tag">{status}</p>}
        <h4>Đối soát cuối ca</h4>
        {r.totals.map(([label,amount])=><div className="zo-between" key={label}><span>{label}</span><strong>{money(amount)}</strong></div>)}
        <div><button type="button" onClick={()=>ledger(book)}>Tải sổ CSV</button></div>
        <p className="zo-muted">Sổ chỉ chứa mã, trạng thái và số tiền. Không xuất tên, địa chỉ hoặc nội dung tin.</p>
        {r.refunds.map(o=><button type="button" key={o.id} onClick={()=>open(o.id)}>{o.id} · Kiểm tra hoàn {money(o.paid || 0)}</button>)}
        {!!r.unpaid.length && <form className="zo-stack" onSubmit={e=>{
          e.preventDefault();
          if (!selected) return;
          const b=structuredClone(book);
          const row=b.orders.find(o=>o.id===cash)!;
          const amount=Number(new FormData(e.currentTarget).get("received"));
          if (!settle(b,row,amount)) {notify("Số tiền chưa khớp. Vẫn giữ đơn trong danh sách đối soát.");return;}
          update(b);select("");notify("Đã đối soát "+cash+" · "+money(amount));
        }}>
          <label>Đơn đã hoàn tất cần đối soát ({r.unpaid.length})
            <Select native size="lg" className="w-full" value={cash} onChange={e=>select(e.target.value)}>
              <option value="">Chọn đơn đã nhận tiền</option>
              {r.unpaid.map(o=><option key={o.id} value={o.id}>{o.id} · {money(outstanding(o))}</option>)}
            </Select></label>
          {selected && <div key={cash} className="zo-stack">
            <p>{summary(selected)} · Cần khớp {money(outstanding(selected))}</p>
            <label>Tiền thực nhận lần cuối (đ)<input type="number" required min="1" name="received"/></label>
            <button>Đối chiếu số tiền</button>
          </div>}
        </form>}
      </div>
      <div className="zo-panel zo-stack">
        <h4>Phiếu công việc</h4>
        <div className="zo-line">
          {([["report","Chốt ca"],["kitchen","Chuẩn bị"],["delivery","Giao hàng"],["stock","Tồn kho"],["review","Cần duyệt"]] as const).map(([key,label])=>
            <button type="button" key={key} aria-pressed={mode===key} onClick={()=>show(key)}>{label}</button>)}
        </div>
        <div className="zo-box" aria-live="polite">{shiftText(book,mode).split("\n").map((line,i)=><p key={i}>{line}</p>)}</div>
        <p className="zo-muted">Từng phiếu chỉ hiện phần việc liên quan. Đơn đang giữ được tách khỏi phiếu chuẩn bị và giao hàng.</p>
        {mode==="review" && r.review.map(o=><button key={o.id} type="button" onClick={()=>open(o.id)}>Kiểm tra {o.id}</button>)}
      </div>
    </div>
  </div>;
}
