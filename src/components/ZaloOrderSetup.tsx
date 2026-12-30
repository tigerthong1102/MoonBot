import { useState } from "react";
import { newOrderBook, type OrderBook, type Shop } from "../../shared/zalo-orders";
import { lunchShift } from "../../shared/zalo-order-samples";

export function ZaloOrderSetup({ book, apply, close }: { book: OrderBook; apply: (b: OrderBook)=>void; close: ()=>void }) {
  const [shop, set] = useState<Shop>(book.shop);
  const [error, fail] = useState(false);
  const [pending, confirm] = useState<OrderBook>();
  const start = (b: OrderBook) => book.orders.length ? confirm(b) : apply(b);
  function update(i: number, field: string, value: string | number) {
    set({...shop, products:shop.products.map((p,index)=>index===i ? {...p,[field]:value} : p)});
  }
  return <form className="zo-panel zo-stack" autoComplete="off" onSubmit={e=>{
    e.preventDefault();
    try { start(newOrderBook(shop)); } catch { fail(true); }
  }}>
    <h4>Cài đặt quầy thử</h4>
    <p>Nhập hàng bán, giá mỗi phần và số lượng trong ca. Điền 0 nếu chưa có giá để giữ đơn cho bạn kiểm tra. Phí giao áp dụng một lần cho mỗi đơn giao tận nơi.</p>
    <fieldset disabled={!!pending} className="zo-stack">
      {shop.products.map((p,i)=><div key={i} className="zo-product">
        <label>Tên hàng<input required maxLength={48} value={p.name} onChange={e=>update(i,"name",e.target.value)} /></label>
        <label>Giá (đ)<input type="number" min="0" required value={Number.isNaN(p.price)?"":p.price} onChange={e=>update(i,"price",e.target.valueAsNumber)} /></label>
        <label>Số lượng<input type="number" min="0" required value={Number.isNaN(p.limit)?"":p.limit} onChange={e=>update(i,"limit",e.target.valueAsNumber)} /></label>
        <button type="button" disabled={shop.products.length===1} aria-label={"Xóa "+(p.name || "hàng "+(i+1))} onClick={()=>set({...shop,products:shop.products.filter((_,j)=>j!==i)})}>Xóa</button>
      </div>)}
      <div><button type="button" disabled={shop.products.length>=50} onClick={()=>set({...shop,products:[...shop.products,{name:"",price:0,limit:50}]})}>+ Thêm hàng</button></div>
      <label>Phí giao (đ)<input min="0" type="number" required value={Number.isNaN(shop.fee)?"":shop.fee} onChange={e=>set({...shop,fee:e.target.valueAsNumber})} /></label>
      <label>Nơi chuẩn bị hàng<input required maxLength={80} value={shop.kitchen} onChange={e=>set({...shop,kitchen:e.target.value})}/></label>
      <label>Nơi nhận việc giao<input required maxLength={80} value={shop.driver} onChange={e=>set({...shop,driver:e.target.value})}/></label>
      <label className="zo-line"><input type="checkbox" checked={shop.automatic} onChange={e=>set({...shop,automatic:e.target.checked})}/>Tự hỏi và báo giá cho khách mẫu</label>
      <p className="zo-muted">Tắt để tự duyệt từng đơn. Khách vẫn phải chốt đúng báo giá. Khi khách chốt, quầy chuyển phiếu chuẩn bị. Khi hàng xong, quầy chuyển địa chỉ và tiền thu hộ cho đội giao.</p>
      {error && <p role="alert">Kiểm tra lại tên hàng, giá, tồn kho và hai nơi nhận việc. Dùng tên khác nhau, chỉ gồm chữ, số, dấu cách, gạch nối, dấu nháy hoặc dấu chấm.</p>}
      <div className="zo-line"><button className="zo-primary" type="submit">Mở ca trống</button>
        <button type="button" onClick={()=>start(lunchShift())}>Nạp lại 100 đơn mẫu</button>
        <button type="button" onClick={close}>Quay lại</button></div>
    </fieldset>
    {pending && <div className="zo-stack" role="alert"><p>Mở ca mới sẽ xóa {book.orders.length} đơn thử và lịch sử ca này. {pending.orders.length>0 && "Giá và tồn kho cũng sẽ trở về mẫu."}</p>
      <div className="zo-line"><button type="button" className="zo-primary" onClick={()=>apply(pending)}>Xóa ca thử và mở ca mới</button>
        <button type="button" onClick={()=>confirm(undefined)}>Giữ ca này</button></div></div>}
  </form>;
}
