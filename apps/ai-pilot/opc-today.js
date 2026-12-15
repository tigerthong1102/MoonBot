import {isCompanyDraft,readyFor,workKinds} from "./opc-roles.js";

export function draftTitle(task,tasks,t) {
  if (!task.ken) return t(task.kind);
  const turns=tasks.filter(item=>item.ken);
  return turns.length>1 ? t("ken")+" · #"+(turns.length-turns.indexOf(task)) : t("ken");
}

export function revealDraftSection(item) {
  item.open=true;
  const target=item.querySelector("summary");
  target.focus({preventScroll:true});
  target.scrollIntoView({block:"start"});
}

export function founderToday(data,{node,button,t,locale,access,items,now=new Date()}) {
  const {profile,tasks,remaining=[],schedule,paused,stale}=data;
  const box=node("section");
  box.dataset.today="";
  box.setAttribute("aria-label",t("today"));
  const line=(key,value)=>{
    const row=node("p");
    row.append(node("strong",t(key)),document.createTextNode(" · "+value));
    box.append(row);
  };
  const day=[now.getFullYear(),String(now.getMonth()+1).padStart(2,"0"),String(now.getDate()).padStart(2,"0")].join("-");
  box.append(node("h4",t("today")+" · "+now.toLocaleDateString(locale)));
  if (stale) box.append(node("strong",t("stale")));
  if (paused) box.append(node("p",t("paused")));
  line("goalField",profile.goal);
  if (profile.priority) line("priority",profile.priority);
  if (profile.deadline) {
    const key=profile.deadline<day ? "pastDue" : profile.deadline===day ? "dueToday" : "deadline";
    line(key,profile.deadline);
  }
  if (profile.blocker) line("blocker",profile.blocker);
  const job=data.objective;
  if (job?.initiative) {
    const {plan,result}=job.initiative;
    const state=result?"lead."+(result.stopNow?"end":result.met?"met":"miss"):
      job.status==="accepted" && !paused && !stale?"lead.record":job.status;
    line("kenGoal."+state,"Ken · "+job.goal);
    if (!paused && !stale && job.status==="review" && plan) line("kenGoal.lead.opportunity",plan.opportunity);
  }
  if (profile.question) {
    const inquiry=node("details");
    inquiry.append(node("summary",t("question")),node("p",profile.question));
    box.append(inquiry);
    if (access==="pilot" && !readyFor("sales",profile)) box.append(node("p",t("opc_input_required")));
  }
  const pending=tasks.filter(task=>task.status==="review" && isCompanyDraft(task));
  if (pending.length) {
    line(access==="pilot" ? "openReview" : "viewDrafts",String(pending.length));
    const links=node("div");
    box.append(links);
    for (const task of pending) {
      const open=button(task.kind,()=>revealDraftSection(items.get(task)));
      open.textContent=t("viewDraft")+" · "+draftTitle(task,tasks,t);
      links.append(open);
    }
  } else if (!job && !tasks.length && !remaining.length) box.append(node("p",t("noDrafts")));
  if (remaining.length) line("pendingWork",remaining.map(kind=>workKinds.includes(kind)?t(kind):t("unsupportedWork")).join(", "));
  if (schedule) {
    const slot=schedule.time+" "+schedule.timeZone;
    if (schedule.inactive || paused || access!=="pilot") line("inactiveCheck",slot);
    else if (schedule.hosted) line("nextHosted",new Date(schedule.nextAt).toLocaleString(locale)+" · "+slot);
    else if (schedule.nextAt<=now.getTime()) line("checkDue",slot);
    else line("next",new Date(schedule.nextAt).toLocaleString(locale)+" · "+slot);
  }
  line("updated",profile.source+" · "+(Number.isFinite(profile.updatedAt) ? new Date(profile.updatedAt).toLocaleString(locale) : t("unknownValue")));
  if (tasks.length) {
    const free=tasks.every(task=>workKinds.includes(task.kind) && task.modelCalls===0 && task.providerCostMicros===0);
    const known=tasks.every(task=>isCompanyDraft(task) && Number.isSafeInteger(task.providerCostMicros) &&
      task.providerCostMicros>=0 && (task.ken ? task.modelCalls===1 : task.modelCalls===0 && task.providerCostMicros===0));
    if (known && tasks.some(task=>task.ken)) {
      const total=tasks.reduce((sum,task)=>sum+task.providerCostMicros,0);
      line("providerFee","USD "+(total/1000000).toLocaleString(locale,{minimumFractionDigits:2,maximumFractionDigits:6}));
    } else box.append(node("p",t(free ? "costs" : "unknownCosts")));
  }
  return box;
}
