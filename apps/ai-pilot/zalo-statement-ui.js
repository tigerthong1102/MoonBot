import {historyPanel} from "./zalo-inventory-ui.js";
import {shopLabel,periodLabel,shopText as tr} from "./zalo-language.js";
import { actionIcon,shareText,reportText } from "./zalo-share-ui.js";
const money=x=>x.toLocaleString(tr("vi-VN","en-US"))+" ₫";
function add(parent,tag,value,cls) {
  const e=document.createElement(tag);
  if (cls) e.className=cls;
  if(value!==undefined) e.textContent=value;
  parent.append(e);
  return e;
}
function button(parent,title,run,primary=false) {
  const el=add(parent,"button",title,"ui-button"+(primary?" primary":""));
  el.type="button";el.onclick=run;
  return el;
}
function choice(parent,label,options,selected,change) {
  const box=add(add(parent,"label",label),"select");
  for(const [value,title] of options) box.append(new Option(title,value,false,value===selected));
  box.onchange=()=>change(box.value);
  return box;
}
function pair(parent,label,amount) {
  add(parent,"dt",label);add(parent,"dd",money(amount));
}
const bookLabel=a=>tr("Sổ ","Book ")+a.book.slice(0,6);
const ledgerLabel=a=>a.paymentCode?tr("Mã cửa hàng ","Shop code ")+a.paymentCode:bookLabel(a);
const handoffReference=h=>h.transfer?.shopCode?h.id+" "+h.transfer.shopCode:h.id;
function debtCard(parent,r,a,o,request) {
  const card=add(parent,"article");
  add(card,"strong",o.id+" · "+money(o.due));
  add(card,"small",o.paymentCode?tr("Mã đối chiếu chuyển khoản · ","Transfer reference · ")+o.id+" "+o.paymentCode:bookLabel(a));
  add(card,"small",a.name+" · "+(o.party || tr("Đơn cũ","Past order"))+" · "+o.age+tr(" ngày"," days"));
  add(card,"p",o.items.map(i=>i.name+" × "+i.count.toLocaleString(tr("vi-VN","en-US"))).join(", "));
  add(card,"small",tr("Hoàn tất ","Completed ")+o.time+tr(" · Tổng "," · Total ")+money(o.total)+tr(" · Đã thu "," · Received ")+money(o.total-o.due));
  if (!r.current) return;
  const details=add(card,"details");
  add(details,"summary",tr("Ghi nhận tiền đã thu","Record payment"));
  const amount=add(add(details,"label",tr("Số tiền đã kiểm tra (₫)","Verified amount (₫)")),"input");
  amount.type="number";amount.inputMode="numeric";amount.step="1";amount.min="1";amount.max=String(o.due);amount.value=String(o.due);amount.required=true;
  const info=add(details,"small",tr("Chỉ cập nhật sổ sau khi bạn kiểm tra giao dịch.","Only update the ledger after checking the transaction."));
  const submit=button(details,tr("Xác nhận đã thu ","Confirm receipt of ")+money(o.due),()=>{
    if (!amount.reportValidity()) return;
    submit.disabled=true;
    void request("collect",{book:a.book,id:o.id,amount:amount.valueAsNumber,version:o.version,period:r.period,filter:r.book,consent:true});
  },true);
  amount.oninput=()=>{
    const value=amount.valueAsNumber;
    submit.disabled=!amount.validity.valid;
    submit.textContent=submit.disabled?tr("Kiểm tra số tiền","Review amount"):tr("Xác nhận đã thu ","Confirm receipt of ")+money(value);
    info.textContent=submit.disabled?tr("Nhập số tiền nguyên từ 1 ₫ đến ","Enter a whole VND amount from 1 ₫ to ")+money(o.due)+".":tr("Sau khi ghi nhận còn ","Balance after recording ")+money(o.due-value)+".";
  };
}

