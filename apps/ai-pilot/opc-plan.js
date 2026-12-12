export function clientLimit(max,device) {
  if (!max) return 0;
  if (device?.connection?.saveData || ["slow-2g","2g","3g"].includes(device?.connection?.effectiveType) ||
      device?.deviceMemory<=2 || device?.hardwareConcurrency<=2) return 1;
  return Math.min(5,max,Math.max(1,(device?.hardwareConcurrency ?? 3)-1));
}

export async function runPlan(data,{step,progress,current,device}) {
  const queue = [...data.remaining];
  const width = Math.min(queue.length,clientLimit(data.workLimit,device));
  if (!width) throw Object.assign(new Error("No capacity"),{code:"opc_busy"});
  let failure,done = data.plan.kinds.length-queue.length;
  progress(done);
  async function lane() {
    while (!failure && current() && queue.length) {
      const kind = queue.shift();
      try {
        const result = await step({action:"work",id:data.id,plan:data.plan.id,kind});
        if (result.kind!==kind) throw new Error("Unconfirmed work");
        if (current()) progress(++done);
      } catch (error) { failure = error; }
    }
  }
  await Promise.all(Array.from({length:width},lane));
  if (failure) throw failure;
}

export function workControls(data,{node,button,t,request,start}) {
  const {id,revision,plan,remaining,tasks,profile}=data;
  const box = node("details");
  if (plan && remaining.length) {
    box.open = true;
    box.append(node("summary",t("pendingWork")+" · "+remaining.length),
      node("p",remaining.map(t).join(" · ")),node("p",t("workCost")));
    if (!data.stale && !data.paused) box.append(button("continueWork",()=>start(data)));
    box.append(button("cancelWork",()=>request("cancelPlan",{id,plan:plan.id})));
    return box;
  }
  if (data.paused || data.stale) return null;
  const available = ["brief","sales","cash","marketing","week"].filter(kind=>!tasks.some(task=>task.kind===kind));
  const enabled = kind=>kind==="cash" ? !!profile.cash : kind!=="sales" || !!(profile.customer && profile.question && profile.consent);
  if (available.filter(enabled).length<2) return null;
  box.append(node("summary",t("planWork")),node("p",t("workCost")));
  const selected = [];
  const launch = button("startWork",()=>{
    const kinds = selected.filter(item=>item.check.checked).map(item=>item.kind);
    if (kinds.length) request("plan",{id,revision,kinds,limitMicros:0,confirm:id},start);
  });
  for (const kind of available) {
    const label = node("label",t(kind));
    const check = node("input");
    check.type = "checkbox";
    check.disabled = !enabled(kind);
    check.checked = !check.disabled;
    if (check.disabled) label.append(node("span"," · "+t(kind==="cash" ? "cashPair":"opc_input_required")));
    else selected.push({kind,check});
    check.onchange = ()=>{launch.disabled=!selected.some(item=>item.check.checked);};
    label.prepend(check);
    box.append(label);
  }
  box.append(launch);
  return box;
}
