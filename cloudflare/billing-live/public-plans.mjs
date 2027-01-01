import {invoiceHelp} from './invoice-help.mjs';
import catalog from './public-catalog.json' with { type: 'json' };
import {styles} from './public-style.mjs';
import {creditPolicy} from './credit-policy.mjs';
import {benefitsStyles,planBenefits,benefitsLocale} from './benefits.mjs';

import catalogCopy from './catalog-copy.json' with {type:'json'};

const plans = catalog;
const app = 'https://app.startupbot.ai/?chat=startupbot';
const escape = s => s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
const script = `
try{const theme=localStorage.getItem('startupbot-site-theme');if(theme==='light'||theme==='dark')document.documentElement.dataset.theme=theme}catch{}
const one = s => document.querySelector(s);
const dialog = one("dialog");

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
const planLabel = (label,plan) => label.replace("{plan}",plan);
function comparePrices() {
  const chosen = one("#selection b");
  const other = mobile[compare.selectedIndex];
  if (!chosen || !other) return;
  const amount = Number(chosen.dataset.price)-Number(other.querySelector("b").dataset.price);
  const ratio = Number(chosen.dataset.capacity)/Number(other.querySelector("b").dataset.capacity);
  const fmt = n => n.toLocaleString(document.documentElement.lang,{maximumFractionDigits:2});
  const name=one("#chosen").textContent.replace("Startup AI ","");
  one("#difference").textContent = amount===0 ? labels.same :
    planLabel(amount>0 ? labels.more : labels.less,name)
      .replace("{amount}",fmt(Math.abs(amount)/100)).replace("{ratio}",fmt(ratio*100))
      .replace("{other}",compare.value);
}
compare.addEventListener("change",comparePrices);
const hints=[one("#catalog .sub"),one("#account .panel p")].map(el=>[el,el.textContent]);
const defaults=mobile.map(card=>({
  choice:card.querySelector(".choice").cloneNode(true),cap:card.querySelector(".cap").textContent,
}));
let compared,checkoutSession;
function syncContinue(){
  if(!compared)return;
  one("#selection .cap").textContent=compared.querySelector(".cap").textContent;
  const choice=compared.querySelector(".choice"),link=one("#continue");
  link.hidden=choice.hidden;
  if(choice.hidden)link.removeAttribute("href");
  else link.href=choice.href;
}
function markPass(card,state){
  if(!state.pass)return;
  card.querySelector(".cap").textContent=labels.passNote;
}
function pendingOrder(state,index,tier){
  const first=state.pending===true&&state.paid===false&&state.ready===false&&
    !state.pendingUpgrade&&state.resumePlan===state.plan;
  const upgrade=state.pending===false&&state.ready===true&&index>=0&&state.pass&&
    !state.resumePlan&&tier(state.pendingUpgrade)>index;
  const paidTerms=first&&state.reviewTerms===true&&!state.canPay;
  const reviewing=first&&state.review===true&&state.orderReview===true&&!state.canPay;
  const resume=!state.checkingUpgrade&&(reviewing||(!state.review&&(!state.retryAfter||paidTerms)&&(first||upgrade)))?
    tier(first?state.resumePlan:state.pendingUpgrade):-1;
  const name=mobile[resume]?.querySelector("h2").textContent.trim();
  const note=resume<0||reviewing ? labels.verify : paidTerms ? 'Startup AI '+name+' · '+labels.terms : planLabel(labels.unfinished,name);
  for(const [el] of hints)el.textContent=note;
  one(".catalogTools a").hidden=one("#extraCredit").hidden=true;
  for(const [i,card] of mobile.entries()){
    const action=card.querySelector(".choice");
    if(i===index){
      card.classList.add("current");
      markPass(card,state);
      if(!(resume>=0&&state.canReplace===true&&upgrade))card.querySelector(".cap").prepend(labels.current+" · ");
    }
    if(resume>=0&&state.canReplace===true&&upgrade&&i===index){
      card.setAttribute("aria-current","true");
      action.className="btn choice secondary muted";
      action.textContent=labels.current;
      action.setAttribute("aria-label",action.textContent+" · "+card.querySelector("h2").textContent.trim());
      continue;
    }
    if(i!==resume&&resume>=0&&!paidTerms&&!reviewing&&state.canReplace===true&&(first||(upgrade&&i>index))){
      const target=card.querySelector("h2").textContent.trim();
      action.className="btn choice primary";
      action.textContent=planLabel(upgrade?labels.upgrade:labels.choose,target);
      action.setAttribute("aria-label",action.textContent);
      continue;
    }
    if(i!==resume){
      action.hidden=true;
      action.removeAttribute("href");
      continue;
    }
    const shortcut=one("#pendingChoice");
    shortcut.href=action.href;
    shortcut.textContent=planLabel(labels.viewOrder,name);
    shortcut.hidden=false;
    action.className="btn choice primary";
    action.textContent=paidTerms||reviewing?shortcut.textContent:labels.resume;
    action.setAttribute("aria-label",action.textContent+" · "+(paidTerms?labels.terms:name));
  }
  syncContinue();
}
let request,refreshTimer,nextCheck=0,checking=false;
function suspendChoices(failed=false){
  checking=true;
  for(const [el] of hints)el.textContent=failed?labels.unverified:labels.checking;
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
  checkoutSession=undefined;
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
  if(!state.review&&!state.retryAfter&&state.allowedTiers===undefined){
    if(state.paid===false&&state.ready===false&&!state.pass)checkoutSession={session:owner.id,intent:"buy"};
    else if(index>=0&&state.ready&&state.autoRenew===true&&!state.pass)
      checkoutSession={session:owner.id,intent:"upgrade:"+state.plan+":"+state.ends,index};
  }
  const restricted=state.allowedTiers!==undefined;
  if(index<0&&!restricted){
    if(state.review||state.paid)suspendChoices(true);
    return;
  }
  if(index<0)one(".catalogTools a").hidden=one("#extraCredit").hidden=true;
  const allowed=Array.isArray(state.allowedTiers)&&state.allowedTiers.length===1?tier(state.allowedTiers[0]):-1;
  if(restricted){
    const name=mobile[allowed]?.querySelector("h2").textContent.trim();
    const note=name?planLabel(labels.change,name):labels.checkChange;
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
      markPass(card,state);
      if(restricted)card.querySelector(".cap").prepend(labels.current+" · ");
    }
    if(restricted&&i!==allowed){
      action.hidden=true;
      action.removeAttribute("href");
      continue;
    }
    const caption=restricted?labels.review:current?labels.current:
      planLabel(higher&&(state.pass||state.autoRenew===true)?labels.upgrade:
        state.pass||state.autoRenew!==true?labels.viewTier:labels.downgrade,name);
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
  if(!document.hidden)refreshTimer=setTimeout(readAccount,Math.max(125,nextCheck-Date.now()));
}
const inApp=location.origin==="https://app.startupbot.ai"&&typeof fetch==="function";
if(inApp){
  document.addEventListener("click",event=>{
    const link=event.target.closest?.("a.choice,#continue,#pendingChoice");
    if(!link||!event.isTrusted||event.defaultPrevented||link.hidden||
       event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||event.button!==0)return;
    const target=new URL(link.href,location.origin);
    const plan=target.searchParams.get("plan");
    if(target.origin!==location.origin||target.pathname!=="/billing"||!plan)return;
    try{sessionStorage.removeItem("sb-purchase")}catch{return}
    if(!checkoutSession||link.id==='pendingChoice')return;
    const {session,intent,index}=checkoutSession;
    if(index!==undefined&&mobile.findIndex(card=>card.querySelector("h2").textContent.trim().toLowerCase()===plan)<=index)return;
    // An interrupted click must not transfer to a later visit in this tab.
    try{
      const navigation=window.crypto.randomUUID();
      sessionStorage.setItem("sb-purchase",JSON.stringify({plan,session,intent,navigation,at:Date.now()}));
      target.hash="purchase-"+navigation;
    }catch{return}
    event.preventDefault();
    location.assign(target.href);
  });
  addEventListener("pagehide",clearAccount);
  addEventListener("pageshow",e=>{if(e.persisted)refreshAccount()});
  addEventListener("focus",refreshAccount);
  document.addEventListener("visibilitychange",refreshAccount);
  readAccount();
}
one("#benefitLanguage").addEventListener("change", e => {
  const target = new URL("/billing",location.origin);
  target.searchParams.set("lang",e.currentTarget.value);
  if(new URL(location.href).searchParams.get("entry")==="web")target.searchParams.set("entry","web");
  target.hash = location.hash === "#billing" ? "billing" : "plans";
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

// Ken’s first six featured animals, fixed by tier so mobile reordering never changes them.
const ken = { Starter:'mouse', Plus:'buffalo', Pro:'tiger', Super:'cat', Max:'dragon', Ultra:'snake' };
function mascot(name) {
  return `<img class="ken" src="https://app.startupbot.ai/animals/animal-${ken[name]}.png" width="40" height="40" alt="">`;
}

function clientLabels(words) {
  const labels = {};
  for (const key of ['same','more','less','passNote','verify','unfinished','current','upgrade',
    'choose','viewOrder','resume','terms','unverified','checking','change','checkChange','review','viewTier','downgrade'])
    labels[key] = words[key];
  return JSON.stringify(labels).replaceAll('<','\\u003c');
}

export function renderPlans(vi,webEntry,nonce,portalURL='',inApp=false,locale=vi?'vi':'en') {
  const words=catalogCopy[benefitsLocale(locale)];
  const l=Object.fromEntries(Object.entries(words).map(([key,value])=>[key,escape(value)]));
  const portal = /^https:\/\/customer\.dodopayments\.com\/login\/[\w-]+\/?$/.test(portalURL)
   ? `<a class="btn secondary" href="${escape(portalURL)}" target="_blank" rel="noopener noreferrer">${l.portal} <span aria-hidden="true">↗</span></a>` : '';
  const t=(a,b)=>vi?a:b;
  const lang=t("vi","en"), web=`https://startupbot.ai/${lang}/`;
  const title=l.title;
  const subscription=l.renewal;
  const limits=l.limits;

  const external = webEntry ? ' target="_blank" rel="noopener noreferrer"' : '';
  const billingTarget = inApp ? '' : external;
  const entry = inApp && webEntry ? '&amp;entry=web' : '';
  const open=webEntry ? `<button type="button" class="btn return-app">${l.back}</button>
    <p hidden>${l.switchTab} <a href="${app}"${external}>${l.newTab}</a>.</p>` : `<a class="btn" href="${app}"${external}>${l.open} <span aria-hidden="true">↗</span></a>`;
  const tax=l.tax;
  const benefits=planBenefits(locale,l.language,escape);
  const cards=plans.map(({name,cents,relative},i)=>{
    const cap=relative===1?l.base:
      l.multiple.replace('{n}',relative);
    const price=(cents/100).toFixed(cents%100===0?0:2);
    return `<article><div class="planTitle"><h2>${mascot(name)}${escape(name)}</h2>
      <div class="price" id="price-${i}"><b data-price="${cents}" data-capacity="${relative}">$${price}</b> <small>USD / ${l.month}</small></div>
      <p class="cap" id="cap-${i}">${cap}</p></div>
      <div class="planActions">
        <a class="btn choice ${i<3?'primary':'secondary'}" href="https://app.startupbot.ai/billing?lang=${lang}&amp;plan=${escape(name.toLowerCase())}${entry}"${billingTarget}
          aria-describedby="price-${i} cap-${i}" aria-label="${l.choose.replace('{plan}',escape(name))}">${l.choosePlan}</a>
        <button type="button" class="compareAction" aria-haspopup="dialog" aria-label="${l.compare.replace('{plan}',escape(name))}" title="${l.compare.replace('{plan}',escape(name))}">
          <svg width="19" height="19" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16l-4-4m4 14H4l4 4"/></svg>
        </button>
      </div>
      ${benefits.render({cents})}</article>`;
  }).join("");
  return `<!doctype html><html lang="${benefits.tag}" dir="${benefits.dir}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Startup AI Plan · StartupBot</title>
<link rel="icon" href="https://startupbot.ai/startupbot-icon-192.png">
<style nonce="${nonce}">${styles}${benefitsStyles}.choice[hidden]+.compareAction{grid-column:1/-1;display:flex;width:100%;gap:7px;justify-content:center;align-items:center;min-height:44px;height:auto;padding:7px 10px}
.choice[hidden]+.compareAction:after{content:attr(title);font-weight:560}
@media(min-width:741px){#pendingChoice{display:none}}</style></head><body><div class="wrap">
<header><a class="brand"${inApp ? "" : external} href="${inApp ? "/" : web}"><img src="https://startupbot.ai/startupbot-icon-192.png" width="32" height="32" alt="">StartupBot</a>
<nav aria-label="${title}"><a href="#plans" aria-current="page">Startup AI Plan</a><a href="#billing">${l.billing}</a></nav>
<div id="language">${benefits.picker}</div></header>
<main>
<h1 tabindex="-1" data-plans="${title}" data-billing="${l.manage}">${title}</h1>
<div id="catalog">
<div class="title"><div>
<p class="sub" role="status">${l.hint}</p></div>
<div class="catalogTools"><a href="#credits" aria-label="${l.buyCredit}">${l.buyShort}</a><a id="pendingChoice" hidden${billingTarget}></a></div></div>
<section aria-label="${l.comparePlans}">${cards}</section>
<p class="note">${tax} ${limits}</p></div>
<div id="account" hidden>
<div class="panel"><h2>${l.existing}</h2>
<p>${l.manageHint}</p>
<a class="btn secondary" href="#plans">${l.view}</a>
<p>${l.usage}</p>
${open}</div>
<div class="panel"><h2>${l.invoices}</h2>
<p>${l.invoiceHint}</p>
<a class="btn" id="invoiceLink" ${billingTarget} href="https://app.startupbot.ai/billing?lang=${lang}&amp;view=invoices${entry}">${l.viewInvoices}</a>
${portal}</div>
<p>${l.cancelHelp} <a href="mailto:support@startupbot.ai">support@startupbot.ai</a>.</p></div>
<div id="extraCredit">
  <p><strong>${l.minimum}</strong> · ${l.validity.replace('{months}',creditPolicy.months)}</p>
  <a id="buyCredit" class="btn"${billingTarget} href="https://app.startupbot.ai/billing?lang=${lang}&amp;view=credits${webEntry?'&amp;entry=web':''}">${l.buyCredit}</a>
</div>
${invoiceHelp(t,l)}
<details><summary>${l.renewCancel}</summary><p>${subscription} ${l.once}</p></details>
<dialog aria-labelledby="chosen"><div class="row"><h2 id="chosen"></h2><button type="button" autofocus class="close" aria-label="${l.close}">×</button></div>
<div id="selection"></div>
<div class="compare"><label for="compare">${l.compareWith}</label>
<select id="compare">${[...plans].sort((a,b)=>a.cents-b.cents).map(p=>'<option>'+escape(p.name)+'</option>').join("")}</select>
<output id="difference" for="compare"></output></div>
<p>${limits}</p><p>${tax} ${subscription}</p><a class="btn" id="continue"${billingTarget}>${l.continueApp} →</a>${open}</dialog>
</main><footer><a${external} href="${web}">${l.home}</a><a${external} href="${web}terms/">${l.terms}</a><a${external} href="${web}privacy/">${l.privacy}</a><a href="mailto:support@startupbot.ai">support@startupbot.ai</a></footer>
</div><script nonce="${nonce}">const labels=${clientLabels(words)};\n${script}</script></body></html>`;
}
