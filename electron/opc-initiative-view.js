export function showTrial(round,parent,{t,node,line,locale}) {
  const amount=n=>n.toLocaleString(locale,{maximumSignificantDigits:16});
  const label=key=>t("kenGoal.lead."+key);
  const {plan,maker,review,result}=round;
  if (review?.verdict==="ready" && plan) {
    const report=node("section");
    report.dataset.kenDecision="";
    line(label("draft"),review.final,report);
    parent.append(report);
  }
  if (plan) {
    line(label("opportunity"),plan.opportunity,parent);
    const prior=round.previous?.result;
    const comparison=prior?
      [prior.metric,label("actual")+" "+amount(prior.actual),label("target")+" "+
        (prior.direction==="max"?"≤":"≥")+" "+amount(prior.target)].join(" · "):plan.test;
    line(label("experiment"),[plan.change,plan.tradeoff,comparison].join("\n"),parent);
    line(label("stop"),label(plan.stop),parent);
    line(plan.authorTitle,plan.assignment,parent);
    if (maker?.withheld) parent.append(node("p",label("withheld")));
    else if (maker) line(t("kenGoal.answer"),maker.work+"\n"+maker.assumption,parent);
    line(plan.auditTitle,plan.challenge,parent);
    if (review) {
      line(t("kenGoal.review"),review.risk+"\n"+review.check,parent);
      if (review.verdict!=="ready") parent.append(node("p",label("hold")));
    }
  }
  if (result) {
    line(result.metric,amount(result.actual)+" · "+(result.direction==="max"?"≤":"≥")+" "+amount(result.target)+" · "+result.source,parent);
    parent.append(node("p",label(result.stopNow?"end":result.met?"met":"miss")));
  }
}

export function initiativeView(data,{box,t,node,button,line,checkbox,launch,request,scope,locale,show}) {
  const job=data.objective,cycle=job.initiative;
  const renderRound=(round,parent)=>showTrial(round,parent,{t,node,line,locale});
  const label=key=>t("kenGoal.lead."+key);
  const archive=(round)=>{
    const earlier=node("details");
    earlier.append(node("summary",label("prior")));
    renderRound(round,earlier);
    box.append(earlier);
  };
  if (cycle.previous) archive(cycle.previous);
  if (job.skill) line(t("kenGoal.skills"),job.skill.name+" · "+job.skill.source);
  const owner=line(t("goalField"),job.goal);
  if (owner) owner.dataset.owner="";
  const tokens=job.calls.reduce((sum,c)=>sum+(Number.isSafeInteger(c.input)?c.input:0)+(Number.isSafeInteger(c.output)?c.output:0),0);
  box.append(node("p",job.model+" · "+job.calls.length+"/"+job.limit+" · "+tokens+" "+t("kenGoal.tokens")+" · "+t("kenGoal.localFee")));
  renderRound(cycle,box);
  const decision=box.querySelector(":scope > [data-ken-decision]");
  if (decision && owner) owner.before(decision);
  if (cycle.review || cycle.result) box.append(node("p",label("evidence")));
  if (["running","planning"].includes(job.status)) {
    box.append(node("p",t("kenGoal.interrupted")));
    button(t("kenGoal.stop"),()=>request("kenStop",scope));
    return box;
  }
  if (job.status==="blocked" && !cycle.review) box.append(node("p",job.reason && job.reason!=="opc_trial_hold"?t(job.reason)||t("kenGoal.verify"):label("hold")));
  if (["review","accepted"].includes(job.status) && !cycle.result && !data.paused && !data.stale) {
    const form=node("section");
    const reviewing=job.status==="review";
    if (reviewing) form.dataset.leadApproval="";
    else form.dataset.leadResult="";
    box.append(form);
    const prior=job.benchmark;
    function field(key,type,value,maxLength) {
      const row=node("label",label(key)),input=node("input");
      input.type=type;
      if (type==="number") input.step="any";
      if (maxLength) input.maxLength=maxLength;
      if (value!==undefined) {
        input.value=String(value);
        input.disabled=true;
      }
      row.append(input);
      form.append(row);
      return input;
    }
    const metric=field("metric","text",prior?.metric,80);
    const target=field("target","number",prior?.target);
    const lower=checkbox(form,label("lower"));
    lower.checked=prior?.direction==="max";
    lower.disabled=!!prior;
    const benchmark=()=>({metric:metric.value,target:target.valueAsNumber,direction:lower.checked?"max":"min"});
    const valid=input=>Number.isFinite(input.valueAsNumber) && Math.abs(input.valueAsNumber)<=Number.MAX_SAFE_INTEGER;
    if (reviewing) {
      if (!prior) metric.value=cycle.plan?.metric??"";
      const confirmed=checkbox(form,t("checkedFacts"));
      const approve=button(t("accept"),()=>request("kenAccept",{...scope,...benchmark(),checkedFacts:confirmed.checked}),form);
      form.oninput=confirmed.onchange=()=>{approve.disabled=!confirmed.checked || !metric.value.trim() || !valid(target);};
      form.oninput();
      button(t("reject"),()=>request("kenReject",scope),form);
    } else {
      const actual=field("actual","number");
      const source=field("source","text",undefined,160);
      const adjust=!cycle.previous && checkbox(form,label("adjust"));
      if (adjust) adjust.checked=true;
      const stopNow=checkbox(form,label("end")+(cycle.plan?" · "+label(cycle.plan.stop):""));
      stopNow.onchange=()=>{
        if (adjust) {
          adjust.disabled=stopNow.checked;
          if (stopNow.checked) adjust.checked=false;
        }
      };
      const record=button(label("record"),()=>launch("kenReport",{...benchmark(),
        actual:actual.valueAsNumber,source:source.value,confirmMeasurement:true,
        stopNow:stopNow.checked,adjust:!stopNow.checked && !!adjust?.checked}),form);
      form.oninput=()=>{record.disabled=!source.value.trim() || !valid(actual);};
      form.oninput();
    }
  }
  if (job.status==="blocked" && !data.stale && !data.paused && show) {
    box.append(node("p",label("clarify")));
    button(label("revise"),()=>request("kenDiscard",scope,saved=>{
      const same=saved.id===data.id && saved.revision===data.revision+1 &&
        saved.profile.updatedAt===data.profile.updatedAt && !saved.objective;
      show(saved,same?{goal:job.goal,model:job.model,roles:[],skipSkill:!job.skill}:undefined);
    }));
  }
  button(t("kenGoal.archive"),()=>request("kenDiscard",scope));
  return box;
}
