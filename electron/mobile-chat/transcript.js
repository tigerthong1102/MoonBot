import { compactAction } from "../../apps/ai-pilot/commercial/compact-action.js";
export function installTranscript({el,call,t,expire,locale}) {
  const panel = el("webHistory");
  const body = el("webHistoryRows");
  let timer, previous, generation = 0;
  function clear() {
    previous=undefined;
    generation++;
    clearTimeout(timer);
    body.replaceChildren();
  }
  function button(label,run,kind) {
    const item=document.createElement("button");
    item.type="button";
    item.className="ui-button";
    if (kind) compactAction(item,kind,label);
    else item.textContent=label;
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
        if (query.thread && page.title) {
          const title=document.createElement("strong");
          title.dir="auto";
          title.textContent=page.title;
          body.append(title);
        }
        if (query.thread) button(t("history"),()=>load());
        if (query.thread) button(t("openBrowser"),async()=>{
          try { await call("resumeTranscript",{thread:query.thread}); }
          catch { if (current()) body.textContent=t("unavailable"); }
        },"open");
        if (query.before) button(t("refresh"),()=>load({thread:query.thread}),"refresh");
        if (page.before) button(t("older"),()=>load({thread:query.thread,before:page.before}));
        for (const row of page.threads??[]) button(row.title,()=>load({thread:row.id}));
        if (page.threads?.length===0) body.textContent=t("noResults");
        for (const msg of page.messages??[]) {
          const line=document.createElement("p");
          line.className=msg.role==="user"?"web-user":"web-bot";
          line.dir="auto";
          const sender=msg.role==="user"?t("you"):msg.name;
          const time=Number.isFinite(msg.at)?new Date(msg.at).toLocaleString(locale):undefined;
          line.textContent=[sender,time,msg.text].filter(Boolean).join(" · ");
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
      button(t("refresh"),()=>load(query),"refresh");
    }
  }
  panel.ontoggle=()=>panel.open?load():clear();
  return ()=>{panel.open=false;clear();};
}
