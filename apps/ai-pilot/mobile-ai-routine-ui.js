export function installAiRoutines({el,t,api,action,owner,locale,status}) {
  const panel=el("aiRoutinePanel"), form=el("aiRoutineForm"), list=el("aiRoutineList");
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  const money=micros=>new Intl.NumberFormat(locale,{style:"currency",currency:"USD",maximumFractionDigits:6}).format(micros/1e6);
  const call=async(op,body)=>(await api("ai-routines/"+op,body)).json();
  let generation=0;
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
      const localDate=at=>new Date(at).toLocaleString(locale,{timeZone:schedule.timeZone});
      const details=[schedule.prompt,schedule.time,schedule.timeZone,schedule.model];
      if (Number.isSafeInteger(schedule.cap)) details.push(t("aiPerRun")+" "+money(schedule.cap));
      details.push(t("aiRemaining")+" "+schedule.remaining,t("aiExpiry")+" "+localDate(schedule.expires));
      li.textContent=details.join(" · ");
      const busy=schedule.pendingDispatch===true || runs.some(run=>run.routine===schedule.id && ["planned","reserved"].includes(run.status));
      if (schedule.active && (schedule.remaining>0 || busy)) {
        const stop=document.createElement("button");
        stop.type="button";stop.className="ui-button";stop.textContent=t("stop");
        stop.onclick=()=>action(async()=>{
          if (!visible() || generation!==version || account!==owner()) return;
          await call("revoke",{id:schedule.id,version:schedule.version});await refresh();
        });
        li.append(" ",stop);
      } else {
        li.append(" · ",t("aiScheduleEnded"));
        if (!schedule.active && schedule.remaining>0) {
          const review=document.createElement("button");
          review.type="button";review.className="ui-button";review.textContent=t("aiReview");
          review.onclick=()=>{
            if (!visible() || generation!==version || account!==owner()) return;
            prepare({prompt:schedule.prompt,time:schedule.time,timeZone:schedule.timeZone,runs:schedule.remaining});
          };
          li.append(" ",review);
        }
      }
      for (const run of runs.filter(run=>run.routine===schedule.id)) {
        const result=document.createElement("p");
        result.textContent=[localDate(run.due),t("aiState_"+run.status),run.status==="completed" && run.output].filter(Boolean).join(" · ");
        li.append(result);
      }
      list.append(li);
    }
  }
  form.onsubmit=e=>{
    e.preventDefault();
    prepare({prompt:el("aiPrompt").value.trim(),time:el("aiTime").value,timeZone:zone,runs:Number(el("aiRuns").value)});
  };
  function prepare(input) {
    action(async()=>{
      const version=generation,account=owner(),zone=input.timeZone;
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
      const quote=await call("quote",{...input,afterLogout:true});
      if (version!==generation || account!==owner() || !visible()) return;
      const message=[t("aiConsent"),input.prompt,input.time+" "+zone,quote.model,t("aiRuns")+" "+input.runs,
        t("aiPerRun")+" "+money(quote.perRunMicros),t("aiTotal")+" "+money(quote.totalMicros),t("aiFirst")+" "+new Date(quote.nextAt).toLocaleString(locale,{timeZone:zone}),t("aiExpiry")+" "+new Date(quote.expires).toLocaleString(locale,{timeZone:zone})].join("\n");
      if (!window.confirm(message) || !current()) return;
      localStorage.setItem(key,id);
      await call("enable",{...input,...quote,id,consent:"schedule-managed-ai-account"});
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
