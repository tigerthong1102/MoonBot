import {investmentPanel} from "./opc-investment.js";
import {marketPanel,suggestCompetitors} from "./opc-competitors.js";
import {reading} from "./opc-reading.js";
import {initiativeView,showTrial} from "./opc-initiative-view.js";
import {skillPanel} from "./opc-skill-view.js";
import {measurementSummary,needsReach,validReach,latestAdviceTurn,needsClarification} from "./opc-measurement.js";
import {costPanel,showEstimate} from "./opc-cost-view.js";
import {marginPanel} from "./opc-margin.js";
import {roomPanel,speaker} from "./opc-room-view.js";
import {placeEditor,displayPlace} from "./opc-place.js";
import {canRevise} from "./opc-revisions.js";
import {filmPlayer} from "./opc-animation.js";
import {companySelect} from "./opc-select.js";
import {objectiveContract,specialistIds} from "../apps/ai-pilot/opc-objective.js";

let catalogs;
export function setGoalLabels(labels) {
  if (!labels?.en?.["kenGoal.plan"] || !labels.vi?.["kenGoal.plan"]) throw Error("Missing Ken labels");
  catalogs=labels;
}

export function goalText(locale,code) {
  const key=code==="opc_research_failed"?"kenGoal.researchFailed":code;
  if (!key?.startsWith("kenGoal.")) return;
  return catalogs[locale]?.[key]??catalogs.en[key];
}

