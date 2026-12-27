import { Select } from "./Select";
import { useRef, useState } from "react";
import { money, normalizeOrderText, summary, used, type Order, type OrderBook, type Phase } from "../../shared/zalo-orders";
import { lunchShift, sampleMessage } from "../../shared/zalo-order-samples";
import { group, phaseLabels, ZaloOrderDetail } from "./ZaloOrderDetail";
import { ZaloOrderSetup } from "./ZaloOrderSetup";
import { ZaloShiftReport } from "./ZaloShiftReport";
import "./zalo-order-desk.css";

type Tab = Phase | "all";
const labels={all:"Tất cả", ...phaseLabels};
function showTotal(o: Order) {
  return o.hold || ["missing","cancelled"].includes(o.phase) ? "—" : money(o.total);
}

function Totals({book}:{book:OrderBook}) {
  const done=book.orders.filter(o=>o.phase==="done");
  const waiting=book.orders.filter(o=>group(o)==="kitchen");
  return <div className="zo-metrics">
    <div><span>Đơn trong ca</span><strong>{book.orders.length}</strong></div>
    <div><span>Cần bạn duyệt</span><strong>{book.orders.filter(o=>o.hold).length}</strong></div>
    <div><span>Đã hoàn tất · {done.length} đơn</span><strong>{money(done.reduce((n,o)=>n+o.total,0))}</strong></div>
    <details><summary>Phiếu chuẩn bị · {waiting.length}</summary>
      <p className="zo-muted">{book.shop.kitchen} · Đã loại đơn tạm giữ</p>
      {book.shop.products.map(p=><p key={p.name} className="zo-between"><span>{p.name}</span>
        <span><strong>{waiting.reduce((s,o)=>s+(o.items.find(i=>i.name===p.name)?.count || 0),0)}</strong> · Còn bán {p.limit-used(book,p.name)}</span></p>)}
    </details>
  </div>;
}

