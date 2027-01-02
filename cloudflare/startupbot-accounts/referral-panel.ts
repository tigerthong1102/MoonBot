import { layoutScript, layoutStyles } from "./referral-layout.ts";
import { highlightStyles, referralHighlights } from "./referral-highlights.ts";

export const referralStyles = `
main:has(.referrals) { max-width: 1000px; margin-top:clamp(16px,3vh,28px) }
main:has(.referrals) .intro { margin-inline: 0 }
main:has(.referrals) h1 { font-size:clamp(1.5rem,4vw,2rem); text-wrap:balance; overflow-wrap:anywhere }
main:has(.referrals) .intro p { overflow-wrap:anywhere }
.stack.referrals { container-type:inline-size; padding:0; background:none; border:0; box-shadow:none; gap:16px; grid-template-columns:minmax(0,1fr) }
.referrals :where(span,small,.muted) { font-size:var(--detail) }
.referrals :where(span,small) { color:var(--muted) }
.referrals :where(.ref-list,.ref-invite,.ref-metrics,.ref-balance,.ref-leaders,.ref-regions,.ref-tools) {
  border-radius:18px; border:1px solid var(--line); background:var(--panel);
  box-shadow:0 4px 16px #12285b05; min-width:0; overflow-wrap:anywhere
}
.ref-invite { container-type:inline-size; padding:21px; display:grid; grid-template-columns:minmax(0,1fr); gap:13px }
.ref-invite strong { font-weight:600 }
.ref-link { display:grid; gap:13px; grid-template-columns:minmax(0,1fr) }
@container (min-width:29rem) {
  .ref-link { grid-template-columns:minmax(0,1fr) minmax(8rem,32%) }
}
.ref-link:has(.ref-copy) { grid-template-columns:minmax(0,1fr) auto; align-items:center; gap:8px }
.ref-link .ref-copy, .ref-card footer .ref-copy {
  display:grid; place-items:center; flex:none; min-height:44px; width:44px; height:44px; padding:0; border-radius:12px
}
.ref-copy .ref-icon { color:inherit }
.ref-copy-status:empty { display:none }
.ref-copy-status, .ref-card [role=status] { scroll-margin-block:8px }
.ref-copy-status { font-size:var(--detail); overflow-wrap:anywhere }
.ref-link code {
  min-width:0; display:block; align-content:center; user-select:all; font-size:var(--detail); font-variant-numeric:tabular-nums; font-family:inherit;
  text-align:left; padding:10px 14px; border-radius:12px; background:var(--bg); color:var(--muted);
  border:1px solid var(--line); overflow-wrap:anywhere
}
.ref-link code strong { color:var(--accent); white-space:nowrap; font-weight:700 }
.ref-link code:focus-visible { outline:3px solid var(--focus); outline-offset:2px }
.ref-link button { min-width:0; min-height:var(--control); font-weight:600; padding:10px 12px; border-radius:12px }
.ref-link .primary { border:1px solid #8381fc; box-shadow:0 3px 10px #4146ca21 }
.ref-mail { margin:0; display:grid; gap:8px; min-width:0 }
.ref-mail input { min-width:0; min-height:var(--control) }
.ref-mail [role=status] { font-size:var(--detail); margin:0; overflow-wrap:anywhere }
.ref-mail [role=status]:empty { display:none }
.ref-mail button { color:var(--accent); background:var(--soft); border:1px solid var(--line) }
.ref-mail button:disabled { opacity:0.65; cursor:not-allowed }
.ref-balance { padding:21px; display:grid; gap:10px }
.ref-balance div { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:4px 18px }
.ref-balance bdi { font-variant-numeric:tabular-nums; font-weight:600 }
.ref-balance div:first-child { padding-bottom:10px; border-bottom:1px solid var(--line) }
.ref-balance div:first-child span { color:var(--ink); font-size:var(--title); font-weight:600 }
.ref-balance div:first-child bdi { color:var(--confirmed); font-size:1.5rem }
.ref-balance p { font-size:var(--detail); line-height:1.55 }
.ref-toggle { display:flex; align-items:center; gap:10px; cursor:pointer; min-height:44px; margin-block:-8px }
.ref-toggle input { margin:0; width:19px; min-height:19px; height:19px; flex-shrink:0; accent-color:var(--action) }
.ref-head,.ref-row { display:grid; gap:16px; grid-template-columns:minmax(0,1.6fr) minmax(0,1fr) minmax(0,1.2fr); align-items:center }
.ref-list { padding:0 21px }
.ref-head { padding-block:15px; font-weight:550 }
.ref-row { padding-block:16px; border-top:1px solid var(--line) }
.ref-row:first-child { border:0 }
.ref-row > div { display:flex; flex-direction:column; align-items:start; gap:4px; min-width:0 }
.ref-row bdi { font-weight:550; max-width:100%; unicode-bidi:isolate }
.ref-row small { display:block }
.ref-row:not(.ref-directory) > div:last-child bdi {
  display:inline-block; padding:4px 10px; border-radius:10px; background:var(--soft); color:var(--accent); font-size:var(--detail)
}
.ref-row[data-state=noCommission] > div:last-child bdi,
.ref-row[data-state=unavailable] > div:last-child bdi { background:var(--bg); color:var(--muted) }
.ref-row:is([data-state=approved],[data-state=settled]) > div:last-child bdi { background:var(--confirmed-bg); color:var(--confirmed) }
.ref-footer { padding-block:16px; border-top:1px solid var(--line); font-size:var(--detail) }
.ref-empty { padding-block:34px; text-align:center }
.referrals .ref-nav { display:flex; flex-wrap:wrap; gap:8px; justify-content:center }
@media(min-width:621px) {
  .ref-row:not(.ref-directory) > div > span { position:absolute; width:1px; height:1px; clip-path:inset(50%); overflow:hidden }
}
@media(max-width:620px) {
  .ref-head { display:none }
  .stack.referrals { gap:13px }
  .ref-row:not(.ref-directory) { grid-template-columns:minmax(0,1fr) minmax(0,1.35fr); gap:12px }
  .ref-row > div:first-child { grid-column:1/-1 }
  .ref-head + .ref-row { border:0 }
  .ref-list { padding-inline:16px }
  .ref-invite,.ref-balance,.ref-pair .ref-leaders { padding:16px }
  .ref-link code { font-size:var(--detail); padding-inline:10px }
}
` + highlightStyles + layoutStyles;

