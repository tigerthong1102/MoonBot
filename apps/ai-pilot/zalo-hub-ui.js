import { shiftBalances } from "./zalo-balances.js";
export { shiftBalances };
import {shopLabel,shopText as tr} from "./zalo-language.js";
import { actionIcon,shareText,reportText } from "./zalo-share-ui.js";
const actorNames=()=>({ken:"Ken",sales:tr("Bán hàng","Sales"),marketing:tr("Tiếp thị","Marketing")});
const money=n=>n.toLocaleString(tr("vi-VN","en-US"))+" ₫";
const time=n=>new Date(n).toLocaleString(tr("vi-VN","en-US"),{timeZone:"Asia/Ho_Chi_Minh",dateStyle:"short",timeStyle:"short"});
function add(parent,tag,value,fn) {
  const el=document.createElement(tag);
  el.textContent=value;
  if (fn) {el.className="ui-button";el.type="button";el.onclick=fn;}
  parent.append(el);
  return el;
}

export function assignment(parent,s,request) {
  const actors=actorNames();
  if (s.phase!=="active") return;
  const group=add(parent,"details","");
  add(group,"summary",tr("Phụ trách · ","Assigned to · ")+actors[s.assistant]);
  add(group,"p",tr("Ken xử lý đơn và câu hỏi thường gặp. Bán hàng hướng dẫn đặt hàng. Tiếp thị giới thiệu bảng hàng, chuyển đơn mới cho bạn duyệt.","Ken handles orders and common questions. Sales helps customers place orders. Marketing flags requests for owner review."));
  for(const [assistant,name] of Object.entries(actors)) if (assistant!==s.assistant)
    add(group,"button",tr("Giao cho ","Assign to ")+name,()=>request("assign",{assistant,consent:true}));
}

