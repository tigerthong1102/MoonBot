export function roomPanel(job,{node,t,names,scope,button,request,launch}) {
  const panel=node("details");
  const room=job.room??[];
  panel.open=room.length>0;
  panel.append(node("summary",t("kenGoal.room")+" · "+room.length+"/6"));
  panel.append(node("p",t("kenGoal.roomNote")));
  for (const a of job.answers) {
    const row=node("div");
    row.append(node("strong",names[a.key]),node("p",job.plan[a.key]));
    const track=button(t(a.checkedAt?"kenGoal.reopen":"kenGoal.checked"),()=>request("kenTrack",
      {...scope,task:a.task,role:a.key,checked:!a.checkedAt}),row);
    track.disabled=!!a.warnings.length;
    panel.append(row);
  }
  for (const m of room) {
    panel.append(node("strong",t("kenGoal.owner")),node("pre",m.question),
      node("strong",names[m.target]+(m.reused?" · "+t("kenGoal.reusedAnswer"):"")),node("pre",m.status==="answered"?m.answer:t("kenGoal.noReply")));
  }
  if (room.length>=6) return panel;
  const selector=node("label",t("kenGoal.replyBy")),recipient=node("select");
  const model=k=>k==="ken"?job.model:job.team[k].name;
  for (const k of ["ken",...job.roles]) {
    const option=node("option",names[k]+" · "+model(k));
    option.value=k;
    recipient.append(option);
  }
  selector.append(recipient);
  const label=node("label",t("kenGoal.message")),question=node("textarea");
  question.maxLength=400;
  label.append(question);
  panel.append(selector,label);
  const send=button(t("kenGoal.askRoom"),()=>{
    const target=recipient.value;
    return launch("kenMeet",{target,model:model(target),question:question.value.trim(),limit:job.limit+1});
  },panel);
  send.disabled=true;
  question.oninput=()=>{send.disabled=!question.value.trim();};
  return panel;
}
