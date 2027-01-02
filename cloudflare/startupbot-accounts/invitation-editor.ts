export const editorStyles = `
.ref-control-body .ref-edit-row { display:flex; align-items:center; flex-wrap:wrap; gap:8px }
.ref-edit-row button { width:auto; flex:1 1 9rem; min-height:44px; padding-inline:14px }
.ref-edit-picker { position:relative; flex:1 1 16rem; min-width:0; min-height:48px; display:flex; align-items:center; gap:12px; padding:10px 14px; border:1px solid var(--control-line); border-radius:12px; overflow-wrap:anywhere }
.ref-edit-picker::after { content:""; flex:none; width:7px; height:7px; border:solid currentColor; border-width:0 2px 2px 0; transform:translateY(-2px) rotate(45deg); margin-inline-start:auto }
.ref-edit-picker select { position:absolute; inset:0; width:100%; height:100%; opacity:0; cursor:pointer }
.ref-edit-picker:focus-within { outline:3px solid var(--focus); outline-offset:2px }
.ref-control-body textarea { width:100%; min-width:0; resize:vertical; padding:12px; border-radius:12px; background:var(--panel); border:1px solid var(--control-line); font:inherit; line-height:1.55; color:var(--ink) }
.ref-control-body textarea:focus-visible { outline:3px solid var(--focus); outline-offset:2px }
.ref-edit-preview { padding:16px; border-radius:12px; background:var(--bg); overflow-wrap:anywhere }
.ref-edit-preview strong { display:block; margin-top:6px; font-weight:500; color:var(--ink) }
.ref-edit-result { font-size:var(--detail); overflow-wrap:anywhere; scroll-margin-block:16px }
.ref-edit-result:empty { display:none }
.ref-edit-row small { margin-inline-start:auto; font-variant-numeric:tabular-nums; color:var(--muted) }
`;

export const editorScript = String.raw`
function invitationEditor(panel,request,staff,labels,language,setPublishing) {
  const [title,preview,publish,saved,reset,previous,conflict,invalid]=labels;
  const locale=dashboardLanguages.find(row=>row[0]===language)?.[1] || language;
  referralControls(panel,"mail",title+" · "+locale,staff.again,async(root,run,status)=>{
    const data=await request({action:"editCopy"});
    const drafts=new Map();
    const selector=el("select");
    const selected=el("span");
    selected.setAttribute("aria-hidden","true");
    const picker=add(el("div",undefined,"ref-edit-picker"),selected,selector);
    selector.setAttribute("aria-label",title);
    for (const [i,item] of data.fields.entries()) {
      const option=el("option",labels[8+i]);
      option.value=item.field;
      selector.append(option);
    }
    const area=el("textarea");
    area.rows=3;
    area.required=true;
    area.dir="auto";
    const counter=el("small");
    counter.dir="ltr";
    const hint=el("p");
    const sample=el("strong");
    sample.dir="auto";
    const feedback=el("output",undefined,"ref-edit-result");
    feedback.setAttribute("aria-live","polite");
    const resetButton=button(reset,()=>edit(item.fallback),"quiet");
    const undo=button(previous,()=>edit(item.previous),"quiet");
    async function submit() {
      await run(async()=>{
        setPublishing(true);
        try { await publishDraft(); }
        finally { setPublishing(false); }
      });
      const message=feedback.textContent ? feedback : status;
      if (message.textContent && message.isConnected && root.isConnected && document.hasFocus() && document.activeElement===document.body) {
        message.tabIndex=-1;
        message.focus({preventScroll:true});
        message.scrollIntoView?.({block:"nearest"});
      }
    }
    const save=button(publish,submit,"primary");
    async function publishDraft() {
      const value=area.value.trim();
      const response=await request({action:"publishCopy",field:item.field,revision:item.revision,value});
      if (response.issue) {
        feedback.textContent=response.issue==="conflict" ? conflict : invalid;
        return;
      }
      const next=response.fields.find(r=>r.field===item.field);
      if (!next || next.revision!==item.revision+1 || next.value!==value) {
        feedback.textContent=conflict;
        return;
      }
      Object.assign(item,next);
      drafts.delete(item.field);
      selectField();
      feedback.textContent=saved;
    }
    let item;
    function edit(value) {
      area.value=value;
      area.focus();
      redraw();
    }
    function selectField() {
      item=data.fields.find(row=>row.field===selector.value);
      area.maxLength=item.limit;
      selected.textContent=selector.selectedOptions[0].textContent;
      area.setAttribute("aria-label",selected.textContent);
      area.value=drafts.get(item.field) ?? item.value;
      hint.textContent=invalid+(item.token ? " · "+item.token : "");
      redraw();
    }
    function redraw() {
      drafts.set(item.field,area.value);
      const value=area.value.trim();
      counter.textContent=area.value.length+" / "+item.limit;
      const example={"{sender}":"alex@example.test","{friend}":"•••ex@example.test","{amount}":data.exampleAmount}[item.token];
      sample.textContent=example ? value.replace(item.token,()=>"\u2068"+example+"\u2069") : value;
      feedback.textContent="";
      resetButton.disabled=value===item.fallback;
      undo.disabled=item.previous===null || value===item.previous;
      save.disabled=!value || value===item.value || area.value.length>item.limit;
    }
    selector.onchange=selectField;
    area.oninput=redraw;
    root.append(add(el("div",undefined,"ref-edit-row"),picker,counter),area,hint,
      add(el("div",undefined,"ref-edit-preview"),el("small",preview),sample),
      add(el("div",undefined,"ref-edit-row"),undo,resetButton,save),feedback);
    selectField();
  },{keepPendingForm:true});
}
`;
