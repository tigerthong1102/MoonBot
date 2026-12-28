import {shareText} from "./zalo-share-ui.js";
import {shopText as tr} from "./zalo-language.js";

export function retainReplies(content,previous,next){
  const drafts=new Map();
  if(previous.slot===next.slot && previous.thread===next.thread && previous.authority===next.authority){
    for(const card of content.querySelectorAll(".zalo-conversation[data-ticket]")){
      const input=card.querySelector("textarea[data-reply]");
      if(!input?.value)continue;
      const before=previous.tickets?.find(t=>t.id===card.dataset.ticket);
      const after=next.tickets?.find(t=>t.id===card.dataset.ticket);
      if(before && after && before.version===after.version && JSON.stringify(before.messages)===JSON.stringify(after.messages))
        drafts.set(before.id,{text:input.value,open:input.closest("details").open,focused:input===input.getRootNode().activeElement,
          start:input.selectionStart,end:input.selectionEnd});
    }
  }
  return ()=>{
    for(const card of content.querySelectorAll(".zalo-conversation[data-ticket]")){
      const draft=drafts.get(card.dataset.ticket),input=card.querySelector("textarea[data-reply]");
      if(!draft || !input)continue;
      input.value=draft.text;input.oninput();
      input.closest("details").open=draft.open;
      if(draft.focused){input.focus({preventScroll:true});input.setSelectionRange(draft.start,draft.end);}
    }
  };
}

