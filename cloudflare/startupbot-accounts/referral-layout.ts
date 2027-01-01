export const layoutScript = String.raw`
function refIcon(name) {
  const paths={
    close:"M6 6l12 12 M18 6L6 18",
    search:"M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6",
    visits:"M10 14l4-4 M9 7l2-2a5 5 0 0 1 7 7l-2 2 M15 17l-2 2a5 5 0 0 1-7-7l2-2",
    joins:"M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M2 20v-2c0-5 11-6 13-1v3 M16 10l2 2 4-5",
    mail:"M3 6q0-2 2-2h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2Z M3 6l9 7 9-7",
    paid:"M3 6q0-2 2-2h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2Z M3 9h18 M7 15h3",
    globe:"M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M3 12h18 M12 3q-8 9 0 18 8-9 0-18",
    team:"M12 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M2 20c0-8 12-8 12 0 M16 5a3 3 0 0 1 0 6 M17 15q5 0 5 5",
    key:"M13 4a5 5 0 1 1 1 9l-3 3H8v3H5v2H2v-5l9-9a5 5 0 0 1 2-3 M16 7h.5",
    copy:"M9 8h10q1 0 1 1v11H9Z M5 15H3V3h11v2",
    check:"M5 12l4 4L19 6",
    rank:"M4 20v-8h5v8 M9 20V4h6v16 M15 10h5v10 M2 20h20",
    user:"M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M4 20c0-8 16-8 16 0",
  };
  const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
  const path=document.createElementNS(svg.namespaceURI,"path");
  svg.setAttribute("aria-hidden","true");
  svg.setAttribute("viewBox","0 0 24 24");
  path.setAttribute("d",paths[name]);
  svg.append(path);
  return add(el("span",undefined,"ref-icon ref-icon-"+name),svg);
}
function refFeedback(action,status,message) {
  if (!action.isConnected) return;
  status.textContent=message;
  const bounds=action.getBoundingClientRect();
  if (bounds.top<window.innerHeight && bounds.bottom>0) {
    status.scrollIntoView({block:"nearest",inline:"nearest"});
  }
}
function refLinkCopyButton(link,l,status,select) {
  let pending=false,timer;
  const action=button("",async()=>{
    if (pending) return;
    pending=true;
    clearTimeout(timer);
    status.textContent="";
    action.replaceChildren(refIcon("copy"));
    try {
      await navigator.clipboard.writeText(link);
      if (!action.isConnected) return;
      action.replaceChildren(refIcon("check"));
    } catch {
      if (!action.isConnected) return;
      select?.();
      refFeedback(action,status,l.copyFailed);
      return;
    } finally { pending=false; }
    refFeedback(action,status,l.copied);
    timer=setTimeout(()=>{
      action.replaceChildren(refIcon("copy"));
      status.textContent="";
    },3000);
  },"primary ref-copy");
  action.title=l.copy;
  action.setAttribute("aria-label",l.copy);
  action.append(refIcon("copy"));
  return action;
}
function refClose(label,handler,style="secondary ref-switch ref-dismiss") {
  const action=button("",handler,style);
  action.title=label;
  action.setAttribute("aria-label",label);
  action.append(refIcon("close"));
  return action;
}
function directoryHeader(l,{query,draft},identify,submit) {
  const header=el("div",undefined,"ref-find");
  const search=el("input");
  search.type="search";
  search.value=draft ?? query;
  search.maxLength=254;
  search.autocomplete="off";
  search.spellcheck=false;
  const caption=identify ? l.staff.search : l.staff.searchCode;
  const label=el("label",caption);
  search.id="ref-directory-search";
  label.htmlFor=search.id;
  const form=el("form");
  const run=el("button");
  run.type="submit";
  run.title=caption;
  run.setAttribute("aria-label",caption);
  run.append(refIcon("search"));
  form.onsubmit=e=>{e.preventDefault();submit(search.value.trim());};
  form.append(search,run);
  if (query) form.append(refClose(l.staff.all,()=>submit(""),"quiet ref-clear"));
  header.append(add(el("h2",l.leaderboard),refIcon("rank")),add(el("div",undefined,"ref-lookup"),label,form));
  return header;
}
function countryList(rows,l,tag) {
  const section=el("section",undefined,"ref-regions");
  section.append(add(el("h2",l.staff.countries),refIcon("globe")));
  if (!rows.length) return add(section,el("p",l.joins+" · "+(0).toLocaleString(tag),"muted ref-empty"));
  const total=rows.reduce((sum,row)=>sum+row.joins,0);
  const names=typeof Intl.DisplayNames==="function" ? new Intl.DisplayNames([tag,"en"],{type:"region"}) : null;
  const percent=new Intl.NumberFormat(tag,{style:"percent",maximumFractionDigits:1});
  const ul=el("ul");
  for (const {country,joins} of rows) {
    const flag=country ? el("span",String.fromCodePoint(...[...country].map(c=>127397+c.charCodeAt(0))),"ref-flag") : refIcon("globe");
    flag.setAttribute("aria-hidden","true");
    const name=country ? names?.of(country) || country : l.staff.unknown;
    const share=el("progress");
    share.max=total;
    share.value=joins;
    share.setAttribute("aria-hidden","true");
    const item=add(el("li"),flag,el("bdi",name),el("strong",joins.toLocaleString(tag)),el("small",percent.format(joins/total)),share);
    ul.append(item);
  }
  section.append(ul);
  if (rows.length>5) {
    ul.dataset.expanded="false";
    const more=button(l.more,()=>{
      ul.dataset.expanded=ul.dataset.expanded==="false" ? "true":"false";
      more.setAttribute("aria-expanded",ul.dataset.expanded);
      more.textContent=ul.dataset.expanded==="true" ? l.back:l.more;
    },"quiet");
    more.setAttribute("aria-expanded","false");
    section.append(more);
  }
  return section;
}
`;


