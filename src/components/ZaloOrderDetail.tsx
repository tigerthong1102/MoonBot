import { useState } from "react";
import {
  changeDestination, committed, confirmation, editOrder, money, reconcile, stepOrder, summary, used,
  type Order, type OrderAction, type OrderBook, type Phase,
} from "../../shared/zalo-orders";
import { sampleMessage, supplement } from "../../shared/zalo-order-samples";

export const phaseLabels: Record<Phase,string> = {
  missing:"Chờ bổ sung",review:"Cần duyệt",quote:"Chờ chốt",kitchen:"Chuẩn bị",shipping:"Giao / lấy",done:"Hoàn tất",cancelled:"Đã hủy",
};
export const group = (o: Order) => o.hold ? "review" : o.phase;
type Props = { book: OrderBook; order: Order; change: (update: (b: OrderBook)=>boolean)=>void };

function Payment() {
  return <>
    <label>Số tiền đã nhận sau đối soát (đ)
      <input name="paid" type="number" min="0" required placeholder="0 nếu chưa nhận"/></label>
    <label className="zo-line"><input required type="checkbox"/>Đã kiểm tra giao dịch mẫu, không dựa vào lời khách</label>
  </>;
}

function Correction({book,order:o,change,close}: Props & {close:()=>void}) {
  const [pickup,setPickup]=useState(o.pickup);
  const [instruction,guide]=useState(o.instruction || "");
  const [standard,mark]=useState(false);
  return <form className="zo-stack" autoComplete="off" onSubmit={event=>{
    event.preventDefault();
    const data=new FormData(event.currentTarget);
    change(b=>{
      for (const [i,p] of b.shop.products.entries()) {
        if (!p.price && data.get("price"+i)) {
          const price=Number(data.get("price"+i));
          if (!Number.isInteger(price) || price<=0 || price>1e9) return false;
          p.price=price;
        }
      }
      const items=b.shop.products.map(({name,price},i)=>({name,price,count:Number(data.get("qty"+i))})).filter(i=>i.count>0);
      return editOrder(b,o.id,o.revision,items,String(data.get("where") || ""),pickup,instruction,o.paymentReview ? Number(data.get("paid")) : undefined);
    });
  }}>
    <p>Kiểm tra yêu cầu của khách. Nhập số lượng cần bán. Để trống địa chỉ nếu cần hỏi khách.</p>
    {book.shop.products.map(({name,price,limit},i)=><div className="zo-stack" key={name}><label className="zo-between"><span>{name} · {price?money(price):"Chưa đặt giá"}<br/>Còn {limit-used(book,name)}</span>
      <input aria-label={"Số lượng "+name} name={"qty"+i} type="number" min="0" max="99" defaultValue={o.items.find(line=>line.name===name)?.count || ""}/></label>
      {!price && <label>Đặt giá {name} cho ca này (đ)<input name={"price"+i} type="number" min="1" max="1000000000"/></label>}</div>)}
    {o.paymentReview && <Payment/>}
    <label className="zo-line"><input type="checkbox" checked={pickup} onChange={e=>setPickup(e.target.checked)}/>Khách tự lấy</label>
    <label>Địa chỉ giao<input name="where" maxLength={180} disabled={pickup} defaultValue={o.address}/></label>
    <label>Ghi chú cho nơi chuẩn bị
      <input maxLength={120} placeholder="Ví dụ: Không hành" value={instruction} onChange={e=>{guide(e.target.value);mark(false);}}/></label>
    <p className="zo-muted">Khách và nơi chuẩn bị sẽ thấy ghi chú. Không nhập địa chỉ, số điện thoại hoặc thông tin riêng tư.</p>
    {o.hold && !instruction.trim() && <label className="zo-line"><input type="checkbox" required checked={standard} onChange={e=>mark(e.target.checked)}/>Đã kiểm tra, không có yêu cầu riêng</label>}
    <div className="zo-line"><button className="zo-primary">Gửi lại cho khách mẫu</button><button type="button" onClick={close}>Để sau</button></div>
  </form>;
}

