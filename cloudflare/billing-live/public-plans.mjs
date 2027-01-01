import catalog from './public-catalog.json' with { type: 'json' };
import {styles} from './public-style.mjs';
import {creditPolicy} from './credit-policy.mjs';
import {benefitsStyles,planBenefits} from './benefits.mjs';

const plans = catalog;
const app = 'https://app.startupbot.ai/?chat=startupbot';
const escape = s => s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
const script = `
try{const theme=localStorage.getItem('startupbot-site-theme');if(theme==='light'||theme==='dark')document.documentElement.dataset.theme=theme}catch{}
const one = s => document.querySelector(s);
const dialog = one("dialog");
const language = one("#language");
const narrow = matchMedia("(max-width: 740px)");
const touch = matchMedia("(max-width: 960px) and (pointer: coarse)");
const grid = one("#catalog section");
const desktop = Array.from(grid.children);
const mobile = desktop.slice().sort((a,b) => Number(a.querySelector("b").dataset.price)-Number(b.querySelector("b").dataset.price));
function arrange() {
  const focused = document.activeElement;
  const sorted = narrow.matches || touch.matches ? mobile : desktop;
  for (const [i,card] of sorted.entries()) {
    if (grid.children[i] !== card) grid.insertBefore(card,grid.children[i]);
  }
  if (grid.contains(focused) && focused !== document.activeElement) focused.focus({preventScroll:true});
}
arrange();
narrow.addEventListener("change",arrange);
touch.addEventListener("change",arrange);
const compare = one("#compare");
const vi = document.documentElement.lang === "vi";
function comparePrices() {
  const chosen = one("#selection b");
  const other = mobile[compare.selectedIndex];
  if (!chosen || !other) return;
  const amount = Number(chosen.dataset.price)-Number(other.querySelector("b").dataset.price);
  const ratio = Number(chosen.dataset.capacity)/Number(other.querySelector("b").dataset.capacity);
  const fmt = n => n.toLocaleString(vi?"vi-VN":"en-US",{maximumFractionDigits:2});
  const name=one("#chosen").textContent.replace("Startup AI ","");
  one("#difference").textContent = amount===0 ? (vi?"Cùng giá và hạn mức (100%).":"Same price and allowance (100%).") :
    name + (amount>0 ? (vi?" cao hơn ":" costs ") : (vi?" thấp hơn ":" costs "))+
    fmt(Math.abs(amount)/100)+(vi?" USD/tháng":(amount>0?" USD more per month":" USD less per month"))+
    (vi?" · Hạn mức bằng ":" · AI allowance is ")+fmt(ratio*100)+"%"+
    (vi?" so với ":" of ")+compare.value+".";
}
compare.addEventListener("change",comparePrices);
const hints=[one("#catalog .sub"),one("#account .panel p")].map(el=>[el,el.textContent]);
const defaults=mobile.map(card=>({
  choice:card.querySelector(".choice").cloneNode(true),cap:card.querySelector(".cap").textContent,
}));
let compared;
function syncContinue(){
  if(!compared)return;
  one("#selection .cap").textContent=compared.querySelector(".cap").textContent;
  const choice=compared.querySelector(".choice"),link=one("#continue");
  link.hidden=choice.hidden;
  if(choice.hidden)link.removeAttribute("href");
  else link.href=choice.href;
}
function pendingOrder(state,index,tier){
  const first=state.pending===true&&state.paid===false&&state.ready===false&&
    !state.pendingUpgrade&&state.resumePlan===state.plan;
  const upgrade=state.pending===false&&state.ready===true&&index>=0&&state.pass&&
    !state.resumePlan&&tier(state.pendingUpgrade)>index;
  const resume=!state.checkingUpgrade&&!state.review&&!state.retryAfter&&(first||upgrade)?
    tier(first?state.resumePlan:state.pendingUpgrade):-1;
  const name=mobile[resume]?.querySelector("h2").textContent.trim();
  const note=resume<0?(vi?"Đang xác minh giao dịch. Hãy tải lại trang để kiểm tra và đừng thanh toán lại.":
    "Verifying payment. Refresh this page to check again. Do not pay again."):
    (vi?"Đơn "+name+" chưa hoàn tất. Chỉ tiếp tục nếu chưa thanh toán.":
    "Unfinished "+name+" order. Continue only if you have not paid.");
  for(const [el] of hints)el.textContent=note;
  one(".catalogTools a").hidden=one("#extraCredit").hidden=true;
  for(const [i,card] of mobile.entries()){
    const action=card.querySelector(".choice");
    if(i===index){
      card.classList.add("current");
      card.querySelector(".cap").prepend((vi?"Gói hiện tại":"Current plan")+" · ");
    }
    if(i!==resume){
      action.hidden=true;
      action.removeAttribute("href");
      continue;
    }
    const shortcut=one("#pendingChoice");
    shortcut.href=action.href;
    shortcut.textContent=(vi?"Xem đơn ":"View ")+name+(vi?"":" order");
    shortcut.hidden=false;
    action.className="btn choice primary";
    action.textContent=vi?"Tiếp tục thanh toán":"Continue checkout";
    action.setAttribute("aria-label",action.textContent+" · "+name);
  }
  syncContinue();
}
// The app reuses this tab. Restore its public labels before any async account check.
let request,refreshTimer,nextCheck=0,checking=false;
function suspendChoices(failed=false){
  checking=true;
  for(const [el] of hints)el.textContent=failed?
    (vi?"Chưa xác minh được gói. Vui lòng thử lại sau.":"We couldn’t verify your plan. Please try again later."):
    (vi?"Đang kiểm tra gói…":"Checking your plan…");
  one(".catalogTools a").hidden=one("#extraCredit").hidden=true;
  for(const card of mobile){
    const action=card.querySelector(".choice");
    action.hidden=true;
    action.removeAttribute("href");
  }
  syncContinue();
}
function clearAccount(){
  clearTimeout(refreshTimer);
  request?.abort();
  resetCatalog();
}
function resetCatalog(){
  for(const [el,text] of hints)el.textContent=text;
  one("#pendingChoice").hidden=true;
  one("#pendingChoice").removeAttribute("href");
  one("#pendingChoice").textContent="";
  one(".catalogTools a").hidden=one("#extraCredit").hidden=false;
  for(const [i,card] of mobile.entries()){
    const {choice,cap}=defaults[i],action=card.querySelector(".choice");
    card.classList.remove("current");
    card.removeAttribute("aria-current");
    card.querySelector(".cap").textContent=cap;
    action.hidden=false;
    action.href=choice.href;
    action.className=choice.className;
    action.textContent=choice.textContent;
    action.setAttribute("aria-label",choice.getAttribute("aria-label"));
  }
  syncContinue();
}
// Catalog labels are hints only. Checkout always resolves the current account again.
async function markCurrent(signal){
  const read={cache:"no-store",credentials:"same-origin",redirect:"error",signal};
  function accepted(response){
    if(signal.aborted)return false;
    if(response.status===429)nextCheck=Date.now()+1000*Math.min(3600,Math.max(1,Number(response.headers.get("retry-after"))||60));
    if(response.status===401){
      checking=false;
      resetCatalog();
    }else if(!response.ok)suspendChoices(true);
    return response.ok;
  }
  const auth=await fetch("/api/auth/session",read);
  if(!accepted(auth))return;
  const owner=await auth.json();
  if(signal.aborted)return;
  if(owner?.kind!=="session"||!owner.id||!owner.email||!owner.scopes?.includes("admin")){
    checking=false;
    resetCatalog();
    return;
  }
  const response=await fetch("/billing/customer/session",{...read,method:"POST",
    headers:{"Content-Type":"application/json","x-startupbot-session":owner.id},body:"{}"});
  if(!accepted(response))return;
  const state=await response.json();
  if(signal.aborted)return;
  if(state.email!==owner.email)return suspendChoices(true);
  resetCatalog();
  checking=!!(state.paid||state.pending||state.review||state.checkingUpgrade||state.resumePlan||state.pendingUpgrade||state.allowedTiers!==undefined);
  const tier=id=>mobile.findIndex(card=>card.querySelector("h2").textContent.trim().toLowerCase()===id);
  const index=state.paid===true&&!state.review&&state.ends>Date.now()?tier(state.plan):-1;
  if(state.pending||state.checkingUpgrade||state.pendingUpgrade||state.resumePlan)return pendingOrder(state,index,tier);
  const restricted=state.allowedTiers!==undefined;
  if(index<0&&!restricted){
    if(state.review||state.paid)suspendChoices(true);
    return;
  }
  if(index<0)one(".catalogTools a").hidden=one("#extraCredit").hidden=true;
  const allowed=Array.isArray(state.allowedTiers)&&state.allowedTiers.length===1?tier(state.allowedTiers[0]):-1;
  if(restricted){
    const name=mobile[allowed]?.querySelector("h2").textContent.trim();
    const note=name?(vi?"Chọn "+name+" để xem lại yêu cầu đổi gói.":"Select "+name+" to review your pending change."):
      (vi?"Đang xác minh yêu cầu đổi gói. Tải lại để cập nhật.":"We’re checking your plan change. Refresh to see the latest status.");
    for(const [el] of hints)el.textContent=note;
  }
  for(const [i,card] of mobile.entries()){
    const action=card.querySelector(".choice");
    const name=card.querySelector("h2").textContent.trim();
    const current=index===i;
    const higher=index>=0&&index<i;
    if(current){
      card.classList.add("current");
      card.setAttribute("aria-current","true");
      if(restricted)card.querySelector(".cap").prepend((vi?"Gói hiện tại":"Current plan")+" · ");
    }
    if(restricted&&i!==allowed){
      action.hidden=true;
      action.removeAttribute("href");
      continue;
    }
    const caption=restricted?(vi?"Xem lại thay đổi":"Review change"):
      current?(vi?"Gói hiện tại":"Current plan"):higher&&(state.pass||state.autoRenew===true)?
      (vi?"Nâng lên ":"Upgrade to ")+name:state.pass||state.autoRenew!==true?
      (vi?"Xem gói ":"View ")+name:(vi?"Hạ xuống ":"Downgrade to ")+name;
    action.className="btn choice "+(higher?"primary":"secondary muted");
    action.textContent=caption;
    action.setAttribute("aria-label",current||restricted?caption+" · "+name:caption);
  }
  syncContinue();
}
function readAccount(){
  if(document.hidden)return;
  const current=request=new AbortController();
  const timeout=setTimeout(()=>{
    if(request===current&&!current.signal.aborted){current.abort();suspendChoices(true)}
  },15000);
  nextCheck=Date.now()+1000;
  markCurrent(current.signal).catch(()=>{
    if(!current.signal.aborted)suspendChoices(true);
  }).finally(()=>clearTimeout(timeout));
}
function refreshAccount(){
  clearAccount();
  if(checking&&!document.hidden)suspendChoices(nextCheck>Date.now()+1000);
  // A single tab activation can deliver visibility, focus and postMessage together.
  if(!document.hidden)refreshTimer=setTimeout(readAccount,Math.max(125,nextCheck-Date.now()));
}
const inApp=location.origin==="https://app.startupbot.ai"&&typeof fetch==="function";
if(inApp){
  addEventListener("pagehide",clearAccount);
  addEventListener("pageshow",e=>{if(e.persisted)refreshAccount()});
  addEventListener("focus",refreshAccount);
  document.addEventListener("visibilitychange",refreshAccount);
  readAccount();
}
const switchTo = language.getAttribute("href");
one("#benefitLanguage").addEventListener("change", e => {
  const target = new URL("/billing",location.origin);
  target.searchParams.set("lang",e.currentTarget.value);
  if(new URL(location.href).searchParams.get("entry")==="web")target.searchParams.set("entry","web");
  target.hash = "plans";
  location.replace(target.href);
});
let backTimer, requestedLanguage;
function resetBack() {
  clearTimeout(backTimer);
  for (const button of document.querySelectorAll(".return-app")) button.nextElementSibling.hidden = true;
}
function applyLanguage(section) {
  if (!requestedLanguage || requestedLanguage === document.documentElement.lang) return false;
  const lang = requestedLanguage;
  requestedLanguage = undefined;
  location.replace("/billing?lang="+lang+"&entry=web"+section);
  return true;
}
function show(moveFocus = false) {
  resetBack();
  dialog.close();
  if(location.hash === "#credits"){
    location.replace(one("#buyCredit").href);
    return;
  }
  const account = location.hash === "#billing";
  one("#account").hidden = !account;
  one("#catalog").hidden = account;
  for (const a of document.querySelectorAll("nav a")) {
    if (a.hash === (account ? "#billing" : "#plans")) a.setAttribute("aria-current","page");
    else a.removeAttribute("aria-current");
  }
  const title = one("h1");
  title.textContent = account ? title.dataset.billing : title.dataset.plans;
  if (moveFocus) title.focus({preventScroll:true});
  language.href = switchTo + (account ? "#billing" : location.hash === "#plans" ? "#plans" : "");
}
for (const button of document.querySelectorAll("article button")) {
  button.addEventListener("click", () => {
    resetBack();
    const parent = button.closest("article");
    one("#chosen").textContent = "Startup AI " + parent.querySelector("h2").textContent.trim();
    one("#selection").replaceChildren(...[".price",".cap"].map(s => {
      const copy = parent.querySelector(s).cloneNode(true);
      copy.removeAttribute("id");
      return copy;
    }));
    compare.selectedIndex=mobile.indexOf(parent)===0?1:mobile.indexOf(parent)-1;
    comparePrices();
    compared=parent;
    syncContinue();
    dialog.showModal();
  });
}
one(".close").addEventListener("click", () => dialog.close());
dialog.addEventListener("click", e => {
  if (e.target !== dialog) return;
  const box = dialog.getBoundingClientRect();
  if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) dialog.close();
});
addEventListener("hashchange", () => { show(true); if(location.hash!=="#credits")window.scrollTo(0,0); });
if (new URL(location.href).searchParams.get("entry") === "web") {
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    resetBack();
    applyLanguage(location.hash === "#billing" ? "#billing" : "#plans");
  });
  for (const button of document.querySelectorAll(".return-app")) {
    button.addEventListener("click", () => {
      resetBack();
      window.close();
      backTimer = setTimeout(() => {
        if (button.closest("dialog") ? !dialog.open : one("#account").hidden) return;
        const hint = button.nextElementSibling;
        hint.hidden = false;
        hint.querySelector("a").focus();
      },300);
    });
  }
  addEventListener("message", e => {
    if (e.origin !== "https://app.startupbot.ai" || e.data?.type !== "startupbot-billing-section" ||
        !["#billing","#plans","#credits"].includes(e.data.section)) return;
    if(inApp)refreshAccount();
    if (["vi","en"].includes(e.data.lang)) requestedLanguage = e.data.lang;
    if (e.data.section === "#credits") {
      const target = new URL(one("#buyCredit").href);
      if (requestedLanguage) target.searchParams.set("lang",requestedLanguage);
      location.replace(target.href);
      return;
    }
    if (dialog.open && e.data.section === "#plans") return;
    if (applyLanguage(e.data.section)) return;
    if (e.data.section === location.hash && !dialog.open) return;
    history.replaceState(null,"",e.data.section);
    show(true);
    window.scrollTo(0,0);
  });
}
show();
`;