export const layoutStyles = `
body > header { border-bottom:1px solid var(--line) }
body > header [hidden] { display:none }
.ref-locale { display:flex; align-items:center; gap:6px; position:relative; font-size:var(--detail); color:var(--accent) }
.ref-locale .ref-icon { pointer-events:none; position:absolute; inset-inline-start:6px }
.ref-locale select { appearance:none; background:transparent; color:inherit; border:none; font:inherit; font-weight:600;
  padding-block:0; padding-inline:32px 4px; cursor:pointer; field-sizing:content; max-width:10rem; min-height:44px }
.ref-locale select:focus-visible { outline:3px solid var(--focus); border-radius:12px }
body > header .mark { width:36px; height:36px }
body > header .lang { font-size:var(--detail); color:var(--accent); font-weight:600 }
body:not([data-view=referrals]) .intro { text-align:center }
body:not([data-view=referrals]) .intro p { font-size:var(--detail) }
body:not([data-view=referrals]) .panel h2 { font-size:1.25rem; letter-spacing:-.025em }
body:not([data-view=referrals]) .links { justify-content:center; gap:0 8px; font-size:var(--detail) }
body:not([data-view=referrals]) .links button { color:var(--accent) }
body:not([data-view=referrals]) .field { gap:7px; font-size:var(--detail); font-weight:600 }
body:not([data-view=referrals]) .field input { font-weight:400 }
body:not([data-view=referrals]) .invitation-field { font-weight:400 }
body[data-view=account] .links { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px }
body[data-view=account] .links .quiet { background:var(--bg); border-radius:12px }
body[data-view=account] .links .quiet:hover { background:var(--soft) }
body[data-view=challengeTotp] .intro:has(.ref-dismiss) { text-align:start; overflow-wrap:anywhere }
body[data-view=challengeTotp] .intro:has(.ref-dismiss) h1,
main:has(.referrals) .intro h1 { margin:0 }
body[data-view=challengeTotp] .intro:has(.ref-dismiss),
main:has(.referrals) .intro { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:4px 16px; align-items:center }
main:has(.referrals) #subtitle { grid-column:1; display:flex; gap:8px; align-items:center; flex-wrap:wrap; font-size:var(--detail) }
.ref-switch.ref-dismiss { grid-area:1/2/3/3; display:inline-flex; align-items:center; justify-content:center; width:44px; height:44px; min-width:44px; min-height:44px; padding:0; border-radius:50% }
.ref-switch { grid-area:1/2/3/3; font-size:var(--detail); color:var(--accent); border:1px solid var(--line); background:var(--panel); max-width:19rem }
.ref-role { background:var(--soft); color:var(--accent); border-radius:8px; padding:2px 8px; font-size:.8125rem; font-weight:600 }
.referrals { --gutter:20px; --space:16px }
.referrals h2 { font-size:1.0625rem; font-weight:650; letter-spacing:-.022em; display:flex; gap:10px; align-items:center }
.ref-icon { display:inline-grid; place-items:center; color:var(--accent); flex:none; width:20px; height:20px; order:-1 }
.ref-icon svg { display:block; width:20px; height:20px; stroke:currentColor; fill:none; stroke-width:1.8; stroke-linecap:round; stroke-linejoin:round }
.ref-pair { display:grid; grid-template-columns:minmax(0,1fr); gap:var(--space); align-items:start }
.ref-pair:empty,.ref-nav:empty { display:none }
@container (width < 52rem) {
  .ref-side { display:contents }
  .ref-regions { order:-1 }
}
@container (min-width:52rem) {
  .ref-pair:has(> :nth-child(2)) { grid-template-columns:minmax(0,1.618fr) minmax(0,1fr) }
}
.ref-metrics { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); padding:20px 0;
  background:linear-gradient(112deg,color-mix(in srgb,var(--soft) 60%,var(--panel)),var(--panel) 68%) }
.ref-metrics > div { display:grid; align-content:end; column-gap:13px; grid-template-columns:auto minmax(0,1fr); padding-inline:var(--gutter) }
.ref-metrics > div+div { border-inline-start:1px solid var(--line) }
.ref-metrics .ref-icon,.ref-tools .ref-icon,.ref-icon-user { width:38px; height:38px; background:var(--soft); border-radius:12px }
.ref-metrics .ref-icon { grid-row:1/3; align-self:center }
.ref-metrics .ref-icon-visits { background:#375df0; color:white; box-shadow:0 3px 8px #375df028 }
.ref-metrics .ref-icon-joins,.ref-icon-team { background:var(--confirmed-bg); color:var(--confirmed) }
.ref-metrics :is(.ref-icon-mail,.ref-icon-paid) { background:#ebe6ff; color:#5e3cba }
.ref-metrics strong { grid-column:2; font-size:clamp(1.5rem,3vw,1.875rem); font-weight:650; letter-spacing:-.035em; line-height:1.22; font-variant-numeric:tabular-nums }
.ref-list { padding-inline:var(--gutter) }
.ref-dir-head,.ref-directory { display:grid; gap:10px; align-items:center; grid-template-columns:minmax(0,2fr) minmax(0,.8fr) minmax(0,1.17fr) minmax(0,1.08fr) }
.ref-dir-head { hyphens:auto; padding-block:15px; font-weight:550 }
.ref-dir-head span:not(:first-child) { text-align:end }
.ref-directory { padding-block:10px }
.ref-directory .ref-identity { padding:4px 0; border-radius:8px; display:flex; min-width:0; text-align:start; gap:10px; align-items:center }
.ref-directory .ref-identity span:last-child { min-width:0; display:grid; gap:2px; font-variant-numeric:tabular-nums }
.ref-directory .ref-identity bdi:first-child { color:var(--ink); font-weight:600; font-size:var(--detail) }
.ref-directory .ref-identity bdi:last-child { color:var(--accent); font-size:.8125rem; letter-spacing:.03em }
.ref-directory > .ref-stat { align-items:end; font-variant-numeric:tabular-nums }
.ref-directory > .ref-stat bdi { flex-shrink:0; max-width:100% }
.ref-directory > .ref-stat span { position:absolute; width:1px; height:1px; clip-path:inset(50%); overflow:hidden }
.ref-directory button.ref-identity:hover bdi:first-child { color:var(--accent); text-decoration:underline }
.ref-side { display:grid; gap:var(--space); min-width:0 }
.ref-find { display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; padding:16px 0 0 }
.ref-lookup { display:grid; grid-template-columns:minmax(0,1fr); gap:6px; flex:1 1 18rem; min-width:0; max-width:24rem }
.ref-lookup label { color:var(--muted); font-size:var(--detail); overflow-wrap:anywhere }
.ref-find form { display:flex; gap:0; align-items:center; background:var(--bg);
  border:1px solid var(--control-line); border-radius:12px; min-width:0 }
.ref-find form:focus-within { border-color:var(--accent) }
.ref-find input { min-width:0; font-size:1rem; flex:1; background:none; border:none; padding:8px 0; min-height:44px }
.ref-find input::-webkit-search-cancel-button { display:none }
body:is([data-view=referrals],[data-view=challengeTotp]) .quiet { min-width:44px }
.ref-find button { color:var(--accent); display:grid; place-items:center; min-width:44px; min-height:44px; padding:0; border:0; background:none }
.ref-find button:focus-visible { outline-offset:-3px }
.ref-find button[type=submit] { order:-1 }
.ref-directory .ref-rank { min-width:32px; height:32px; border-radius:16px; display:grid; place-items:center;
  background:var(--soft); color:var(--accent); padding-inline:5px; font-weight:600; font-variant-numeric:tabular-nums }
.ref-top .ref-dir-head { padding-top:13px }
.ref-regions { padding:var(--gutter) }
.ref-regions ul { margin:16px 0 0; list-style:none; padding:0; max-height:28rem; overflow-y:auto }
.ref-regions li { display:grid; align-items:center; gap:6px 10px; grid-template-columns:24px minmax(0,1fr) auto minmax(3.5rem,auto); font-size:var(--detail) }
.ref-regions li+li { margin-top:13px }
.ref-regions li > :is(strong,small) { text-align:end; font-variant-numeric:tabular-nums }
.ref-regions .ref-flag { font-size:1.2rem; line-height:1.1 }
.ref-regions progress { grid-column:2/-1; height:5px; width:100%; appearance:none; border:0; background:var(--soft); border-radius:6px; overflow:hidden }
.ref-regions progress::-webkit-progress-bar { background:var(--soft) }
.ref-regions progress::-webkit-progress-value { background:var(--action); border-radius:6px }
.ref-regions progress::-moz-progress-bar { background:var(--action); border-radius:6px }
.ref-regions [data-expanded=false] li:nth-child(n+6) { display:none }
.ref-regions .quiet { width:100%; padding-bottom:0; color:var(--accent); font-size:var(--detail) }
.ref-picker { display:grid; align-items:center; min-width:0 }
.ref-picker select { width:100%; min-width:0; appearance:none; padding-inline-end:36px }
.ref-picker::after { content:""; position:relative; width:7px; height:7px; border-inline-end:2px solid; border-bottom:2px solid;
  transform:rotate(45deg); margin:-4px 16px 0; justify-self:end; pointer-events:none; color:var(--muted) }
.ref-picker:dir(rtl)::after { transform:rotate(-45deg) }
.ref-picker::after,.ref-picker select { grid-area:1/1 }
.ref-control-body input[type=email] { min-height:48px }
.ref-control-body select,.ref-control-body input[type=email] { font-size:1rem }
.ref-controls summary:hover,.ref-controls[open] summary { color:var(--accent) }
.referrals button:not(:disabled):hover { filter:brightness(.97) }
.ref-nav .quiet { color:var(--accent); font-size:var(--detail) }
@media(max-width:620px) {
  main:has(.referrals) .intro:not(:has(.ref-dismiss)) { grid-template-columns:1fr; gap:8px }
  .ref-switch { grid-area:auto; max-width:100%; width:fit-content }
}
@container (max-width:42rem) {
  .ref-metrics { grid-template-columns:1fr; padding:5px var(--gutter) }
  .ref-metrics > div { padding:10px 0; grid-template-columns:auto minmax(0,1fr) auto; gap:10px; align-items:center }
  .ref-metrics > div+div { border-inline-start:0; border-top:1px solid var(--line) }
  .ref-metrics .ref-icon { grid-row:auto; width:32px; height:32px; border-radius:10px }
  .ref-metrics strong { grid-column:auto; font-size:1.25rem; max-width:9rem }
  .ref-pair,.ref-metrics,.ref-tools { --gutter:16px; --space:13px }
}
@container (max-width:34rem) {
  .ref-dir-head { display:none }
  .ref-directory { grid-template-columns:minmax(0,1fr); gap:5px; padding-block:13px }
  .ref-dir-head + .ref-directory { border-top:none }
  .ref-directory .ref-identity { grid-column:1/-1 }
  .ref-directory > .ref-stat { flex-direction:row; align-items:baseline; justify-content:space-between; gap:13px }
  .ref-directory > .ref-stat span { position:static; width:auto; height:auto; clip-path:none }
}
`;
