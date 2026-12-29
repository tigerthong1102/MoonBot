import {inventoryPanel,retainStockDrafts,sameDeskAccess,stockFigures} from "./zalo-inventory-ui.js";
import {answerSettings,heldAnswer,inboxDesk,retainInboxEdits,retainReplies} from "./zalo-tickets-ui.js";
import {editTicket,retainOrderDrafts,retainShopForms} from "./zalo-edit-ui.js";
import { unitLabel,catalogUnit,customerLabel,shopText as tr } from "./zalo-language.js";
import { extraFilters,shiftTasks,pickSheet,paymentDraft,remaining,resumeHint } from "./zalo-priorities.js";
import { zaloIcon } from "./zalo-mark.mjs";
import {termsPanel,termsVersion,officialHint} from "./zalo-authorization.js";
import {sellerPanel} from "./zalo-voucher-ui.js";
import {paymentPanel,transferImage,eligibleQr,slipPaymentNote} from "./zalo-payment-ui.js";
import { actionIcon,shareText,shareOrder } from "./zalo-share-ui.js";
import { drawStatement } from "./zalo-statement-ui.js";
import { fileTools } from "./zalo-files-ui.js";
import { accountTitle,drawOverview,drawAudit,assignment,deskNav,shiftSummary,shiftBalances,botApiField,sendLimit } from "./zalo-hub-ui.js";
import { slipRequest, zaloSetupCommand, zaloOrdersCommand, zaloReportCommand, zaloFinanceCommand, zaloExportTarget, zaloExportQuestion } from "./zalo-command.mjs";
const phaseLabels=()=>({missing:tr("Chờ bổ sung","Missing details"),quote:tr("Chờ chốt","Awaiting confirmation"),review:tr("Cần duyệt","Needs review"),kitchen:tr("Chuẩn bị","Preparing"),shipping:tr("Chờ giao hoặc lấy","Ready for delivery or pickup"),done:tr("Hoàn tất","Completed"),cancelled:tr("Đã hủy","Cancelled")});
const people=()=>({driver:tr("Bên giao hàng","Courier"),kitchen:tr("Bếp hoặc kho","Kitchen or warehouse"),customer:tr("Khách","Customer"),owner:tr("Chủ cửa hàng","Owner"),inbound:tr("Khách nhắn","Customer message")});
const warnings=()=>({
  shop_inactive:tr("Gói hiện tại chưa bật tự động hóa Zalo. Bạn vẫn có thể xem và xuất sổ cũ.","Your plan does not currently include Zalo automation. You can still view and export your existing records."),
  invalid_inventory:tr("Kiểm tra số lượng, đơn vị, hàng đã giữ và giá nhập. Cập nhật lại kho nếu số liệu vừa thay đổi.",
    "Check quantities, units, reservations and unit costs. Refresh if stock has changed."),
  invalid_seller:tr("Kiểm tra thông tin bên bán và mã số thuế.","Check the seller details and tax ID."),
  invalid_answers:tr("Mỗi dòng cần một câu hỏi riêng và câu trả lời, ngăn bằng dấu =. Để giá, thanh toán và thao tác đơn ở phần bán hàng.","Use a unique question = answer on each line. Manage prices, payments and orders in sales settings."),
  invalid_payment_qr:tr("Kiểm tra ảnh VietQR và ghi chú thanh toán. Không chèn liên kết hay xuống dòng.","Check the VietQR image and payment note. Remove links and line breaks."),
  invalid_period:tr("Chọn ngày hợp lệ không ở tương lai, ví dụ 25/12/2025.","Select a valid date up to today, such as 25/12/2025."),
  "webhook-managed":tr("Bot đang kết nối với dịch vụ khác. Hãy chọn bot riêng cho cửa hàng.","This bot is connected to another service. Choose a dedicated shop bot."),
  "webhook-unknown":tr("Zalo chưa xác nhận bot có đang dùng ở nơi khác. Chưa thay đổi gì.","Zalo could not verify the existing connection. Nothing has changed."),
  "invalid-token":tr("Không thể kết nối Zalo. Hãy kiểm tra mã Bot trong Zalo Bot Manager.","Couldn’t connect to Zalo. Check your bot token in Zalo Bot Manager."),
  invalid_shop:tr("Kiểm tra lại tên hàng, giá nguyên dương, số lượng và phí giao. Tên hàng không được trùng nhau.","Check item names, whole VND prices, stock and delivery fees. Item names must be unique."),
  shop_changed:tr("Đơn hoặc hàng đợi vừa thay đổi. Tải lại để kiểm tra trước khi thao tác.","The order or queue has changed. Refresh before continuing."),
  shop_prices_locked:tr("Xử lý hết báo giá còn mở, giữ mặt hàng và đơn vị đã bán. Tồn đầu ca phải đủ cho các đơn đã chốt. Đơn đã chốt giữ nguyên giá.","Finish open quotes and keep sold items and their units. Opening stock must cover confirmed orders. Confirmed prices stay unchanged."),
  handoff_unfinished:tr("Kiểm tra phiếu chờ in và đơn đã chuyển trong mục Máy in hoặc POS trước khi chốt ca.","Check pending slips and transferred orders in Printer or POS before closing the shift."),
  shop_unfinished:tr("Hãy xử lý hết đơn, đối soát tiền và kiểm tra các tin còn chờ trước khi mở ca mới.","Finish outstanding orders, reconcile payments and check queued messages before opening a shift."),
  shop_already_bound:tr("Bot đã có kết nối. Hãy kiểm tra tài khoản và chọn bot khác.","This bot is already connected. Check your account or choose another bot."),
  shop_mismatch:tr("Bot này không thuộc cấu hình cửa hàng. Hãy chọn đúng bot.","Choose the bot assigned to this shop."),
  shop_expired:tr("Phiên kết nối đã hết hạn. Mở lại để đăng nhập.","Your connection session expired. Sign in again."),
  shop_managed:tr("Đường nhận tin đã thay đổi. Không ghi đè kết nối đang có.","The webhook has changed. The existing connection was left intact."),
  shop_busy:tr("Một thiết bị khác đang thao tác. Đợi một chút rồi tải lại.","Another device is updating this shop. Wait a moment and refresh."),
  history_full:tr("Hãy dọn bớt một cuộc trò chuyện để tạo sổ đơn Zalo.","Remove an old conversation to make room for your Zalo order book."),
});
const simple=value=>value.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replaceAll("đ","d").trim();
const money=n=>n.toLocaleString(tr("vi-VN","en-US"))+" ₫";
function node(parent,tag,text,cls) {
  const e=document.createElement(tag);
  if (text!==undefined) e.textContent=text;
  if (cls) e.className=cls;
  parent.append(e);
  return e;
}
function button(parent,title,fn,style="") {
  const b=node(parent,"button",title,("ui-button "+style).trim());
  b.type="button";
  b.onclick=fn;
  return b;
}
function field(parent,title,initial="",type="text") {
  const input=node(node(parent,"label",title),"input");
  input.type=type;
  input.autocomplete="off";
  input.value=initial;
  if (type==="number") {input.min="0";input.step="1";input.inputMode="numeric";}
  return input;
}
function group(parent,title) {
  const section=node(parent,"details");
  node(section,"summary",title);
  return section;
}
function catalogFields(parent,shop,files) {
  node(parent,"p",tr("Mỗi dòng gồm tên hàng, giá bằng đồng, số lượng và đơn vị nếu có. Ví dụ “Xoài cát, 48000, 50, kg”.","Enter the product, VND price, stock and optional unit per line. Example “Mango, 48000, 50, kg”."));
  const text=node(node(parent,"label",tr("Bảng hàng","Price list")),"textarea");
  text.rows=4;
  text.value=shop?.products.map(p=>[p.name,p.price,p.onHand??p.limit,...(p.unit?[unitLabel(p.unit)]:[])].join(", ")).join("\n") || "";
  text.placeholder=tr("Cơm gà, 45000, 80\nCơm chay, 35000, 30","Chicken rice, 45000, 80\nVegetarian rice, 35000, 30");
  if (files) files(parent,null,products=>{text.value=products.map(p=>[p.name,p.price,p.limit,...(p.unit?[unitLabel(p.unit)]:[])].join(", ")).join("\n");});
  const fee=field(parent,tr("Phí giao mỗi đơn (₫)","Delivery per order (₫)"),shop?.fee ?? 0,"number");
  return ()=>({fee:fee.valueAsNumber,products:text.value.trim().split("\n").map(line=>{
    const parts=line.split(",").map(v=>v.trim());
    if(parts.length===5 && /^\d{1,3}$/.test(parts[3]) && ["kg","lít","m"].includes(catalogUnit(parts[4])))
      parts.splice(2,2,parts[2]+"."+parts[3]);
    const unit=parts.length===4?catalogUnit(parts[3]):undefined;
    const valid=["kg","lít","m"].includes(unit)?/^\d+(?:\.\d{1,3})?$/:/^\d+$/;
    return {name:parts[0],price:Number(parts[1]),...(unit?{unit}:{}),limit:[3,4].includes(parts.length) && valid.test(parts[2])?Number(parts[2]):-1};
  })});
}
function holdMessage(o){
  if(o.deliveryFailed)return "The driver reported a failed delivery. Check with the customer and driver before resuming or accepting a return.";
  if(o.contactExpired)return "Contact is no longer available. Review this order manually.";
  if(o.proposedAddress)return "Waiting for the customer to confirm the new address.";
  if(o.paymentReview)return "Verify the transaction before recording payment.";
  if(/hết hàng|Không đủ số lượng/.test(o.hold))return "Insufficient stock. Check with the customer before substituting.";
  if(/chưa đặt giá|Thành tiền/.test(o.hold))return "Check unit prices and quantities before sending a quote.";
  if(/Tin đến muộn/.test(o.hold))return "Messages may be out of order. Check the latest request with your team.";
  return "Review the latest messages before continuing.";
}
function missingDetails(o){
  if(o.proposedAddress)return o.proposedAddress;
  const fields=[];
  if(!o.items.length)fields.push("item");
  if((!o.items.length && !o.loose) || o.items.some(i=>!i.count))fields.push("quantity");
  if(!o.pickup && !o.address)fields.push("delivery address or pickup");
  return fields.length?"Waiting for "+fields.join(", ")+".":"Check the latest message.";
}
function orderMessages(parent,id,messages){
  parent.replaceChildren();
  for(const n of messages)if(n.order===id)node(parent,"p",people()[n.to]+" · "+n.text);
}
function buyerHistory(card,history) {
  if(!history?.length)return;
  const {completed,due,refund}=shiftBalances(history);
  if(history.length<2 && !due && !refund)return;
  const open=history.filter(x=>!["done","cancelled"].includes(x.phase)).length;
  const details=node(card,"details");
  node(details,"summary",tr("Lịch sử khách","Customer history")+" · "+history.length);
  node(details,"p",tr("Đã xong ","Completed ")+completed+tr(" · Đang xử lý "," · In progress ")+open);
  if(due)node(details,"p",tr("Còn thu ","Due ")+money(due));
  if(refund)node(details,"p",tr("Cần hoàn ","To refund ")+money(refund));
  details.addEventListener("toggle",()=>{
    if(!details.open)return;
    for(const other of [...history].sort((a,b)=>b.at-a.at)){
      node(details,"p",other.id+" · "+other.items.map(i=>i.count+" × "+i.name).join(", ")+
        " · "+money(other.total)+(other.phase==="cancelled"?tr(" · Đã hủy"," · Cancelled"):""));
    }
  },{once:true});
}
function ticket(list,o,data,request,files,requestedRole,buyerOrders) {
  const card=node(list,"article",undefined,"zalo-ticket");
  card.dataset.order=o.id;
  const act=(action,extra)=>request(action,{id:o.id,orderRevision:o.revision,orderAt:o.at,authority:data.authority,...extra});
  const head=node(card,"div",undefined,"zalo-ticket-title");
  node(head,"strong",o.id+" · "+customerLabel(o.customer));
  if(o.total && !["missing","review"].includes(o.phase))node(head,"strong",money(o.total));
  node(card,"small",o.hold?tr("Cần duyệt","Needs review"):o.dispatched && o.phase==="shipping"?tr("Đang giao","Out for delivery"):phaseLabels()[o.phase],o.hold?"danger":"quiet");
  const items=o.items.map(i=>(i.count?i.count.toLocaleString(tr("vi-VN","en-US")):"?")+(i.unit?" "+unitLabel(i.unit,i.count):"")+" × "+i.name).join(", ");
  const quote=o.phase==="quote" && !o.hold;
  node(card,"p",(items || tr("Chưa rõ mặt hàng","Item not specified"))+(o.pickup && !o.question && !quote?tr(" · Khách tự lấy"," · Pickup"):""));
  if (o.hold) node(card,"p",tr(o.hold,holdMessage(o)),"danger");
  const role=o.phase==="kitchen"?"kitchen":o.phase==="shipping" && !o.pickup?"driver":undefined;
  if (role) {
    const status=o.delivery?.[role];
    const detail=({pending:tr("Chờ gửi phiếu","Slip queued"),deferred:tr("Phiếu tạm giữ","Slip on hold"),sending:tr("Đang gửi","Sending"),sent:tr("Zalo đã nhận phiếu","Slip accepted by Zalo"),
      resolved:tr("Đã đối chiếu","Reconciled"),unknown:tr("Phải đối chiếu trước khi gửi tiếp","Check receipt before resuming")})[status] || tr("Cần chuyển thủ công","Manual handoff needed");
    node(card,"small",people()[role]+" · "+detail,["sent","resolved"].includes(status)?"quiet":"");
  }
  if (quote) {
    node(card,"p",o.pickup?tr("Khách tự lấy","Customer pickup"):o.address+tr(" · Phí giao "," · Delivery ")+money(o.fee),"quiet");
    if(o.paid)node(card,"p",tr("Đã nhận ","Received ")+money(o.paid)+tr(" · Còn "," · Due ")+money(remaining(o)));
  } else if (o.question) node(card,"small",tr(o.question,missingDetails(o)));
  if (o.instruction) node(card,"p",o.instruction);
  buyerHistory(card,buyerOrders);
  if (o.address && !o.pickup && !o.question && !quote) node(card,"p",o.address);
  const balance=remaining(o);
  if(o.phase==="shipping" && !o.hold) node(card,"p",balance>0?(o.pickup?tr("Thu khi lấy ","Pay on pickup "):tr("Thu hộ ","Collect "))+money(balance):tr("Đã nhận đủ tiền","Paid in full"));
  if (o.phase==="done") node(card,"p",balance?tr("Chờ đối soát ","Awaiting reconciliation ")+money(balance):tr("Đã thu đủ","Paid in full"));
  const controls=node(card,"div","","controls");
  const options=node(card,"div",undefined,"zalo-ticket-options");
  if(o.printState && !["skipped","missed"].includes(o.printState)){
    const sent=o.printState==="submitted",queued=o.printState==="queued",checked=o.printState==="checked";
    node(card,"small",sent?tr("Đã gửi tới máy in","Sent to printer"):queued?tr("Đang chờ in","Queued for printing"):
      checked?tr("Đã kiểm tra phiếu","Slip checked"):
      tr("Kiểm tra phiếu tại quầy","Check slip at counter"),sent||queued||checked?"quiet":"danger");
  }else if(data.printer?.enabled && data.printer.showInZalo!==false && data.phase==="active" && data.canManage!==false &&
    !o.hold && !o.paymentReview && !o.sample && ["kitchen","shipping","done"].includes(o.phase)){
    if(o.printState==="missed")node(card,"small",tr("Phiếu chờ quá lâu, chưa in.","Queue expired. Not printed."),"danger");
    actionIcon(button(options,tr("In phiếu","Print slip"),()=>act("posPrint",{order:o.id,consent:true})),"print",o.id);
  }
  if(data.phase==="active")editTicket(head,options,o,data,act,{group,node,field,button});
  if (!o.hold && !o.contactExpired && !o.paymentReview && ["quote","kitchen","shipping","done"].includes(o.phase)) {
    const share=group(options,tr("Chia sẻ phiếu","Share slip"));actionIcon(share.firstChild,"share",o.id);
    share.dataset.slip="";
    let mounted=false;
    const mount=()=>{if(!mounted && share.open){mounted=true;shareOrder(share,o,requestedRole);}};
    share.ontoggle=mount;
    if(requestedRole){share.open=true;mount();}
    if(o.phase==="done"){
      if(eligibleQr(data,o)) {
        share.append(transferImage(data.payment.bits));
        node(share,"p",tr("PDF kèm QR · ","PDF with QR · ")+money(balance)+" · "+[o.id,slipPaymentNote(data,o)].filter(Boolean).join(" "));
      }
      files(share,data,null,o);
    }
  }
  if(o.writtenOff)node(card,"p",tr("Hàng không bán lại được · Đã ghi giảm kho","Unsellable goods · Stock written off"));
  if (o.phase==="cancelled" && o.paymentReview && data.phase==="active") {
    const check=group(card,tr("Kiểm tra tiền của đơn đã hủy","Check payment on the cancelled order"));
    const amount=field(check,tr("Số tiền thực nhận (₫), nhập 0 nếu chưa nhận","Verified amount (₫), enter 0 if unpaid"),"","number");
    button(check,tr("Xác nhận đã đối soát","Confirm verified amount"),()=>act("payment",{amount:amount.valueAsNumber,consent:true}));
  } else if (o.phase==="cancelled" && o.paid && !o.paymentReview) {
    node(card,"p",(o.refunded?tr("Đã xác minh hoàn ","Refund verified "):tr("Cần hoàn ","Refund due "))+money(o.paid));
    if (!o.refunded && data.phase==="active") {
      const check=group(card,tr("Đối chiếu tiền hoàn","Check refund"));
      node(check,"p",tr("Chỉ ghi nhận sau khi bạn đã hoàn tiền và kiểm tra giao dịch. StartupBot không chuyển tiền.","Only record a refund after verifying the transaction. StartupBot does not transfer money."));
      button(check,tr("Đã kiểm tra hoàn đủ ","Verified full refund of ")+money(o.paid),()=>act("refund",{amount:o.paid,consent:true}));
    }
  }
  if (data.phase!=="active" || o.phase==="cancelled") return;
  if (o.phase==="done" && balance>0) {
    const check=group(options,tr("Ghi nhận tiền đã thu","Record payment"));
    node(check,"p",tr("Chỉ ghi nhận sau khi kiểm tra tiền về cho ","Check that funds arrived for ")+o.id+".");
    button(check,tr("Xác nhận đã thu ","Confirm receipt of ")+money(balance),()=>act("payment",{amount:balance,consent:true}));
  }
  if (!o.hold && o.phase==="kitchen") button(controls,tr("Đã chuẩn bị xong","Mark as ready"),()=>act("step",{step:"ready"}),"primary");
  if (!o.hold && o.phase==="shipping" && !o.pickup && !o.dispatched) button(controls,tr("Bắt đầu giao","Start delivery"),()=>act("step",{step:"dispatch"}),"primary");
  if (!o.hold && o.phase==="shipping") {
    const title=o.pickup?tr("Khách đã lấy","Picked up"):tr("Đã giao","Delivered");
    const qr=eligibleQr(data,o);
    button(controls,title+(qr?tr(" · Gửi QR "," · Send QR ")+money(balance):""),()=>act("step",{step:"delivered"}));
    if(qr)button(controls,title+tr(" · Không gửi QR"," · Without QR"),()=>act("step",{step:"delivered",skipQr:true}));
  }
  if (o.phase==="done") {
    const draft=paymentDraft(o);
    if(draft) {
      const section=group(options,tr("Soạn tin đối soát","Draft payment check"));
      node(section,"small",tr("Kiểm tra tiền về và người nhận trước khi chia sẻ. Ken chưa gửi tin.","Check the payment and recipient before sharing. Ken has not sent this message."));
      shareText(section,draft,tr("Xem và sửa lời nhắn","Review and edit"));
    }
    return;
  }
  const section=group(options,tr("Xem tin và xử lý","Messages and actions"));actionIcon(section.firstChild,"messages",o.id);
  const history=node(section,"div");
  history.dataset.orderMessages=o.id;
  orderMessages(history,o.id,data.messages);
  if (o.phase==="kitchen" || o.phase==="shipping") {
  if (o.paymentReview) {
    const verified=field(section,tr("Đã kiểm tra tiền về (₫)","Verified payment (₫)"),"","number");
    button(section,tr("Ghi nhận số tiền","Record amount"),()=>act("payment",{amount:verified.valueAsNumber,consent:true}));
  } else if (o.hold && !o.proposedAddress) {
    if (o.phase==="kitchen" && !o.pickup && o.canResume!==false) {
      const next=field(section,tr("Địa chỉ mới","New address"),o.address);
      button(section,tr("Hỏi khách xác nhận","Ask customer to confirm"),()=>act("destination",{address:next.value}));
    }
    if(o.canResume!==false)button(section,tr("Đã kiểm tra, tiếp tục","Checked, resume"),()=>act("step",{step:"resume",consent:true}));
    else node(section,"p",resumeHint(o,data.roles),"quiet");
  }
  }
  if (!o.dispatched || o.deliveryFailed) {
    const cancel=group(section,tr("Hủy đơn","Cancel order"));
    const delivery=o.phase==="shipping" && !o.pickup;
    if(o.deliveryFailed) node(cancel,"p",tr("Chỉ hủy khi đã nhận lại toàn bộ hàng còn bán được và tài xế chưa thu thêm tiền. Hàng sẽ trở về kho.",
      "Only cancel after receiving all goods back in sellable condition and verifying no additional payment was collected. Stock will be released."));
    else if(delivery) node(cancel,"p",tr("Xác nhận với tài xế rằng chưa đi giao và chưa thu thêm tiền trước khi hủy.",
      "Check with the driver that delivery has not started and no additional payment was collected before cancelling."));
    if(delivery && !o.contactExpired && data.roles?.includes("driver"))node(cancel,"p",tr("Ken cũng sẽ báo tài xế dừng giao và không thu tiền.","Ken will also ask the driver to stop delivery and collection."));
    const label=(delivery?tr("Đã kiểm tra, hủy ","Verified, cancel "):tr("Hủy ","Cancel "))+o.id+(o.contactExpired?tr(" · Chỉ ghi sổ"," · Records only"):tr(" và báo khách"," and notify the customer"));
    button(cancel,label,()=>act("step",{step:"cancel",consent:true,...(delivery?{stopped:true}:{}),...(o.deliveryFailed?{restocked:true}:{})}),"danger");
    if(o.deliveryFailed && data.canManage!==false){
      const loss=group(section,tr("Hàng hỏng hoặc bị mất","Damaged or lost goods"));
      node(loss,"p",tr("Chỉ xác nhận khi toàn bộ hàng không thể bán lại và tài xế chưa thu thêm tiền. Không tự hoàn tiền.",
        "Confirm only if none of the goods can be resold and the driver collected no additional payment. No automatic refund."));
      if(!o.contactExpired)node(loss,"small",tr("Báo khách và tài xế đã kết nối.","Notify the customer and any connected driver."));
      button(loss,tr("Hủy và ghi giảm kho · ","Cancel and write off stock · ")+o.id,()=>act("step",{step:"cancel",consent:true,stopped:true,writeOff:true}),"danger");
    }
  }
}
function team(parent,data,request,code) {
  for (const role of ["kitchen","driver"]) {
    const active=data.roles.includes(role), binding=data.binding?.role===role && data.binding;
    const panel=group(parent,people()[role]+" · "+(active?tr("Đã nối","Connected"):binding?tr("Chờ xác nhận","Pending confirmation"):tr("Chưa nối","Disconnected")));
    if (active) {
      node(panel,"p",role==="kitchen"?tr("Báo xong bằng “Xong DH001”.","Reply “Ready DH001” when ready."):tr("Nhắn “Đang giao DH001”, “Đã giao DH001” hoặc “Giao thất bại DH001”. Thay DH001 bằng mã đơn.","Reply “Dispatch DH001”, “Delivered DH001” or “Failed DH001”. Replace DH001 with the order number."));
      button(panel,tr("Dừng gửi cho ","Stop sending to ")+people()[role].toLowerCase(),()=>request("removeRole",{role,consent:true}));
      continue;
    }
    panel.dataset.sync='';
    if (binding) panel.open=true;
    if (binding?.candidate) {
      node(panel,"p",tr("Tài khoản kết thúc bằng ","The account ending in ")+binding.candidate+tr(" vừa gửi mã. Đối chiếu với người nhận trước khi chia sẻ "," sent the code. Verify the recipient before sharing ")+(role==="driver"?tr("địa chỉ và tiền thu hộ.","the address and amount to collect."):tr("danh sách hàng và lời dặn.","the items and notes.")));
      button(panel,tr("Đúng người, cho phép nhận đơn","Verified recipient. Allow orders"),()=>request("approveRole",{role,consent:true}));
    } else if (binding && code) {
      node(panel,"p",tr("Gửi riêng dòng này cho đúng người. Họ nhắn lại nguyên dòng cho bot trong 5 phút.","Send this line privately to the recipient. Ask them to send it back to the bot exactly as shown."));
      node(panel,"code",code);
    } else node(panel,"p",tr("Bạn chuyển việc thủ công cho đến khi ghép xong. Người nhận cần nhắn riêng cho bot.","Hand off manually until pairing is complete. The recipient must message the bot first."));
    button(panel,binding?tr("Đổi mã","Replace code"):tr("Tạo mã ghép","Create pairing code"),()=>request("invite",{role}));
  }
}