export const referralPanel = layoutScript + referralHighlights + String.raw`
function mailInvite(invite, l, language, sender, draft, setBusy) {
  const form = el("form",undefined,"ref-mail");
  const address = el("input");
  address.type = "email";
  address.autocomplete = "off";
  address.dir = "ltr";
  address.required = true;
  address.maxLength = 254;
  address.id = "friend-email";
  address.value = draft;
  const label = el("label",l.email);
  label.htmlFor = address.id;
  const send = el("button",l.send);
  send.type = "submit";
  const result = el("p");
  result.setAttribute("role","status");
  const update = () => { send.disabled = !address.value.trim() || !address.validity.valid; };
  address.oninput = () => { result.textContent = ""; update(); };
  update();
  form.onsubmit = async event => {
    event.preventDefault();
    if (send.disabled || address.disabled || form.inert) return;
    const email = address.value.trim().toLowerCase();
    if (sender === email) { result.textContent = l.self; return; }
    setBusy(true);
    send.disabled = address.disabled = true;
    send.textContent = l.sending;
    result.textContent = "";
    try {
      const response = await fetch(portal ? location.pathname : "/v1/friend-invites",{
        method:"POST",credentials:"same-origin",cache:"no-store",redirect:"error",signal:AbortSignal.timeout(20000),
        headers:{...(portal && sessionHeaders()),"Content-Type":"application/json","X-StartupBot-Web":"1"},
        body:JSON.stringify({sender,email,lang:language,...(portal && {action:"invite"})})
      });
      if (portal && (response.status===401 || response.status===403 || response.headers.get("x-session-ended")==="1"))
        return exitPortal();
      if (response.status === 202 && (await response.json()).accepted === true) {
        result.textContent = l.accepted.replace("{email}", () => email);
        address.value = "";
      } else result.textContent = ({400:l.invalid,401:l.signedOut,403:l.signedOut,429:l.limit})[response.status] || l.failed;
    } catch { result.textContent=l.failed; }
    finally { setBusy(false); address.disabled=false; send.textContent=l.send; update(); }
  };
  invite.append(add(form,label,add(el("div",undefined,"ref-link"),address,send),result));
}
async function referrals(panel, mode="report", code, offset=0, draft="", directoryState={query:"",page:0}, focusCode) {
  const epoch = viewEpoch;
  const language = referralLocale || lang;
  const account=user.id;
  const request = body => {
    current(epoch);
    return api("/v1/referrals", {account, lang:language, ...body});
  };
  heading.parentElement.querySelector(".ref-switch")?.remove();
  document.getElementById("ref-locale")?.remove();
  const restoreSearch=mode==="directory" && document.activeElement?.matches(".ref-find input,.ref-find button");
  panel.classList.add("referrals");
  panel.replaceChildren(el("p", "…", "muted"));
  const directory = mode === "directory";
  const home = () => portal ? exitPortal() : go("account");
  let publishing=false;
  const navigate = (target, nextCode, nextOffset, query=directoryState.query) => {
    if (publishing) return;
    const page=target==="directory" ? nextOffset ?? directoryState.page : directoryState.page;
    const restore=document.activeElement?.matches("button.ref-switch,button.ref-identity") ? code || nextCode : undefined;
    viewEpoch++;
    referrals(panel,target,nextCode,target==="directory" ? page : nextOffset,"",{query,page},restore);
  };
  try {
    const data = await request({action:mode,code,offset,...(directory && directoryState.query && {search:directoryState.query})});
    current(epoch);
    if ((directory || code) && Number.isFinite(data.privilegedMs)) {
      setTimeout(()=>{ if (viewEpoch===epoch && panel.isConnected) home(); },data.privilegedMs);
    }
    const labels = data.labels;
    const l = { ...labels, mail:labels.staff?.mail };
    const permissions=data.permissions ?? [];
    const can=key=>permissions.includes(key);
    const showMoney=!code || can("commissions");
    const metrics = el("div",undefined,"ref-metrics");
    for (const key of ["visits","joins", directory ? "mail" : "paid"]) {
      const amount = data.totals?.[key]?.toLocaleString(data.tag);
      metrics.append(add(el("div"),refIcon(key),el("span",l[key]),el("strong",amount ?? "—")));
    }
    const codeLabel=refLabels[language][1];
    heading.textContent = code ? codeLabel : directory ? l.staff.all : l.dashboard;
    const picker=el("select");
    const locale=add(el("label",undefined,"ref-locale"),refIcon("globe"),picker);
    locale.id="ref-locale";
    for (const [id,native,tag] of dashboardLanguages) {
      const option=el("option",native);
      option.value=id;
      option.lang=tag;
      picker.append(option);
    }
    picker.value=language;
    picker.setAttribute("aria-label",picker.selectedOptions[0].textContent);
    picker.onchange=()=>{
      if (picker.disabled) return;
      referralLocale=picker.value;
      if (["en","vi"].includes(referralLocale)) lang=referralLocale;
      viewEpoch++;
      referrals(panel,mode,code,offset,panel.querySelector("#friend-email")?.value,
        {...directoryState,draft:panel.querySelector(".ref-find input")?.value});
    };
    langButton.after(locale);
    if (data.tag) {
      document.documentElement.lang=data.tag;
      document.documentElement.dir=data.dir;
      if (portal) {
        const query=language==="en" ? "" : "?lang="+encodeURIComponent(language);
        history.replaceState(null,"",location.pathname+query);
      }
      panel.lang=data.tag;
      panel.dir=data.dir;
    }
    heading.lang=panel.lang || lang;
    heading.parentElement.dir=panel.dir || "ltr";
    subtitle.dir=panel.dir || "ltr";
    subtitle.replaceChildren(el("bdi",code || user.email));
    document.title=heading.textContent+" · StartupBot";
    panel.replaceChildren();
    let focusTarget;
    if (staffConsole && l.staff) {
      subtitle.append(el("span",l.staff[data.role],"ref-role"));
      const action=directory ? refClose(l.close,home) :
        button(l.staff.all,()=>navigate("directory",undefined,directoryState.page,directoryState.query),"secondary ref-switch");
      heading.parentElement.append(action);
      if (!directory && focusCode===code) focusTarget=action;
    }
    if (data.totals) panel.append(metrics);
    const upper=el("div",undefined,"ref-pair");
    const lower=el("div",undefined,"ref-pair");
    if (data.link) {
      const invite = el("div",undefined,"ref-invite");
      const input = el("code",data.link);
      const split = data.link.lastIndexOf("/")+1;
      if (/^[A-Z][A-Z0-9]{8}[0-9]$/.test(data.link.slice(split))) {
        input.replaceChildren(data.link.slice(0,split),el("wbr"),el("strong",data.link.slice(split)));
      }
      input.dir = "ltr";
      input.tabIndex = 0;
      input.setAttribute("aria-label",l.link);
      input.onclick = () => {
        const range=document.createRange();
        range.selectNodeContents(input);
        const selected=window.getSelection();
        selected?.removeAllRanges();
        selected?.addRange(range);
      };
      const feedback=el("p",undefined,"ref-copy-status");
      feedback.setAttribute("role","status");
      const copy=refLinkCopyButton(data.link,l,feedback,()=>input.click());
      const title = add(el("div",undefined,"ref-title"),add(el("h2",l.link),refIcon("visits")));
      if (data.invite && !code) title.append(shareInvitation(panel,request,data,l,false));
      invite.append(title,add(el("div",undefined,"ref-link"),input,copy),feedback);
      if (data.enrolling) invite.append(el("p",l.freeNote,"ref-rule"));
      const toggle = el("input");
      const setBusy = busy => {
        picker.disabled=toggle.disabled=busy;
        const form = invite.querySelector(".ref-mail");
        if (form) form.inert=busy;
        for (const control of panel.querySelectorAll(".ref-nav .ref-page")) control.disabled=busy;
      };
      if (data.invite && !code && !directory) mailInvite(invite, data.invite, language, user.email.trim().toLowerCase(),draft,setBusy);
      toggle.type = "checkbox";
      toggle.checked = data.notify;
      toggle.onchange = async () => {
        setBusy(true);
        try { await request({action:"notify", enabled:toggle.checked}); }
        catch (error) { toggle.checked=!toggle.checked; showError(error); }
        finally { setBusy(false); }
      };
      invite.append(add(el("label",undefined,"ref-toggle"),toggle,el("span",l.notify)));
      upper.append(invite);
    }
    const list = el("section",undefined,"ref-list");
    const usd = cents => data.amounts?.[cents] ?? new Intl.NumberFormat(data.tag,{style:"currency",currency:"USD"}).format(cents / 100);
    if (!directory && data.rewards) {
      const {earnedCents,balanceCents,minimumCents} = data.rewards;
      const block = el("section",undefined,"ref-balance");
      const amount = (label,cents) => add(el("div"),el("span",label),el("bdi",usd(cents)));
      block.append(amount(l.balance,balanceCents),amount(l.earned,earnedCents));
      if (!code && minimumCents) block.append(amount(l.firstMinimum,minimumCents));
      if (!code) block.append(el("p",l.noMinimum,"muted"));
      if (!code && earnedCents>0) {
        if (data.invite && data.link) block.append(shareInvitation(panel,request,data,l,true));
        block.append(el("p",l.payoutRequirements,"muted"));
        if (!security.twoFactorEnabled) block.append(button("2FA",()=>portal
          ? location.assign("https://startupbot-accounts.startupbot-pilot-038904.workers.dev/account")
          : go("factor"),"secondary"));
      }
      upper.append(block);
    }
    const ranked = data.ranking && !code && !directory;
    if (upper.childElementCount) panel.append(upper);
    if (!directory || can("directory")) lower.append(list);
    const staffReport=directory && (data.role==="owner" || data.role==="admin");
    if (staffReport && can("directory")) {
      list.classList.add("ref-top");
      list.append(directoryHeader(l,directoryState,can("emails"),value=>navigate("directory",undefined,0,value)));
    }
    const side=el("div",undefined,"ref-side");
    if (staffReport && (data.countries || data.ranking)) {
      if (data.countries) side.append(countryList(data.countries,l,panel.lang));
      lower.append(side);
    }
    if (lower.childElementCount) panel.append(lower);
    if (ranked) showLeaderboard(lower,request,l,epoch);
    if (staffReport && data.ranking && side.isConnected) showLeaderboard(side,request,l,epoch,true);
    if (staffReport && l.staff && (can("teamGrant") || can("apiGrant")) && !offset) {
      const tools=el("div",undefined,"ref-tools");
      tools.lang=panel.lang;
      if (can("teamGrant")) teamControls(tools,request,l.staff,data.role==="owner",permissions);
      if (can("apiGrant")) keyControls(tools,request,l);
      if (data.role==="owner" && data.editor) {
        const setPublishing=busy=>{
          publishing=picker.disabled=busy;
          for (const control of panel.querySelectorAll(".ref-page,button.ref-identity,.ref-find input,.ref-find button"))
            control.disabled=busy;
        };
        invitationEditor(tools,request,l.staff,data.editor,language,setPublishing);
      }
      panel.append(tools);
    }
    if (directory && data.rows.length) {
      const head = el("div",undefined,"ref-dir-head");
      head.setAttribute("aria-hidden","true");
      for (const text of [codeLabel,l.visits,l.joins,l.mail]) head.append(el("span",text));
      list.append(head);
    }
    if (!data.rows.length && (!directory || data.role!=="mod")) list.append(el("p",directory ? l.staff.noResults : l.empty,"ref-empty muted"));
    else if (!directory) {
      const head = add(el("div",undefined,"ref-head"),...(showMoney ? ["who","plan","commission"] : ["who","plan"]).map(k=>el("span",l[k])));
      head.setAttribute("aria-hidden","true");
      list.append(head);
    }
    for (const r of data.rows) {
      const item = el("article",undefined,directory ? "ref-row ref-directory" : "ref-row");
      const cell = (key, value) => add(el("div",undefined,directory ? "ref-stat" : undefined),el("span",l[key]),el("bdi",value));
      if (directory) {
        const identity=can("details") ? button("",()=>navigate("report",r.code),"quiet ref-identity") : el("span",undefined,"ref-identity");
        if (focusCode===r.code && can("details")) focusTarget=identity;
        const position=el("span",r.position ? r.position.toLocaleString(panel.lang) : "–","ref-rank");
        if (r.position) {
          position.dataset.rank=String(r.position);
          position.setAttribute("aria-label",l.staff.rank+" "+position.textContent);
        }
        identity.append(position,add(el("span"),el("bdi",r.email),el("bdi",r.code)));
        item.append(identity,cell("visits",r.visits.toLocaleString(panel.lang)),
          cell("joins",r.joins.toLocaleString(panel.lang)),cell("mail",r.mail.toLocaleString(panel.lang)));
      } else {
        item.dataset.state = r.commission;
        const date = new Date(r.joined).toLocaleDateString(data.tag);
        item.append(add(cell("who",r.masked),el("small",l.date+" · "+date)),
          cell("plan",r.plan ? r.plan[0].toUpperCase()+r.plan.slice(1) : l.unavailable));
        if (showMoney) item.append(cell("commission",r.amountCents > 0 ? usd(r.amountCents) : l[r.commission] || l.unavailable));
        if (r.commission === "settled") item.lastElementChild.append(el("small",l.settled));
      }
      list.append(item);
    }
    const nav=el("div",undefined,"ref-nav");
    panel.append(nav);
    if (directory && !lower.childElementCount && !panel.querySelector(".ref-tools") && !data.totals) nav.append(el("p",l.unavailable));
    if (data.more) nav.append(button(l.more,()=>navigate(mode,code,offset+data.rows.length),"primary ref-page"));
    if (offset) nav.append(button(l.back,()=>navigate(mode,code,Math.max(0,offset-20)),"quiet ref-page"));
    if (!offset && !directory && !code) nav.append(button(l.back,home,"quiet"));
    if (portal?.signOut) nav.append(button(portal.signOut[language],signOutLinked,"quiet"));
    if ((focusCode || restoreSearch) && document.activeElement===document.body && document.hasFocus()) {
      if (restoreSearch) focusTarget=panel.querySelector(".ref-find input");
      if (focusTarget?.isConnected) focusTarget.focus();
      else { heading.tabIndex=-1; heading.focus(); }
    }
  } catch (error) {
    if (epoch!==viewEpoch) return;
    panel.replaceChildren(button(t("Back","Quay lại"),home));
    showError(error);
  }
}
`;