export function accountTitle(a){
  const name=(a.name??"").replace(/[\p{Z}\p{Cc}\p{Cf}]+/gu," ").trim();
  const label=!a.thread ? shopLabel(a.slot==="self"?"self":a.label)
    : a.label!==a.slot && a.slot!=="self" && a.label && a.label!==name?a.label:"";
  const title=/^\d*$/.test(name)?"":name;
  return [label,title || (!label?"Zalo":""),a.shopCode].filter(Boolean).join(" · ");
}
export function drawOverview(root,state,request) {
  const actors=actorNames();
  const phase={active:tr("Đang nhận","Active"),repair:tr("Cần kết nối lại","Reconnect required"),paused:tr("Đã dừng","Paused"),off:tr("Chưa nối","Disconnected"),registering:tr("Chờ xác minh","Awaiting verification"),disconnecting:tr("Chờ gỡ kết nối","Disconnecting")};
  const main=add(root,"div",""),side=add(root,"div",""),t=state.totals;
  const orders=state.accounts.reduce((n,a)=>n+(a.open||0),0);
  const reviews=state.accounts.reduce((n,a)=>n+(a.review||0),0);
  const actionsTop=add(main,"div","");
  actionsTop.className="controls zalo-accounts";
  add(actionsTop,"button",tr("Doanh thu và công nợ","Sales and receivables"),()=>request("statement",{period:"month"})).classList.add("primary");
  if(state.addSlot)add(actionsTop,"button",tr("＋ Thêm tài khoản Zalo","＋ Add Zalo account"),()=>request("sync",{slot:state.addSlot,thread:undefined,revision:undefined}));
  add(main,"h3",state.accounts.length+tr(" tài khoản · "," accounts · ")+orders+tr(" đơn đang xử lý"," open orders"));
  const severity=a=>a.queue?.unknown || a.phase==="repair"?3:a.review||a.messages?2:a.open?1:0;
  const sorted=state.accounts.slice().sort((a,b)=>severity(b)-severity(a));
  const filter=sorted.length>12?add(main,"input"):undefined;
  const list=add(main,"div");
  const more=add(main,"button",tr("Xem thêm tài khoản","Show more accounts"),()=>page(false));
  const normalize=value=>value.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replaceAll("đ","d");
  let offset=0,rows=sorted;
  if(filter){
    filter.type="search";
    filter.placeholder=tr("Tìm tên cửa hàng hoặc mã bot","Find shop name or bot ID");
    filter.setAttribute("aria-label",filter.placeholder);
    filter.oninput=()=>page(true);
  }
  function page(reset){
    if(reset){
      list.replaceChildren();
      const key=normalize(filter.value.trim());
      rows=sorted.filter(a=>normalize([accountTitle(a),a.bot,shopLabel(a.label)].join(" ")).includes(key));
      offset=0;
      if(!rows.length)add(list,"p",tr("Không tìm thấy tài khoản.","No matching accounts."));
    }
    for(const a of rows.slice(offset,offset+12))cardFor(a);
    offset+=12;
    more.hidden=offset>=rows.length;
  }
  page(false);
  function cardFor(a){
    const card=add(list,"article","");
    const target={slot:a.slot,thread:a.thread};
    const title=accountTitle(a);
    add(card,"strong",title.startsWith(a.channel+" · ") || title===a.channel ? title : a.channel+" · "+title);
    add(card,"p",actors[a.assistant]+" · "+(a.phase==="active"?(a.inboxOnly?tr("Đang nhận tin","Receiving messages"):tr("Đang nhận đơn","Accepting orders")):phase[a.phase]));
    if (a.summary) {
      if(a.messages)add(card,"strong",tr("Cuộc trò chuyện cần trả lời","Conversations awaiting a reply")+" · "+a.messages);
      if (a.queue.unknown) add(card,"p",tr("Đã ngừng gửi. Cần đối chiếu biên nhận.","Sending paused. Check receipts first.")).className="danger";
      add(card,"p",a.open+tr(" đơn đang xử lý · "," open orders · ")+a.review+tr(" cần duyệt · "," to review · ")+((a.queue.pending||0)+(a.queue.deferred||0))+tr(" tin chờ"," pending messages"));
      add(card,"p",tr("Đã thu ","Received ")+money(a.summary.verified)+tr(" · Chờ thu "," · Pending ")+money(a.summary.unsettled));
      if (a.last) add(card,"small",tr("Hoạt động gần nhất","Last activity")+" · "+time(a.last.created));
    }
    const actions=add(card,"div","");
    actions.className="controls zalo-accounts";
    if(a.messages && !a.inboxOnly)add(actions,"button",tr("Trả lời khách","Reply to customers"),()=>request("sync",{...target,showInbox:true})).classList.add("primary");
    add(actions,"button",a.phase==="off"?tr("＋ Kết nối Zalo","＋ Connect Zalo"):a.inboxOnly?tr("Quản lý tin nhắn","Manage messages"):tr("Quản lý đơn","Manage orders"),()=>request("sync",target)).classList.toggle("primary",!a.messages||a.inboxOnly);
    if (a.thread) {
      add(actions,"button",tr("Nhật ký","Activity"),()=>request("audit",target));
      const link=add(actions,"a",tr("Mở bằng chứng","View evidence"));
      link.href="#zalo-check-"+a.thread;link.target="_blank";link.rel="noopener noreferrer";link.className="ui-button";
    }
  }
  add(side,"h3",tr("Tổng tiền · ","Totals · ")+t.finished+tr(" đơn xong"," completed orders"));
  add(side,"small",tr("Toàn bộ thời gian, gồm cả sổ của những kênh đã ngắt.","All time, including disconnected shops."));
  add(side,"p",tr("Thực thu đã ghi nhận","Payments received"));
  add(side,"strong",money(t.net)).className="zalo-take";
  shareText(side,reportText(state));
  const cash=add(side,"dl","");
  cash.className="zalo-cash";
  for (const [label,key] of [[tr("Tiền hàng","Goods"),"goods"],[tr("Phí giao","Delivery fees"),"fees"],[tr("Tổng đơn xong","Completed order value"),"gross"],[tr("Đã thu trên đơn xong","Paid on completed orders"),"verified"],
    [tr("Còn phải thu trên đơn xong","Due on completed orders"),"unsettled"],[tr("Đã nhận trước trên đơn mở","Deposits on open orders"),"advances"],[tr("Đang giao cần thu hộ","Cash on delivery"),"cod"],[tr("Đơn hủy cần kiểm tra hoàn tiền","Check refunds for cancelled orders"),"refund"]]) {
    add(cash,"dt",label);
    add(cash,"dd",money(t[key]));
  }
  add(side,"small",tr("Dựa trên số tiền chủ đã xác nhận. Chưa đối chiếu ngân hàng. Đơn hủy được tách riêng.","Based on owner-confirmed amounts. Check bank transactions separately. Cancelled orders are tracked separately."));
  add(side,"h3",tr("Ken · Việc ưu tiên","Ken · Priorities"));
  const checks=state.accounts.filter(a=>a.queue?.unknown || a.phase==="repair").length;
  if (checks) add(side,"p",tr("Kiểm tra kết nối và biên nhận của ","Check the connection and receipts for ")+checks+tr(" tài khoản trước khi gửi tiếp."," accounts before sending more messages."));
  if (reviews) add(side,"p",tr("Duyệt ","Review ")+reviews+tr(" đơn có yêu cầu riêng hoặc thông tin chưa rõ."," orders with changes or missing details."));
  if (t.refund) add(side,"p",tr("Kiểm tra hoàn tiền ","Check the refund of ")+money(t.refund)+tr(" cho đơn đã hủy."," for cancelled orders."));
  if (t.unsettled) add(side,"p",tr("Đối soát ","Check payment ")+money(t.unsettled)+tr(" trên các đơn đã giao."," on delivered orders."));
  const messages=state.accounts.reduce((n,a)=>n+(a.messages||0),0);
  if(messages)add(side,"p",tr("Cuộc trò chuyện cần trả lời","Conversations awaiting a reply")+" · "+messages);
  if (!checks && !reviews && !messages && !t.refund && !t.unsettled) add(side,"p",tr("Chưa có ngoại lệ cần bạn duyệt.","Nothing needs your approval right now."));
  actionIcon(add(side,"button",tr("Làm mới","Refresh"),()=>request("overview")),"refresh");
}
export function drawAudit(root,s,request) {
  const outcomes={pending:tr("Đợi gửi","Queued"),sending:tr("Đang gửi","Sending"),sent:tr("Zalo đã nhận","Accepted by Zalo"),unknown:tr("Cần đối chiếu","Check receipt"),deferred:tr("Đang giữ","On hold"),cancelled:tr("Đã hủy gửi","Cancelled"),resolved:tr("Chủ đã đối chiếu","Verified by owner")};
  const to={customer:tr("Khách","Customer"),kitchen:tr("Bếp hoặc kho","Kitchen or warehouse"),driver:tr("Bên giao hàng","Courier")};
  add(root,"button",tr("Tổng quan vận hành","Operations overview"),()=>request("overview"));
  add(root,"button",s.inboxOnly?tr("Quản lý tin nhắn","Manage messages"):tr("Quản lý đơn","Manage orders"),()=>request("sync",{revision:undefined}));
  add(root,"h3",tr("Biên nhận gửi","Message receipts"));
  add(root,"small",tr("Mã do Zalo trả về chứng minh hệ thống đã nhận tin để gửi. Khách có thể chưa đọc.","A receipt means Zalo accepted the message for delivery. It does not confirm that the recipient read it."));
  if (!s.receipts.length) add(root,"p",tr("Chưa có biên nhận.","No receipts yet."));
  for (const r of s.receipts) add(root,"p",[time(r.attempted ?? r.created),r.orderId,to[r.role],outcomes[r.status],r.receipt].filter(Boolean).join(" · "));
  add(root,"h3",tr("Lịch sử hoạt động","Activity history"));
  for (const t of s.turns) {
    const item=add(root,"article","");
    add(item,"small",time(t.created)+" · "+t.id);
    add(item,"strong",t.prompt==="Cần xử lý ngoài ca"?tr(t.prompt,"Shift full, review request"):t.prompt);
    add(item,"small",t.answer);
  }
  if (s.before) add(root,"button",tr("Xem hoạt động trước","Earlier activity"),()=>request("audit",{before:s.before}));
}