// A pending edit must not keep a withdrawn conversation or address readable.
export function historyRemoved(previous,next){
  if(previous.held?.guide && (!next.held?.guide || previous.held.id!==next.held.id))return true;
  const orders=new Map((next.orders??[]).map(o=>[o.id,o]));
  if(previous.orders?.some(o=>!o.contactExpired && (!orders.has(o.id) || orders.get(o.id).contactExpired)))return true;
  const tickets=new Map((next.tickets??[]).map(t=>[t.id,t]));
  const removed=(before,after)=>{
    const kept=new Set((after??[]).map(m=>JSON.stringify(m)));
    return before?.some(m=>!kept.has(JSON.stringify(m)));
  };
  // A withdrawn or corrected customer card can leave the messages unchanged.
  // Refresh it immediately even while the owner is editing another reply.
  return !!previous.tickets?.some(t=>{
    const fresh=tickets.get(t.id);
    return !fresh || removed(t.messages,fresh.messages) ||
      t.check?.vi!==fresh.check?.vi || t.check?.en!==fresh.check?.en;
  }) ||
    !!removed(previous.messages,next.messages);
}

export function onlyOrderMessagesChanged(before,after){
  if(!Array.isArray(before.messages) || !Array.isArray(after.messages))return false;
  const fields=new Set([...Object.keys(before),...Object.keys(after)]);
  fields.delete("revision");
  fields.delete("messages");
  return [...fields].every(key=>JSON.stringify(before[key])===JSON.stringify(after[key]));
}