export function localModelPicker({node,t,api,initial=""}) {
  const select=companySelect(t("kenGoal.installedModel"),
    initial?[{label:initial,value:initial,disabled:true}]:[],initial,true);
  const refresh=node("button",t("kenGoal.refreshLocal")),status=node("p");
  status.setAttribute("role","status");
  refresh.className="ui-button";
  refresh.type="button";
  const changed=()=>select.dispatchEvent(new Event("input",{bubbles:true}));
  async function load() {
    refresh.disabled=true;
    select.lock();
    status.textContent=t("loading");
    const previous=select.value || initial;
    changed();
    try {
      const rows=await (await api("opc",{action:"localModels"})).json();
      const options=[{label:t("kenGoal.chooseLocal"),value:""},...rows.map(({id,available})=>({
        label:available?id:id+" · "+t("kenGoal.localUnavailable"),value:id,disabled:!available,
      }))];
      if (previous && !rows.some(row=>row.id===previous))
        options.push({label:previous+" · "+t("kenGoal.localUnavailable"),value:previous,disabled:true});
      select.update(options,previous);
      initial="";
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
  return {select,refresh,status,selected,draftModel:()=>select.value || initial};
}

export function goalView(data,{node,t:companyLabel,request,locale,api,notice,show,goalDraft}) {
  const t=key=>goalText(locale,key)??companyLabel(key);
  const {id,revision,profile,objective:o}=data;
  const scope={id,revision,confirm:id,objective:o?.id,attempt:o?.attempt};
  const box=node("section");
  box.dataset.ken="";
  const names={ken:"Ken",draft:t("kenGoal.draftRole"),film:t("kenGoal.film"),sales:t("kenGoal.sales"),operations:t("kenGoal.operations"),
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
    if (!value) return;
    const section=node("div");
    section.dataset.kenSection="";
    section.append(node("strong",label),reading(node,value));
    parent.append(section);
    return section;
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
        const role=job.calls.at(-1)?.role??"ken";
        const text=states[job.status]+" · "+job.calls.length+"/"+job.limit+" · "+(names[role]??job.initiative?.plan?.[role==="maker"?"authorTitle":"auditTitle"]??"Ken");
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
  const marketText=key=>t("kenGoal.company."+key);
  let saveMarket=request;
  const market=profile && !profile.revoked && marketPanel(data,{node,t:marketText,button,request:(...args)=>saveMarket(...args),locale});
  const conversation=o?.direct && o.advisory && o.status==="review" && !o.summary?.replaced?.length;
  const tracking=o?.direct && o.advisory && o.status==="accepted";
  box.append(node("h3",tracking?t("kenGoal.tracking"):conversation?t("kenGoal.direct"):"Ken · "+(o?states[o.status]:t("kenGoal.plan"))));
  if (o?.roles?.length) {
    const reports=o.roles.map(key=>o.answers.find(answer=>answer.key===key));
    const pending=o.roles.filter((_,i)=>!reports[i]);
    const issues=o.roles.filter((_,i)=>reports[i]?.warnings?.length);
    const checked=reports.filter(r=>r?.checkedAt && !r.warnings?.length).length;
    const panel=node("details");
    panel.append(node("summary",t("kenGoal.statusTitle")+" · "+(reports.length-pending.length)+"/"+reports.length));
    panel.open=!!issues.length;
    const list=keys=>keys.map(k=>names[k]??k).join(" · ");
    line(t("kenGoal.statusChecked"),checked+"/"+reports.length,panel);
    if (issues.length) line(t("kenGoal.company.blocker"),list(issues),panel);
    else if (o.status==="blocked") line(t("kenGoal.company.blocker"),o.reason?t(o.reason)??states.blocked:states.blocked,panel);
    if (!data.paused && !data.stale && !["rejected","stopped","blocked"].includes(o.status)) {
      const next=issues.length?t("kenGoal.checkFirst")+" · "+list(issues):o.status==="proposed"?t("kenGoal.approve"):
        pending.length?list(pending):o.status==="accepted"?t("kenGoal.tracking"):t("kenGoal.review");
      line(t("kenGoal.next"),next,panel);
    }
    box.append(panel);
  }
  for (const previous of data.previousGoals??[]) {
    const history=node("details");
    history.dataset.kenArchive="";
    history.append(node("summary",t("kenGoal.archived")+" · "+previous.goal));
    if (previous.initiative) {
      for (const round of [previous.initiative.previous,previous.initiative]) {
        if (round) showTrial(round,history,{t,node,line,locale});
      }
    }
    for (const answer of previous.answers) {
      if (answer.film && !answer.warnings?.length) {
        const preview=node("div");
        history.append(preview);
        const show=()=>{
          if (!history.open) return;
          preview.append(filmPlayer(answer.film,t("kenGoal.play")));
          history.removeEventListener("toggle",show);
        };
        history.addEventListener("toggle",show);
      }
      line(names[answer.key],answer.deliverable,history);
      line(t("kenGoal.verified"),answer.exact,history);
    }
    if (previous.advisory && previous.summary?.replaced?.length) history.append(node("p",t("kenGoal.invalidAnswer")));
    else {
      const pin=previous.trackTurn?previous.room[previous.trackTurn-1]:undefined;
      line(t("kenGoal.previous"),pin?.answer??previous.summary?.decision,history);
      if (pin) line(t("kenGoal.answer"),previous.summary?.decision,history);
    }
    if (previous.direct) for (const turn of previous.room??[]) {
      if (turn.status!=="answered") continue;
      line(t("kenGoal.owner"),turn.question,history);
      line(speaker("Ken",turn,t),turn.answer,history);
    }
    for (const m of previous.measurements??[]) line(t("kenGoal.reported"),measurementSummary(m,t,locale)+" · "+m.source,history);
    history.append(node("p",previous.model+" · "+previous.calls.length+" "+t("kenGoal.calls")));
    if (previous.costReview) showEstimate(history,previous.costReview,{node,t,locale});
    box.append(history);
  }
  if (market) {
    market.open=!!goalDraft?.marketOpen;
    box.append(market);
  }
  if (o?.initiative) return initiativeView(data,{box,t,node,button,line,checkbox,launch,request,scope,locale,show});
  if (data.location) displayPlace(data.location,{line,t,box,node});
  if (!o) {
    if (data.paused || data.stale) {
      box.append(node("p",t("kenGoal.resume")));
      return box;
    }
    const goal=node("textarea");
    const checks=new Map();
    function savePlace(action,fields) {
      const previous=action==="competitorArea" && data.marketArea && marketText("marketPrompt").replace("◇",()=>data.marketArea);
      const text=previous ? goal.value.split("\n").filter(line=>line!==previous).join("\n") : goal.value;
      const draft={goal:text,investment:investment.snapshot(),marketOpen:market?.open,model:draftModel(),...(preference().skill===null?{skipSkill:true}:{}),roles:specialistIds.filter(k=>checks.get(k).checked)};
      return request(action,fields,saved=>{
        const same=saved.id===id && saved.revision===revision+1 && saved.profile.updatedAt===profile.updatedAt;
        show(saved,same?draft:undefined);
      });
    }
    saveMarket=savePlace;
    goal.value=goalDraft?.goal??profile.goal;
    goal.maxLength=400;
    const description=node("label",t("kenGoal.goal"));
    description.append(goal);
    const {select:model,refresh,status,selected,draftModel}=localModelPicker({node,t,api,initial:goalDraft?.model});
    const field=node("label",t("kenGoal.installedModel"));
    field.append(model);
    box.append(description);
    const investment=investmentPanel(box,{node,t,locale,draft:goalDraft?.investment,
      previous:data.previousGoals?.[0]?.goal,onChange:()=>update()});
    const brief=()=>investment.compose(goal.value);
    const refreshMarket=suggestCompetitors({goal,t:marketText,node,marketArea:data.marketArea,competitors:data.competitors,button,parent:box,update:()=>update()});
    box.append(field,node("p",t("kenGoal.context")));
    box.append(node("p",t("kenGoal.scope")));
    if (profile.template) box.append(node("p",t("useBusiness")+" · "+
      (profile.template === "custom" ? profile.businessLabel : t(profile.template))));
    const direct=button(t("kenGoal.direct"),()=>launch("kenPlan",{...preference(),autoTeam:true,direct:true,goal:brief(),model:selected()}));
    const auto=button(t("kenGoal.auto"),()=>launch("kenPlan",{...preference(),autoTeam:true,goal:brief(),model:selected()}));
    placeEditor({box,companySelect,location:data.location,t,node,button,request:savePlace,scope});
    const manual=node("details");
    manual.dataset.kenRoles="";
    manual.append(node("summary",t("kenGoal.chooseRoles")),node("p",t("kenGoal.quoteDisclosure")));
    box.append(manual);
    field.after(refresh,status);
    for (const key of specialistIds) {
      const contract=objectiveContract(key,profile);
      const title=names[key]+" · "+(key==="research"?t("kenGoal.n8n"):contract.fields.filter(k=>profile[k] && !["updatedAt","locale"].includes(k)).map(k=>t(k==="goal"?"goalField":k)||k).join(", "));
      const missing=key==="finance"?"kenGoal.needCash":"opc_input_required";
      const check=checkbox(manual,title+(contract.ready?"":" · "+t(missing)));
      check.disabled=!contract.ready;
      if (contract.ready && goalDraft?.roles.includes(key)) check.checked=true;
      checks.set(key,check);
    }
    manual.append(node("p",t("kenGoal.local")));
    const plan=button(t("kenGoal.ask"),()=>{
      const roles=specialistIds.filter(k=>checks.get(k).checked);
      void launch("kenPlan",{...preference(),roles,model:selected(),goal:brief(),publicResearch:roles.includes("research")});
    },manual);
    const {preference,refresh:refreshSkills}=skillPanel({node,t,box,api,scope,brief,button,selected,launch,savePlace,data,request,skipSkill:goalDraft?.skipSkill});
    box.append(node("p",t("kenGoal.lead.scope")));
    const lead=button(t("kenGoal.lead.start"),()=>launch("kenLead",{...preference(),goal:brief(),model:selected(),localDrafts:true,limit:6}));
    const update=()=>{
      refreshMarket();
      const text=brief();
      refreshSkills(text);
      const unavailable=!selected() || !text || text.length>400;
      lead.disabled=direct.disabled=auto.disabled=unavailable;
      plan.disabled=unavailable || ![...checks.values()].some(c=>c.checked);
    };
    box.oninput=update;
    update();
    return box;
  }
  const turnNumber=conversation?latestAdviceTurn(o):tracking?o.trackTurn:undefined;
  const chosen=turnNumber?o.room[turnNumber-1]:undefined;
  const ready=chosen?.target==="ken" && chosen.status==="answered" && !!chosen.answer;
  if (o.summary) {
    const summary=node("section");
    summary.dataset.kenDecision="";
    if (o.advisory && o.summary.replaced?.length) summary.append(node("p",t("kenGoal.invalidAnswer")));
    else if (chosen) {
      line(t("kenGoal.owner"),chosen.question,summary);
      if (ready) line(t("kenGoal.answer"),chosen.answer,summary);
      else summary.append(node("p",t(chosen.status==="unverified"?"kenGoal.unverifiedReply":"kenGoal.noReply")));
    } else {
      if (o.summary.replaced?.length) summary.append(node("p",t("kenGoal.unverifiedSummary")));
      line(t(o.advisory?"kenGoal.answer":"kenGoal.recommendation"),o.summary.decision,summary);
    }
    line(t("kenGoal.check"),o.summary.risks,summary);
    line(t("kenGoal.next"),o.summary.next,summary);
    box.append(summary);
  }
  if (o.skill) line(t("kenGoal.skills"),o.skill.name+" · "+o.skill.source);
  const original=chosen?node("details"):box;
  if (chosen) {
    original.append(node("summary",t("kenGoal.previous")));
    box.append(original);
  }
  const requestLine=line(t(o.direct?"kenGoal.owner":"goalField"),o.goal,original);
  if (chosen) line(t("kenGoal.answer"),o.summary.decision,original);
  if (requestLine) requestLine.dataset.owner="";
  if (o.autoTeam && (!o.advisory || o.locality)) line(t("kenGoal.locationStep"),o.locality?.check??t("kenGoal.noArea"));
  const tokens=o.calls.reduce((n,c)=>n+[c.input,c.output].filter(x=>Number.isSafeInteger(x) && x>0).reduce((a,b)=>a+b,0),0);
  box.append(node("p",o.model+" · "+o.calls.length+"/"+o.limit+" · "+tokens+" "+t("kenGoal.tokens")+" · "+t("kenGoal.localFee")));
  if (data.goalUsage) box.append(costPanel(data,{node,t,locale,button,scope,request}));
  if (o.outcome) line(t("kenGoal.reported"),measurementSummary(o.outcome,t,locale)+" · "+t("kenGoal.gap")+" "+o.outcome.gap);
  if (o.missing?.length) line(t("kenGoal.missing"),o.missing.map(k=>names[k]).join(", "));
  if (o.unassigned?.length) line(t("kenGoal.unassigned"),o.unassigned.join("\n"));
  if (o.found?.length) line(t("kenGoal.found"),o.found.map(x=>x.text).join("\n"));
  const modelFields=new Map(),changedModels=new Map();
  if (o.plan) {
    if (o.constrained?.length) box.append(node("p",t("kenGoal.unsupportedPlan")+" · "+o.constrained.map(k=>names[k]||k).join(", ")));
    const strategy=line(t("kenGoal.approach"),o.plan.strategy);
    if (strategy) strategy.dataset.strategy="";
    line(t("kenGoal.checkFirst"),o.plan.questions);
    for (const k of o.roles) {
      line(names[k],o.plan[k]);
      if (o.team?.[k]) box.append(node("p",o.team[k].name));
      else if (o.roster && o.status==="proposed") {
        const label=node("label",names[k]+" · "+t("kenGoal.recommend")+" "+o.roster.recommended[k]);
        const pinned=o.reuse?.models?.[k]??o.model;
        const expected=o.reuse?.digests?.[k];
        const choices=o.roster.choices;
        const unavailable=o.roster.unavailable??[];
        const changed=expected && !choices.some(c=>c.name===pinned && c.digest===expected);
        if (changed) changedModels.set(k,pinned);
        const options=choices.map(({name})=>({label:name,value:name}));
        for (const name of unavailable)
          options.push({label:name+" · "+t("kenGoal.localUnavailable"),value:name,disabled:true});
        const missing=changed || !choices.some(c=>c.name===pinned);
        if (missing) options.unshift({label:pinned+" · "+t("kenGoal.reselect"),value:"",disabled:true});
        const select=companySelect(names[k],options,missing?"":pinned);
        label.append(select);
        box.append(label);
        modelFields.set(k,select);
      }
    }
  }
  if (o.status==="proposed" && !data.paused && !data.stale) {
    if (o.roles.includes("sales")) box.append(node("p",t("kenGoal.quoteDisclosure")));
    box.append(node("p",t(o.autoTeam?"kenGoal.runTeam":"kenGoal.execution")+" · "+(o.limit-o.calls.length)));
    let allow;
    if (o.roles.includes("research")) {
      if (o.autoTeam) allow=checkbox(box,t("kenGoal.read")+" · "+o.sourceUrl);
      else box.append(node("p","https://n8n.io/pricing/"));
      if (!o.autoTeam && o.roles.includes("marketing")) box.append(node("p",t("kenGoal.sameSnapshot")));
    }
    const confirmations=()=>Object.fromEntries([...changedModels]
      .filter(([k,pinned])=>modelFields.get(k).value===pinned)
      .map(([k,pinned])=>[k,o.roster.choices.find(c=>c.name===pinned)?.digest]));
    const approve=button(t("kenGoal.approve"),()=>launch("kenApprove",{model:o.model,limit:o.limit,
      ...(changedModels.size?{confirmedModels:confirmations()}:{}),
      ...(o.autoTeam?{publicResearch:!!allow?.checked,departmentModels:Object.fromEntries([...modelFields].map(([k,field])=>[k,field.value]))}:{})}));
    const updateApproval=()=>{approve.disabled=!!(allow && !allow.checked) || [...modelFields.values()].some(x=>!x.value);};
    if (allow) allow.onchange=updateApproval;
    for (const field of modelFields.values()) field.onchange=updateApproval;
    updateApproval();
  }
  for (const a of o.answers) {
    const item=node("details");
    item.append(node("summary",names[a.key]+" · "+a.source));
    if (a.reusedFrom && a.key==="research") item.append(node("p",t("kenGoal.policyReused")));
    if (a.film && !a.warnings?.length) {
      item.open=true;
      item.append(filmPlayer(a.film,t("kenGoal.play")));
    }
    if (a.key==="operations" && a.syntheticExamples && !a.warnings?.length)
      line(t("kenGoal.syntheticExamples"),a.syntheticExamples,item);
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
      if (a.warnings.includes("missing_citation")) {
        const source=(a.evidence?.url??o.sourceUrl)?.startsWith("https://support.google.com/youtube/")?"YouTube":"n8n";
        item.append(node("p",t("kenGoal.citation").replace("{source}",source)));
      }
      item.append(node("p",t("kenGoal.corrections")));
    }
    if (o.status==="review" && canRevise(o,a.key) && !data.paused && !data.stale) {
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

  }
  if (["review","accepted"].includes(o.status) && !data.paused && !data.stale &&
      o.answers.some(a=>a.film && !a.warnings?.length)) box.append(marginPanel(node,t,locale));
  if (o.autoTeam && (o.team || (o.advisory && !o.summary?.replaced?.length)) &&
      ["review","accepted"].includes(o.status) && !data.paused && !data.stale)
    box.append(roomPanel(o,{node,t,locale,names,scope,button,request,launch}));
  if (conversation && (!turnNumber || ready) && !needsClarification(o) && !data.paused && !data.stale) {
    const track=node("details");
    track.append(node("summary",t("kenGoal.trackDecision")),node("p",t("kenGoal.trackScope")));
    if (ready) line(t("kenGoal.owner"),chosen.question,track);
    line(t("kenGoal.answer"),ready?chosen.answer:o.summary.decision,track);
    const target=ready?{trackTurn:turnNumber}:{};
    button(t("kenGoal.confirmTracking"),()=>request("kenAccept",{...scope,...target,checkedFacts:true}),track);
    box.append(track);
  }
  if (!conversation && o.status==="review" && !data.paused && !data.stale) {
    const check=checkbox(box,t("checkedFacts"));
    check.disabled=needsClarification(o) || !!(o.advisory && o.summary?.replaced?.length);
    const accept=button(t("accept"),()=>request("kenAccept",{...scope,checkedFacts:check.checked}));
    accept.disabled=true;
    check.onchange=()=>{accept.disabled=check.disabled || !check.checked || o.answers.some(a=>a.warnings?.length);};
    button(t("reject"),()=>request("kenReject",scope));
  }
  if (o.status==="accepted" && !data.paused && !data.stale) {
    const panel=node("details"),last=o.measurements?.at(-1);
    panel.append(node("summary",t("kenGoal.measure")));
    for (const m of o.measurements??[]) {
      line(t("kenGoal.reported"),measurementSummary(m,t,locale)+" · "+t("kenGoal.gap")+" "+m.gap+" · "+m.source,panel);
    }
    const metric=companySelect(t("kenGoal.metric"),["views","leads","orders","tests"].map(value=>
      ({label:t("kenGoal."+value),value})),last?.metric??"views",!!last);
    const metricLabel=node("label",t("kenGoal.metric"));
    metricLabel.append(metric);
    panel.append(metricLabel);
    const field=(key,type)=>{
      const label=node("label",t("kenGoal."+key)),input=node("input");
      input.type=type;
      label.append(input);
      panel.append(label);
      return input;
    };
    const target=field("target","number"),actual=field("actual","number");
    const reach=field("reach","number"),hint=node("p",t("kenGoal.reachHint"));
    reach.min=0;
    panel.append(hint);
    const source=field("evidence","text");
    const exposure=()=>metric.value==="leads" && reach.value!==""?reach.valueAsNumber:undefined;
    source.maxLength=160;
    target.min=1;
    actual.min=0;
    if (last) {
      target.value=last.target;
      target.disabled=true;
    }
    const save=button(t("kenGoal.measure"),()=>request("kenMeasure",{...scope,metric:metric.value,target:target.valueAsNumber,
      actual:actual.valueAsNumber,source:source.value,confirmMeasurement:true,...(exposure()===undefined?{}:{reach:exposure()})}),panel);
    const validate=()=>{
      const leads=metric.value==="leads";
      reach.parentElement.hidden=hint.hidden=!leads;
      const conflict=leads && (reach.validity.badInput || !reach.checkValidity() ||
        (actual.value!=="" && !validReach(metric.value,actual.valueAsNumber,exposure())));
      hint.textContent=t(conflict?"kenGoal.reachConflict":"kenGoal.reachHint");
      save.disabled=conflict || !target.value || !actual.value || !source.value.trim() ||
        !target.checkValidity() || !actual.checkValidity() ||
        ![target.valueAsNumber,actual.valueAsNumber].every(Number.isSafeInteger);
    };
    panel.oninput=metric.onchange=validate;
    validate();
    box.append(panel);
    if (tracking || last) panel.open=true;
    if (last && !last.gap) box.append(node("p",t("kenGoal.targetMet")));
    if (needsReach(last)) box.append(node("p",t("kenGoal.holdForReach")));
    else if (last?.gap>0) {
      if (o.costReview?.estimate.estimatedSavingsPerOutcome<0) box.append(node("p",t("kenGoal.simplify")));
      const scopeNote=node("p");
      const priorNote=tracking?"kenGoal.adaptDirect":o.autoTeam && o.team && !o.missing?.length?"kenGoal.reuse":"kenGoal.scope";
      box.append(scopeNote);
      const picker=localModelPicker({node,t,api,initial:o.model});
      const field=node("label",t("kenGoal.installedModel"));
      field.append(picker.select);
      box.append(field,picker.refresh,picker.status);
      const adapt=button(t("kenGoal.adapt"),()=>{
        const model=picker.selected();
        if (!model) return;
        return launch("kenPlan",{autoTeam:true,goal:o.goal,followUp:o.id,model,
          ...(model!==o.model?{switchFrom:o.model}:{}),skill:o.skill?.digest??null});
      });
      const sync=()=>{
        const next=picker.selected();
        adapt.disabled=!next;
        scopeNote.textContent=next?t(next===o.model?priorNote:"kenGoal.scope"):"";
      };
      picker.select.addEventListener("input",sync);
      picker.select.addEventListener("change",sync);
      sync();
    }
  }
  if (o.status==="blocked") box.append(node("p",o.autoTeam && o.reason==="opc_research_failed"?
    t("kenGoal.verify")+" · "+o.sourceUrl:t(o.reason)||t("kenGoal.verify")));
  if (["running","planning"].includes(o.status)) {
    box.append(node("p",t("kenGoal.interrupted")));
    button(t("kenGoal.stop"),()=>request("kenStop",scope));
  } else {
    const discard=node("details");
    const archive=t(o.direct?"kenGoal.archiveChat":"kenGoal.archive");
    discard.append(node("summary",archive));
    button(archive,()=>request("kenDiscard",scope),discard);
    box.append(discard);
  }
  return box;
}