function offlineCard(parent,r,a,o,request) {
  const card=add(parent,"article"),amount=o.paid+o.settled;
  const code=o.transferShopCode ?? a.handoffs?.find(h=>h.id===o.id && h.transfer?.shopCode)?.transfer.shopCode;
  add(card,"strong",[o.id,code].filter(Boolean).join(" ")+" · "+a.name+" · "+ledgerLabel(a));
  add(card,"small",o.items.map(i=>i.name+" × "+i.count).join(", "));
  add(card,"p",tr("Tổng ","Total ")+money(o.total)+tr(" · Đã nhận "," · Received ")+money(amount));
  const details=add(card,"details");
  add(details,"summary",o.paymentReview?tr("Đối soát tiền đã nhận","Verify payment"):o.phase==="cancelled"?tr("Kiểm tra tiền hoàn","Check refund"):tr("Đối soát thủ công","Manual reconciliation"));
  add(details,"small",tr("Chỉ ghi sổ sau khi đối chiếu. Thao tác này không chuyển tiền hoặc nhắn khách.","Verify before recording. This does not transfer money or send messages."));
  const actions=add(details,"div",undefined,"controls");
  if(o.paymentReview){
    const input=add(add(details,"label",tr("Tổng tiền thực nhận (₫), nhập 0 nếu chưa nhận","Total received (₫), enter 0 if unpaid")),"input");
    input.type="number";input.inputMode="numeric";input.min="0";input.step="1";input.required=true;
    input.max=String(["kitchen","shipping"].includes(o.phase)?o.total:Math.max(o.total,1e9));
    button(actions,tr("Xác nhận đã đối soát","Confirm verified amount"),()=>{
      if(input.reportValidity())request("reconcileOffline",{book:a.book,id:o.id,version:o.version,amount,
        resolution:"verify",verifiedAmount:input.valueAsNumber,period:r.period,filter:r.book,consent:true});
    });
    return;
  }
  const confirm=(name,resolution)=>button(actions,name,()=>request("reconcileOffline",{
    book:a.book,id:o.id,version:o.version,amount,resolution,period:r.period,filter:r.book,consent:true
  }));
  if(o.phase==="cancelled") confirm(tr("Xác nhận đã hoàn ","Confirm refund of ")+money(amount),"refund");
  else {
    if (["kitchen","shipping"].includes(o.phase)) confirm(tr("Xác nhận đã giao đơn ","Confirm delivery of ")+money(o.total),"delivered");
    confirm(tr("Xác nhận đã hủy đơn","Confirm cancellation")+(amount?tr(" · Giữ khoản cần hoàn"," · Keep refund due"):""),"cancel");
  }
}
// An anonymous buyer reference is local to one book. Never merge by display name, order ID or shop name.
export function groupedDebts(bills) {
  const groups=new Map();
  for(const {a,o} of bills){
    if(!a.book || !o.party || !Number.isSafeInteger(o.due) || o.due<=0)continue;
    const key=JSON.stringify([a.book,o.party]);
    const g=groups.get(key) ?? {shop:a.name,party:o.party,due:0,oldest:0,orders:[]};
    g.due+=o.due;
    g.oldest=Math.max(g.oldest,o.age);
    g.orders.push({id:o.id,due:o.due,time:o.time});
    groups.set(key,g);
  }
  return [...groups.values()].filter(g=>g.orders.length>1).sort((x,y)=>y.oldest-x.oldest || y.due-x.due);
}
function buyerBalances(side,bills){
  const groups=groupedDebts(bills);
  if(!groups.length)return;
  const box=add(side,"details");
  add(box,"summary",tr("Khách còn nợ nhiều đơn","Customers with multiple balances")+" · "+groups.length);
  add(box,"small",tr("Mỗi cửa hàng có mã khách riêng. Kiểm tra người nhận và giao dịch trước khi chia sẻ.","Customer references are specific to each shop. Verify the recipient and payments before sharing."));
  const list=add(box,"div");
  let offset=0;
  const next=button(box,tr("Xem thêm khách","More customers"),page);
  function page(){
    for(const g of groups.slice(offset,offset+10)){
      const group=add(list,"details");
      add(group,"summary",g.shop+" · "+g.party+" · "+g.orders.length+tr(" đơn · "," orders · ")+money(g.due));
      add(group,"small",tr("Đơn lâu nhất · ","Oldest order · ")+g.oldest+tr(" ngày",g.oldest===1?" day":" days"));
      group.ontoggle=()=>{
        if(!group.open || group.querySelector("textarea"))return;
        const draft=[g.shop+tr(" · Đối chiếu thanh toán"," · Payment summary"),
          ...g.orders.map(o=>o.id+" · "+o.time+" · "+money(o.due)),
          tr("Tổng còn chờ đối chiếu ","Total to verify ")+money(g.due),
          tr("Nếu bạn đã thanh toán, vui lòng cho biết thời điểm giao dịch để cửa hàng kiểm tra. Cảm ơn bạn!",
             "If you have already paid, please let us know when so we can check. Thank you!")].join("\n");
        shareText(group,draft,tr("Kiểm tra và sửa lời nhắn","Review and edit"),true);
      };
    }
    offset+=10;next.hidden=offset>=groups.length;
  }
  box.ontoggle=()=>{if(box.open && !offset)page();};
}
export function drawStatement(root,r,request,files,query="") {
  const top=add(root,"section",undefined,"zalo-period");
  const select=(period,book)=>request("statement",{period,book});
  const mode=({"4":"year","7":"month","10":"day"})[r.period.length] || "all";
  const quick=add(top,"div",undefined,"zalo-period-tabs");
  for (const [tag,name,n] of [["day",tr("Ngày","Day"),10],["month",tr("Tháng","Month"),7],["year",tr("Năm","Year"),4],["all",tr("Tất cả","All time"),0]]) {
    const key=tag==="all"?"all":r.period!=="all" && r.period.length>=n?r.period.slice(0,n):r.today.slice(0,n);
    button(quick,name,()=>select(key,r.book)).setAttribute("aria-pressed",String(mode===tag));
  }
  const filters=add(top,"div",undefined,"zalo-dates");
  if(mode==="month"){
    // Native month controls use the device language even when the app has a different language.
    const [year,month]=r.period.split("-");
    const currentYear=r.today.slice(0,4);
    const names=new Intl.DateTimeFormat(tr("vi-VN","en-US"),{month:"long",timeZone:"UTC"});
    const count=year===currentYear?Number(r.today.slice(5,7)):12;
    const months=Array.from({length:count},(_,i)=>[String(i+1).padStart(2,"0"),names.format(Date.UTC(2024,i,1))]);
    const years=Array.from({length:Number(currentYear)-1999},(_,i)=>[String(Number(currentYear)-i),String(Number(currentYear)-i)]);
    const pick=add(filters,"div",undefined,"zalo-month");
    choice(pick,tr("Tháng","Month"),months,month,m=>select(year+"-"+m,r.book));
    choice(pick,tr("Năm","Year"),years,year,y=>{
      const requested=y+"-"+month;
      select(requested>r.today.slice(0,7)?r.today.slice(0,7):requested,r.book);
    });
  }else if (mode!=="all") {
    const label=add(filters,"label",tr("Chọn kỳ","Select period"));
    const control=mode==="day"?add(label,"span",undefined,"zalo-day"):label;
    const input=add(control,"input");
    input.type=mode==="day"?"date":"number";
    input.setAttribute("aria-label",tr("Chọn kỳ báo cáo","Reporting period"));
    input.max=r.today.slice(0,r.period.length);input.min="2000-01-01".slice(0,r.period.length);
    input.value=r.period;input.required=true;
    if(mode==="year") input.inputMode="numeric";
    else{
      // A touch device can render the native date in a different language from the app.
      const display=add(control,"span");
      display.setAttribute("aria-hidden","true");
      const show=()=>{display.textContent=tr(input.value.split("-").reverse().join("/"),input.value);};
      input.oninput=show;show();
    }
    input.onchange=()=>{if(input.reportValidity() && input.value!==r.period) select(input.value,r.book);};
  }
  choice(filters,tr("Cửa hàng","Shop"),[["",tr("Tất cả cửa hàng","All shops")],...r.sources.map(a=>[a.book,a.name+" · "+shopLabel(a.slot)+" · "+ledgerLabel(a)])],r.book || "",id=>select(r.period,id || undefined));
  const main=add(root,"section"),side=add(root,"section");
  const t=r.totals;
  add(main,"h3",periodLabel(r)+" · "+t.finished+tr(" đơn xong"," completed orders"));
  const hero=add(main,"div",undefined,"zalo-figures");
  for(const [name,value] of [[tr("Doanh thu tiền hàng","Product sales"),t.goods],[tr("Còn phải thu","Payment due"),t.unsettled]]) {
    const block=add(hero,"div");
    add(block,"small",name);add(block,"strong",money(value),"zalo-take");
  }
  add(main,"small",(r.current?tr("Cập nhật lúc ","Updated at ")+r.asOf:tr("Số dư cuối kỳ","Closing balance")),"quiet");
  if(r.accounts.some(a=>a.legacy)) add(main,"small",tr("Dữ liệu chuyển từ sổ cũ có ngày ghi nhận ước tính.","Dates on migrated records are estimates."),"danger");
  shareText(main,reportText(r));
  files(main,r);
  const rows=add(main,"dl",undefined,"zalo-cash");
  pair(rows,tr("Phí giao","Delivery fees"),t.fees);pair(rows,tr("Tổng đơn hoàn tất","Completed order value"),t.gross);
  pair(rows,tr("Tiền nhận trong kỳ","Received this period"),t.received);
  if(t.adjustment) pair(rows,tr("Điều chỉnh tiền đã nhận","Payment adjustments"),t.adjustment);
  pair(rows,tr("Đã hoàn trong kỳ","Refunded this period"),t.returned);pair(rows,tr("Thu ròng trong kỳ","Net receipts"),t.net);
  add(main,"small",tr("Doanh thu tính khi giao xong. Thu ròng dựa trên tiền đã xác nhận, gồm trả trước và thu nợ, trừ hoàn tiền.","Sales are recorded on completion. Net receipts include verified deposits and debt payments, less refunds."));
  const more=add(main,"details");add(more,"summary",tr("Đối chiếu công nợ và thu hộ","Receivables and payments on delivery"));
  const sums=add(more,"dl",undefined,"zalo-cash");
  for(const [name,k] of [[tr("Nợ đầu kỳ","Opening balance"),"opening"],[tr("Nợ phát sinh","New receivables"),"issued"],[tr("Đã thu nợ","Collected"),"recovered"],[tr("Nợ cuối kỳ","Closing balance"),"unsettled"],[tr("Khách trả trước","Customer deposits"),"advances"],[tr("Đang thu hộ","To collect on delivery"),"cod"],[tr("Cần hoàn","Refunds due"),"refund"]]) pair(sums,name,t[k]);
  if(r.accounts.some(a=>a.offline?.length)) {
    add(side,"h3",tr("Đơn cần xử lý sau khi ngắt Zalo","Outstanding orders after disconnecting Zalo"));
    for(const a of r.accounts) for(const o of a.offline || []) offlineCard(side,r,a,o,request);
  }
  for(const a of r.accounts)if(a.handoffs?.length){
    const audit=add(side,"details");
    add(audit,"summary",tr("Bàn giao tại quầy · ","Counter handoffs · ")+a.name+" · "+ledgerLabel(a));
    const states={submitted:tr("Đã gửi","Submitted"),checked:tr("Đã kiểm tra","Checked"),queued:tr("Đã xếp hàng","Queued"),
      missed:tr("Chưa in","Not printed"),skipped:tr("Đã bỏ qua","Skipped"),changed:tr("Đơn đã thay đổi","Order changed")};
    for(const h of a.handoffs){
      const reference=handoffReference(h);
      const parts=[reference,h.time];
      if(h.printState)parts.push(tr("In phiếu","Print")+" · "+(states[h.printState]??tr("Cần kiểm tra","Check printer")));
      if(h.transfer)parts.push((h.transfer.provider==="sapo"?"Sapo Web":"KiotViet")+" · "+(states[h.transfer.state]??tr("Cần kiểm tra","Check destination"))+
        (h.transfer.remote?" #"+h.transfer.remote:""));
      if(h.transfer?.destination)parts.push(h.transfer.destination.store+(h.transfer.provider==="kiotviet"?" / "+h.transfer.destination.name+" #"+h.transfer.destination.branch:""));
      add(audit,"p",parts.join(" · "));
      if((a.offlineHandoffs || h.closed) && !h.historical){
        const check=(state,resolution,label)=>{
          if(!["claimed","changed","unknown","missed"].includes(state))return;
          button(audit,label+" · "+reference,()=>request("reconcileOffline",{book:a.book,filter:r.book,period:r.period,
            id:h.id,version:h.version,consent:true,resolution}));
        };
        check(h.printState,"checkPrint",tr("Đã kiểm tra bản in","Print checked"));
        check(h.transfer?.state,"checkTransfer",tr("Đã đối chiếu đơn và kho bên nhận","Destination order and stock checked"));
      }
    }
    if(a.handoffBefore){
      audit.open=true;
      button(audit,tr("Xem mới nhất","Show latest"),()=>request("statement",{period:r.period,book:a.book}));
    }
    if(a.olderHandoffs)button(audit,tr("Xem bàn giao cũ hơn","Show older handoffs"),()=>request("statement",{
      period:r.period,book:a.book,handoffBefore:a.olderHandoffs}));
  }
  if(r.stockHistory)historyPanel(side,r.stockHistory,inventoryBefore=>request("statement",{period:r.period,book:r.book,inventoryBefore}),{
    node:add,button,group(parent,title){const box=add(parent,"details");add(box,"summary",title);return box;}
  });
  add(side,"h3",tr("Đơn còn phải thu","Unpaid orders"));
  const bills=r.accounts.flatMap(a=>a.orders.map(o=>({a,o}))).sort((x,y)=>y.o.age-x.o.age);
  if (!bills.length) add(side,"p",tr("Không có đơn nợ cuối kỳ.","No outstanding balance at period end."));
  if(!r.current) button(side,tr("Xem và thu nợ hiện tại","Review and collect current balances"),()=>select(r.today,r.book));
  if(r.current)buyerBalances(side,bills);
  let offset=0,matched=bills;
  const find=bills.length>5 || bills.some(({o})=>o.paymentCode)?add(side,"input"):null;
  const result=add(side,"small","","quiet");
  result.setAttribute("role","status");
  const list=add(side,"div");
  const next=button(side,tr("Xem thêm","Show more"),page);
  function page() {
    for(const {a,o} of matched.slice(offset,offset+20)) debtCard(list,r,a,o,request);
    offset+=20;next.hidden=offset>=matched.length;
  }
  if(find){
    find.type="search";find.autocomplete="off";find.value=query;find.className="zalo-debt-find";
    find.placeholder=tr("Mã đơn, mã chuyển khoản, khách, cửa hàng","Order ID, transfer reference, customer or shop");
    find.setAttribute("aria-label",tr("Tìm khoản phải thu","Find receivables"));
    const simplify=value=>value.toLowerCase().normalize("NFD").replace(/\p{M}/gu,"").replaceAll("đ","d").trim();
    const index=bills.map(({a,o})=>simplify([o.id,o.paymentCode,o.party,a.name,a.slot,bookLabel(a)].filter(Boolean).join(" ")));
    find.oninput=()=>{
      const q=simplify(find.value);
      const ref=/^(dh\d{3,12})\s+([a-f0-9]{10})(?:\s|$)/.exec(q);
      matched=bills.filter(({o},i)=>ref
        ? o.id===ref[1].toUpperCase() && o.paymentCode===ref[2].toUpperCase()
        : index[i].includes(q));
      result.textContent=matched.length+tr(" đơn · "," orders · ")+money(matched.reduce((total,item)=>total+item.o.due,0));
      list.replaceChildren();offset=0;page();
    };
    find.oninput();
    const jump=button(main,tr("Xem ","View ")+bills.length+tr(" đơn còn nợ"," outstanding orders"),()=>{
      find.focus({preventScroll:true});find.scrollIntoView({block:"center"});
    });
    jump.classList.add("zalo-alert");hero.after(jump);
  }else page();
  const actions=add(side,"div",undefined,"controls");
  actionIcon(button(actions,tr("Làm mới","Refresh"),()=>select(r.period,r.book)),"refresh");
  button(actions,tr("Tổng quan vận hành","Operations overview"),()=>request("overview"));
}
