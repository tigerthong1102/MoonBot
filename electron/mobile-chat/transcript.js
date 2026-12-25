export function installTranscript({el,call,t,expire}) {
  const panel = el("webHistory");
  const body = el("webHistoryRows");
  let timer, previous, generation = 0;
  function clear() {
    previous=undefined;
    generation++;
    clearTimeout(timer);
    body.replaceChildren();
  }
  function button(label,run) {
    const item=document.createElement("button");
    item.type="button";
    item.className="ui-button";
    item.textContent=label;
    item.onclick=run;
    body.append(item);
  }
  async function load(query={},background=false) {
    clearTimeout(timer);
    const version=++generation;
    const current=()=>panel.open && generation===version;
    if (!background) body.textContent=t("loading");
    try {
      const page=await call("transcript",query);
      if (!current()) return;
      const signature=JSON.stringify([query,page]);
      if (!background || previous!==signature) {
        body.replaceChildren();
        if (query.thread) button(t("history"),()=>load());
        if (query.thread) button(t("openBrowser"),async()=>{
          try { await call("resumeTranscript",{thread:query.thread}); }
          catch { if (current()) body.textContent=t("unavailable"); }
        });
        if (query.before) button(t("refresh"),()=>load({thread:query.thread}));
        if (page.before) button(t("older"),()=>load({thread:query.thread,before:page.before}));
        for (const row of page.threads??[]) button(row.title,()=>load({thread:row.id}));
        if (page.threads?.length===0) body.textContent=t("noResults");
        for (const msg of page.messages??[]) {
          const line=document.createElement("p");
          line.className=msg.role==="user"?"web-user":"web-bot";
          line.dir="auto";
          line.textContent=(msg.name?msg.name+" · ":"")+msg.text;
          body.append(line);
          for (const photo of msg.photos??[]) {
            const {jpeg}=await call("transcript",{photo});
            if (!current()) return;
            const img=document.createElement("img");
            img.alt=t("history");
            img.src="data:image/jpeg;base64,"+jpeg;
            line.append(img);
          }
        }
        previous=signature;
      }
      if (!query.before) timer=setTimeout(()=>load(query,true),15000);
    } catch (e) {
      if (!current()) return;
      if (e.message==="expired") return expire();
      body.textContent=t("unavailable");
      button(t("refresh"),()=>load(query));
    }
  }
  panel.ontoggle=()=>panel.open?load():clear();
  return ()=>{panel.open=false;clear();};
}