export function deskNav(panel,content,request,render){
  const nav=add(panel,"nav","");
  nav.className="zalo-dock";nav.hidden=true;
  nav.setAttribute("aria-label",tr("Điều hành Zalo","Manage Zalo"));
  const buttons=new Map();
  let shop,screen,pane="orders";
  function select(key){
    content.dataset.pane=key;
    for(const [id,button] of buttons){
      if(id===key)button.setAttribute("aria-current","page");
      else button.removeAttribute("aria-current");
    }
  }
  function go(key){
    if(content.inert)return;
    if(key==="report"){
      if(content.dataset.pane!=="report")return request("statement",{period:"month"});
    }else{
      pane=key;
      if(content.dataset.pane==="report")return request("sync",{slot:shop.slot,thread:shop.thread,revision:undefined});
      if(key===content.dataset.pane)return;
      select(key);
      render(key);
    }
    panel.scrollTop=0;
  }
  for(const [key,label,d] of [
    ["orders",tr("Đơn hàng","Orders"),"M5 3h14v18l-3-2-4 2-4-2-3 2Z M9 8h6 M9 12h4"],
    ["messages",tr("Tin nhắn","Messages"),"M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-6 4v-5a2 2 0 0 1-1-1V6a2 2 0 0 1 2-2ZM7 9h10M7 13h6"],
    ["stock",tr("Kho","Stock"),"M3 7l9-5 9 5v10l-9 5-9-5ZM3 7l9 5 9-5M12 12v10M8 4l9 5"],
    ["shift",tr("Sổ ca","Shift"),"M6 3h14v18H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3Z M3 18a3 3 0 0 1 3-3h14 M8 8h7"],
  ]){
    const button=add(nav,"button",label,()=>go(key));
    const ns="http://www.w3.org/2000/svg";
    const icon=document.createElementNS(ns,"svg"),path=document.createElementNS(ns,"path");
    icon.setAttribute("viewBox","0 0 24 24");icon.setAttribute("aria-hidden","true");
    path.setAttribute("d",d);icon.append(path);button.prepend(icon);
    button.dataset.section=key;
    buttons.set(key,button);
  }
  function reset(){
    nav.hidden=true;screen=shop=undefined;pane="orders";delete content.dataset.pane;
  }
  function draw(s){
    const report=s.phase==="statement";
    const sales=Array.isArray(s.orders) && s.shop && s.shop.automatic!==false && s.phase!=="off";
    const next=[s.phase,s.state,s.slot,s.thread,s.shop?.automatic].join("/");
    const top=next!==screen?0:panel.scrollTop;
    screen=next;
    if(sales){
      if(shop?.slot!==s.slot || shop?.thread!==s.thread)pane="orders";
      shop={slot:s.slot,thread:s.thread};
    }else if(!report)shop=undefined;
    nav.hidden=!shop;
    buttons.get("stock").hidden=!report && s.phase!=="active";
    if(!report && pane==="stock" && s.phase!=="active")pane="orders";
    if(shop)select(report?"report":pane);
    else delete content.dataset.pane;
    panel.scrollTop=top;
    return top;
  }
  return {draw,reset,go,show(key){pane=key;select(key);}};
}

