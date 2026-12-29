import {shareText} from "./zalo-share-ui.js";
import {shopText as tr} from "./zalo-language.js";
import {retainShopForms} from "./zalo-edit-ui.js";

export function retainInboxEdits(content,previous,next,action,extra){
  const answers=action==="answers"?undefined:retainShopForms(content,previous,next,true);
  const replies=extra.changePage?undefined:retainReplies(content,previous,next,action==="ticketReply"?extra.id:undefined);
  return ()=>{answers?.();replies?.();};
}

export function retainReplies(content,previous,next,sentId){
  const drafts=new Map();
  if(previous.slot===next.slot && previous.thread===next.thread && previous.authority===next.authority){
    for(const card of content.querySelectorAll(".zalo-conversation[data-ticket]")){
      if(card.dataset.ticket===sentId)continue;
      const input=card.querySelector("textarea[data-reply]");
      if(!input?.value)continue;
      const before=previous.tickets?.find(t=>t.id===card.dataset.ticket);
      const after=next.tickets?.find(t=>t.id===card.dataset.ticket);
      if(before && after && before.version===after.version &&
          before.check?.vi===after.check?.vi && before.check?.en===after.check?.en &&
          JSON.stringify(before.messages)===JSON.stringify(after.messages))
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
  if(reveal && target?.startsWith("YC-") && !sorted.some(t=>t.id===target))
    node(main,"p",tr("Hội thoại từ thông báo không còn khả dụng.","The conversation in this notification is no longer available."),"danger");
  if(!(s.ticketOpen??active.length))node(main,"p",tr("Đã xử lý hết tin. Khi khách nhắn lại, cuộc trò chuyện sẽ tự mở.","All caught up. Conversations reopen when customers write back."),"quiet");
  node(right,"h3",tr("Nhận tin riêng","Private messages"));
  if(s.authorization?.mode==="ready")node(right,"p",tr("Ken đang nhận tin. Lưu bảng giá để Ken tự báo giá và nhận đơn.","Ken is taking enquiries. Save prices to start automatic quotes and orders."));
  else if(!s.shop?.automatic)node(right,"p",tr("Ken tiếp nhận yêu cầu khi khách đồng ý. Chưa bật báo giá và nhận đơn tự động.","Ken collects requests with the customer’s consent. Automated quotes and orders are off."));
  node(right,"small",s.providerPlan?s.used+tr(" tin trong 24 giờ · Theo gói Zalo"," messages in 24 hours · Zalo plan applies"):s.used+"/"+s.limit+tr(" tin trong 24 giờ · Giới hạn của cửa hàng"," messages in 24 hours · Shop limit"),"quiet");
  if(s.queue?.pending)node(right,"p",tr("Đang chờ gửi","Queued")+" · "+s.queue.pending,"quiet");
  if((!s.providerPlan && s.used>=s.limit))node(main,"p",tr("Đã hết lượt gửi. Kiểm tra hàng đợi trước khi trả lời.","Sending limit reached. Check the queue before replying."),"danger");
  if(s.ticketPages>1){
    const pager=node(main,"div","","controls");
    const move=ticketPage=>{
      if([...main.querySelectorAll("textarea[data-reply]")].some(input=>input.value.trim()) &&
        !confirm(tr("Bỏ tin nhắn chưa gửi để chuyển trang?","Discard unsent replies and change page?")))return;
      return request("sync",{ticketPage,changePage:true});
    };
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
    if(t.check) {
      node(card,"strong",tr("Ken · Cần đối chiếu","Ken · Verify details"),"zalo-check-money");
      node(card,"p",tr(t.check.vi,t.check.en));
    } else if(t.state!=="closed"&&(t.topic==="payment"||t.messages.some(m=>m.from==="customer"&&/(?:chuyển khoản|thanh toán|\b(?:ck|paid|payment|transfer)\b)/iu.test(m.text))))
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
    if(["pending","sending","unknown","deferred"].includes(t.delivery))return;
    // A reply in another conversation may consume the last send slot.
    // Keep the editor available for drafts without queuing an automatic send.
    const sendBlocked=!!s.held || (!s.providerPlan && s.used>=s.limit);
    const form=group(card,tr("Trả lời khách","Reply to customer"));
    if(t.suggestions?.length)node(form,"small",tr("Chọn để điền nháp. Kiểm tra rồi bấm Gửi.","Select a draft. Review it before sending."),"quiet");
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
      if(sendBlocked||!input.value.trim()||submit.disabled)return;
      void request("ticketReply",{...params,text:input.value.trim(),consent:true});
    },"primary");
    submit.dataset.action="reply";
    submit.disabled=true;
    input.oninput=()=>{
      submit.disabled=sendBlocked||!input.value.trim();
      choices.hidden=!choices.childElementCount || !!input.value.trim();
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

export function heldAnswer(parent,{id,guide},node){
  const code=id.slice(-12).toUpperCase();
  node(parent,"strong",tr("Mã tin · ","Message reference · ")+code);
  if(!guide)return;
  const time=at=>new Date(at).toLocaleString(tr("vi-VN","en-US"));
  if(guide.conversation)node(parent,"p",tr("Hội thoại · ","Conversation · ")+guide.conversation);
  else if(guide.order)node(parent,"p",tr("Đơn của khách · ","Customer order · ")+guide.order);
  node(parent,"p",tr("Khách hỏi · ","Customer asked · ")+(guide.asked?time(guide.asked)+" · ":"")+guide.question);
  node(parent,"p",tr("Phản hồi · ","Reply · ")+time(guide.attempted)+" · "+guide.text);
  node(parent,"small",tr("Nếu chưa chắc đúng hội thoại, chọn “Dừng câu trả lời này” để xem lại trong Tin nhắn.",
    "If you cannot verify the conversation, choose “Stop this reply” to review it in Messages."));
}

// Only the public selection crosses the network. The private export remains on this device.
export function localLessons(bundle) {
  if(bundle?.version!==1 || typeof bundle.name!=="string" || !bundle.name.trim() ||
    !Array.isArray(bundle.lessons) || bundle.lessons.length>1000)throw Error();
  const rows=[];
  for(const lesson of bundle.lessons) {
    if(typeof lesson?.question!=="string" || typeof lesson.answer!=="string")throw Error();
    const q=lesson.question.trim(),a=lesson.answer.trim();
    if(q && q.length<=250 && a && a.length<=750 && !/[=\t|]/u.test(q) && !/[\p{Cc}\p{Cf}]/u.test(q+a))
      rows.push(q+" = "+a);
  }
  if(!rows.length)throw Error();
  return rows;
}

export function answerSettings(parent,s,request,{group,node,field,button}) {
  if(!s.answers || s.canManage===false)return;
  if(s.phase==="paused" && s.answers.text){
    button(parent,tr("Xóa câu trả lời công khai","Clear public answers"),()=>{
      if(confirm(tr("Xóa toàn bộ câu trả lời của Bot này?","Clear this bot’s saved answers?")))
        return request("answers",{text:"",authority:s.authority,automatic:false,consent:true,showInbox:true});
    },"danger");
  }
  if(s.phase!=="active")return;
  const panel=group(parent,tr("Câu trả lời công khai","Public answers"));
  panel.dataset.shopForm="answers";
  node(panel,"p",tr("Chọn tệp startupbot-twin.json đã xuất từ AI Twin. Chỉ câu bạn chọn và lưu mới được dùng cho Bot này. Bản công khai giữ nguyên khi bạn sửa hoặc xóa bài học gốc.",
    "Choose startupbot-twin.json exported from AI Twin. Only answers you select and save are shared with this bot. Changing or deleting the original lesson does not update this public copy."),"quiet");
  const picker=field(panel,tr("Chọn từ AI Twin","Choose from AI Twin"),"","file");
  picker.accept=".json,application/json";
  const choices=node(panel,"div");
  const text=node(panel,"textarea");
  text.rows=5;text.value=s.answers.text;text.maxLength=6000;text.autocomplete="off";
  text.setAttribute("aria-label",tr("Câu trả lời cho khách","Public answers"));
  text.placeholder=tr("Câu hỏi = câu trả lời công khai","Question = public answer");
  const status=node(panel,"small","","danger");
  status.setAttribute("role","status");
  let version=0;
  const clear=()=>{version++;choices.replaceChildren();};
  panel.ontoggle=()=>{if(!panel.open)clear();};
  picker.onchange=async()=>{
    const file=picker.files?.[0];
    picker.value="";status.textContent="";clear();
    const token=version;
    if(!file)return;
    try {
      if(file.size>1048576)throw Error();
      const rows=localLessons(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer())));
      if(!panel.isConnected || !panel.open || token!==version)return;
      const list=node(choices,"select");
      list.setAttribute("aria-label",tr("Bài học AI Twin","AI Twin lesson"));
      for(const row of rows)node(list,"option",row).value=row;
      const example=node(choices,"p",list.value);
      list.onchange=()=>{example.textContent=list.value;};
      button(choices,tr("Thêm câu này","Add this answer"),()=>{
        if(text.value.split("\n").includes(list.value))return;
        const joined=(text.value?text.value+"\n":"")+list.value;
        if(joined.length>6000){status.textContent=tr("Tối đa 6.000 ký tự.","Up to 6,000 characters.");return;}
        text.value=joined;
        status.textContent="";
      });
      button(choices,tr("Đóng danh sách","Close list"),clear);
    } catch { status.textContent=tr("Chọn tệp bài học AI Twin có câu trả lời ngắn.","Choose an AI Twin lesson file with short answers."); }
  };
  const mode=node(panel,"select");
  mode.setAttribute("aria-label",tr("Cách Ken trả lời","Reply mode"));
  node(mode,"option",tr("Chỉ gợi ý để tôi duyệt","Suggest for my review")).value="draft";
  if(!s.answers.draftOnly)node(mode,"option",tr("Tự trả lời khi khớp","Auto-reply on a match")).value="auto";
  else mode.disabled=true;
  if(s.answers.draftOnly)node(panel,"small",tr("Ken chỉ gợi ý câu trả lời. Bạn kiểm tra và bấm Gửi.","Ken only suggests replies. Review and press Send."),"quiet");
  else node(panel,"small",tr("Tự trả lời chỉ dùng cho thông tin cố định như giờ mở cửa, địa chỉ hoặc liên hệ. Câu khác cần bạn duyệt.",
    "Auto-replies are for fixed facts such as hours, location or contact details. Review other replies yourself."),"quiet");
  mode.value=s.answers.automatic?"auto":"draft";
  button(panel,tr("Lưu cho Bot này","Save for this bot"),()=>{
    const chat=panel.closest(".zalo-inbox-pane")??panel.parentElement?.parentElement;
    if([...chat?.querySelectorAll("textarea[data-reply]")??[]].some(input=>input.value.trim())){
      status.textContent=tr("Bạn đang soạn tin. Hãy gửi hoặc xóa bản nháp trước khi lưu.","Send or clear your reply drafts before saving.");return;
    }
    const value=text.value.trim()?text.value:"";
    const automatic=!!value && mode.value==="auto";
    const question=!value?tr("Xóa toàn bộ câu trả lời của Bot này?","Clear this bot’s saved answers?"):
      automatic?tr("Cho phép Ken dùng các câu vừa xem để tự trả lời khách?","Allow Ken to auto-reply using the reviewed answers?"):
        tr("Chỉ lưu để gợi ý khi bạn trả lời?","Save for suggestions only?");
    if(confirm(question))return request("answers",{text:value,authority:s.authority,automatic,consent:true,showInbox:true});
  });
}