export function ZaloOrderDetail({book,order:o,change}: Props) {
  const [mode,setMode]=useState<"view"|"edit"|"cancel"|"verify">("view");
  const notes=book.notes.filter(n=>n.order===o.id);
  const incoming=notes.filter(n=>n.to==="inbound").at(-1);
  const closed=["done","cancelled"].includes(o.phase);
  const step=(action: OrderAction)=>change(b=>stepOrder(b,o.id,o.revision,action));
  const receive=(message:string)=>change(b=>!!sampleMessage(b,message,b.orders.find(x=>x.id===o.id)));
  const next=o.phase==="missing" ? supplement(book,o) : "";
  const action=o.proposedAddress ? "Khách xác nhận địa chỉ" : o.hold ? committed(o) ? "Xử lý thay đổi" : "Kiểm tra đơn"
    : next ? "Khách bổ sung" : o.phase==="quote" ? "Khách chốt đơn"
    : o.phase==="kitchen" ? "Đã chuẩn bị xong" : o.phase==="shipping" ? (o.pickup?"Khách đã lấy":"Đã giao") : "";
  return <div className="zo-stack">
    <div className="zo-between"><h4>{o.id} · {o.customer}</h4><span className="zo-tag">{phaseLabels[group(o)]}</span></div>
    <div className="zo-box"><p>{summary(o) || (o.loose ? o.loose+" phần · Chưa rõ loại" : "Chưa rõ hàng cần đặt")}</p>
      {!!o.paid && <p>Đã nhận {money(o.paid)} · Còn {money(o.total-o.paid)}</p>}
      {o.instruction && <p>{o.instruction}</p>}
      <p className="zo-muted">{o.pickup?"Tự lấy":o.address || "Thiếu địa chỉ"}</p>
      {o.total>0 && (committed(o) || o.phase==="quote") && <p className="zo-between"><span>Phí giao {money(o.fee)}</span><strong>{money(o.total)}</strong></p>}
    </div>
    <div><p className="zo-muted">Khách nhắn</p><p dir="auto">{incoming?.text}</p></div>
    {o.hold && <p role="status" className="zo-warn">{o.hold} {committed(o) && "Đơn đang ở bước "+phaseLabels[o.phase].toLowerCase()+"."}</p>}
    {o.question && <div><p className="zo-muted">StartupBot đã trả lời thử</p><p>{o.question}</p></div>}
    {mode==="edit" ? <Correction book={book} order={o} change={change} close={()=>setMode("view")}/>
      : mode==="verify" ? <div className="zo-stack">
        {o.paymentReview ? <form className="zo-stack" onSubmit={e=>{
          e.preventDefault();
          const amount=Number(new FormData(e.currentTarget).get("paid"));
          change(b=>reconcile(b,o.id,o.revision,amount));
        }}>
          <Payment/><button className="zo-primary">Ghi nhận đối soát</button>
        </form> : <>{o.phase==="kitchen" && !o.pickup && <form className="zo-stack" onSubmit={e=>{
          e.preventDefault();
          const address=String(new FormData(e.currentTarget).get("destination") || "");
          change(b=>changeDestination(b,o.id,o.revision,address));
        }}>
          <label>Địa chỉ mới, chờ khách xác nhận<input name="destination" required maxLength={180} placeholder="Số nhà và tên đường"/></label>
          <button className="zo-primary">Hỏi lại địa chỉ mới</button>
        </form>}
        <p>{o.phase==="shipping"?"Đơn đã chuyển giao. Liên hệ trực tiếp với người nhận việc và khách trước khi tiếp tục.":"Nếu thay đổi hàng đã chuyển xuống bếp, hãy hủy đơn và tạo lại sau khi trao đổi với bếp."}</p>
        <form className="zo-stack" onSubmit={e=>{e.preventDefault();step("resume");}}>
          <label className="zo-line"><input type="checkbox" required/>Đã đối chiếu với khách và nơi nhận việc, giữ nguyên đơn cũ</label>
          <button>Tiếp tục đơn cũ</button>
        </form></>}
        <button type="button" onClick={()=>setMode("view")}>Quay lại</button>
      </div> : mode==="cancel" ? <div className="zo-stack"><p>Hủy {o.id} và báo khách{o.phase==="kitchen"?" cùng nơi chuẩn bị":""} trong bản thử?</p>
        <div className="zo-line"><button type="button" className="zo-primary" onClick={()=>step("cancel")}>Xác nhận hủy</button>
          <button type="button" ref={button=>{button?.focus();}} onClick={()=>setMode("view")}>Giữ đơn</button></div></div>
      : !closed && <>
        <div className="zo-line">
          {action && <button type="button" className="zo-primary" onClick={()=>{
            if (o.proposedAddress) receive(confirmation(o));
            else if (o.hold) setMode(committed(o)?"verify":"edit");
            else if (next || o.phase==="quote") receive(next || confirmation(o));
            else step(o.phase==="kitchen"?"ready":"delivered");
          }}>{action}</button>}
          {!committed(o) && !o.hold && <button type="button" onClick={()=>setMode("edit")}>Sửa đơn</button>}
          {o.phase!=="shipping" && <button type="button" onClick={()=>setMode("cancel")}>Hủy đơn</button>}
        </div>
        <form className="zo-reply" autoComplete="off" onSubmit={e=>{
          e.preventDefault();
          const input=e.currentTarget.querySelector("input")!;
          if (input.value.trim()) receive(input.value);
          input.value="";
        }}>
          <input name="reply" aria-label="Nhắn như khách" required placeholder={next || "Nhắn như khách…"} maxLength={500} spellCheck={false}/>
          <button type="submit">Gửi thử</button>
        </form>
      </>}
    <div className="zo-stack"><h5>Nhật ký thử · {notes.length}</h5>
      {[...notes].reverse().map(n=><div className="zo-log" key={n.id}><span className="zo-muted">{n.to==="inbound"?"Khách nhắn":n.to==="customer"?"Gửi khách":n.target}</span>
        <p dir="auto">{n.text}</p></div>)}
    </div>
  </div>;
}
