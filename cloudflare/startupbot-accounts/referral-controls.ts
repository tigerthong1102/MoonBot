export const controlStyles = `
.ref-controls + .ref-controls { border-top:1px solid var(--line) }
.ref-controls summary { display:flex; align-items:center; gap:13px; padding:13px 18px; min-height:50px; cursor:pointer; font-weight:600; color:var(--ink) }
.ref-controls summary::-webkit-details-marker { display:none }
.ref-controls summary::after { content:"+"; margin-inline-start:auto; font-size:1.25rem }
.ref-controls[open] summary::after { content:"−" }
.ref-controls summary:focus-visible { outline:3px solid var(--focus); border-radius:18px }
.ref-control-body { display:grid; grid-template-columns:minmax(0,1fr); gap:13px; padding:0 21px 21px }
.ref-control-body .ref-control-body { padding:0 }
.ref-control-body p,.ref-control-body label { font-size:var(--detail); color:var(--muted) }
.ref-control-body code { display:block; background:var(--bg); padding:13px; border-radius:12px; font-size:var(--detail); user-select:all; white-space:pre-wrap }
.ref-control-body button { min-width:0; font-size:var(--detail) }
.ref-control-body input[type=checkbox] { width:18px; min-height:18px; height:18px; vertical-align:middle; margin-inline-end:8px }
.ref-control-body select { color:var(--ink); font:inherit; border:1px solid var(--control-line); background:var(--panel); border-radius:12px; padding:10px; min-height:48px }
.ref-team-row { display:flex; align-items:center; gap:13px; flex-wrap:wrap; padding-top:13px; border-top:1px solid var(--line) }
.ref-team-row small { flex-basis:100%; color:var(--muted) }
.ref-permissions { grid-column:1/-1; padding:8px 16px 12px; margin:4px 0; min-width:0; border:1px solid var(--line); border-radius:14px }
.ref-permissions legend { font-size:var(--detail); font-weight:600; padding-inline:6px }
.ref-permissions > div { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,19rem),1fr)); column-gap:21px }
.ref-permissions input { margin:0; accent-color:var(--accent); cursor:pointer }
.ref-permissions label:has(:disabled) { opacity:.7; cursor:default }
.ref-permissions label:has(:checked) { color:var(--ink) }
.ref-team-row button { margin-inline-start:auto; color:var(--danger) }
.ref-control-body :is([role=status],p):empty { display:none }
.ref-control-body label { display:flex; gap:8px; align-items:center; cursor:pointer; min-height:44px }
.ref-control-body input[type=checkbox] { flex:none }
@container (min-width:44rem) {
  .ref-control-body form { grid-template-columns:minmax(0,1.618fr) minmax(0,1fr) minmax(0,1fr); gap:13px }
  .ref-control-body .ref-picker { grid-column:2/4 }
  .ref-control-body form > button { grid-column:3 }
  .ref-control-body select { min-width:0; max-width:100% }
  .ref-control-body > button { justify-self:end; min-width:38.2% }
}
@media(max-width:620px) {
  .ref-control-body { padding:0 16px 16px }
  .ref-controls summary { padding-inline:16px }
}
`;