export function inboxDesk(main,right,s,request,{group,node,button},target,reveal=true){
  const labels={open:tr("Mới","New"),working:tr("Đang xử lý","In progress"),waiting:tr("Chờ khách","Awaiting reply"),closed:tr("Đã xong","Closed")};
  const topics={capacity:tr("Cần xử lý ngoài ca","Shift full, review request"),booking:tr("Đặt lịch","Appointment"),price:tr("Báo giá","Pricing"),support:tr("Hỗ trợ","Support"),payment:tr("Thanh toán","Payment"),message:tr("Tư vấn","Enquiry")};
  const authors={customer:tr("Khách","Customer"),owner:tr("Bạn","You"),ken:"Ken"};
  if(!Array.isArray(s.tickets)){
    node(main,"h3",tr("Đã kết nối Zalo","Zalo connected"));
    node(main,"p",tr("Ken nhận tin riêng sau khi khách đồng ý. Xem tin trong nhật ký. Chưa báo giá hoặc tự chốt đơn.","Ken receives private messages after consent. Open the log to see messages. Automated quotes and orders are off."));
    button(main,tr("Xem tin nhắn","View messages"),()=>request("audit"));
    return;
  }
  const sorted=[...s.tickets].sort((a,b)=>Number(b.id===target)-Number(a.id===target) || b.updated-a.updated);
  const active=sorted.filter(t=>t.state!=="closed"),closed=sorted.filter(t=>t.state==="closed");
  node(main,"h3",tr("Tin cần xử lý","Open conversations")+" · "+(s.ticketOpen??active.length));
  if(!(s.ticketOpen??active.length))node(main,"p",tr("Đã xử lý hết tin. Khi khách nhắn lại, cuộc trò chuyện sẽ tự mở.","All caught up. Conversations reopen when customers write back."),"quiet");
  node(right,"h3",tr("Nhận tin riêng","Private messages"));
  if(s.authorization?.mode==="ready")node(right,"p",tr("Ken đang nhận tin. Lưu bảng giá để Ken tự báo giá và nhận đơn.","Ken is taking enquiries. Save prices to start automatic quotes and orders."));
  else if(!s.shop?.automatic)node(right,"p",tr("Ken tiếp nhận yêu cầu khi khách đồng ý. Chưa bật báo giá và nhận đơn tự động.","Ken collects requests with the customer’s consent. Automated quotes and orders are off."));
  node(right,"small",s.providerPlan?s.used+tr(" tin trong 24 giờ · Theo gói Zalo"," messages in 24 hours · Zalo plan applies"):s.used+"/"+s.limit+tr(" tin trong 24 giờ · Giới hạn của cửa hàng"," messages in 24 hours · Shop limit"),"quiet");
  if(s.queue?.pending)node(right,"p",tr("Đang chờ gửi","Queued")+" · "+s.queue.pending,"quiet");
  if((!s.providerPlan && s.used>=s.limit))node(main,"p",tr("Đã hết lượt gửi. Kiểm tra hàng đợi trước khi trả lời.","Sending limit reached. Check the queue before replying."),"danger");
  if(s.ticketPages>1){
    const pager=node(main,"div","","controls");
    const move=ticketPage=>request("sync",{ticketPage,changePage:true});
    button(pager,tr("Trước","Previous"),()=>move(s.ticketPage-1)).disabled=!s.ticketPage;
    node(pager,"span",(s.ticketPage+1)+" / "+s.ticketPages);
    button(pager,tr("Tiếp","Next"),()=>move(s.ticketPage+1)).disabled=s.ticketPage>=s.ticketPages-1;
  }
  const draw=(parent,t)=>{
    const card=node(parent,"article",undefined,"zalo-conversation");
    Object.assign(card.dataset,{ticket:t.id,state:t.state,version:t.version,receipt:t.delivery||""});
    if(t.id===target){
      card.setAttribute("aria-current","true");
      node(card,"strong",tr("Tin từ thông báo","Conversation from your alert"));
      if(reveal)requestAnimationFrame(()=>card.scrollIntoView?.({block:"start"}));
    }
    node(card,"strong",topics[t.topic]+" · "+labels[t.state]);
    node(card,"small",t.id.slice(-6).toUpperCase()+" · "+new Date(t.updated).toLocaleString(tr("vi-VN","en-GB"),{dateStyle:"short",timeStyle:"short"}),"quiet");
    if(t.state!=="closed"&&(t.topic==="payment"||t.messages.some(m=>m.from==="customer"&&/(?:chuyển khoản|thanh toán|\b(?:ck|paid|payment|transfer)\b)/iu.test(m.text))))
      node(card,"small",tr("Khách nhắc đến thanh toán. Kiểm tra tiền về trước khi ghi sổ.","Payment mentioned. Verify the transaction before recording it."),"zalo-check-money");
    const past=t.messages.length>4?group(card,tr("Xem tin trước","Earlier messages")):card;
    for(const [i,m] of t.messages.entries()){
      const line=node(i<t.messages.length-4?past:card,"p");
      node(line,"bdi",authors[m.from]+" · ","quiet");
      node(line,"bdi",m.text);
    }
    if(t.delivery)node(card,"small",t.delivery==="sent"?tr("Zalo đã nhận phản hồi","Reply accepted by Zalo"):
      t.delivery==="cancelled"?tr("Đã hủy gửi","Send cancelled"):t.delivery==="resolved"?tr("Đã đối chiếu","Checked"):t.delivery==="unknown"?tr("Cần đối chiếu trước khi gửi tiếp","Check delivery before replying"):tr("Chờ xác nhận gửi","Awaiting delivery confirmation"),t.delivery==="unknown"?"danger":"quiet");
    if(t.messages.length){
      const tools=node(card,"div");
      const drawShare=()=>{
        tools.replaceChildren();
        const visible=past===card || past.open?t.messages:t.messages.slice(-4);
        shareText(tools,visible.map(m=>authors[m.from]+" · "+m.text).join("\n"),undefined,false,true);
      };
      drawShare();
      if(past!==card)past.ontoggle=drawShare;
    }
    if(s.phase!=="active")return;
    const params={id:t.id,ticketVersion:t.version,authority:s.authority};
    const bar=node(card,"div","","controls");
    const change=(state,label)=>{button(bar,label,()=>request("ticketState",{...params,state})).dataset.action=state;};
    if(t.state==="closed")return change("open",tr("Mở lại","Reopen"));
    if(t.state==="open")change("working",tr("Nhận xử lý","Take request"));
    change("closed",tr("Đánh dấu xong","Mark as done"));
    if(s.held||(!s.providerPlan && s.used>=s.limit)||["pending","sending","unknown","deferred"].includes(t.delivery))return;
    const form=group(card,tr("Trả lời khách","Reply to customer"));
    const choices=node(form,"div","","controls");
    const input=node(form,"textarea");
    for(const draft of t.suggestions?.slice(0,3)??[]){
      const option=button(choices,draft,()=>{
        if(input.value.trim())return;
        input.value=draft;
        input.oninput();
        input.focus({preventScroll:true});
      });
      option.dataset.suggestion="";
    }
    input.dataset.reply="";
    if(t.id===target && reveal)form.open=true;
    input.rows=3;input.maxLength=1500;
    input.setAttribute("aria-label",tr("Nội dung trả lời","Your reply"));
    const submit=button(form,tr("Gửi qua Zalo","Send via Zalo"),()=>{
      if(!input.value.trim()||submit.disabled)return;
      void request("ticketReply",{...params,text:input.value.trim(),consent:true});
    },"primary");
    submit.dataset.action="reply";
    submit.disabled=true;
    input.oninput=()=>{
      submit.disabled=!input.value.trim();
      choices.hidden=!choices.childElementCount || !submit.disabled;
    };
    input.oninput();
  };
  for(const t of active)draw(main,t);
  if(closed.length){
    const past=group(main,tr("Đã xong","Closed")+" · "+closed.length);
    past.dataset.sync="";
    if(closed.some(t=>t.id===target))past.open=true;
    for(const t of closed)draw(past,t);
  }
  button(right,tr("Xem nhật ký","View activity"),()=>request("audit"));
}
