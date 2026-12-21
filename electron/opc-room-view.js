import {investmentPanel} from "./opc-investment.js";
import {reading} from "./opc-reading.js";
import {companySelect} from "./opc-select.js";
export function speaker(name,turn,t) {
  const key=turn.fact==="summary"?"reported":turn.fact==="reach"?"reached":turn.fact;
  return key?name+" · "+t("kenGoal."+key):name;
}

export function roomPanel(job,{node,t,locale,names,scope,button,request,launch}) {
  const panel=node("details");
  const room=job.room??[];
  panel.open=room.length>0;
  panel.dataset.kenRoom="";
  panel.append(node("summary",t(job.advisory?"kenGoal.followUp":"kenGoal.room")+" · "+room.length+"/6"));
  panel.append(node("p",t(job.advisory?"kenGoal.followUpNote":"kenGoal.roomNote")));
  for (const a of job.answers) {
    const row=node("div");
    row.dataset.kenSection="";
    row.append(node("strong",names[a.key]),reading(node,job.plan[a.key]));
    const track=button(t(a.checkedAt?"kenGoal.reopen":"kenGoal.checked"),()=>request("kenTrack",
      {...scope,task:a.task,role:a.key,checked:!a.checkedAt}),row);
    track.disabled=!!a.warnings.length;
    panel.append(row);
  }
  for (const m of room) {
    const content=m.status==="answered"?m.answer:t(m.status==="unverified"?"kenGoal.unverifiedReply":"kenGoal.noReply");
    const owner=node("strong",t("kenGoal.owner"));
    owner.dataset.owner="";
    panel.append(owner,reading(node,m.question),
      node("strong",speaker(names[m.target],m,t)+(m.reused?" · "+t("kenGoal.reusedAnswer"):"")),reading(node,content));
  }
  if (room.length>=6) return panel;
  const model=k=>k==="ken"?job.model:job.team[k].name;
  let recipient;
  if (!job.advisory) {
    const selector=node("label",t("kenGoal.replyBy"));
    recipient=companySelect(t("kenGoal.replyBy"),["ken",...job.roles].map(value=>
      ({value,label:names[value]+" · "+model(value)})),"ken");
    selector.append(recipient);
    panel.append(selector);
  }
  const label=node("label",t(job.advisory?"kenGoal.askKen":"kenGoal.message")),question=node("textarea");
  question.maxLength=400;
  label.append(question);
  panel.append(label);
  const investment=investmentPanel(panel,{node,t,locale,onChange:()=>update(),previous:room.at(-1)?.question??job.goal});
  const brief=()=>investment.compose(question.value);
  const send=button(t("kenGoal.askRoom"),()=>{
    const target=job.advisory?"ken":recipient.value;
    return launch("kenMeet",{target,model:model(target),question:brief(),limit:job.limit+1});
  },panel);
  const update=()=>{const value=brief();send.disabled=!value||value.length>400;};
  question.oninput=update;
  update();
  return panel;
}
