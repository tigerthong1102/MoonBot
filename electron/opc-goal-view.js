import {companySelect} from "./opc-select.js";
import {objectiveContract,specialistIds} from "../apps/ai-pilot/opc-objective.js";

let en,vi;
export function setGoalLabels(labels) {
  if (!labels?.en?.["kenGoal.plan"] || !labels.vi?.["kenGoal.plan"]) throw Error("Missing Ken labels");
  ({en,vi}=labels);
}

export function goalText(locale,code) {
  const key=code==="opc_research_failed"?"kenGoal.researchFailed":code;
  if (!key?.startsWith("kenGoal.")) return;
  return (locale==="vi"?vi[key]:undefined)??en[key];
}

export function localModelPicker({node,t,api}) {
  const select=companySelect(t("kenGoal.installedModel"));
  const refresh=node("button",t("kenGoal.refreshLocal")),status=node("p");
  status.setAttribute("role","status");
  refresh.className="ui-button";
  refresh.type="button";
  const changed=()=>select.dispatchEvent(new Event("input",{bubbles:true}));
  async function load() {
    refresh.disabled=true;
    select.lock();
    status.textContent=t("loading");
    const previous=select.value;
    changed();
    try {
      const rows=await (await api("opc",{action:"localModels"})).json();
      const options=[{label:t("kenGoal.chooseLocal"),value:""},...rows.map(({id,available})=>({
        label:available?id:id+" · "+t("kenGoal.localUnavailable"),value:id,disabled:!available,
      }))];
      if (previous && !rows.some(row=>row.id===previous))
        options.push({label:previous+" · "+t("kenGoal.localUnavailable"),value:previous,disabled:true});
      select.update(options,previous);
      status.textContent=!rows.length?t("kenGoal.localEmpty"):previous && !selected()?t("kenGoal.localUnavailable"):"";
    } catch {
      status.textContent=t("kenGoal.localOffline");
    } finally {
      refresh.disabled=false;
      changed();
    }
  }
  function selected() {
    return select.disabled || select.selectedOptions[0]?.disabled ? "" : select.value;
  }
  refresh.onclick=load;
  select.onchange=()=>{if (selected()) status.textContent="";};
  void load();
  return {select,refresh,status,selected};
}

