import { highlightStyles, referralHighlights } from "./referral-highlights.ts";

export const referralStyles = `
body:has(.referrals) {
  --detail:.875rem; --content:1rem; --title:1.125rem;
  font:400 var(--content)/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Arial,sans-serif;
}
main:has(.referrals) { max-width: 956px; margin-top:clamp(21px,4vh,34px) }
main:has(.referrals) .intro { margin-inline: 0 }
main:has(.referrals) h1 { font-size:clamp(1.5rem,4vw,2rem); text-wrap:balance; overflow-wrap:anywhere }
main:has(.referrals) .intro p { overflow-wrap:anywhere }
.stack.referrals { container-type:inline-size; padding:0; background:none; border:0; box-shadow:none; gap:21px; grid-template-columns:minmax(0,1fr) }
.referrals :where(span,small,.muted) { font-size:var(--detail) }
.referrals :where(span,small) { color:var(--muted) }
.referrals :where(.ref-list,.ref-invite,.ref-metrics,.ref-balance,.ref-leaders) {
  border-radius:18px; border:1px solid var(--line); background:var(--panel);
  box-shadow:0 8px 34px #12285b08; min-width:0; overflow-wrap:anywhere
}
.ref-invite { padding:21px; display:grid; grid-template-columns:minmax(0,1fr); gap:13px }
.ref-invite strong { font-weight:600 }
.ref-link { display:grid; gap:13px; grid-template-columns:minmax(0,1fr) }
@container (min-width:42rem) {
  .ref-link { grid-template-columns:minmax(0,1.618fr) minmax(0,1fr) }
}
.ref-link code {
  min-width:0; display:block; align-content:center; user-select:all; font-size:var(--content); font-variant-numeric:tabular-nums; font-family:inherit;
  text-align:left; padding:10px 14px; border-radius:12px; background:var(--bg); color:var(--muted);
  border:1px solid var(--line); overflow-wrap:anywhere
}
.ref-link code strong { color:var(--accent); white-space:nowrap; font-weight:700 }
.ref-link code:focus-visible { outline:3px solid var(--focus); outline-offset:2px }
.ref-link button { min-width:0; min-height:var(--control); font-weight:600; padding:10px 21px; border-radius:2rem }
.ref-link .primary { border:1px solid #8381fc; box-shadow:0 6px 25px #4146ca35 }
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
.ref-metrics { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); padding:21px 0 }
.ref-metrics > div { padding-inline:21px; display:flex; flex-direction:column; gap:8px; justify-content:space-between }
.ref-metrics > div+div { border-inline-start:1px solid var(--line) }
.ref-metrics strong { font-size:clamp(1.35rem,3.5vw,1.875rem); font-weight:650; line-height:1.18;
  font-variant-numeric:tabular-nums; letter-spacing:-0.03em }
.ref-metrics > div:last-child strong { color:var(--accent) }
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
.ref-directory { grid-template-columns:repeat(3,minmax(0,1fr)); gap:8px 16px }
.ref-directory button { grid-column:1/-1; width:100%; text-align:start; border-radius:10px;
  color:var(--accent); font-weight:600; padding-inline:0; display:flex; align-items:center; gap:8px; justify-content:space-between }
.ref-directory button::after { content:""; width:7px; height:7px; flex:none; margin-inline-end:8px;
  border-block-start:2px solid; border-inline-end:2px solid; transform:rotate(45deg) }
.ref-directory:dir(rtl) button::after { transform:rotate(-45deg) }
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
  .ref-invite,.ref-balance,.ref-summary .ref-leaders { padding:16px }
  .ref-link code { font-size:var(--detail); padding-inline:10px }
  .ref-directory { grid-template-columns:1fr 1fr }
  .ref-directory > div:last-child { grid-column:1/-1 }
}
@container (max-width:42rem) {
  .ref-metrics { display:flex; flex-direction:column; padding:3px 16px }
  .ref-metrics > div { flex-direction:row; flex-wrap:wrap; align-items:center; padding:10px 0 }
  .ref-metrics span { flex:1 1 7em }
  .ref-metrics > div+div { border-inline-start:0; border-top:1px solid var(--line) }
  .ref-metrics strong { font-size:1.15rem; margin-inline-start:auto; max-width:100% }
}
` + highlightStyles;