export function invalidateSlips(content,previous,next){
  if(!next.orders || !previous.orders)return false;
  const fresh=new Map(next.orders.map(o=>[o.id,o]));
  const old=new Map(previous.orders.map(o=>[o.id,o]));
  let stale=false;
  for(const summary of content.querySelectorAll("[data-summary]")){
    const kind=summary.dataset.summary;
    const source=s=>kind==="stock"?stockFigures(s):kind==="shift"?[s.name,shiftBalances(s.orders)]:pickSheet(s.orders);
    if(JSON.stringify(source(previous))===JSON.stringify(source(next)))continue;
    stale=true;
    if(summary.dataset.stale)continue;
    summary.dataset.stale="true";
    for(const button of summary.querySelectorAll("button"))button.disabled=true;
    const warning=node(summary,"p",tr("Số liệu đã thay đổi. Tải lại trước khi chia sẻ.","Figures changed. Refresh before sharing."),"danger");
    warning.setAttribute("role","alert");summary.prepend(warning);
  }
  for(const card of content.querySelectorAll(".zalo-ticket[data-order]")){
    const id=card.dataset.order,o=fresh.get(id),before=old.get(id);
    if(o && before && JSON.stringify(o)===JSON.stringify(before))continue;
    if(card.dataset.stale){stale=true;continue;}
    card.dataset.stale="true";
    for(const button of card.querySelectorAll("button:not(.zalo-pencil)"))button.disabled=true;
    const warning=node(card,"p",tr("Đơn đã thay đổi. Tải lại trước khi xử lý hoặc chia sẻ.","Order changed. Refresh before acting or sharing."),"danger");
    warning.setAttribute("role","alert");card.prepend(warning);
    stale=true;
  }
  return stale;
}
function oaControls(parent,api,openOa){
  const profiles=node(parent,"div");
  const more=button(parent,"",()=>{
    if(busy)return;
    editing=!editing;
    token.value="";id.value="";message.textContent="";
    state();
    if(editing)id.focus();
  });
  const form=node(parent,"form","","zalo-api");
  form.autocomplete="off";
  const id=field(form,"OA ID");
  id.inputMode="numeric";
  const token=field(form,tr("Mã truy cập OA", "OA access token"),"","password");
  token.spellcheck=false;
  token.setAttribute("autocapitalize","none");

  const submit=node(form,"button",tr("Kết nối API Zalo OA", "Connect Zalo OA API"),"ui-button primary");
  submit.type="submit";
  const message=node(parent,"small");
  message.setAttribute("role","status");
  const fail=text=>{message.textContent=text;message.scrollIntoView?.({block:"nearest"});};
  node(parent,"small",tr("Chỉ đọc hồ sơ OA. Mã được lưu mã hóa. Chưa nhận hoặc gửi tin nhắn OA.", "Read-only OA profile. Your token is stored encrypted. OA messaging is unavailable."));
  const guide=group(form,tr("Hướng dẫn lấy API Zalo OA", "How to get Zalo OA API access"));
  for(const step of [
    tr("1. Vào oa.zalo.me, chọn tài khoản doanh nghiệp bạn quản lý. Sao chép OA ID trong thông tin tài khoản.", "1. Open oa.zalo.me and select the business account you manage. Copy the OA ID from its profile."),
    tr("2. Vào developers.zalo.me, chọn ứng dụng đã được cấp quyền quản lý OA. Nếu chưa có, tạo ứng dụng và nhờ quản trị viên OA cấp quyền.", "2. Open developers.zalo.me and select the app authorized to manage your OA. If needed, create an app and ask the OA administrator to grant access."),
    tr("3. Trong công cụ API Explorer, chọn ứng dụng và OA, rồi cấp quyền. Sao chép mã truy cập OA (Access Token). Nếu doanh nghiệp đã tích hợp API, hãy lấy mã từ người quản lý ứng dụng.", "3. In API Explorer, select your app and OA and grant access. Copy the OA Access Token. For an existing integration, get the token from your app administrator."),
    tr("4. Nhập OA ID, dán mã truy cập và chọn “Kết nối API Zalo OA”. Khi mã hết hạn, dùng mã mới. Giữ kín mã, đừng chia sẻ với ai.", "4. Enter the OA ID, paste the access token and select “Connect Zalo OA API”. Replace expired tokens. Keep your token private."),
  ])node(guide,"p",step);
  if(openOa)button(form,tr("Cấp quyền bằng ứng dụng Zalo Developers","Authorize with a Zalo Developers app"),openOa);
  let busy=false,latest=0,saved=[],editing=false;
  const state=()=>{
    more.hidden=!saved.length;
    more.disabled=busy;
    more.textContent=editing?tr("Hủy","Cancel"):tr("Thêm OA hoặc đổi mã","Add an OA or update a token");
    more.setAttribute("aria-expanded",String(editing));
    form.hidden=saved.length>0&&!editing;
    id.disabled=token.disabled=busy;
    submit.disabled=busy||!token.value.trim()||!id.value.trim();
  };
  form.oninput=()=>{message.textContent="";state();};
  function draw(){
    profiles.replaceChildren();
    for(const row of saved){
      const line=node(profiles,"div","","controls");
      node(line,"strong",row.name+" · "+row.oaId);
      const fields={oaId:row.oaId,version:row.version,consent:true};
      actionIcon(button(line,tr("Làm mới","Refresh"),()=>send("oaRefresh",fields)),"refresh");
      button(line,tr("Ngắt kết nối","Disconnect"),()=>{
        if(window.confirm(tr("Xóa kết nối OA đã lưu trong StartupBot?", "Remove this saved OA connection from StartupBot?")))void send("oaDisconnect",fields);
      });
    }
  }
  async function send(action,data={}){
    if(busy||!parent.isConnected)return;
    const turn=++latest,attempt=action!=="oaList";
    if(attempt){busy=true;state();message.textContent="";}
    const valid=()=>turn===latest&&parent.isConnected;
    try{
      const response=await api("zalo-shop",{action,...data});
      if(!response.ok)throw Error();
      const result=await response.json();
      if(!valid())return;
      if(result.phase!=="oa"||!Array.isArray(result.profiles))throw Error();
      saved=result.profiles;
      editing=!attempt&&Boolean(id.value||token.value);
      draw();
      if(attempt){
        id.value=token.value="";
        message.textContent=action==="oaDisconnect"?tr("Đã ngắt kết nối","Disconnected"):tr("Đã xác minh hồ sơ", "Profile verified");
      }
    }catch{
      if(valid()&&attempt)fail(tr("Chưa kết nối được. Kiểm tra OA ID, mã truy cập và quyền đọc hồ sơ.", "Couldn’t connect. Check the OA ID, access token and profile permissions."));
    }finally{if(valid()){busy=false;state();}}
  }
  form.onsubmit=e=>{
    e.preventDefault();
    if(busy||form.hidden||!parent.isConnected||parent.closest("[inert]"))return;
    const oaId=id.value.trim(),accessToken=token.value.trim();
    token.value="";state();
    if(!/^\d{1,32}$/.test(oaId)||!/^[\x21-\x7e]{1,4096}$/.test(accessToken)||accessToken.includes(":")){
      fail(tr("Nhập OA ID và mã truy cập OA, không dùng mã Bot.", "Enter your OA ID and OA access token. A bot token won’t work here."));return;
    }
    const version=saved.find(row=>row.oaId===oaId)?.version;
    void send("oaConnect",{oaId,accessToken,version,consent:true});
  };
  state();
  void send("oaList");
}

