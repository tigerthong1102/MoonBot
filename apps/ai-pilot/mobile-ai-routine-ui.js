export function installAiRoutines({el,t,api,action,isBusy,owner,locale,status}) {
  const panel=el("aiRoutinePanel"), form=el("aiRoutineForm"), list=el("aiRoutineList");
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  const money=micros=>new Intl.NumberFormat(locale,{style:"currency",currency:"USD",maximumFractionDigits:6}).format(micros/1e6);
  const call=async(op,body)=>(await api("ai-routines/"+op,body)).json();
  let generation=0;
  const pendingStops=new Set();
  const visible=()=>panel.open && el("tools").open && !document.hidden;
  function clear() { generation++; list.replaceChildren(); form.reset();panel.open=false; }
  async function refresh() {
    const version=++generation,account=owner();
    list.replaceChildren();
    if (!visible() || !account) return;
    const {schedules,runs}=await call("list",{});
    if (!visible() || owner()!==account || generation!==version) return;
    for (const schedule of schedules) {
      const li=document.createElement("li");
      li.textContent=[schedule.prompt,schedule.time,schedule.timeZone,schedule.model,t("aiRemaining")+" "+schedule.remaining,t("aiExpiry")+" "+new Date(schedule.expires).toLocaleString(locale,{timeZone:schedule.timeZone})].join(" · ");
      const busy=runs.some(run=>run.routine===schedule.id && ["planned","reserved"].includes(run.status));
      if (schedule.active && (schedule.remaining>0 || busy)) {
        const stop=document.createElement("button");
        const key=JSON.stringify([account,schedule.id]);
        stop.type="button";stop.className="ui-button";stop.textContent=t("stop");
        stop.dataset.scheduleId=schedule.id;
        stop.disabled=pendingStops.has(key);
        stop.onclick=()=>{
          if (!visible() || generation!==version || account!==owner() || pendingStops.has(key)) return;
          if (isBusy()) { status(t("aiStopBusy")); return; }
          pendingStops.add(key);stop.disabled=true;
          return action(async()=>{
            if (!visible() || generation!==version || account!==owner()) return;
            await call("revoke",{id:schedule.id,version:schedule.version});await refresh();
          }).finally(()=>{
            pendingStops.delete(key);
            if (owner()===account) for (const button of list.querySelectorAll("button[data-schedule-id]")) {
              if (button.dataset.scheduleId===schedule.id) button.disabled=false;
            }
          });
        };
        li.append(" ",stop);
      } else li.append(" · ",t("aiScheduleEnded"));
      for (const run of runs.filter(run=>run.routine===schedule.id)) {
        const result=document.createElement("p");
        result.textContent=[new Date(run.due).toLocaleString(locale),t("aiState_"+run.status),run.output].filter(Boolean).join(" · ");
        li.append(result);
      }
      list.append(li);
    }
  }
  form.onsubmit=e=>{
    e.preventDefault();
    action(async()=>{
      const version=generation,account=owner();
      const input={prompt:el("aiPrompt").value.trim(),time:el("aiTime").value,timeZone:zone,runs:Number(el("aiRuns").value)};
      if (!input.prompt || !account || !visible()) return;
      const current=()=>version===generation && account===owner() && visible();
      const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify([account,input])));
      if (!current()) return;
      const key="startupbot-routine-"+Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("");
      const pendingId=localStorage.getItem(key);
      if (pendingId) {
        const {schedule}=await call("receipt",{id:pendingId});
        if (!current()) return;
        if (schedule) {
          localStorage.removeItem(key);
          await refresh();
          if (account===owner() && visible()) status(t("aiPriorConfirmed")+" · "+schedule.model+" · "+t("aiPerRun")+" "+money(schedule.cap));
          return;
        }
      }
      const id=pendingId || crypto.randomUUID();
      const quote=await call("quote",input);
      if (version!==generation || account!==owner() || !visible()) return;
      const message=[t("aiConsent"),input.prompt,input.time+" "+zone,quote.model,t("aiRuns")+" "+input.runs,
        t("aiPerRun")+" "+money(quote.perRunMicros),t("aiTotal")+" "+money(quote.totalMicros),t("aiFirst")+" "+new Date(quote.nextAt).toLocaleString(locale,{timeZone:zone}),t("aiExpiry")+" "+new Date(quote.expires).toLocaleString(locale,{timeZone:zone})].join("\n");
      if (!window.confirm(message) || !current()) return;
      localStorage.setItem(key,id);
      await call("enable",{...input,...quote,id,consent:"schedule-managed-ai"});
      localStorage.removeItem(key);
      if (account!==owner() || generation!==version) return;
      form.reset();await refresh();
    });
  };
  panel.ontoggle=()=>{if (visible()) refresh().catch(e=>status(e.message));else {generation++;list.replaceChildren();}};
  el("tools").addEventListener("toggle",()=>{if (!el("tools").open) clear();});
  document.addEventListener("visibilitychange",()=>{if (document.hidden) clear();});
  window.addEventListener("pagehide",clear);
  return clear;
}