function orbit(count) {
  return `<svg class="orbit" viewBox="0 0 32 32" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.65">${Array.from({length:count},(_,i) =>
    `<ellipse cx="16" cy="16" rx="6" ry="14" transform="rotate(${i*180/count+30} 16 16)"/>`).join('')}</svg>`;
}

export function renderPlans(vi,webEntry,nonce,portalURL='',inApp=false,locale=vi?'vi':'en') {
 const portal = /^https:\/\/customer\.dodopayments\.com\/login\/[\w-]+\/?$/.test(portalURL)
   ? `<a class="btn secondary" href="${escape(portalURL)}" target="_blank" rel="noopener noreferrer">${vi?'Mở cổng Dodo':'Open Dodo portal'} <span aria-hidden="true">↗</span></a>` : '';
  const t=(a,b)=>vi?a:b;
  const lang=t("vi","en"), web=`https://startupbot.ai/${lang}/`;
  const title=t("Chọn gói phù hợp","Choose your plan");
  const subscription=t("Gói tháng tự gia hạn cho đến khi bạn huỷ. Nếu huỷ, bạn vẫn dùng được đến hết kỳ đã thanh toán.",
    "Monthly subscriptions renew until cancelled. If you cancel, you retain access through the paid period.");
  const limits=t("Hạn mức AI đặt lại mỗi 7 ngày và không cộng dồn. Đợt cuối tính theo số ngày còn lại trong kỳ.",
    "Your AI allowance resets every 7 days. The last window is prorated to the end of the billing period. Unused allowance does not roll over.");

  const external = webEntry ? ' target="_blank" rel="noopener noreferrer"' : '';
  const billingTarget = inApp ? '' : external;
  const entry = inApp && webEntry ? '&amp;entry=web' : '';
  const open=webEntry ? `<button type="button" class="btn return-app">${t("Về tab StartupBot","Back to StartupBot")}</button>
    <p hidden>${t("Chuyển về tab StartupBot đã mở hoặc","Switch to your StartupBot tab or")} <a href="${app}"${external}>${t("mở tab mới","open a new tab")}</a>.</p>` : `<a class="btn" href="${app}"${external}>${t("Mở StartupBot","Open StartupBot")} <span aria-hidden="true">↗</span></a>`;
  const tax=t("Giá chưa gồm thuế áp dụng.","Prices exclude applicable taxes.");
  const benefits=planBenefits(locale,vi,escape);
  const cards=plans.map(({name,cents,relative},i)=>{
    const cap=relative===1?t("Hạn mức AI cơ bản","Base AI allowance"):
      t(`Gấp ${relative} lần Starter`,`${relative}× Starter allowance`);
    const price=(cents/100).toFixed(cents%100===0?0:2);
    return `<article><div class="planTitle"><h2>${orbit(2+(i+3)%6)}${escape(name)}</h2>
      <div class="price" id="price-${i}"><b data-price="${cents}" data-capacity="${relative}">$${price}</b> <small>USD / ${t("tháng","month")}</small></div>
      <p class="cap" id="cap-${i}">${cap}</p></div>
      <div class="planActions">
        <a class="btn choice ${i<3?'primary':'secondary'}" href="https://app.startupbot.ai/billing?lang=${lang}&amp;plan=${escape(name.toLowerCase())}${entry}"${billingTarget}
          aria-describedby="price-${i} cap-${i}" aria-label="${t("Chọn","Choose")} ${escape(name)}">${t("Chọn gói","Choose plan")}</a>
        <button type="button" class="compareAction" aria-haspopup="dialog" aria-label="${t("So sánh","Compare")} ${escape(name)}" title="${t("So sánh","Compare")} ${escape(name)}">
          <svg width="19" height="19" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16l-4-4m4 14H4l4 4"/></svg>
        </button>
      </div>
      ${benefits.render({cents})}</article>`;
  }).join("");
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Startup AI Plan · StartupBot</title>
<link rel="icon" href="https://startupbot.ai/startupbot-icon-192.png">
<style nonce="${nonce}">${styles}${benefitsStyles}.choice[hidden]+.compareAction{grid-column:1/-1;display:flex;width:100%;gap:7px;justify-content:center;align-items:center;min-height:44px;height:auto;padding:7px 10px}
.choice[hidden]+.compareAction:after{content:attr(title);font-weight:560}
@media(min-width:741px){#pendingChoice{display:none}}</style></head><body><div class="wrap">
<header><a class="brand"${inApp ? "" : external} href="${inApp ? "/" : web}"><img src="https://startupbot.ai/startupbot-icon-192.png" width="32" height="32" alt="">StartupBot</a>
<nav aria-label="${title}"><a href="#plans" aria-current="page">Startup AI Plan</a><a href="#billing">${t("Thanh toán","Billing")}</a></nav>
<a id="language" lang="${t("en","vi")}" href="/billing?lang=${t("en","vi")}${webEntry?'&amp;entry=web':''}">${t("English","Tiếng Việt")}</a></header>
<main>
<h1 tabindex="-1" data-plans="${title}" data-billing="${t("Quản lý Startup AI Plan","Manage Startup AI Plan")}">${title}</h1>
<div id="catalog">
<div class="title"><div>
<p class="sub" role="status">${t("So sánh hạn mức AI cho chat, tài liệu và soạn thảo.","Compare AI usage for chat, documents and writing.")}</p></div>
<div class="catalogTools"><a href="#credits" aria-label="${t("Mua thêm Startup AI Credit","Buy Startup AI Credit")}">${t("Mua thêm Credit","Buy Credit")}</a><a id="pendingChoice" hidden${billingTarget}></a>${benefits.picker}</div></div>
<section aria-label="${t("So sánh các gói","Compare plans")}">${cards}</section>
<p class="note">${tax} ${limits}</p></div>
<div id="account" hidden>
<div class="panel"><h2>${t("Đã có Startup AI Plan?","Already have a Startup AI plan?")}</h2>
<p>${t("Chọn gói đang dùng để kiểm tra trạng thái gia hạn và xem có thể huỷ hay không. Chọn gói khác để xem bạn có thể chuyển sang gói đó không. Đăng nhập bằng tài khoản đã mua gói.",
"Choose your current plan to manage renewal or cancel. Select another plan to see your upgrade or downgrade options.")}</p>
<a class="btn secondary" href="#plans">${t("Xem các gói","View plans")}</a>
<p>${t("Để xem hạn mức và thời điểm đặt lại, chọn tên gói trên web, mở Gói và thanh toán trên máy tính hoặc mở Cài đặt trong cuộc trò chuyện trên điện thoại.",
"To check your remaining allowance and next reset, select your plan name on the web, open Plan &amp; billing on desktop, or open Settings in your mobile chat.")}</p>
${open}</div>
<div class="panel"><h2>${t("Hoá đơn và phương thức thanh toán","Invoices and payment methods")}</h2>
<p>${t("Dùng tài khoản đã mua gói để tải hóa đơn gói gần nhất. Quản lý thẻ và thuê bao qua Dodo.","Use your StartupBot account to download the latest plan invoice. Manage payment methods and subscriptions on Dodo.")}</p>
<a class="btn" id="invoiceLink" ${billingTarget} href="https://app.startupbot.ai/billing?lang=${lang}&amp;view=invoices${entry}">${t('Xem hóa đơn','View invoices')}</a>
${portal}</div>
<p>${t("Nếu không thấy lựa chọn huỷ gói hoặc không mở được Dodo, hãy gửi email từ tài khoản đã mua gói đến","If you cannot find the cancellation option or open Dodo, email us from your purchase account at")} <a href="mailto:support@startupbot.ai">support@startupbot.ai</a>.</p></div>
<div id="extraCredit">
  <p><strong>${t("Từ 10 USD","From $10")}</strong> · ${t(`Có hạn ${creditPolicy.months} tháng, không tự gia hạn.`,`Valid for ${creditPolicy.months} months. No auto-renewal.`)}</p>
  <a id="buyCredit" class="btn"${billingTarget} href="https://app.startupbot.ai/billing?lang=${lang}&amp;view=credits${webEntry?'&amp;entry=web':''}">${t('Mua thêm Startup AI Credit','Buy Startup AI Credit')}</a>
</div>
<details><summary>${t("Gia hạn và huỷ gói","Renewal and cancellation")}</summary><p>${subscription} ${t("Gói mua một lần không tự gia hạn.","One-time purchases do not renew.")}</p></details>
<dialog aria-labelledby="chosen"><div class="row"><h2 id="chosen"></h2><button type="button" autofocus class="close" aria-label="${t("Đóng","Close")}">×</button></div>
<div id="selection"></div>
<div class="compare"><label for="compare">${t("So sánh giá niêm yết với","Compare list price with")}</label>
<select id="compare">${[...plans].sort((a,b)=>a.cents-b.cents).map(p=>'<option>'+escape(p.name)+'</option>').join("")}</select>
<output id="difference" for="compare"></output></div>
<p>${limits}</p><p>${tax} ${subscription}</p><a class="btn" id="continue"${billingTarget}>${t('Tiếp tục với tài khoản StartupBot','Continue with StartupBot')} →</a>${open}</dialog>
</main><footer><a${external} href="${web}">${t("Trang chủ","Home")}</a><a${external} href="${web}terms/">${t("Điều khoản","Terms")}</a><a${external} href="${web}privacy/">${t("Quyền riêng tư","Privacy")}</a><a href="mailto:support@startupbot.ai">support@startupbot.ai</a></footer>
</div><script nonce="${nonce}">${script}</script></body></html>`;
}