export function shiftSummary(right,s){
  const b=shiftBalances(s.orders);
  const figures=add(right,"dl","");figures.className="zalo-cash";
  const rows=[
    [b.completed+tr(" đơn hoàn tất",b.completed===1?" completed order":" completed orders"),b.gross],
    [tr("Đã thu trên đơn hoàn tất","Received on completed orders"),b.received],
    [tr("Còn phải thu","Payment due"),b.due],
  ];
  if(b.advances)rows.push([tr("Trả trước trên đơn đang xử lý","Deposits on open orders"),b.advances]);
  if(b.cod)rows.push([tr("Chờ thu hộ khi giao","To collect on delivery"),b.cod]);
  if(b.refund)rows.push([tr("Đơn hủy cần hoàn","Refunds due"),b.refund]);
  for(const [title,value] of rows){
    add(figures,"dt",title);add(figures,"dd",money(value));
  }
  {
    const summary=add(right,"details","");
    add(summary,"summary",tr("Đối chiếu và chia sẻ sổ ca","Review and share shift"));
    add(summary,"small",tr("Chỉ tính đơn của ca này. Xem Báo cáo để đối chiếu tiền thực nhận theo ngày, gồm cả thu nợ từ ca trước.","This shift only. See Reports for daily receipts including payments on older orders."));
    const share=add(right,"div","");
    share.dataset.summary="shift";
    shareText(share,[s.name+tr(" · Ca hiện tại"," · Current shift"),...rows.map(([name,value])=>name+" · "+money(value))].join("\n"));
  }
  add(right,"small",(s.providerPlan?s.used:s.used+"/"+s.limit)+tr(" lượt gửi trong 24 giờ · "," sends in 24 hours · ")+((s.queue.pending||0)+(s.queue.deferred||0))+tr(" tin chờ · "," pending · ")+(s.queue.sent||0)+tr(" tin Zalo đã xác nhận trong sổ"," accepted by Zalo"));
  if ((!s.providerPlan && s.used>=s.limit)) add(right,"p",tr("Đã chạm hạn mức. Kiểm tra và phản hồi thủ công.","Sending limit reached. Review and reply manually.")).className="danger";
  return b.due;
}

