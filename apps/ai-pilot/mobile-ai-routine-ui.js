export function installAiRoutines({el,t,api,action,owner,locale,status}) {
  const panel=el("aiRoutinePanel"), form=el("aiRoutineForm"), list=el("aiRoutineList");
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  const money=micros=>new Intl.NumberFormat(locale,{style:"currency",currency:"USD",maximumFractionDigits:6}).format(micros/1e6);
  const call=async(op,body)=>(await api("ai-routines/"+op,body)).json();
  let generation=0, pending;
  const visible=()=>panel.open && el("tools").open && !document.hidden;
  function clear() { generation++; pending=undefined; list.replaceChildren(); form.reset();panel.open=false; }
  async function refresh() {
    const version=++generation,account=owner();
    list.replaceChildren();
    if (!visible() || !account) return;
    const {schedules}=await call("list",{});
    if (!visible() || owner()!==account || generation!==version) return;
    for (const schedule of schedules) {
      const li=document.createElement("li");
      li.textContent=[schedule.prompt,schedule.time,schedule.timeZone,schedule.model].join(" · ");
      if (schedule.active && schedule.expires>Date.now()) {
        const stop=document.createElement("button");
        stop.type="button";stop.className="ui-button";stop.textContent=t("stop");
        stop.onclick=()=>action(async()=>{
          if (!visible() || generation!==version || account!==owner()) return;
          await call("revoke",{id:schedule.id,version:schedule.version});await refresh();
        });
        li.append(" ",stop);
      } else li.append(" · ",t("aiScheduleEnded"));
      list.append(li);
    }
  }
  form.onsubmit=e=>{
    e.preventDefault();
    action(async()=>{
      const version=generation,account=owner();
      const input={prompt:el("aiPrompt").value.trim(),time:el("aiTime").value,timeZone:zone,runs:Number(el("aiRuns").value)};
      if (!input.prompt || !account || !visible()) return;
      const quote=await call("quote",input);
      if (version!==generation || account!==owner() || !visible()) return;
      const message=[t("aiConsent"),input.prompt,input.time+" "+zone,quote.model,t("aiRuns")+" "+input.runs,
        t("aiPerRun")+" "+money(quote.perRunMicros),t("aiTotal")+" "+money(quote.totalMicros)].join("\n");
      if (!window.confirm(message)) return;
      const fingerprint=JSON.stringify([input,quote.model,quote.perRunMicros,quote.totalMicros]);
      if (pending?.fingerprint!==fingerprint) pending={fingerprint,id:crypto.randomUUID()};
      await call("enable",{...input,...quote,id:pending.id,consent:"schedule-managed-ai"});
      if (account!==owner() || generation!==version) return;
      pending=undefined;form.reset();await refresh();
    });
  };
  panel.ontoggle=()=>{if (visible()) refresh().catch(e=>status(e.message));else {generation++;list.replaceChildren();}};
  el("tools").addEventListener("toggle",()=>{if (!el("tools").open) clear();});
  document.addEventListener("visibilitychange",()=>{if (document.hidden) clear();});
  window.addEventListener("pagehide",clear);
  return clear;
}