export const referralPanel = referralHighlights + String.raw`
function mailInvite(invite, l, language, sender) {
  const form = el("form",undefined,"ref-mail");
  const address = el("input");
  address.type = "email";
  address.autocomplete = "off";
  address.dir = "ltr";
  address.required = true;
  address.maxLength = 254;
  address.id = "friend-email";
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
    if (send.disabled || address.disabled) return;
    const email = address.value.trim().toLowerCase();
    if (sender === email) { result.textContent = l.self; return; }
    send.disabled = address.disabled = true;
    send.textContent = l.sending;
    result.textContent = "";
    try {
      const response = await fetch("/v1/friend-invites",{
        method:"POST",credentials:"same-origin",cache:"no-store",redirect:"error",signal:AbortSignal.timeout(20000),
        headers:{"Content-Type":"application/json","X-StartupBot-Web":"1"},
        body:JSON.stringify({sender,email,lang:language})
      });
      if (response.status === 202 && (await response.json()).accepted === true) {
        result.textContent = l.accepted.replace("{email}", () => email);
        address.value = "";
      } else result.textContent = ({400:l.invalid,401:l.signedOut,403:l.signedOut,429:l.limit})[response.status] || l.failed;
    } catch { result.textContent=l.failed; }
    finally { address.disabled=false; send.textContent=l.send; update(); }
  };
  invite.append(add(form,label,add(el("div",undefined,"ref-link"),address,send),result));
}
async function referrals(panel, mode="report", code, offset=0) {
  const epoch = viewEpoch;
  const language = referralLocale || lang;
  const request = body => api("/v1/referrals", {account:user.id, lang:language, ...body});
  panel.classList.add("referrals");
  panel.replaceChildren(el("p", "…", "muted"));
  const directory = mode === "directory";
  const home = () => go("account");
  const navigate = (mode, code, offset) => {
    viewEpoch++;
    referrals(panel,mode,code,offset);
  };
  try {
    const data = await request({action:mode,code,offset});
    current(epoch);
    const labels = data.labels || referralLabels;
    referralLabels = labels;
    const l = { ...labels, mail:t("Emails accepted", "Thư đã tiếp nhận") };
    const metrics = el("div",undefined,"ref-metrics");
    for (const key of ["visits","joins", directory ? "mail" : "paid"]) {
      const amount = data.totals[key]?.toLocaleString(data.tag);
      metrics.append(add(el("div"),el("span",l[key]),el("strong",amount ?? "—")));
    }
    heading.textContent = directory ? t("All referrals","Tất cả lượt giới thiệu") : l.dashboard;
    if (data.tag) {
      panel.lang=data.tag;
      panel.dir=data.dir;
    }
    heading.lang=panel.lang || lang;
    heading.parentElement.dir=panel.dir || "ltr";
    subtitle.dir=panel.dir || "ltr";
    subtitle.replaceChildren(el("bdi",code || user.email));
    document.title=heading.textContent+" · StartupBot";
    panel.replaceChildren();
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
      let timer;
      const copy = button(l.copy, async () => {
        try { await navigator.clipboard.writeText(data.link); copy.textContent=l.copied; }
        catch { input.click(); copy.textContent=l.copyFailed; }
        clearTimeout(timer);
        timer=setTimeout(()=>{copy.textContent=l.copy;},3000);
      }, "primary");
      copy.setAttribute("aria-live","polite");
      const title = add(el("div",undefined,"ref-title"),el("strong",l.link));
      if (data.invite && !code) title.append(shareInvitation(panel,request,data,l,false));
      invite.append(title,add(el("div",undefined,"ref-link"),input,copy),el("p",l.freeNote,"ref-rule"));
      if (data.invite && !code && !directory) mailInvite(invite, data.invite, language, user.email.trim().toLowerCase());
      const toggle = el("input");
      toggle.type = "checkbox";
      toggle.checked = data.notify;
      toggle.onchange = async () => {
        toggle.disabled=true;
        try { await request({action:"notify", enabled:toggle.checked}); }
        catch (error) { toggle.checked=!toggle.checked; showError(error); }
        finally { toggle.disabled=false; }
      };
      invite.append(add(el("label",undefined,"ref-toggle"),toggle,el("span",l.notify)));
      panel.append(invite);
    }
    const list = el("div",undefined,"ref-list");
    panel.append(metrics);
    const usd = cents => data.amounts?.[cents] ?? new Intl.NumberFormat(data.tag,{style:"currency",currency:"USD"}).format(cents / 100);
    const summary = el("div",undefined,"ref-summary");
    if (!directory && data.rewards) {
      const {earnedCents,balanceCents,minimumCents} = data.rewards;
      const block = el("section",undefined,"ref-balance");
      const amount = (label,cents) => add(el("div"),el("span",label),el("bdi",usd(cents)));
      block.append(amount(l.balance,balanceCents),amount(l.earned,earnedCents));
      if (minimumCents) block.append(amount(l.firstMinimum,minimumCents));
      block.append(el("p",l.noMinimum,"muted"));
      if (!code && earnedCents>0) {
        if (data.invite && data.link) block.append(shareInvitation(panel,request,data,l,true));
        block.append(el("p",l.payoutRequirements,"muted"));
        if (!security.twoFactorEnabled) block.append(button("2FA",()=>go("factor"),"secondary"));
      }
      summary.append(block);
    }
    const ranked = data.ranking && !code && !directory;
    if (data.rewards || ranked) panel.append(summary);
    if (ranked) showLeaderboard(summary,request,l,epoch);
    panel.append(list);
    if (!data.rows.length) list.append(el("p",l.empty,"ref-empty muted"));
    else if (!directory) {
      const head = add(el("div",undefined,"ref-head"),...["who","plan","commission"].map(k=>el("span",l[k])));
      head.setAttribute("aria-hidden","true");
      list.append(head);
    }
    for (const r of data.rows) {
      const item = el("article",undefined,directory ? "ref-row ref-directory" : "ref-row");
      const cell = (key, value) => add(el("div"),el("span",l[key]),el("bdi",value));
      if (directory) {
        item.append(button(r.masked + " · " + r.code,()=>navigate("report",r.code),"quiet"),
          cell("visits",r.visits),cell("joins",r.joins),cell("mail",r.mail));
      } else {
        item.dataset.state = r.commission;
        const date = new Date(r.joined).toLocaleDateString(data.tag);
        item.append(add(cell("who",r.masked),el("small",l.date+" · "+date)),
          cell("plan",r.plan ? r.plan[0].toUpperCase()+r.plan.slice(1) : l.unavailable),
          cell("commission",r.amountCents > 0 ? usd(r.amountCents) : l[r.commission] || l.unavailable));
        if (r.commission === "settled") item.lastElementChild.append(el("small",l.settled));
      }
      list.append(item);
    }
    if (!data.link && !directory) list.append(el("p",l.freeNote,"ref-footer muted"));
    const nav=el("div",undefined,"ref-nav");
    panel.append(nav);
    if (data.more) nav.append(button(l.more,()=>navigate(mode,code,offset+data.rows.length)));
    if (offset) nav.append(button(l.back,()=>navigate(mode,code,Math.max(0,offset-20)),"quiet"));
    if (data.admin && !code) nav.append(button(t("All referrals","Tất cả lượt giới thiệu"),()=>navigate("directory")));
    nav.append(button(offset ? t("Account","Tài khoản") : l.back,
      code && !offset ? ()=>navigate("directory") : directory && !offset ? ()=>navigate("report") : home,"quiet"));
  } catch (error) {
    if (epoch!==viewEpoch) return;
    panel.replaceChildren(button(t("Back","Quay lại"),home));
    showError(error);
  }
}
`;