export function botApiField(parent,request,announce){
  const form=add(parent,"form","");
  form.autocomplete="off";form.className="zalo-api";
  add(form,"small",tr("Tin gửi đi dùng hạn mức của bot bạn kết nối. StartupBot không tự mua thêm lượt gửi.","Outgoing messages count against the connected bot’s allowance. StartupBot does not buy extra messages automatically."));
  const label=add(form,"label",tr("Mã Bot (Token)","Bot token"));
  const input=add(label,"input","");
  input.type="password";input.required=true;
  input.placeholder=tr("Mã Bot (Token)","Bot token");input.autocomplete="off";input.autocapitalize="none";
  input.spellcheck=false;input.setAttribute("autocorrect","off");
  input.setAttribute("aria-describedby","zaloTokenHelp");
  const submit=add(form,"button",tr("Kết nối Zalo","Connect Zalo"));
  submit.type="submit";submit.className="ui-button primary";
  const guide=add(form,"details","");
  add(guide,"summary",tr("Hướng dẫn lấy mã Bot","How to get your bot token"));
  add(guide,"p",tr("1. Trong Zalo, tìm và mở “Zalo Bot Manager”.",
      "1. In Zalo, search for “Zalo Bot Manager” and open the chat."));
  add(guide,"p",tr("2. Chưa có bot? Chọn “Tạo bot” trong menu. Đặt tên bắt đầu bằng “Bot”, ví dụ “Bot Bếp Mai”, rồi bấm “Tạo Bot”.",
      "2. Need a bot? Choose “Create bot” in the menu. Start the name with “Bot”, for example “Bot Mai Kitchen”, then select “Create Bot”."));
  add(guide,"p",tr("3. Tìm tin nhắn Zalo gửi khi tạo bot. Sao chép riêng mã “Bot Token”, gồm cả dấu “:” trong mã.",
      "3. Find the message Zalo sent when you created your bot. Copy just the “Bot Token” value, including the colon in the code."));
  add(guide,"p",tr("4. Dán vào ô “Mã Bot (Token)” và bấm “Kết nối Zalo”. Kiểm tra đúng tên bot rồi đồng ý.",
      "4. Paste it into “Bot token” and select “Connect Zalo”. Check the bot name before you agree."));
  add(form,"small",tr("Giữ kín mã, đừng chia sẻ với ai.","Keep your token private. Never share it with anyone.")).id="zaloTokenHelp";
  const valid=token=>/^\d{1,32}:[A-Za-z0-9_-]{1,256}$/.test(token);
  function verify(){
    const token=input.value.trim();
    input.value="";
    if(!form.isConnected || form.closest("[inert]") || submit.disabled)return;
    if(!valid(token)){
      announce(tr("Không thể kết nối Zalo. Hãy dùng mã Bot từ Zalo Bot Manager.","Couldn’t connect to Zalo. Use the bot token from Zalo Bot Manager."));
      input.focus();return;
    }
    submit.disabled=true;
    void Promise.resolve(request("begin",{token})).finally(()=>{submit.disabled=false;});
  }
  form.onsubmit=e=>{e.preventDefault();verify();};
  input.oninput=()=>announce("");
  input.onpaste=e=>{
    const text=e.clipboardData?.getData("text/plain")?.trim();
    if(!text)return;
    e.preventDefault();
    input.value=text;
    announce("");
  };
}

export function sendLimit(parent,s,accept,{group,field,node},refresh){
  if(!s.maxLimit)return;
  const section=group(parent,tr("Điều chỉnh giới hạn gửi","Adjust sending limit"));
  node(section,"p",tr("Chọn theo gói Zalo của bạn. Tăng giới hạn có thể dùng thêm lượt gửi. StartupBot không mua thêm tin.","Choose a limit within your Zalo plan. Increasing it can use more messages. StartupBot does not buy more messages."));
  const input=field(section,tr("Số lượt tối đa trong 24 giờ","Maximum sends per 24 hours"),String(s.limit),"number");
  input.min="1";input.max=String(s.maxLimit);input.required=!s.allowPlan;
  if(s.allowPlan){input.value="";input.placeholder=tr("Theo gói Zalo","Use Zalo plan");}
  const status=node(section,"p","");
  status.setAttribute("role","status");
  input.oninput=()=>{
    const plan=s.allowPlan && !input.value && input.checkValidity();
    const valid=input.checkValidity();
    status.textContent=valid?tr("Khi đồng ý, bạn chọn ","By approving, you choose ")+input.value+tr(" lượt gửi trong 24 giờ."," sends per 24 hours."):
      tr("Nhập số nguyên từ 1 đến ","Enter a whole number from 1 to ")+s.maxLimit+".";
    accept.dailyLimit=valid?input.valueAsNumber:0;
    accept.acceptLimit=valid;
    section.querySelector("summary").textContent=valid?tr("Giới hạn đã chọn · ","Chosen limit · ")+input.value+tr(" lượt gửi"," sends"):tr("Kiểm tra giới hạn gửi","Check sending limit");
    if(plan){
      delete accept.dailyLimit;
      delete accept.acceptLimit;
      status.textContent=tr("Theo gói Zalo của bạn.","Your Zalo plan applies.");
      section.querySelector("summary").textContent=tr("Điều chỉnh giới hạn gửi","Adjust sending limit");
    }
    refresh?.();
    for(const b of parent.querySelectorAll("button.primary"))b.disabled=!valid;
  };
}