// A local simulation. No real inbox, customer details, provider credentials or model calls.
export function ZaloOrderDesk({back}:{back?:()=>void}) {
  const [book,set]=useState(lunchShift);
  const [page,go]=useState<"desk"|"shop"|"new"|"report">("desk");
  const [tab,switchTab]=useState<Tab>("all");
  const [query,search]=useState("");
  const [selected,select]=useState("");
  const [error,fail]=useState("");
  const [status,notify]=useState("");
  const root=useRef<HTMLDivElement>(null);
  const detail=useRef<HTMLDivElement>(null);
  const filter=normalizeOrderText(query);
  const matches=(o:Order)=>(tab==="all" || tab===group(o)) &&
    normalizeOrderText([o.id,o.customer,summary(o),o.address].join(" ")).includes(filter);
  const rows=book.orders.filter(matches);
  const order=rows.find(o=>o.id===selected) ?? rows[0];
  function open(id:string) {
    select(id);fail("");notify("");
    requestAnimationFrame(()=>{ detail.current?.scrollTo?.(0,0);detail.current?.focus(); });
  }
  function focusRow(id?:string) {
    requestAnimationFrame(()=>{
      const row=id && root.current?.querySelector<HTMLButtonElement>('[data-order="'+id+'"]');
      if (row) row.focus();
      else root.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
    });
  }
  function reset() { switchTab("all"); search(""); select(""); fail(""); notify(""); go("desk"); }
  function change(update:(b:OrderBook)=>boolean) {
    const b=structuredClone(book);
    if (!update(b)) { fail("Kiểm tra hàng, số lượng, giá, tiền đã nhận, ghi chú và địa chỉ có số nhà, tên đường. Nếu đã hết hàng, hãy chọn món khác.");return; }
    const changed=b.orders.find(o=>o.id===order.id)!;
    changed.sample=false;
    set(b);fail("");
    const last=b.notes.at(-1);
    const target=last?.to==="driver" || last?.to==="kitchen" ? last.target : "";
    notify(changed.id+" · "+phaseLabels[group(changed)]+(target?" · "+target:""));
    if (!matches(changed)) {
      const remaining=b.orders.filter(matches);
      const next=remaining[rows.indexOf(order)] || remaining.at(-1);
      select((root.current?.clientWidth ?? 0)<800 ? "" : next?.id ?? "");
      focusRow(next?.id);
    } else {
      select(changed.id);
      requestAnimationFrame(()=>{ detail.current?.scrollTo?.(0,0);detail.current?.focus(); });
    }
  }
  return <div className="zo-desk" ref={root} lang="vi" dir="ltr">
    <div className="zo-between">
      <div><h3>Quầy đơn Zalo</h3><p className="zo-muted">Giả lập · Không gửi ra ngoài · Không dùng token AI</p></div>
      <div className="zo-line">{back && <button type="button" onClick={back}>Về Zalo</button>}
        {page==="desk" && <>
          <button type="button" onClick={()=>go("report")}>Sổ ca</button>
          <button type="button" onClick={()=>go("shop")}>Cài đặt ca</button>
          <button type="button" className="zo-primary" onClick={()=>go("new")}>+ Tin đặt hàng</button>
        </>}</div>
    </div>
    {page==="report" ? <ZaloShiftReport book={book} update={set} open={id=>{
      if (id) {reset();open(id);} else go("desk");
    }}/> : page==="shop" ? <ZaloOrderSetup book={book} apply={b=>{set(b);reset();}} close={()=>go("desk")}/>
      : page==="new" ? <form className="zo-panel zo-stack" autoComplete="off" onSubmit={e=>{
        e.preventDefault();
        const f=new FormData(e.currentTarget), text=String(f.get("message")).trim();
        if (!text) return;
        const b=structuredClone(book);
        const o=sampleMessage(b,text,undefined,String(f.get("customer")).trim());
        if (!o) { fail("Hãy nhập tin đặt hàng đầu tiên của khách.");return; }
        set(b);reset();open(o.id);
      }}>
        <h4>Đóng vai một khách mới</h4>
        <p>{book.shop.products.map(p=>p.name+" · "+(p.price?money(p.price):"Chưa đặt giá")).join("  /  ")}</p>
        <label>Tên khách mẫu (tùy chọn)<input name="customer" maxLength={48} placeholder="Khách mới" /></label>
        <label>Tin đặt hàng<textarea required rows={3} spellCheck={false} name="message" maxLength={500} defaultValue={"Cho mình 2 "+book.shop.products[0].name}/></label>
        <p className="zo-muted">Thử thiếu địa chỉ để xem cách hỏi lại, hoặc thêm “giao 12 Đường mẫu” hay “tự lấy”.</p>
        {error && <p role="alert">{error}</p>}
        <div className="zo-line"><button className="zo-primary">Nhận tin thử</button>
          <button type="button" onClick={()=>{go("desk");fail("");}}>Quay lại</button></div>
      </form> :
      <>
        <Totals book={book}/>
        <div className="zo-compact">
          <Select native size="lg" className="w-full" aria-label="Lọc tình trạng đơn" value={tab} onChange={e=>{switchTab(e.target.value as Tab);select("");notify("");fail("");}}>
            {(Object.keys(labels) as Tab[]).map(t=><option key={t} value={t}>{labels[t]} · {t==="all"?book.orders.length:book.orders.filter(o=>group(o)===t).length}</option>)}
          </Select>
          <button type="button" onClick={()=>{switchTab(tab==="review"?"all":"review");select("");notify("");fail("");}}>
            {tab==="review" ? "Tất cả · "+book.orders.length : "Cần duyệt · "+book.orders.filter(o=>o.hold).length}
          </button>
        </div>
        <div className="zo-tabs" role="group" aria-label="Lọc tình trạng đơn">
          {(Object.keys(labels) as Tab[]).map(t=><button key={t} type="button" aria-pressed={tab===t}
            onClick={()=>{switchTab(t);select("");notify("");fail("");}}>
            {labels[t]} <span>{t==="all"?book.orders.length:book.orders.filter(o=>group(o)===t).length}</span>
          </button>)}
        </div>
        <div className="zo-columns" data-detail={!!selected && !!order}>
          <div className="zo-stack zo-list">
            {status && <p role="status" className="zo-tag">{status}</p>}
            <input aria-label="Tìm đơn" placeholder="Tìm theo mã, khách, hàng hoặc địa chỉ" type="search" value={query} onChange={e=>{search(e.target.value);select("");notify("");fail("");}} />
            {rows.length===0 ? <div className="zo-panel zo-stack"><p>{query?"Không tìm thấy đơn.":"Chưa có đơn ở đây."}</p>
              <button type="button" onClick={reset}>Xem tất cả</button></div> :
              <div className="zo-rows">{rows.map(o=><button key={o.id} data-order={o.id} className="zo-row" type="button" aria-pressed={order===o} onClick={()=>open(o.id)}>
                <span><strong>{o.customer}</strong><span className="zo-muted">{o.id}</span></span>
                <span className="zo-item">{summary(o) || "Chưa rõ loại hàng"}<span className="zo-muted">{o.pickup?"Tự lấy":o.address || "Thiếu địa chỉ"}</span></span>
                <span className="zo-right"><span className={o.hold?"zo-warn":"zo-tag"}>{phaseLabels[group(o)]}</span><span>{showTotal(o)}</span></span>
              </button>)}</div>}
          </div>
          {order && <div ref={detail} className="zo-panel zo-detail zo-stack" tabIndex={-1}>
            <button type="button" className="zo-return" onClick={()=>{select("");fail("");notify("");focusRow(order.id);}}>← Danh sách đơn</button>
            {error && <p role="alert">{error}</p>}
            <ZaloOrderDetail key={order.id+"-"+order.revision} book={book} order={order} change={change}/>
          </div>}
        </div>
      </>}
    <p className="zo-muted">Chỉ dùng dữ liệu mẫu. Đóng bản thử hoặc tải lại sẽ xóa ca. Cài đặt ca để đổi bảng giá, tồn kho và nơi nhận việc.</p>
  </div>;
}
