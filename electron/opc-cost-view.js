export function showEstimate(panel,review,{node,t,locale}) {
  const {inputs,estimate}=review;
  const f=new Intl.NumberFormat(locale==="vi"?"vi-VN":"en-US");
  const money=n=>f.format(n)+" "+inputs.unit;
  const line=(key,amount)=>panel.append(node("p",t("kenGoal."+key)+" · "+money(amount)));
  if (estimate.total===null) {
    line("subtotal",estimate.knownSubtotal);
    panel.append(node("p",t("kenGoal.unknownCosts")));
    return;
  }
  line("combined",estimate.total);
  if (estimate.perAccepted===null) return;
  line("perResult",estimate.perAccepted);
  if (estimate.manualCost===null) return;
  line("manualCost",estimate.manualCost);
  if (estimate.estimatedSavingsPerOutcome<0) panel.append(node("p",t("kenGoal.simplify")));
}

export function costPanel(data,opts) {
  const {node,t,button,scope,request,locale}=opts;
  const {objective:job,goalUsage:u}=data;
  const panel=node("details");
  panel.append(node("summary",t("kenGoal.acceptedCost")));
  const f=new Intl.NumberFormat(locale==="vi"?"vi-VN":"en-US");
  const counts=keys=>keys.map(key=>t("kenGoal."+key)+" "+f.format(u[key])).join(" · ");
  panel.append(node("p",t("kenGoal.compareScope")),
    node("p",counts(["accepted","rejected","failed","abandoned"])),
    node("p","Ollama · "+counts(["calls","input","output"])+" · "+f.format(u.ms)+" ms"),
    node("p",counts(["correctionsCount","reused"])));
  if (u.incomplete || u.unknown) panel.append(node("p",t("kenGoal.incompleteUsage")+" · "+u.unknown));
  const saved=job.costReview;
  const inputsBefore=saved?.inputs??job.previousCostReview?.inputs;
  if (saved) {
    panel.open=true;
    showEstimate(panel,saved,opts);
  }
  if (!saved && inputsBefore) panel.append(node("p",t("kenGoal.updateCosts")));
  if (data.stale || data.paused) return panel;
  const form=node("details");
  form.append(node("summary",t("kenGoal.enterCosts")),node("p",t("kenGoal.costScope")));
  const currency=node("label",t("kenGoal.moneyUnit")),unit=node("select");
  for (const id of ["VND","USD-cent"]) {
    const option=node("option",id);
    option.value=id;
    unit.append(option);
  }
  unit.value=inputsBefore?.unit??(locale==="vi"?"VND":"USD-cent");
  currency.append(unit);
  form.append(currency);
  const inputs=new Map();
  const add=(key,required,max)=>{
    const label=node("label",t("kenGoal."+key)),field=node("input");
    field.type="number";
    field.min=0;
    field.max=max;
    field.required=required;
    field.step=1;
    field.inputMode="numeric";
    field.autocomplete="off";
    field.value=String(inputsBefore?.[key]??"");
    label.append(field);
    form.append(label);
    inputs.set(key,field);
  };
  add("reviewMinutes",true,1000000);
  add("correctionMinutes",true,1000000);
  add("manualMinutesPerOutcome",false,1000000);
  add("hourlyRate",false,1000000000);
  for (const key of ["startupBotAllocation","aiSubscriptionAllocation","infrastructure","tools"])
    add(key,false,1000000000000);
  const save=button(t("kenGoal.calculate"),()=>request("kenCost",{...scope,unit:unit.value,
    ...Object.fromEntries([...inputs].map(([key,field])=>[key,field.value===""?null:field.valueAsNumber]))}),form);
  const validate=()=>{save.disabled=[...inputs.values()].some(field=>!field.checkValidity());};
  unit.onchange=()=>{
    for(const [key,field] of inputs) if (!key.includes("Minutes")) field.value="";
    validate();
  };
  form.oninput=validate;
  validate();
  panel.append(form);
  return panel;
}