function printingPanel(parent,s,request,pictures) {
  if(s.canManage===false || s.phase!=="active")return;
  const paired=s.printer?.enabled;
  const labels=[tr("Tắt in trên đơn", "Off"),tr("In thủ công", "Manual printing"),tr("Tự in khi chốt đơn", "Auto-print confirmed orders")];
  const mode=!paired || s.printer.showInZalo===false?0:s.printer.automatic?2:1;
  const section=group(parent,tr("In phiếu","Print slips")+" · "+(paired?labels[mode]:tr("Chưa kết nối","Not connected")));
  section.className="zalo-print-settings";
  if(!paired)node(section,"p",tr("Hãy kết nối máy in trên máy tính tại quầy để in phiếu từ Zalo.", "Connect a printer on the counter computer to print Zalo orders."));
  else {
    const choice=node(node(section,"label",tr("Cách in","Printing mode")),"select");
    labels.forEach((label,i)=>{const option=node(choice,"option",label);option.value=String(i);option.selected=i===mode;});
    const save=button(section,tr("Lưu","Save"),()=>request("posMode",{authority:s.authority,
      automatic:choice.value==="2",showInZalo:choice.value!=="0",consent:true}));
    const waiting=node(section,"p",tr("Các phiếu đã xếp hàng vẫn có thể được in.","Queued slips may still print."));
    waiting.hidden=true;
    save.disabled=true;
    choice.onchange=()=>{
      save.disabled=choice.value===String(mode);
      waiting.hidden=mode!==2 || save.disabled;
    };
  }
  const guide=group(section,tr("Hướng dẫn kết nối máy in", "How to connect a printer"));
  node(guide,"p",tr("1. Cắm cáp USB hoặc nối máy in và máy tính cùng mạng Wi-Fi. Thêm máy in trong cài đặt máy tính. Cài trình điều khiển của hãng nếu cần và in thử một trang.", "1. Connect by USB or put the printer and computer on the same Wi-Fi network. Add the printer in system settings. Install the manufacturer’s driver if needed and print a test page."));
  node(guide,"p",tr("2. Trên máy tính tại quầy, mở StartupBot → Kết nối ứng dụng → Máy in. Đăng nhập cùng tài khoản và chọn đúng cửa hàng Zalo.", "2. On the counter computer, sign in to the same StartupBot account. Open Connect Apps → Printer and choose the correct Zalo shop."));
  node(guide,"p",tr("3. Chọn máy và khổ giấy trùng với cài đặt máy tính. Chọn A4 cho máy in văn phòng, 58 hoặc 80 mm cho máy in nhiệt. Bấm In thử.", "3. Choose the printer and match the paper size in system settings. Use A4 for office printers or 58 or 80 mm for receipt printers. Select Test print."));
  if(pictures){
    const image=node(guide,"img");
    image.loading="lazy";image.alt=tr("Ví dụ chọn máy in Canon, khổ A4 và nút In thử", "Example showing a Canon printer, A4 paper and the Test print button");
    image.src=tr(pictures.vi,pictures.en);image.width=252;image.style.maxWidth="100%";
  }
  node(guide,"p",tr("4. Khi phiếu in đúng, bấm ghép và chọn chỉ in thủ công hoặc tự in khi khách chốt. Giữ StartupBot mở trên máy tính để nhận lệnh từ điện thoại.", "4. Once the test slip looks right, pair the printer and choose manual printing or automatic printing on confirmation. Keep StartupBot open on the computer to print from your phone."));
  node(guide,"p",tr("5. Nếu chọn in thủ công, mở đơn đã chốt và bấm biểu tượng máy in. Nếu chọn tự in, bạn không cần bấm thêm. Nếu chưa ra giấy, kiểm tra tại quầy trước khi in lại. Nếu đã bật tự in ở phần mềm bán hàng, hãy chọn in thủ công ở đây để tránh trùng.", "5. For manual printing, open a confirmed order and tap the printer icon. Automatic printing needs no further action. If no paper comes out, check the counter before reprinting. Choose manual printing here if your sales software already prints automatically."));
}

