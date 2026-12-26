export const referralStyles = `
main:has(.referrals) { max-width: 740px }
main:has(.referrals) h1 { font-size:clamp(1.3rem,4vw,1.65rem); overflow-wrap:anywhere }
.referrals { overflow-wrap:anywhere }
.referrals .ref-metrics > div { display:flex; flex-direction:column; justify-content:space-between }
.referrals .ref-row bdi { unicode-bidi:isolate }
.ref-metrics, .ref-row { display:grid; gap:10px; grid-template-columns:repeat(3,minmax(0,1fr)) }
.ref-metrics > div { padding:14px; border-radius:14px; background:var(--soft); color:var(--ink) }
.ref-metrics strong { display:block; font-size:1.6rem; margin-top:6px; font-variant-numeric:tabular-nums }
.ref-metrics span, .ref-row span, .ref-row small { color:var(--muted); font-size:var(--detail) }
.ref-row { padding-block:14px; border-bottom:1px solid var(--line); grid-template-columns:1.3fr 0.8fr 1fr }
.ref-row:last-child { border-bottom:0 }
.ref-row > div { display:grid; align-content:start; gap:5px; min-width:0 }
.ref-row bdi { font-weight:600 }
.ref-row button { grid-column:1/-1; overflow-wrap:anywhere }
.ref-link { display:flex; align-items:center; gap:10px; flex-wrap:wrap }
.ref-link code { flex:1 1 250px; min-width:0; display:block; user-select:all; font:0.875rem/1.5 ui-monospace,monospace; text-align:left; padding:11px 14px; border-radius:12px; border:1px solid var(--line) }
.ref-link button { flex:0 1 auto; width:auto; max-width:100% }
.ref-toggle { display:flex; align-items:center; gap:10px; cursor:pointer }
.ref-toggle input { width:20px; height:20px; flex-shrink:0; accent-color:var(--accent) }
@media(max-width:520px){
  .ref-row { grid-template-columns:1fr 1fr }
  .ref-row > div:first-child { grid-column:1/-1 }
  .ref-metrics > div { padding:9px }
  .ref-metrics { gap:6px }
  .ref-link button { flex-basis:100% }
}
`;

export const referralPanel = String.raw`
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
    for (const [key,amount] of Object.entries(data.totals)) {
      metrics.append(add(el("div"),el("span",l[key]),el("strong",amount ?? "—")));
    }
    heading.textContent = directory ? t("All referrals","Tất cả lượt giới thiệu") : l.dashboard;
    subtitle.textContent = code || user.email;
    if (data.tag) { panel.lang=data.tag; panel.dir=data.dir; }
    panel.replaceChildren(metrics);
    if (data.link) {
      const input = el("code",data.link);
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
      const copy = button(l.copy, async () => {
        try { await navigator.clipboard.writeText(data.link); copy.textContent=l.copied; }
        catch { input.click(); copy.textContent=l.copyFailed; }
      }, "primary");
      panel.append(el("strong",l.link),add(el("div",undefined,"ref-link"),input,copy));
      const toggle = el("input");
      toggle.type = "checkbox";
      toggle.checked = data.notify;
      toggle.onchange = async () => {
        toggle.disabled=true;
        try { await request({action:"notify", enabled:toggle.checked}); }
        catch (error) { toggle.checked=!toggle.checked; showError(error); }
        finally { toggle.disabled=false; }
      };
      panel.append(add(el("label",undefined,"ref-toggle"),toggle,el("span",l.notify)));
    }
    if (!directory) panel.append(el("p",l.freeNote,"muted"));
    const list = el("div");
    panel.append(list);
    if (!data.rows.length) list.append(el("p",l.empty,"muted"));
    for (const r of data.rows) {
      const item = el("article",undefined,"ref-row");
      const cell = (key, value) => add(el("div"),el("span",l[key]),el("bdi",value));
      if (directory) {
        item.append(button(r.masked + " · " + r.code,()=>navigate("report",r.code),"quiet"),
          cell("visits",r.visits),cell("joins",r.joins),cell("mail",r.mail));
      } else {
        const date = new Date(r.joined).toLocaleDateString(data.tag);
        item.append(add(cell("who",r.masked),el("small",l.date+" · "+date)),
          cell("plan",r.plan ? r.plan[0].toUpperCase()+r.plan.slice(1) : l.unavailable),
          cell("commission",l[r.commission] || l.unavailable));
      }
      list.append(item);
    }
    if (data.more) panel.append(button(l.more,()=>navigate(mode,code,offset+data.rows.length)));
    if (offset) panel.append(button(l.back,()=>navigate(mode,code,Math.max(0,offset-20)),"quiet"));
    if (data.admin && !code) panel.append(button(t("All referrals","Tất cả lượt giới thiệu"),()=>navigate("directory")));
    panel.append(button(offset ? t("Account","Tài khoản") : l.back,
      code && !offset ? ()=>navigate("directory") : directory && !offset ? ()=>navigate("report") : home,"quiet"));
  } catch (error) {
    if (epoch!==viewEpoch) return;
    panel.replaceChildren(button(t("Back","Quay lại"),home));
    showError(error);
  }
}
`;
