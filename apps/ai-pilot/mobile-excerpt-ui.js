function originalOffset(text,offset) {
  let original=0;
  for (let visible=0;visible<offset;visible++) {
    if (text[original]==="\r" && text[original+1]==="\n") original++;
    original++;
  }
  return original;
}
export function installExcerpts({el,t,api,action,owner,conversation,status}) {
  const panel=el("excerptPanel"),list=el("excerptList"),dialog=el("excerptDialog");
  const content=el("excerptContent"),confirm=el("excerptConfirm"),label=el("excerptTitle");
  let generation=0,dialogGeneration=0,citation,selection;
  function close() {
    dialogGeneration++;
    citation=selection=undefined;
    if (dialog.open) dialog.close();
    content.value=label.textContent="";
    confirm.onclick=null;
  }
  function clear() { generation++; close(); panel.open=false; list.replaceChildren(); }
  const request=async(operation,body)=> (await api("excerpts/"+operation,body)).json();
  function button(text,work) {
    const node=document.createElement("button");
    node.type="button";
    node.className="ui-button";
    node.textContent=text;
    node.onclick=()=>action(work);
    return node;
  }
  async function refresh() {
    const account=owner(),current=++generation;
    const {items,revision}=await request("list",{});
    if (!account || account!==owner() || current!==generation || !panel.open) return;
    if (citation && !items.some(item=>item.id===citation)) close();
    list.replaceChildren();
    for (const item of items) {
      const li=document.createElement("li"),quote=document.createElement("blockquote");
      quote.textContent=item.quote;
      li.append(quote,button(item.title+" · "+t(item.part==="prompt"?"you":"bot"),async()=>{
        if (current!==generation || account!==owner()) return;
        const cited=await request("citation",{id:item.id});
        if (current!==generation || account!==owner()) return;
        citation=cited.id;
        label.textContent=cited.title;
        content.value=cited.content;
        confirm.hidden=true;
        dialog.showModal();
        content.focus();
        content.setSelectionRange(...[cited.start,cited.end].map(offset=>cited.content.slice(0,offset).replace(/\r\n/g,"\n").length));
      }),button(t("forgetExcerpt"),async()=>{
        if (current!==generation || account!==owner()) return;
        try {await request("forget",{id:item.id,revision});}
        finally {if (account===owner() && panel.open) await refresh();}
      }));
      list.append(li);
    }
    if (!items.length) list.textContent=t("noExcerpts");
  }
  function attach(node,turn,part) {
    const account=owner(),thread=conversation();
    if (!account || !thread || !["complete","limited"].includes(turn.state) || !turn[part]) return;
    const source={thread,turn:turn.id,part};
    const current=()=>account===owner() && thread===conversation();
    node.parentElement.append(button(t("selectExcerpt"),async()=>{
      if (!current() || !node.isConnected) return;
      const opening=dialogGeneration;
      const data=await request("prepare",source);
      if (!current() || opening!==dialogGeneration || document.hidden || !node.isConnected) return;
      close();
      const ticket=dialogGeneration;
      selection={source,instance:data.instance,fingerprint:data.fingerprint};
      label.textContent=t("selectExcerptRange");
      content.value=data.content;
      confirm.hidden=false;
      confirm.onclick=()=>action(async()=>{
        if (ticket!==dialogGeneration || !current()) {close();return;}
        const start=originalOffset(data.content,content.selectionStart),end=originalOffset(data.content,content.selectionEnd);
        if (start===end || end-start>2000) {label.textContent=t("invalid_excerpt");return;}
        try {
          await request("save",{...source,instance:data.instance,fingerprint:data.fingerprint,revision:data.revision,start,end,consent:"save-selected-excerpt"});
        } finally {close();}
        if (!current()) return;
        status(t("excerptSaved"));
        if (panel.open) await refresh();
      });
      dialog.showModal();
      content.focus();
      content.setSelectionRange(0,0);
    }));
  }
  async function sync() {
    const ticket=dialogGeneration,account=owner();
    try {
      if (selection) {
        const snapshot=selection;
        const current=await request("prepare",snapshot.source);
        if (ticket===dialogGeneration && (snapshot.instance!==current.instance || snapshot.fingerprint!==current.fingerprint)) close();
      }
      if (panel.open && account===owner()) await refresh();
    } catch (error) {
      if (account===owner() && ticket===dialogGeneration) clear();
      throw error;
    }
  }
  el("tools").addEventListener("toggle",()=>{if (!el("tools").open) clear();});
  document.addEventListener("visibilitychange",()=>{if (document.hidden) clear();});
  panel.ontoggle=()=>{if (panel.open) action(refresh);else list.replaceChildren();};
  el("excerptClose").onclick=close;
  dialog.oncancel=()=>close();
  window.addEventListener("pagehide",clear);
  return {attach,clear,sync};
}
