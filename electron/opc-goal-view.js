import {objectiveContract,specialistIds} from "../apps/ai-pilot/opc-objective.js";

export function goalView(data,{node,t,request,locale,api,notice}) {
  const vi=locale==="vi";
  const text=(en,vn)=>vi?vn:en;
  const {id,revision,profile,objective:o}=data;
  const scope={id,revision,confirm:id,objective:o?.id,attempt:o?.attempt};
  const box=node("section");
  box.dataset.ken="";
  const names={ken:"Ken",sales:text("Sales","Bán hàng"),operations:text("Operations","Vận hành"),
    marketing:text("Marketing","Tiếp thị"),finance:text("Cash flow","Dòng tiền"),research:text("Research","Nghiên cứu")};
  const states={planning:text("Planning","Đang lập kế hoạch"),proposed:text("Awaiting approval","Chờ duyệt kế hoạch"),
    running:text("In progress","Đang chạy"),review:text("Needs fact checking","Chờ đối chiếu"),
    blocked:text("Blocked","Đang bị chặn"),accepted:text("Drafts accepted","Đã duyệt các bản nháp"),
    rejected:text("Rejected","Đã từ chối"),stopped:text("Stopped","Đã dừng")};
  function button(label,action,parent=box) {
    const control=node("button",label);
    control.type="button";
    control.className="ui-button";
    control.onclick=action;
    parent.append(control);
    return control;
  }
  function checkbox(parent,label) {
    const row=node("label"),check=node("input");
    check.type="checkbox";
    row.append(check,document.createTextNode(" "+label));
    parent.append(row);
    return check;
  }
  function line(label,value,parent=box) {
    if (value) parent.append(node("strong",label),node("pre",String(value)));
  }
  async function launch(action,extra) {
    let busy=false;
    const pending=request(action,{...scope,...extra});
    const timer=setInterval(async()=>{
      if (busy || !box.isConnected) return;
      busy=true;
      try {
        const current=await (await api("opc",{action:"read",id})).json();
        const job=current.objective;
        if (!box.isConnected || !job || !["planning","running"].includes(job.status)) return;
        notice.replaceChildren(node("p",states[job.status]+" · "+job.calls.length+"/"+job.limit+" · "+names[job.calls.at(-1)?.role??"ken"]));
        button(text("Stop","Dừng"),async()=>{
          await api("opc",{action:"kenStop",id,confirm:id,revision:current.revision,objective:job.id,attempt:job.attempt}).catch(()=>{notice.textContent=t("opc_changed");});
        },notice);
      } catch { /* The final request reports the failure. */ }
      finally {busy=false;}
    },1000);
    try { await pending; } finally { clearInterval(timer); }
  }
  box.append(node("h3","Ken · "+(o?states[o.status]:text("Plan a goal","Lập kế hoạch"))));
  for (const previous of data.previousGoals??[]) {
    const history=node("details");
    history.append(node("summary",text("Archived","Đã lưu")+" · "+previous.goal));
    for (const answer of previous.answers) line(names[answer.key],answer.deliverable,history);
    line(text("Previous recommendation","Đề xuất trước"),previous.summary?.decision,history);
    history.append(node("p",previous.model+" · "+previous.calls.length+" "+text("calls","lượt gọi")));
    box.append(history);
  }
  if (!o) {
    if (data.paused || data.stale) return node("p",text("Resume and verify the record before planning.","Tiếp tục và xác nhận hồ sơ trước khi lập kế hoạch."));
    const goal=node("textarea"),model=node("input");
    goal.value=profile.goal;
    goal.maxLength=400;
    model.placeholder="name:tag";
    const description=node("label",text("What do you want to accomplish?","Bạn muốn đạt kết quả gì?"));
    description.append(goal);
    const field=node("label",t("installedModel"));
    field.append(model);
    box.append(description,field,node("p",text("Ken uses the goal, offer, audience and stage. Sales receives only approved inquiry fields and your corrections. Other roles also see the goal. Ken reviews results and the approved quote when Sales is selected.","Ken dùng mục tiêu, sản phẩm, nhóm khách và giai đoạn. Bán hàng chỉ nhận dữ liệu tư vấn đã duyệt và góp ý của bạn. Các vai trò khác nhận thêm mục tiêu. Ken tổng hợp kết quả và xem báo giá đã duyệt khi chọn Bán hàng.")));
    const checks=new Map();
    for (const key of specialistIds) {
      const contract=objectiveContract(key,profile);
      const title=names[key]+" · "+(key==="research"?text("Read the public n8n pricing page","Đọc trang giá công khai của n8n"):contract.fields.filter(k=>profile[k] && !["updatedAt","locale"].includes(k)).map(k=>t(k==="goal"?"goalField":k)||k).join(", "));
      const check=checkbox(box,title+(contract.ready?"":" · "+t("opc_input_required")));
      check.disabled=!contract.ready;
      checks.set(key,check);
    }
    box.append(node("p",text("One local call for the proposal. No paid fallback. No sending or publishing.","Một lượt gọi cục bộ để lập kế hoạch. Không chuyển sang AI trả phí. Không gửi hoặc đăng.")));
    const plan=button(text("Ask Ken for a plan","Nhờ Ken lập kế hoạch"),()=>{
      const roles=specialistIds.filter(k=>checks.get(k).checked);
      void launch("kenPlan",{roles,model:model.value.trim(),goal:goal.value.trim(),publicResearch:roles.includes("research")});
    });
    const update=()=>{plan.disabled=!model.value.trim() || !goal.value.trim() || ![...checks.values()].some(c=>c.checked);};
    box.oninput=update;
    update();
    return box;
  }
  line(t("goalField"),o.goal);
  const tokens=o.calls.reduce((n,c)=>n+(c.input??0)+(c.output??0),0);
  box.append(node("p",o.model+" · "+o.calls.length+"/"+o.limit+" · "+tokens+" "+text("known tokens","token đã ghi nhận")+" · "+t("costs")));
  if (o.plan) {
    if (o.constrained?.length) box.append(node("p",text("Replaced unsupported planning details in","Đã thay thông tin chưa xác minh ở mục")+" · "+o.constrained.map(k=>names[k]||k).join(", ")));
    line(text("Approach","Cách làm"),o.plan.strategy);
    line(text("Check first","Cần xác nhận"),o.plan.questions);
    for (const k of o.roles) line(names[k],o.plan[k]);
  }
  if (o.status==="proposed" && !data.paused && !data.stale) {
    box.append(node("p",text("Each specialist runs once. Ken reviews their drafts. Maximum additional local calls","Mỗi chuyên viên chạy một lần, sau đó Ken rà soát. Số lượt gọi cục bộ tối đa còn lại")+" · "+(o.limit-1)));
    if (o.roles.includes("research")) {
      box.append(node("p","https://n8n.io/pricing/"));
      if (o.roles.includes("marketing")) box.append(node("p",text(
        "Marketing uses the same public pricing excerpt as Research. Revisions keep this snapshot.",
        "Tiếp thị dùng cùng trích đoạn bảng giá công khai với Nghiên cứu. Khi sửa vẫn giữ nguyên nguồn này.")));
    }
    button(text("Approve and run","Duyệt và thực hiện"),()=>launch("kenApprove",{model:o.model,limit:o.limit}));
  }
  for (const a of o.answers) {
    const item=node("details");
    item.append(node("summary",names[a.key]+" · "+a.source));
    line(text("Draft","Bản nháp"),a.deliverable,item);
    line(text("Verified input","Dữ liệu gốc"),a.exact,item);
    if (a.evidence) line(a.evidence.url,a.evidence.excerpt,item);
    line(a.key==="sales" && a.basis===profile.question?text("Customer inquiry","Câu hỏi của khách"):text("Basis","Căn cứ"),a.basis,item);
    line(text("Next step","Bước tiếp theo"),a.next,item);
    if (a.warnings?.length) {
      item.open=true;
      if (a.warnings.includes("availability")) item.append(node("p",text("Remove unconfirmed launch claims and invitations to start immediately.","Bỏ thông tin phát hành chưa xác nhận và lời mời sử dụng ngay.")));
      if (a.warnings.includes("calendar_date")) item.append(node("p",text("Use timing relative to approval instead of an unverified date.","Đổi ngày chưa xác minh thành mốc tính từ lúc duyệt.")));
      if (a.warnings.includes("amount")) item.append(node("p",text("Replaced unsupported commentary with the reconciled figures. Request a review question without figures.","Đã thay diễn giải thiếu căn cứ bằng số liệu đối soát. Hãy yêu cầu câu hỏi kiểm tra không kèm số.")));
      if (a.warnings.includes("missing_citation")) item.append(node("p",text("Ask Marketing to explain the relevance of the n8n source.","Yêu cầu Tiếp thị giải thích mức độ liên quan của nguồn n8n.")));
      item.append(node("p",text("Correction required. Check recipient, figures, attachments and claims.","Cần sửa. Kiểm tra tên khách, số liệu, tệp đính kèm và thông tin chưa có căn cứ.")));
    }
    if (o.status==="review" && o.limit<o.roles.length+6 && !data.paused && !data.stale) {
      const feedback=node("textarea");
      feedback.maxLength=300;
      feedback.placeholder=text("What should this specialist correct?","Chuyên viên cần sửa gì?");
      item.append(feedback);
      const correct=button(text("Revise and review again · 2 local calls","Sửa và rà lại · 2 lượt gọi cục bộ"),()=>
        launch("kenCorrect",{model:o.model,role:a.key,feedback:feedback.value,limit:o.limit+2}),item);
      correct.disabled=true;
      feedback.oninput=()=>{correct.disabled=!feedback.value.trim();};
    }
    box.append(item);
  }
  if (o.summary) {
    const sales=o.answers.find(a=>a.key==="sales");
    if (sales) {
      if (sales.exact) {
        const expired=data.stale || o.source!==profile.updatedAt || sales.exact!==profile.quote;
        line(expired?text("Previous quote · verify before use","Báo giá cũ · cần xác nhận lại"):
          text("Approved quote","Báo giá đã duyệt"),sales.exact);
        line(text("Quote source","Nguồn báo giá"),sales.source);
      } else {
        box.append(node("p",text("No approved quote in this record.","Hồ sơ này chưa có báo giá đã duyệt.")));
      }
    }
    if (o.summary.replaced?.length) box.append(node("p",text("Unverified recommendations were replaced with review steps.","Đã thay đề xuất thiếu căn cứ bằng bước đối chiếu.")));
    line(text("Recommendation","Đề xuất"),o.summary.decision);
    line(text("Check","Cần kiểm tra"),o.summary.risks);
    line(text("Next step","Bước tiếp theo"),o.summary.next);
  }
  if (o.status==="review" && !data.paused && !data.stale) {
    const check=checkbox(box,t("checkedFacts"));
    const accept=button(t("accept"),()=>request("kenAccept",{...scope,checkedFacts:check.checked}));
    accept.disabled=true;
    check.onchange=()=>{accept.disabled=!check.checked || o.answers.some(a=>a.warnings?.length);};
    button(t("reject"),()=>request("kenReject",scope));
  }
  if (o.status==="blocked") box.append(node("p",t(o.reason)||text("Check model, source and limits.","Kiểm tra model, nguồn và giới hạn.")));
  if (["running","planning"].includes(o.status)) {
    box.append(node("p",text("Interrupted work is never retried automatically.","Công việc gián đoạn sẽ không tự chạy lại.")));
    button(text("Stop","Dừng"),()=>request("kenStop",scope));
  } else {
    const discard=node("details");
    discard.append(node("summary",text("Archive this goal (five most recent retained)","Lưu mục tiêu này (giữ 5 mục gần nhất)")));
    button(t("confirm"),()=>request("kenDiscard",scope),discard);
    box.append(discard);
  }
  return box;
}