export const controlScript = String.raw`
function referralControls(panel,icon,title,again,renderControls,{keepPendingForm=false}={}) {
  const details=el("details",undefined,"ref-controls");
  const container=el("div",undefined,"ref-control-body");
  const result=el("p");
  result.setAttribute("role","status");
  const body=el("div",undefined,"ref-control-body");
  details.append(add(el("summary",title),refIcon(icon)),add(container,body,result));
  let busy=false;
  async function run(task) {
    if (busy || !details.open || !details.isConnected) return;
    busy=true;
    result.textContent="…";
    body.inert=true;
    try {
      await task(body);
      result.textContent="";
    } catch (e) {
      result.textContent=e.reauthenticate ? again : e.message;
    } finally {
      body.inert=false;
      busy=false;
      if (!details.open) body.replaceChildren();
    }
  }
  details.ontoggle=()=>{
    if (busy && keepPendingForm) return;
    body.replaceChildren();
    if (details.open) void run(root=>renderControls(root,run,result));
  };
  panel.append(details);
}

function keyControls(panel,request,l) {
  const text=l.staff;
  referralControls(panel,"key",text.api,text.again,async(root,run,result)=>{
    const act=async(action,options={})=>{
      const scope="aggregate";
      try { return await request({action,scope,...options}); }
      catch (e) {
        if (!e.refreshKey) throw e;
        return request({action:"key",scope});
      }
    };
    const draw=info=>{
      const hint=text.summary;
      const example=el("code","GET "+location.origin+"/admin/referrals/summary\nAuthorization: Bearer <API_KEY>\nX-Agent-Gate: <GATE_TOKEN>");
      example.dir="ltr";
      root.replaceChildren(el("p",hint),example);
      const permanent=text.never;
      if (info.active) {
        root.append(el("p",info.expires ? text.expires+" · "+new Date(info.expires).toLocaleString(panel.lang) : permanent));
        if (info.key) {
          const token=el("code",info.key);
          token.dir="ltr";
          token.tabIndex=0;
          const clear=()=>{
            token.textContent="";
            token.remove(); copy.remove(); notice.remove();
            window.removeEventListener("pagehide",clear);
          };
          const notice=el("p",text.once);
          const copy=button(text.copyKey,async()=>{
            try { await navigator.clipboard.writeText(token.textContent); result.textContent=l.copied; }
            catch { token.focus(); window.getSelection()?.selectAllChildren(token); result.textContent=l.copyFailed; }
          },"primary");
          root.append(notice,token,copy);
          setTimeout(clear,60000);
          window.addEventListener("pagehide",clear,{once:true});
        }
        root.append(button(text.revoke,()=>{
          if (window.confirm(text.confirm)) void run(async()=>draw(await act("revokeKey",{keyId:info.keyId})));
        }));
      } else {
        const never=el("input");
        never.type="checkbox";
        root.append(add(el("label"),never,document.createTextNode(permanent)));
        const expiry=el("p");
        const update=()=>{expiry.textContent=never.checked ? "" :
          text.expires+" · "+new Date(Date.now()+30*86400000).toLocaleDateString(panel.lang);};
        never.onchange=update;
        update();
        root.append(expiry,button(text.create,()=>run(async()=>{
          draw(await act("issueKey",{permanent:never.checked}));
        }),"primary"));
      }
    };
    draw(await act("key"));
  });
}

function teamControls(panel,request,text,isOwner,available) {
  referralControls(panel,"team",text.team,text.again,async(root,run)=>{
    const draw=({staff})=>{
      const email=el("input");
      email.type="email";
      email.required=true;
      email.maxLength=254;
      email.placeholder="name@startupbot.ai";
      email.autocomplete="off";
      email.dir="ltr";
      email.setAttribute("aria-label",text.email);
      const role=el("select");
      role.setAttribute("aria-label",text.level);
      for (const name of available.includes("totals") ? ["admin","mod"] : ["admin"]) {
        const option=el("option",text[name]);
        option.value=name;
        role.append(option);
      }
      const submit=el("button",text.grant,"primary");
      submit.type="submit";
      const choices=el("fieldset",undefined,"ref-permissions");
      const selected=()=>[...choices.querySelectorAll("input:checked")].map(input=>input.value);
      let saved=available;
      const renderPermissions=()=>{
        if (role.value==="mod") saved=selected();
        const options=role.value==="mod" ? ["totals"] : available;
        const grid=el("div");
        const inputs=new Map();
        const sync=()=>{
          const enabled=selected();
          for (const [name,input] of inputs) {
            const permitted=permissionRules[name].every(required=>enabled.includes(required));
            input.disabled=!permitted || role.value==="mod";
            if (!permitted) input.checked=false;
          }
          submit.disabled=!selected().length;
        };
        for (const name of options) {
          const box=el("input");
          box.type="checkbox";
          box.value=name;
          box.checked=role.value==="mod" || saved.includes(name);
          box.onchange=sync;
          inputs.set(name,box);
          grid.append(add(el("label"),box,document.createTextNode(text[name])));
        }
        choices.replaceChildren(el("legend",text.permissions),grid);
        sync();
      };
      role.onchange=renderPermissions;
      renderPermissions();
      const form=add(el("form"),email,add(el("div",undefined,"ref-picker"),role),choices,submit);
      const rules=text.rules;
      const note=text.note.replace("@startupbot.ai","\u2066@startupbot.ai\u2069");
      form.onsubmit=e=>{
        e.preventDefault();
        if (!/^[^@\s]+@startupbot\.ai$/i.test(email.value)) { email.focus(); email.setCustomValidity(note); email.reportValidity(); return; }
        const permissions=selected();
        if (!permissions.length) return;
        const summary=permissions.map(name=>text[name]).join(" · ");
        if (window.confirm(text[role.value]+" · "+email.value+"\n"+summary+"\n"+note)) void run(async()=>{
          try { draw(await request({action:"grant",email:email.value,role:role.value,permissions})); }
          catch(e) {
            if (e===staleOperation || e.reauthenticate) throw e;
            throw Error(text.check);
          }
        });
      };
      email.oninput=()=>email.setCustomValidity("");
      root.replaceChildren(el("p",rules),el("p",note),form);
      for (const item of staff) {
        const remove=button(text.remove,()=>{
          if (window.confirm(remove.textContent+" · "+item.email+"?")) void run(async()=>{
            draw(await request({action:"remove",grantId:item.grantId}));
          });
        });
        const scope=el("small",item.permissions.map(name=>text[name]).join(" · "));
        root.append(add(el("div",undefined,"ref-team-row"),el("bdi",item.email),
          el("strong",text[item.role]),...(isOwner || item.role==="mod" ? [remove] : []),scope));
      }
    };
    draw(await request({action:"team"}));
  });
}
`;
