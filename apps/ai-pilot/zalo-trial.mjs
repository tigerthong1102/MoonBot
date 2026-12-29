import { trialOrders } from "./zalo-trial-orders.mjs";
import { zaloOrdersCommand, zaloSetupCommand } from "../../shared/zalo-command.mjs";
import { Fault } from "./ledger.mjs";
import { currentTurn } from "./account-reply.mjs";

// Only explicitly labelled synthetic turns enter shared account history. The local Zalo inbox stays private.
export function trialAnswer(prompt, language) {
  if (zaloOrdersCommand(prompt)) return "Quầy đơn giả lập";
  const vi = /^vi\b/i.test(language) || /[\u00c0-\u1ef9]/u.test(prompt) || /^(?:hãy|cài|kết nối|zalo thử|hay |cai |ket noi|zalo thu)/iu.test(prompt.trim());
  if (zaloSetupCommand(prompt)) return vi
    ? "Đã mở Zalo Bot giả lập. Chưa kết nối tài khoản Zalo thật. Tài khoản này chưa được bật kết nối cửa hàng. Khi được bật, bạn có thể kết nối ngay trên điện thoại. OA hiện cần dùng bản máy tính có tích hợp OA. Không gửi mã bot trong chat. Gõ “Quản lý đơn hàng Zalo” để thử lên đơn, hoặc “Zalo thử: Tiệm mở đến mấy giờ?” để thử nhận tin trên các thiết bị cùng tài khoản StartupBot. Chỉ dùng dữ liệu mẫu."
    : "Zalo Bot demo is ready. No real Zalo account is linked. Type “Zalo demo: When do you close?” to try messages across devices signed into this StartupBot account. Use sample data only.";
  const incoming = /^zalo (?:thử|thu|demo)\s*:\s*(.+)$/iu.exec(prompt.trim())?.[1];
  if (/^zalo (?:thử|thu|demo)\s*:/iu.test(prompt.trim()) &&
      (!incoming || incoming.length>500 || /[\r\n]/.test(prompt.trim()))) throw new Fault(400,"invalid_message");
  if (!incoming) return;
  if (/\d{1,32}:[a-z0-9_-]{8,}|(?:password|token|mật khẩu|otp)\s*[:=]/iu.test(incoming)) throw new Fault(400,"invalid_message");
  const hours = /mấy giờ|may gio|giờ mở|close|opening hours/iu.test(incoming);
  const shipping = /giao hàng|giao hang|deliver|ship/iu.test(incoming);
  if (vi) return "Zalo Bot giả lập · " + (hours ? "Hôm nay tiệm mở đến 18 giờ." : shipping
    ? "Tiệm giao trong ngày nếu đặt trước 14 giờ trong nội thành." : "Đã nhận tin mẫu. Không có tin nào được gửi tới Zalo thật.");
  return "Zalo Bot demo · " + (hours ? "We’re open until 6 pm today." : shipping
    ? "Same-day delivery in the city for orders placed before 2 pm." : "Sample message received. Nothing was sent to Zalo.");
}

export function saveTrialTurn(db, owner, body, answer, {shopLink,models,config}) {
  const {thread,id,prompt} = body;
  const previous = db.prepare("SELECT thread,prompt,answer,state FROM mobile_turns WHERE owner=? AND id=?").get(owner,id);
  if (previous) {
    if (previous.thread!==thread || previous.prompt!==prompt || previous.state!=="zalo_trial") throw new Fault(409,"request_exists");
    if (body.model !== undefined && models.turn.get(owner,id)?.model !== body.model) throw new Fault(409,"request_conflict");
    return previous.answer;
  }
  if (body.expectedLast !== undefined && !currentTurn(db,owner,thread,body.expectedLast)) throw new Fault(409,"history_changed");
  const policy = body.model === undefined ? null : models.resolve(config,body.model);
  const now = Date.now();
  if (!db.prepare("SELECT 1 FROM mobile_threads WHERE owner=? AND id=?").get(owner,thread)) {
    db.prepare("INSERT INTO mobile_threads VALUES (?,?,?,?)").run(owner,thread,shopLink?"Zalo · Kết nối":"Zalo Bot · Demo",now);
  }
  const state = db.prepare("SELECT count(*) n, max(created) latest, max(state IN ('running','stopping')) busy FROM mobile_turns WHERE owner=? AND thread=?").get(owner,thread);
  if (state.busy) throw new Fault(409,"turn_in_progress");
  if (state.n >= 80) throw new Fault(409,"thread_full");
  const at = Math.max(now,(state.latest ?? 0)+1);
  if (!shopLink) answer = trialOrders(db,owner,thread,{id,prompt,created:at}) ?? answer;
  db.prepare("INSERT INTO mobile_turns(owner,thread,id,prompt,answer,state,created) VALUES(?,?,?,?,?,'zalo_trial',?)")
    .run(owner,thread,id,prompt,answer,at);
  if (policy) models.record.run(owner,id,policy.model,models.signature(policy));
  db.prepare("UPDATE mobile_threads SET updated=? WHERE owner=? AND id=?").run(at,owner,thread);
  return answer;
}