export function goalView(data,{node,t:companyLabel,request,locale,api,notice}) {
  const t=key=>goalText(locale,key)??companyLabel(key);
  const {id,revision,profile,objective:o}=data;
  const scope={id,revision,confirm:id,objective:o?.id,attempt:o?.attempt};
  const box=node("section");
  box.dataset.ken="";
  const names={ken:"Ken",sales:t("kenGoal.sales"),operations:t("kenGoal.operations"),
    marketing:t("kenGoal.marketing"),finance:t("kenGoal.finance"),research:t("kenGoal.research")};
  const states={planning:t("kenGoal.planning"),proposed:t("kenGoal.proposed"),
    running:t("kenGoal.running"),review:t("kenGoal.review"),
    blocked:t("kenGoal.blocked"),accepted:t("kenGoal.accepted"),
    rejected:t("kenGoal.rejected"),stopped:t("kenGoal.stopped")};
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
    let busy=false,active=true,latest;
    const progress=node("p");
    progress.setAttribute("role","status");
    const pending=request(action,{...scope,...extra});
    const timer=setInterval(async()=>{
      if (busy || !box.isConnected) return;
      busy=true;
      try {
        const current=await (await api("opc",{action:"read",id})).json();
        const job=current.objective;
        if (!active || !box.isConnected || !job || !["planning","running"].includes(job.status)) return;
        latest={action:"kenStop",id,confirm:id,revision:current.revision,objective:job.id,attempt:job.attempt};
        const text=states[job.status]+" · "+job.calls.length+"/"+job.limit+" · "+names[job.calls.at(-1)?.role??"ken"];
        if (progress.textContent!==text) progress.textContent=text;
        if (progress.parentNode!==notice) {
          notice.replaceChildren(progress);
          button(t("kenGoal.stop"),async()=>{
            if (!active || !box.isConnected) return;
            try { await api("opc",latest); }
            catch { if (active && box.isConnected) progress.textContent=t("opc_changed"); }
          },notice);
        }
      } catch { return; }
      finally {busy=false;}
    },1000);
    try { await pending; } finally { active=false; clearInterval(timer); }
  }
  box.append(node("h3","Ken · "+(o?states[o.status]:t("kenGoal.plan"))));
  for (const previous of data.previousGoals??[]) {
    const history=node("details");
    history.append(node("summary",t("kenGoal.archived")+" · "+previous.goal));
    for (const answer of previous.answers) {
      line(names[answer.key],answer.deliverable,history);
      line(t("kenGoal.verified"),answer.exact,history);
    }
    line(t("kenGoal.previous"),previous.summary?.decision,history);
    history.append(node("p",previous.model+" · "+previous.calls.length+" "+t("kenGoal.calls")));
    box.append(history);
  }
  if (!o) {
    if (data.paused || data.stale) {
      box.append(node("p",t("kenGoal.resume")));
      return box;
    }
    const goal=node("textarea");
    goal.value=profile.goal;
    goal.maxLength=400;
    const description=node("label",t("kenGoal.goal"));
    description.append(goal);
    const {select:model,refresh,status,selected}=localModelPicker({node,t,api});
    const field=node("label",t("kenGoal.installedModel"));
    field.append(model);
    box.append(description,field,node("p",t("kenGoal.quoteDisclosure")));
    const checks=new Map();
    field.after(refresh,status);
    for (const key of specialistIds) {
      const contract=objectiveContract(key,profile);
      const title=names[key]+" · "+(key==="research"?t("kenGoal.n8n"):contract.fields.filter(k=>profile[k] && !["updatedAt","locale"].includes(k)).map(k=>t(k==="goal"?"goalField":k)||k).join(", "));
      const check=checkbox(box,title+(contract.ready?"":" · "+t("opc_input_required")));
      check.disabled=!contract.ready;
      checks.set(key,check);
    }
    box.append(node("p",t("kenGoal.local")));
    const plan=button(t("kenGoal.ask"),()=>{
      const roles=specialistIds.filter(k=>checks.get(k).checked);
      void launch("kenPlan",{roles,model:selected(),goal:goal.value.trim(),publicResearch:roles.includes("research")});
    });
    const update=()=>{plan.disabled=!selected() || !goal.value.trim() || ![...checks.values()].some(c=>c.checked);};
    box.oninput=update;
    update();
    return box;
  }
  line(t("goalField"),o.goal);
  const tokens=o.calls.reduce((n,c)=>n+(c.input??0)+(c.output??0),0);
  box.append(node("p",o.model+" · "+o.calls.length+"/"+o.limit+" · "+tokens+" "+t("kenGoal.tokens")+" · "+t("costs")));
  if (o.plan) {
    if (o.constrained?.length) box.append(node("p",t("kenGoal.unsupportedPlan")+" · "+o.constrained.map(k=>names[k]||k).join(", ")));
    line(t("kenGoal.approach"),o.plan.strategy);
    line(t("kenGoal.checkFirst"),o.plan.questions);
    for (const k of o.roles) line(names[k],o.plan[k]);
  }
  if (o.status==="proposed" && !data.paused && !data.stale) {
    box.append(node("p",t("kenGoal.execution")+" · "+(o.limit-1)));
    if (o.roles.includes("research")) {
      box.append(node("p","https://n8n.io/pricing/"));
      if (o.roles.includes("marketing")) box.append(node("p",t("kenGoal.sameSnapshot")));
    }
    button(t("kenGoal.approve"),()=>launch("kenApprove",{model:o.model,limit:o.limit}));
  }
  for (const a of o.answers) {
    const item=node("details");
    item.append(node("summary",names[a.key]+" · "+a.source));
    line(t("kenGoal.draft"),a.deliverable,item);
    line(t("kenGoal.verified"),a.exact,item);
    if (a.evidence) line(a.evidence.url,a.evidence.excerpt,item);
    line(a.key==="sales" && a.basis===profile.question?t("kenGoal.inquiry"):t("kenGoal.basis"),a.basis,item);
    line(t("kenGoal.next"),a.next,item);
    if (a.warnings?.length) {
      item.open=true;
      if (a.warnings.includes("availability")) item.append(node("p",t("kenGoal.availability")));
      if (a.warnings.includes("calendar_date")) item.append(node("p",t("kenGoal.date")));
      if (a.warnings.includes("amount")) item.append(node("p",t("kenGoal.reconciled")));
      if (a.warnings.includes("missing_citation")) item.append(node("p",t("kenGoal.citation")));
      item.append(node("p",t("kenGoal.corrections")));
    }
    if (o.status==="review" && o.limit<o.roles.length+6 && !data.paused && !data.stale) {
      const feedback=node("textarea");
      feedback.maxLength=300;
      const label=node("label",t("kenGoal.feedback").replace("{role}",names[a.key]));
      label.append(feedback);
      item.append(label);
      const correct=button(t("kenGoal.revise"),()=>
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
        line(expired?t("kenGoal.previousQuote"):
          t("kenGoal.approvedQuote"),sales.exact);
        line(t("kenGoal.quoteSource"),sales.source);
      } else {
        box.append(node("p",t("kenGoal.noQuote")));
      }
    }
    if (o.summary.replaced?.length) box.append(node("p",t("kenGoal.unverifiedSummary")));
    line(t("kenGoal.recommendation"),o.summary.decision);
    line(t("kenGoal.check"),o.summary.risks);
    line(t("kenGoal.next"),o.summary.next);
  }
  if (o.status==="review" && !data.paused && !data.stale) {
    const check=checkbox(box,t("checkedFacts"));
    const accept=button(t("accept"),()=>request("kenAccept",{...scope,checkedFacts:check.checked}));
    accept.disabled=true;
    check.onchange=()=>{accept.disabled=!check.checked || o.answers.some(a=>a.warnings?.length);};
    button(t("reject"),()=>request("kenReject",scope));
  }
  if (o.status==="blocked") box.append(node("p",t(o.reason)||t("kenGoal.verify")));
  if (["running","planning"].includes(o.status)) {
    box.append(node("p",t("kenGoal.interrupted")));
    button(t("kenGoal.stop"),()=>request("kenStop",scope));
  } else {
    const discard=node("details");
    discard.append(node("summary",t("kenGoal.archive")));
    button(t("confirm"),()=>request("kenDiscard",scope),discard);
    box.append(discard);
  }
  return box;
}