export function installZaloShop({el,api,owner,openOa,printerGuide,cancelIntent}) {
  const panel=el("zaloPanel"),content=el("zaloContent"),notice=el("zaloNotice"),launch=el("zaloShop");
  let showWork=false,slip,focusItem,conversations=false;
  let enabled=false,version=0,state,task,polling=false,timer,roleCode,deferred,search="",filter="work",limit=20;
  const announce=(s="")=>{notice.textContent=s;};
  const language=tr("vi","en");
  panel.lang=launch.lang=language;
  launch.title=tr("Kết nối Zalo","Connect Zalo");
  launch.setAttribute("aria-label","＋ "+launch.title);
  el("zaloClose").textContent=tr("Đóng","Close");
  launch.append(zaloIcon(document,28));
  el("zaloTitle").before(zaloIcon(document,32));
  const nav=deskNav(panel,content,request,key=>{
    if(key!=="messages")focusItem=undefined;
    if(key==="messages" && !content.querySelector(".zalo-inbox-pane"))mountInbox();
    if(key==="stock"){
      const stock=content.querySelector(".zalo-stock");
      if(stock)stock.open=true;
    }
  });
  function mountInbox(target,reveal){
    const pane=node(content,"aside","","zalo-inbox-pane");
    const main=node(pane,"div"),right=node(pane,"div");
    answerSettings(right,state,request,{group,node,field,button});
    inboxDesk(main,right,state,request,{group,node,button},target,reveal);
    renderOrderLog(pane);
  }
  function renderOrderLog(pane){
    const old=pane.querySelector("[data-order-log]");
    old?.remove();
    if(state.messages?.length){
      const logs=group(pane.firstElementChild,tr("Tin theo đơn","Order messages"));
      logs.dataset.orderLog="";
      logs.open=!!old?.open;
      for(const msg of [...state.messages].reverse()){
        const author=msg.to==="inbound"?tr("Khách","Customer"):"Ken";
        const line=[msg.order,author,msg.text].filter(Boolean).join(" · ");
        node(logs,"p",line);
        shareText(logs,line,undefined,false,true);
      }
    }
  }
  const files=fileTools({api,owner,request,announce,active:()=>panel.open?version:null});
  const reset=()=>{
    version++;task?.abort();task=undefined;state=roleCode=deferred=undefined;search="";filter="work";limit=20;
    showWork=false;slip=focusItem=undefined;conversations=false;clearTimeout(timer);nav.reset();content.replaceChildren();content.classList.remove("board");announce();
    el("zaloTitle").textContent=tr("StartupBot · Kết nối Zalo","StartupBot · Connect Zalo");
  };
  const close=()=>{reset();if (panel.open) panel.close();};
  el("zaloClose").onclick=close;
  panel.oncancel=reset;
  function schedule() {
    clearTimeout(timer);
    if (!state || !panel.open || state.phase==="audit" || (state.phase==="statement" && !state.current)) return;
    const waiting=state.state==="pending";
    if (!waiting && state.phase==="off") return;
    timer=setTimeout(()=>{
      if (document.hidden) return schedule();
      if (state.phase==="statement") {
        if (editing() || content.querySelector("input:focus,select:focus")) return schedule();
        if (deferred) {apply(deferred);return schedule();}
        const {book,period,watermark,handoffBefore}=state;
        void request("statement",{book,period,watermark,handoffBefore},true);
        return;
      }
      if (deferred && !editing()) {apply(deferred,true);return schedule();}
      void request(waiting?"check":state.phase==="overview"?"overview":"sync",waiting?{id:state.id}:state.phase==="overview"?{snapshot:state.snapshot}:{},true);
    },waiting?2500:4000);
  }
  // Never replace an active text field, selection or IME session during a background sync.
  const editing=()=>document.hidden || content.querySelector(".zalo-edit:not([hidden]),details[open]:not([data-sync]),input:focus,textarea:focus,select:focus,[contenteditable]:focus");
  function apply(next,backgroundSync=false) {
    const previousQuery=next.phase==="statement" && state?.phase==="statement" && next.period===state.period && next.book===state.book
      ?content.querySelector(".zalo-debt-find")?.value:"";
    if (next.binding?.id!==state?.binding?.id) roleCode=undefined;
    if (next.code) roleCode=next.code;
    if (!next.binding || next.binding.candidate) roleCode=undefined;
    deferred=undefined;
    const same=sameDeskAccess(state,next);
    const sync=backgroundSync && same;
    const replies=sync && retainReplies(content,state,next);
    const forms=sync && retainShopForms(content,state,next);
    const keepStock=same && content.querySelector(".zalo-stock[open]");
    const keepInbox=same && content.querySelector(".zalo-inbox-pane");
    state=next;content.inert=false;announce();draw(previousQuery,keepInbox);
    if(sync){replies();forms();}
    const stock=keepStock && content.querySelector(".zalo-stock");
    if(!stock)return;
    stock.open=true;
    const filter=stock.querySelector("input[type=search]");
    if(!filter)return;
    filter.value=keepStock.querySelector("input[type=search]")?.value??"";
    const toggle=stock.querySelector(".zalo-stock-tools button");
    if(!toggle.hidden && keepStock.querySelector('.zalo-stock-tools [aria-pressed="true"]'))toggle.setAttribute("aria-pressed","true");
    filter.oninput();
    const opened=new Set([...keepStock.querySelectorAll("[data-stock-item][open]")].map(item=>item.dataset.stockItem));
    for(const item of stock.querySelectorAll("[data-stock-item]"))
      item.open=!item.hidden && opened.has(item.dataset.stockItem);
  }
  async function request(action,extra={},background=false) {
    if (!enabled || !panel.open) return;
    if (task && polling && !background) {version++;task.abort();task=undefined;}
    if (task) return;
    polling=background;
    const epoch=version,who=owner(),current=()=>epoch===version && who===owner() && panel.open;
    clearTimeout(timer);
    task=new AbortController();
    if (!background) {announce(tr("Đang kiểm tra…","Checking…"));content.inert=true;}
    try {
      const send=async body=>(await api("zalo-shop",body,task.signal)).json();
      const cursor=background && deferred?deferred:state;
      const {showInbox,...fields}=extra;
      if(action==="sync" && focusItem?.id?.startsWith("YC-") && !focusItem.id.startsWith("YC-held-") && !fields.changePage)fields.focusTicket=focusItem.id;
      const limited=action==="sync" && !cursor?.providerPlan && cursor?.used>=cursor?.limit;
      let next=await send({action,slot:cursor?.slot,thread:cursor?.thread,revision:limited?undefined:cursor?.revision,ticketPage:cursor?.ticketPage,...fields});
      if (!current()) return;
      if (action==="sync" && (!state || state.phase==="overview") && next.phase==="off" && next.method==="managed")
        next=await send({action:"begin",slot:next.slot});
      if (action==="overview" && extra.proof && current()) {
        const target=next.accounts.find(a=>a.thread===extra.proof);
        if (target) next=await send({action:"audit",slot:target.slot,thread:target.thread});
      }
      if (!current()) return;
      if (background && next.phase==="statement" && (editing() || content.querySelector("input:focus,select:focus"))) {
        deferred=next;
        announce(tr("Sổ vừa thay đổi trên thiết bị khác. Đóng mục đang xem để cập nhật.","Records changed on another device. Close the current section to refresh."));
        return;
      }
      if (!background && ["statement","overview"].includes(next.phase)) panel.scrollTop=0;
      if (next.unchanged) { if (!background) announce(tr("Đã cập nhật.","Up to date."));return; }
      if (action==="check" && ["busy","pending"].includes(next.state)) return;
      if (background && action==="sync" && sameDeskAccess(state,next) && next.revision===state.revision && next.used===state.used && !deferred && JSON.stringify(next.binding)===JSON.stringify(state.binding)) return;
      if (background && action==="sync" && sameDeskAccess(state,next) && editing()) {
        if(historyRemoved(state,next)){
          if(onlyOrderMessagesChanged(state,next)){
            state=next;
            deferred=undefined;
            for(const history of content.querySelectorAll("[data-order-messages]"))
              orderMessages(history,history.dataset.orderMessages,next.messages);
            const pane=content.querySelector(".zalo-inbox-pane");
            if(pane)renderOrderLog(pane);
            return;
          }
          const orders=retainOrderDrafts(content,state,next);
          const stock=retainStockDrafts(content,state,next);
          apply(next,true);
          orders();stock?.();
          announce(tr("Đã cập nhật lịch sử tin nhắn.","Message history updated."));
          return;
        }
        deferred=next;
        if(invalidateSlips(content,state,next)){
          announce(tr("Số liệu vừa thay đổi. Tải lại sẽ bỏ bản nháp đang sửa.","Figures changed. Refreshing will discard unsaved edits."));
          button(notice,tr("Tải lại","Reload"),()=>{if(deferred){apply(deferred);schedule();}});
          return;
        }
        if(content.querySelector("input:focus,textarea:focus,select:focus"))return;
        const open=next.orders.filter(o=>!["done","cancelled"].includes(o.phase)).length;
        const held=next.orders.filter(o=>o.hold).length;
        announce(tr("Có cập nhật · ","Updated · ")+open+tr(" đơn đang xử lý · ",open===1?" open order · ":" open orders · ")+
          held+tr(" cần duyệt. ",held===1?" needs review. ":" need review. ")+tr("Đóng mục đang xem để cập nhật.","Close this section to refresh."));
        return;
      }
      if (next.slot!==state?.slot || next.phase==="overview") {conversations=showInbox===true;search="";filter="work";limit=20;}
      if (background && next.phase==="overview" && (editing() || JSON.stringify(next)===JSON.stringify(state))) return;
      // A foreground change to orders or inventory also redraws the hidden
      // inbox. Use the same desk and version guards as a background sync.
      const restore=!background && sameDeskAccess(state,next) && retainInboxEdits(content,state,next,action,extra);
      apply(next,background && action==="sync");
      if(restore)restore();
      if(action==="inventory"){
        announce(tr("Đã cập nhật kho.","Inventory updated."));
        const stock=content.querySelector(".zalo-stock");
        if(stock){
          const item=[...stock.querySelectorAll("[data-stock-item]:not([hidden])")].find(el=>el.dataset.stockItem===extra.name);
          const target=item?.querySelector("summary")??stock.querySelector(".zalo-stock-tools:not([hidden]) input")??stock.querySelector("summary");
          target?.focus({preventScroll:true});
          target?.scrollIntoView?.({block:"nearest"});
        }
      }
    } catch (error) {
      if (!current()) return;
      // Starting a new check invalidates the previous approval, even if this request failed.
      if (action==="begin" && state?.state==="candidate") {
        const {slot,method,phase,limit,shop}=state;
        apply({slot,method,phase,limit,shop});
      }
      if (action==="begin" && extra.token) {
        announce(warnings()[error.code] || tr("Không thể kết nối Zalo. Vui lòng thử lại sau.","Couldn’t connect to Zalo. Please try again later."));
        return;
      }
      announce(warnings()[error.code] || tr("Chưa xác nhận được kết quả. Tải lại để kiểm tra trước khi tiếp tục.","The result is unconfirmed. Refresh before continuing."));
      button(notice,tr("Tải lại","Reload"),()=>{
        const old=state;
        reset();
        if (old?.phase==="statement") void request("statement",{book:old.book,period:old.period});
        else void request("sync");
      });
    } finally {
      if (current()) {task=undefined;content.inert=false;schedule();}
    }
  }
  function setup() {
    const s=state;
    node(content,"small",tr(officialHint,"Use the official Zalo API for a bot you own or are authorized to manage."),"quiet");
    if (s.state==="candidate") {
      node(content,"h3",s.accountName || "Zalo Bot");
      if(owner())node(content,"small","StartupBot · "+owner(),"quiet");
      const identity=group(content,tr("Chi tiết kết nối","Connection details"));
      node(identity,"small",tr("ID Bot trên Zalo","Zalo bot ID")+" · "+s.accountId,"quiet");
      if (s.shop) {
        const menu=group(content,tr("Bảng giá · ","Prices · ")+s.shop.products.length+tr(" mặt hàng · Giao "," items · Delivery ")+money(s.shop.fee));
        for (const p of s.shop.products) node(menu,"p",p.name+" · "+money(p.price)+(p.unit?"/"+unitLabel(p.unit):"")+tr(" · Còn "," · Available ")+p.limit);
        node(menu,"p",tr("Mỗi đơn tính phí giao một lần. Tự lấy miễn phí.","Delivery is charged once per order. Pickup is free."));
      }
      node(content,"p",s.shop?tr("Ken đọc tin riêng khi khách đồng ý, báo giá, nhận đơn khi khách chốt và chuyển cho người bạn ghép.","With customer consent, Ken reads private bot messages, quotes prices, accepts confirmed orders and forwards them to your paired team."):s.canPrepareSales?
        tr("Ken nhận yêu cầu khi khách đồng ý. Sau khi bạn lưu bảng giá, Ken tự báo giá, hỏi thông tin còn thiếu và nhận đơn khi khách xác nhận.","Ken takes enquiries with customer consent. Once you save prices, Ken quotes, asks for missing details and accepts orders when customers confirm."):
        tr("Ken xin phép khách trước khi nhận tin. Bạn có thể thêm bảng giá sau.","Ken asks for consent before processing messages. You can add prices later."));
      node(content,"small",tr("Chạy nền trên máy chủ, không điều khiển điện thoại hoặc máy tính.","Runs on the server without taking control of your phone or computer."));
      node(content,"p",s.allowPlan||s.providerPlan?tr("StartupBot không đặt trần gửi hằng ngày khi dùng gói Zalo. Zalo có thể tính phí. Tin và địa chỉ được xóa sau 7 ngày, sổ vẫn được lưu.","Using your Zalo plan means no additional daily cap. Zalo fees may apply. Messages and addresses expire after 7 days. Business records are retained."):s.maxLimit?tr("Giữ sổ lâu dài. Dọn tin và địa chỉ sau 7 ngày. Mặc định ","Business records are retained. Messages and addresses expire after 7 days. Default limit of ")+s.limit+tr(" lượt gửi/24 giờ. Zalo có thể tính phí."," sends per 24 hours. Zalo fees may apply."):tr("Dọn tin và địa chỉ sau 7 ngày. Giữ sổ lâu dài kể cả khi ngắt. Tối đa ","Messages and addresses expire after 7 days. Business records remain after disconnection. Up to ")+s.limit+tr(" lượt gửi/24 giờ. Zalo có thể tính phí."," sends per 24 hours. Zalo fees may apply."));
      node(content,"small",tr("Khách có thể nhắn “Dừng bot” để rút lại quyền.","Customers can send “Stop bot” to withdraw consent."));
      termsPanel(content);
      node(content,"small",tr("Khi đồng ý, bạn xác nhận quyền quản lý bot và chấp thuận điều khoản.","By approving, you confirm you manage this bot and accept the terms."));
      const accept={termsVersion,id:s.id,accountId:s.accountId,consent:true};
      const buttons=[];
      const plan=()=>s.providerPlan || (s.allowPlan && accept.dailyLimit===undefined);
      const refresh=()=>{
        for(const {el,label} of buttons)el.textContent=label+(plan()?tr(" theo gói Zalo"," using my Zalo plan"):"");
      };
      sendLimit(content,s,accept,{group,field,node},refresh);
      function approve(parent,prices){
        const label=prices?tr("Đồng ý kết nối và tự nhận đơn","Connect and automate orders"):s.canPrepareSales?
          tr("Kết nối và tự nhận đơn khi có giá","Connect and accept orders once prices are set"):tr("Đồng ý kết nối và nhận tin","Connect and receive messages");
        const el=button(parent,label,()=>request("activate",{...accept,
          ...(plan()?{providerPlan:true,acceptLimit:true}:{}),
          ...(prices?{shop:prices(),automation:true}:s.canPrepareSales?{whenPriced:true,automation:true}:{automation:false,inboxOnly:true})}),"primary");
        buttons.push({el,label});
      }
      if(s.shop)approve(content,()=>s.shop);
      else {
        approve(content);
        const now=group(content,tr("Thêm bảng giá và nhận đơn ngay","Add a price list and take orders now"));
        approve(now,catalogFields(now,null,files));
      }
      refresh();
      if(s.method==="managed")botApiField(group(content,tr("Đổi mã Bot","Change bot token")),request,announce);
      button(content,tr("Hủy kết nối","Cancel connection"),()=>request("cancelLogin"));
    } else if (s.state==="pending") {
      node(content,"p",tr("Mở trang Zalo để đăng nhập rồi quay lại đây. Liên kết có hiệu lực tối đa 5 phút.","Sign in on Zalo and return here within five minutes."));
      const a=node(content,"a",tr("Đăng nhập bằng Zalo","Sign in with Zalo"),"ui-button");
      a.target="_blank";a.rel="noopener noreferrer";a.href=s.loginUrl;
      button(content,tr("Hủy đăng nhập","Cancel sign-in"),()=>request("cancelLogin"));
    } else if (s.method==="token" || s.method==="qr") {
      const choices=node(content,"div","","zalo-methods");
      const bot=button(choices,tr("Mã Bot (Token)","Bot token"),()=>choose(false));
      const oa=button(choices,tr("API Zalo OA","Zalo OA API"),()=>choose(true));
      const body=node(content,"div");
      function choose(isOa){
        if((isOa?oa:bot).getAttribute("aria-pressed")==="true")return;
        bot.setAttribute("aria-pressed",String(!isOa));
        oa.setAttribute("aria-pressed",String(isOa));
        for(const field of body.querySelectorAll("input"))field.value="";
        body.replaceChildren();
        announce("");
        if(isOa){
          const section=node(body,"section");
          oaControls(section,api,openOa);
        }else{
          botApiField(body,request,announce);
          if(s.method==="qr")button(body,tr("Đăng nhập Zalo bằng QR","Sign in with a QR code"),()=>request("begin",{useQr:true}));
          termsPanel(body);
        }
      }
      choose(false);
    } else {
      button(content,tr("Kết nối Zalo","Connect Zalo"),()=>request("begin"),"primary");
      botApiField(group(content,tr("Đổi mã Bot","Change bot token")),request,announce);
    }
    if (s.state && !["pending","candidate"].includes(s.state)) announce(warnings()[s.state] || tr("Chưa đăng nhập được. Thử lại sau.","Sign-in is unavailable. Try again later."));
  }
  function draw(previousQuery,keepInbox) {
    const s=state,previous=nav.draw(s);
    content.replaceChildren();content.classList.toggle("board",s.phase!=="off");
    if (s.phase==="statement") {el("zaloTitle").textContent=tr("Doanh thu và công nợ","Sales and receivables");drawStatement(content,s,request,files,previousQuery);return;}
    if (s.phase==="overview") {
      el("zaloTitle").textContent=tr("Điều hành · StartupBot","Operations · StartupBot");
      drawOverview(content,s,request);files(content.lastElementChild);return;
    }
    const shopName=accountTitle(s);
    if (s.phase==="audit") {
      el("zaloTitle").textContent=tr("Nhật ký · ","Activity · ")+shopName;
      content.classList.remove("board");
      drawAudit(content,s,request);panel.scrollTop=0;return;
    }
    if (s.phase==="off") {
      el("zaloTitle").textContent=tr("StartupBot · Kết nối Zalo","StartupBot · Connect Zalo");
      setup();
      if(s.localOnly)node(content,"p",tr("Đã xóa kết nối và mã bot tại đây. Hãy kiểm tra đường nhận tin trong Zalo Bot Manager.","Local bot access and credentials were removed. Check the webhook in Zalo Bot Manager."),"danger");
      if(!["candidate","pending"].includes(s.state)){
        button(content,tr("Doanh thu và công nợ","Sales and receivables"),()=>request("statement",{period:"month"}));
        button(content,tr("Tổng quan vận hành","Operations overview"),()=>request("overview"));
      }
      return;
    }
    const inbox=s.shop?.automatic===false;
    el("zaloTitle").textContent=(s.canManage!==undefined&&/^bot\.[a-z0-9_-]+$/i.test(s.name)?"StartupBot":shopName)+" · "+(s.phase==="active"?(inbox?tr("Đang nhận tin","Receiving messages"):tr("Đang nhận đơn","Accepting orders")):s.phase==="paused"?tr("Đã tạm dừng","Paused"):tr("Cần kiểm tra kết nối","Check connection"));
    const main=node(content,"div"),right=node(content,"div");
    if(s.addSlot)button(right,tr("＋ Thêm tài khoản Zalo","＋ Add Zalo account"),()=>request("sync",{slot:s.addSlot,thread:undefined,revision:undefined,ticketPage:undefined}));
    if (s.held) {
      const lesson=s.held.orderId==="answers";
      node(right,"p",(lesson?tr("Câu trả lời công khai","Public answer"):s.held.orderId)+tr(" · Chưa rõ "," · Delivery to ")+people()[s.held.role].toLowerCase()+tr(" đã nhận tin chưa. Đã dừng gửi. Hãy đối chiếu trước."," is unconfirmed. Sending paused for review."),"danger");
      if(!lesson || s.canManage!==false){
        if(lesson)heldAnswer(right,s.held,node);
        for (const [verdict,title] of [["received",tr("Đã kiểm tra, bên nhận có tin","I verified the message arrived")],["cancel",lesson?tr("Dừng câu trả lời này","Stop this reply"):tr("Hủy các tin chờ của đơn này","Cancel pending messages for this order")]])
          button(right,title,()=>request("resolve",{id:s.held.id,consent:true,verdict}));
      }
    }
    const reviewAnswer=focusItem?.thread===s.thread && focusItem?.id?.startsWith("YC-held-");
    const target=!reviewAnswer && focusItem && focusItem.thread===s.thread?focusItem.id:undefined;
    const highlighted=s.tickets?.find(t=>t.id===target && t.state!=="closed");
    const reveal=!focusItem?.shown || (focusItem.waiting && highlighted?.delivery!==focusItem.waiting);
    focusItem=highlighted?{id:target,thread:s.thread,shown:true,
      waiting:["pending","sending","unknown","deferred"].includes(highlighted.delivery)?highlighted.delivery:undefined}:undefined;
    if(!inbox){
      if(reviewAnswer)nav.show("shift");
      else if(conversations || target?.startsWith("YC-"))nav.show("messages");
      else if(target)nav.show("orders");
      conversations=false;
      if(keepInbox || content.dataset.pane==="messages")mountInbox(target,reveal);
      if(s.ticketTotal)button(main,tr("Tin cần xử lý","Open conversations")+" · "+s.ticketOpen,()=>nav.go("messages"));
    }
    if(inbox){
      answerSettings(right,s,request,{group,node,field,button});
      inboxDesk(main,right,s,request,{group,node,button},target,reveal);
      if(s.canManage===false)return;
      if(s.phase==="active"){
        const ready=s.authorization?.mode==="ready" && s.authorization.version===termsVersion;
        const setup=group(main,ready?tr("Thêm bảng giá","Add a price list"):tr("Thiết lập bán hàng","Set up sales"));
        if(ready)main.prepend(setup);
        const prices=catalogFields(setup,null,files);
        node(setup,"p",tr("Ken sẽ dùng giá đã lưu cho đơn mới và chỉ nhận đơn khi khách xác nhận.","Ken will use the saved prices for new orders and accept them only after the customer confirms."));
        if(ready){
          button(setup,tr("Lưu bảng giá","Save prices"),()=>request("importCatalog",{...prices(),firstCatalog:true,authority:s.authority,consent:true}),"primary");
        }else{
          termsPanel(setup);
          button(setup,tr("Duyệt bảng giá và tự nhận đơn","Approve prices and enable orders"),()=>request("startSales",{shop:prices(),authority:s.authority,consent:true,automation:true,termsVersion}),"primary");
        }
        button(right,tr("Tạm dừng nhận tin","Pause messages"),()=>request("pause"));
      }else if(s.phase!=="disconnecting")button(right,tr("Kiểm tra và bật lại","Verify and resume"),()=>request("reconnect",{consent:true}));
      button(right,tr("Tổng quan vận hành","Operations overview"),()=>request("overview"));
      termsPanel(right,s.authorization);
      const remove=group(right,tr("Ngắt kết nối","Disconnect"));
      button(remove,tr("Ngắt kết nối và giữ sổ","Disconnect and keep records"),()=>request("disconnect",{consent:true}),"danger");
      if(s.phase==="disconnecting")button(remove,tr("Chỉ gỡ tại đây và xóa mã bot","Remove local access and erase token"),()=>request("disconnect",{consent:true,localOnly:true}),"danger");
      return;
    }
    if(s.orders.length>=1000){
      node(main,"p",tr("Ca đã đủ 1.000 đơn. Ken vẫn xử lý đơn hiện tại. Kiểm tra yêu cầu mới trong nhật ký trước khi mở ca tiếp theo.","This shift has reached 1,000 orders. Ken is still processing existing orders. Check new requests in Activity before opening the next shift."),"danger");
      button(main,tr("Xem yêu cầu ngoài ca","Review additional requests"),()=>request("audit"));
    }
    if(s.held || (!s.providerPlan && s.used>=s.limit))button(main,s.held?tr("Đối chiếu tin chưa rõ kết quả","Review uncertain receipts"):tr("Xem hạn mức đã hết","View sending limit"),()=>nav.go("shift"),"zalo-alert");
    const tasks=shiftTasks(s.orders);
    if(tasks.length) {
      const focus=group(main,tr("Ken · Việc cần làm","Ken · To do"));
      focus.className="zalo-tasks";
      focus.open=showWork;showWork=false;
      const actions=node(focus,"div","","controls");
      for(const {filter:key,label,count} of tasks) {
        button(actions,label+(key==="ready"?"":" · "+count+tr(" đơn",count===1?" order":" orders")),()=>{
          find.value=search="";selectFilter(key);
        });
      }
      const sheet=pickSheet(s.orders);
      if(sheet) {
        node(focus,"small",tr("Phiếu cho bếp hoặc kho chỉ gồm đơn đã chốt đang chuẩn bị. Kiểm tra ghi chú riêng trước khi chuyển.","Only confirmed orders in preparation are listed. Check individual notes before sharing."));
        const share=node(focus,"div");
        share.dataset.summary="picking";
        shareText(share,sheet,tr("Xem phiếu chuẩn bị chung","Review combined picking list"));
      }
    }
    if(target && s.orders.some(o=>o.id===target))search=target;
    const draft=slip;
    slip=undefined;
    if(draft){
      const order=s.orders.find(o=>o.id===draft.order);
      if(order && !order.hold && !order.contactExpired && !order.paymentReview && ["quote","kitchen","shipping","done"].includes(order.phase)){
        search=order.id;
        announce(tr("Đã soạn trên máy. Xem phiếu và chọn người nhận. Ken chưa gửi tin.","Drafted locally. Review the slip and choose a recipient. Nothing sent."));
      }else announce(tr("Không tìm thấy phiếu có thể chia sẻ cho đơn này. Chưa gửi tin.","No shareable slip found for this order. Nothing sent."));
    }
    const tools=node(main,"div",undefined,"zalo-tools");
    const find=field(tools,"",search,"search");
    find.id="zaloSearch";find.setAttribute("aria-label",tr("Tìm đơn","Search orders"));
    find.placeholder=tr("Tìm đơn","Search orders");
    find.title=tr("Tìm theo đơn hàng, khách hoặc mặt hàng","Search by order, customer or item");
    button(tools,tr("Doanh thu và công nợ","Sales and receivables"),()=>nav.go("report"),"zalo-finance-link");
    const groups={
      work:o=>o.paymentReview || !["done","cancelled"].includes(o.phase) || (o.phase==="cancelled" && o.paid && !o.refunded),review:o=>o.paymentReview || o.hold || (o.phase==="cancelled" && o.paid && !o.refunded),
      kitchen:o=>o.phase==="kitchen" && !o.hold,shipping:o=>o.phase==="shipping" && !o.hold,
      missing:o=>o.phase==="missing",quote:o=>o.phase==="quote",
      ...extraFilters,done:o=>o.phase==="done",all:()=>true,
    };
    const tabs=node(main,"div","","controls zalo-tabs");
    const compact=node(main,"select","","zalo-filter");
    compact.setAttribute("aria-label",tr("Lọc đơn hàng","Filter orders"));
    // Changing an order filter only affects results. Leave the other
    // panes mounted, including any reply or public answer being edited.
    function selectFilter(key){
      filter=key;limit=20;compact.value=key;
      // Once a task has selected a filter it is no longer being viewed.
      // Leaving the details open would defer new orders on every poll.
      const tasks=main.querySelector(".zalo-tasks[open]");
      if(tasks)tasks.open=false;
      for(const button of tabs.children)button.setAttribute("aria-pressed",String(button.dataset.filter===key));
      results();panel.scrollTop=0;
    }
    compact.onchange=()=>selectFilter(compact.value);
    for (const [key,match] of Object.entries(groups)) {
      const n=s.orders.filter(match).length;
      if(!n && key!==filter && Object.hasOwn(extraFilters,key))continue;
      const title=({ready:tr("Chờ giao / lấy","Ready for handoff"),debt:tr("Còn phải thu","Payment due"),refund:tr("Cần hoàn","Refund due"),work:tr("Đang xử lý","In progress"),all:tr("Tất cả","All"),shipping:tr("Giao / lấy","Delivery or pickup")})[key] || phaseLabels()[key];
      const option=node(compact,"option",title+" · "+n);
      option.value=key;
      option.selected=key===filter;
      const b=button(tabs,title+" "+n,()=>selectFilter(key));
      b.dataset.filter=key;
      b.setAttribute("aria-pressed",String(key===filter));
    }
    if (s.phase==="active" && s.roles.length<2 && !s.orders.length) {
      const missing=["kitchen","driver"].filter(key=>!s.roles.includes(key));
      node(main,"small",tr("Chuyển thủ công cho ","Hand off manually to ")+missing.map(k=>people()[k].toLowerCase()).join(tr(" và "," and "))+tr(". Ghép người nhận trong Sổ ca để gửi tự động.",". Pair recipients under Shift for automatic handoffs."),"quiet");
    }
    printingPanel(main,s,request,printerGuide);
    const list=node(main,"div");
    const histories=new Map();
    for(const order of s.orders){
      const ref=order.customerRef;
      if(order.contactExpired || !/^DH[0-9]{3,12}$/.test(ref??""))continue;
      if(!histories.has(ref))histories.set(ref,[]);
      histories.get(ref).push(order);
    }
    function results() {
      list.replaceChildren();
      const q=simple(search);
      const rows=s.orders.filter(o=>q ? /^dh\d{3,9}$/.test(q)?simple(o.id)===q:simple([o.id,o.customer,customerLabel(o.customer),o.address,...o.items.map(i=>i.name)].join(" ")).includes(q) : groups[filter](o))
        .sort((a,b)=>Number(Boolean(b.hold))-Number(Boolean(a.hold)) || (["kitchen","shipping","ready","debt","refund"].includes(filter)?a.at-b.at:b.at-a.at));
      if (q) node(list,"small",rows.length+tr(" kết quả trong tất cả đơn",rows.length===1?" match across all orders":" matches across all orders"));
      if (!rows.length && !q) node(list,"h3",s.orders.length?tr("Chưa có đơn trong mục này.","No orders in this view."):tr("Khi khách nhắn bot, đơn sẽ xuất hiện ở đây.","Orders appear here when customers message your bot."),"zalo-empty");
      for (const o of rows.slice(0,limit)) ticket(list,o,state,request,files,draft?.order===o.id?draft.role:undefined,o.contactExpired?undefined:histories.get(o.customerRef));
      if(deferred)invalidateSlips(list,s,deferred);
      if (rows.length>limit) button(list,tr("Xem thêm đơn","Show more orders"),()=>{limit+=20;results();});
      tabs.hidden=compact.hidden=!!q;
    }
    find.oninput=()=>{search=find.value;limit=20;results();};
    results();
    if(target && search===target){
      const section=list.querySelector('[data-icon="messages"]')?.closest("details");
      if(section)section.open=true;
      requestAnimationFrame(()=>list.querySelector("article")?.scrollIntoView?.({block:"nearest"}));
    }
    node(right,"h3",tr("Sổ ca","Shift"));
    const debt=shiftSummary(right,s);
    if(deferred)invalidateSlips(content,s,deferred);
    button(right,tr("Báo cáo","Reports"),()=>nav.go("report"));
    if (s.phase==="active"){
      inventoryPanel(right,s,request,{node,group,field,button});
      if(content.dataset.pane==="stock")right.querySelector(".zalo-stock").open=true;
    }
    const links=node(right,"div","","controls");
    button(links,tr("Tổng quan vận hành","Operations overview"),()=>request("overview"));
    button(links,tr("Kiểm tra nhật ký","View activity"),()=>request("audit"));
    assignment(right,s,request);
    sellerPanel(right,s,request);
    paymentPanel(right,s,request,api);
    files(right,s);
    const controls=node(right,"div","","controls");
    if (s.phase==="active") {
      const pause=group(right,tr("Quản lý nhận đơn","Order settings"));
      node(pause,"p",tr("Tin đến khi tạm dừng sẽ không được xử lý. Tin đang gửi có thể đã tới người nhận.","New messages will not be processed while paused. Messages already in flight may arrive."));
      button(pause,tr("Tạm dừng và hủy ","Pause and cancel ")+((s.queue.pending||0)+(s.queue.deferred||0))+tr(" tin chờ"," pending messages"),()=>request("pause"),"danger");
    }
    else if (s.phase!=="disconnecting") button(controls,tr("Kiểm tra và bật lại","Verify and resume"),()=>request("reconnect",{consent:true}));
    actionIcon(button(controls,tr("Làm mới","Refresh"),()=>request("sync")),"refresh");
    if (s.phase==="active") {
      team(right,s,request,roleCode);
      const extra=group(right,tr("Thêm mặt hàng trong ca","Add item during shift"));
      extra.className="zalo-add-item";
      extra.dataset.shopForm="product";
      const name=field(extra,tr("Tên mặt hàng","Item name")),price=field(extra,tr("Đơn giá (₫)","Unit price (₫)"),"","number"),stock=field(extra,tr("Số lượng bán","Stock for sale"),"","number");
      stock.step="any";stock.inputMode="decimal";
      const unit=field(extra,tr("Đơn vị nếu có, ví dụ kg, lít, tờ hoặc hộp","Optional unit, such as kg, liter, sheet or box"));
      button(extra,tr("Thêm vào bảng hàng","Add item"),()=>request("addProduct",{consent:true,product:{
        name:name.value,price:price.valueAsNumber,limit:stock.valueAsNumber,unit:catalogUnit(unit.value.trim()) || undefined}}));
      const next=group(right,tr("Mở ca mới","Open a new shift"));
      next.dataset.shopForm="shift";
      const carry=s.inventory?.enabled;
      node(next,"p",carry?tr("Hàng còn lại tự chuyển sang ca mới. Mọi khoản phải thu vẫn được giữ.",
        "Remaining stock carries to the new shift. Outstanding balances are retained."):
        tr("Sau khi giao và đối soát xong, lưu tổng ca vào lịch sử, dọn danh sách đơn và đặt số lượng mới.","After delivery and reconciliation, save the shift totals and clear the active list. Check prices and opening stock."));
      const read=carry?null:catalogFields(next,s.shop);
      if (debt) node(next,"p",tr("Còn phải thu ","Payment due ")+money(debt)+tr(". Khoản này vẫn nằm trong sổ công nợ sau khi chốt.",". This balance will remain in receivables after closing."));
      button(next,debt?tr("Chốt ca và giữ công nợ","Close shift and keep receivables"):tr("Chốt ca và mở ca mới","Close and open a new shift"),()=>request("newShift",{consent:true,carryDebt:debt>0,...(carry?{carryStock:true}:{shop:read()})}));
    }
    termsPanel(right,s.authorization);
    const remove=group(right,tr("Ngắt kết nối","Disconnect"));
    node(remove,"p",tr("Ngừng nhận tin và xóa lịch sử trò chuyện cùng dữ liệu liên hệ. Sổ kinh doanh và công nợ vẫn được giữ. Đối soát các đơn còn mở trong mục Doanh thu và công nợ.","Stop receiving messages and remove chat history and contacts. Business records and debts remain. Review open orders in Sales and receivables."));
    button(remove,tr("Ngắt kết nối và giữ sổ","Disconnect and keep records"),()=>request("disconnect",{consent:true}),"danger");
    if(s.phase==="disconnecting")button(remove,tr("Chỉ gỡ tại đây và xóa mã bot","Remove local access and erase token"),()=>request("disconnect",{consent:true,localOnly:true}),"danger");
    panel.scrollTop=previous;
  }
  function open(proof,format,explicit=false,period,review) {
    if (!enabled || !owner() || panel.open) return;
    if(format==="xlm") {
      if(!window.confirm(zaloExportQuestion(language==="en"))){cancelIntent?.();return;}
      format="xml";
    }
    reset();focusItem=review;panel.showModal();
    if (period==="invalid") {announce(warnings().invalid_period);return;}
    if (period || format) {
      const epoch=version,who=owner();
      void request(period?"statement":"overview",period?{period}:{}).then(()=>{
        if (version!==epoch || !panel.open || who!==owner() || !format || state?.phase!==(period?"statement":"overview")) return;
        const target=content.querySelector('[data-report="'+format+'"]');
        if (!target) return;
        target.closest("details").open=true;
        target.focus();
        if (explicit) target.click();
      });
    } else if (typeof proof==="string") void request("overview",{proof});
    else void request("sync",review?{thread:review.thread}:{});
  }
  launch.onclick=open;
  return {
    available(value,authenticated=false) {
      launch.hidden=!value;
      enabled=value;
      if (!enabled) {
        close();
        if(authenticated && location.hash==="#zalo"){
          history.replaceState(null,"",location.pathname+location.search);
          node(content,"p",tr("Tài khoản này chưa được bật kết nối Zalo. Kiểm tra tài khoản StartupBot đang đăng nhập. Không gửi mã bot vào tin nhắn.","Zalo is unavailable on this account. Check your StartupBot account. Never send a bot token in chat."));
          panel.showModal();
        }
      }
      else if (/^#zalo-slip-DH\d{3,9}-(?:customer|kitchen|driver)$/.test(location.hash)) {
        const [,,order,role]=location.hash.split("-");
        history.replaceState(null,"",location.pathname+location.search);
        if(!panel.open){open();slip={order,role};}
      }
      else if (/^#zalo(?:-check-[a-f0-9-]{36}|(?:-books-(?:[0-9-]{4,10}|all|invalid))?(?:-export-(?:xlsx|docx|txt|xml|xlm|pdf))?)$/.test(location.hash)) {
        const proof=location.hash.split("-check-")[1],format=location.hash.split("-export-")[1];
        const period=location.hash.split("-books-")[1]?.split("-export-")[0];
        history.replaceState(null,"",location.pathname+location.search);open(proof,format,false,period);
      }
    },
    review(item){
      if(!enabled || panel.open)return;
      open(undefined,undefined,false,undefined,item);
    },
    command(text) {
      const intent=slipRequest(text);
      const query=zaloFinanceCommand(text),format=query?.format || zaloReportCommand(text);
      if (!enabled || !(intent || query || format || zaloSetupCommand(text) || zaloOrdersCommand(text))) return false;
      open(undefined,zaloExportTarget(text,format),true,query?.period);
      slip=intent;
      showWork=zaloOrdersCommand(text) && /(?:can lam|lam gi|xu ly|tasks)/.test(simple(text));
      return true;
    }
  };
}
