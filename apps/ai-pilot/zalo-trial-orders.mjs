import { zaloOrdersCommand } from "../../shared/zalo-command.mjs";
import { lunchShift } from "../../shared/zalo-order-samples.ts";
import { remindWaiting, runLunch, shiftText } from "../../shared/zalo-shift.ts";
import { newOrderBook, normalizeOrderText, receiveOrder, serviceAnswer, stepOrder } from "../../shared/zalo-orders.ts";

// Replay only this owner's explicitly simulated messages in the current thread (capped at 80 turns).
// The account transcript remains the sole store. History deletion also removes the simulation.
function apply(book,{id,prompt,created}) {
  if (zaloOrdersCommand(prompt)) return "Quầy đơn giả lập · "+book.orders.length+" đơn. Gõ “Zalo thử: 2 cơm gà” để đặt thử. Có thể thêm tên như “Zalo thử: An | 2 cơm gà”. Thử “Zalo thử: Ca trưa 100 đơn”, “Zalo thử: Sổ ca”, “Zalo thử: Phiếu bếp” hoặc “Zalo thử: Tồn kho”. Chỉ dùng dữ liệu mẫu.";
  const input=/^zalo (?:thử|thu|demo)\s*:\s*(.+)$/iu.exec(prompt.trim())?.[1];
  if (!input || input.length>500) return;
  const name=/^([\p{L}\d ]{1,32})\s*\|\s*(.+)$/u.exec(input);
  const customer=name?.[1].trim() || "Khách mẫu";
  const text=(name?.[2] || input).trim();
  const cmd=normalizeOrderText(text);
  if (!name) {
    if (cmd==="ca trua 100 don") {
      if (book.orders.length) return "Đã có đơn trong ca. Để giữ nguyên lịch sử, hãy mở cuộc trò chuyện mới để thử 100 đơn.";
      Object.assign(book,lunchShift());
      return shiftText(book)+"\nGõ “Zalo thử: Chạy hết ca” để giả lập khách, bếp và giao hàng.";
    }
    if (cmd==="chay het ca") {
      runLunch(book);
      return shiftText(book);
    }
    if (cmd==="nhac khach") return "Đã nhắc thử "+remindWaiting(book)+" khách.";
    const mode=new Map([["so ca","report"],["chot ca","report"],["bao cao","report"],["phieu bep","kitchen"],
      ["phieu giao","delivery"],["ton kho","stock"],["can duyet","review"]]).get(cmd);
    if (mode) return shiftText(book,mode);
  }
  const action=/^(bep xong|da giao|da lay|xem) (dh\d+)$/.exec(cmd);
  if (action) {
    const o=book.orders.find(o=>o.id.toLowerCase()===action[2]);
    if (!o) return "Chưa có mã đơn này trong cuộc trò chuyện.";
    if (action[1]==="xem") return o.id+" · "+(o.hold || o.question || ({kitchen:"Đang chuẩn bị",shipping:o.pickup?"Chờ lấy":"Đang giao",done:"Hoàn tất",cancelled:"Đã hủy"})[o.phase]);
    if (action[1]!=="bep xong" && (action[1]==="da lay")!==o.pickup) return "Kiểm tra lại phương thức nhận hàng.";
    const n=book.notes.length;
    if (!stepOrder(book,o.id,o.revision,action[1]==="bep xong"?"ready":"delivered")) return "Đơn đã chuyển bước hoặc đang cần kiểm tra.";
    return book.notes.slice(n).map(note=>(note.to==="driver"?note.target:"Khách")+" · "+note.text).join("\n")+
      (action[1]==="bep xong"?"\nGõ “Zalo thử: "+(o.pickup?"Đã lấy ":"Đã giao ")+o.id+"” khi hoàn tất.":"");
  }
  const sender=customer.toLowerCase();
  const current=book.orders.find(o=>o.sender===sender);
  const quick=serviceAnswer(book,cmd,current);
  if (quick) return quick;
  if (!name && (!current || ["cancelled","done"].includes(current.phase)) &&
      !/^(?:dat |cho |mua |chot |huy|[0-9]+ )|\b(?:com ga|com suon|com chay|tra tac)\b/.test(cmd)) return;
  const n=book.notes.length;
  const order=receiveOrder(book,{id,at:created,sender,customer,text});
  if (!order) return "Chưa có đơn đang chờ từ khách này.";
  const notes=book.notes.slice(n).filter(note=>note.to!=="inbound");
  return notes.map(note=>(note.to==="customer"?customer:note.target)+" · "+note.text).join("\n")+
    (notes.some(note=>note.to==="kitchen")?"\nGõ “Zalo thử: Bếp xong "+order.id+"” khi chuẩn bị xong.":"") || "Đã nhận tin, giữ nguyên trạng thái đơn.";
}

export function trialOrders(db,owner,thread,turn) {
  const book=newOrderBook();
  const turns=db.prepare("SELECT id,prompt,created FROM mobile_turns WHERE owner=? AND thread=? AND state='zalo_trial' ORDER BY created,rowid").all(owner,thread);
  for (const saved of turns) apply(book,saved);
  const answer=apply(book,turn);
  if (answer) return "Zalo Bot giả lập · "+answer;
}
