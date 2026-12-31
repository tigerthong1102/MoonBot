import catalog from './public-catalog.json' with { type: 'json' };
import {styles} from './public-style.mjs';
import {creditNote} from './credit-view.mjs';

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
const switchTo = language.getAttribute("href");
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
  const credits=location.hash==="#credits";
  if(credits && new URL(location.href).searchParams.get("entry")!=="web"){
    location.replace("https://app.startupbot.ai/billing?lang="+(vi?"vi":"en")+"&view=credits");
    return;
  }
  const account = credits || location.hash === "#billing";
  one("#extraCredit").open=credits;
  one("#account").hidden = !account;
  one("#catalog").hidden = account;
  for (const a of document.querySelectorAll("nav a")) {
    if (a.hash === (account ? "#billing" : "#plans")) a.setAttribute("aria-current","page");
    else a.removeAttribute("aria-current");
  }
  const title = one("h1");
  title.textContent = account ? title.dataset.billing : title.dataset.plans;
  if (moveFocus) title.focus({preventScroll:true});
  if(credits){
    one("#extraCredit").scrollIntoView({block:"center"});
    if(moveFocus)one("#extraCredit summary").focus({preventScroll:true});
  }
  language.href = switchTo + (credits ? "#credits" : account ? "#billing" : location.hash === "#plans" ? "#plans" : "");
}
for (const button of document.querySelectorAll("article button")) {
  button.addEventListener("click", () => {
    resetBack();
    const parent = button.closest("article");
    one("#chosen").textContent = "Startup AI " + parent.querySelector("h2").textContent.trim();
    one("#selection").replaceChildren(...[".price",".cap"].map(s => parent.querySelector(s).cloneNode(true)));
    compare.selectedIndex=mobile.indexOf(parent)===0?1:mobile.indexOf(parent)-1;
    comparePrices();
    const id=parent.querySelector("h2").textContent.trim().toLowerCase();
    one("#continue").href="https://app.startupbot.ai/billing?lang="+(vi?"vi":"en")+"&plan="+id+(location.origin==="https://app.startupbot.ai"&&new URL(location.href).searchParams.get("entry")==="web"?"&entry=web":"");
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
    if (["vi","en"].includes(e.data.lang)) requestedLanguage = e.data.lang;
    if (dialog.open && e.data.section === "#plans") return;
    if (applyLanguage(e.data.section)) return;
    if (e.data.section === location.hash && !dialog.open) return;
    history.replaceState(null,"",e.data.section);
    show(true);
    if(e.data.section!=="#credits")window.scrollTo(0,0);
  });
}
show();
`;

function orbit(count) {
  return `<svg class="orbit" viewBox="0 0 32 32" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.65">${Array.from({length:count},(_,i) =>
    `<ellipse cx="16" cy="16" rx="6" ry="14" transform="rotate(${i*180/count+30} 16 16)"/>`).join('')}</svg>`;
}

export function renderPlans(vi,webEntry,nonce,portalURL='',inApp=false) {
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
  const cards=plans.map(({name,cents,relative},i)=>{
    const cap=relative===1?t("Hạn mức AI cơ bản","Base AI allowance"):
      t(`Gấp ${relative} lần Starter`,`${relative}× Starter allowance`);
    const price=(cents/100).toFixed(cents%100===0?0:2);
    return `<article><h2>${orbit(2+(i+3)%6)}${escape(name)}</h2>
      <div class="price"><b data-price="${cents}" data-capacity="${relative}">$${price}</b> <small>USD / ${t("tháng","month")}</small></div>
      <p class="cap">${cap}</p>
      <button type="button" class="${i<3?'primary':'secondary'}" aria-haspopup="dialog" aria-label="${t("Chọn","Choose")} ${escape(name)}">${t("Chọn gói","Choose plan")}</button></article>`;
  }).join("");
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Startup AI Plan · StartupBot</title>
<link rel="icon" href="https://startupbot.ai/startupbot-icon-192.png">
<style nonce="${nonce}">${styles}</style></head><body><div class="wrap">
<header><a class="brand"${inApp ? "" : external} href="${inApp ? "/" : web}"><img src="https://startupbot.ai/startupbot-icon-192.png" width="32" height="32" alt="">StartupBot</a>
<nav aria-label="${title}"><a href="#plans" aria-current="page">Startup AI Plan</a><a href="#billing">${t("Thanh toán","Billing")}</a></nav>
<a id="language" lang="${t("en","vi")}" href="/billing?lang=${t("en","vi")}${webEntry?'&amp;entry=web':''}">${t("English","Tiếng Việt")}</a></header>
<main>
<h1 tabindex="-1" data-plans="${title}" data-billing="${t("Quản lý Startup AI Plan","Manage Startup AI Plan")}">${title}</h1>
<div id="catalog">
<div class="title"><div>
<p class="sub">${t("So sánh hạn mức AI cho chat, tài liệu và soạn thảo.","Compare AI usage for chat, documents and writing.")}</p></div></div>
<section aria-label="${t("So sánh các gói","Compare plans")}">${cards}</section>
<p class="note">${tax} ${limits}</p></div>
<div id="account" hidden>
<div class="panel"><h2>${t("Đã có Startup AI Plan?","Already have a Startup AI plan?")}</h2>
<p>${t("Chọn gói đang dùng để kiểm tra trạng thái gia hạn và xem có thể huỷ hay không. Chọn gói khác để xem bạn có thể chuyển sang gói đó không. Đăng nhập bằng tài khoản đã mua gói.",
"Choose your current plan to manage renewal or cancel. Select another plan to see your upgrade or downgrade options.")}</p>
<a class="btn secondary" href="#plans">${t("Xem các gói","View plans")}</a>
<p>${t("Để xem hạn mức và thời điểm đặt lại, chọn tên gói trên web, mở Gói và thanh toán trên máy tính hoặc mở Cài đặt trong cuộc trò chuyện trên điện thoại.",
"To check your remaining allowance and next reset, select your plan name on the web, open Plan &amp; billing on desktop, or open Settings in your mobile chat.")}</p>
${open}<a class="btn secondary" ${billingTarget} href="https://app.startupbot.ai/billing?lang=${lang}&amp;view=credits${entry}">${t('Xem credit · Chưa mở bán','View credits · Not yet available')}</a></div>
<div class="panel"><h2>${t("Hoá đơn và phương thức thanh toán","Invoices and payment methods")}</h2>
<p>${t("Dùng tài khoản đã mua gói để tải hóa đơn gần nhất. Quản lý thẻ và thuê bao qua Dodo.","Use your StartupBot account for the latest invoice. Manage payment methods and subscriptions on Dodo.")}</p>
<a class="btn" id="invoiceLink" ${billingTarget} href="https://app.startupbot.ai/billing?lang=${lang}&amp;view=invoices${entry}">${t('Xem hóa đơn','View invoices')}</a>
${portal}</div>
<p>${t("Nếu không thấy lựa chọn huỷ gói hoặc không mở được Dodo, hãy gửi email từ tài khoản đã mua gói đến","If you cannot find the cancellation option or open Dodo, email us from your purchase account at")} <a href="mailto:support@startupbot.ai">support@startupbot.ai</a>.</p></div>
<details><summary>${t("Gia hạn và huỷ gói","Renewal and cancellation")}</summary><p>${subscription} ${t("Gói mua một lần không tự gia hạn.","One-time purchases do not renew.")}</p><a${external} href="${web}refunds/">${t("Chính sách huỷ","Cancellation policy")} ↗</a></details>
<details id="extraCredit"><summary>${t("Credit StartupBot","StartupBot credits")}</summary><p>${escape(creditNote(vi))}</p><a ${billingTarget} href="https://app.startupbot.ai/billing?lang=${lang}&amp;view=credits${entry}">${t('Xem các mức credit','See credit options')}</a></details>
<dialog aria-labelledby="chosen"><div class="row"><h2 id="chosen"></h2><button type="button" autofocus class="close" aria-label="${t("Đóng","Close")}">×</button></div>
<div id="selection"></div>
<div class="compare"><label for="compare">${t("So sánh giá niêm yết với","Compare list price with")}</label>
<select id="compare">${[...plans].sort((a,b)=>a.cents-b.cents).map(p=>'<option>'+escape(p.name)+'</option>').join("")}</select>
<output id="difference" for="compare"></output></div>
<p>${limits}</p><p>${tax} ${subscription}</p><a class="btn" id="continue"${billingTarget}>${t('Tiếp tục với tài khoản StartupBot','Continue with StartupBot')} →</a>${open}</dialog>
</main><footer><a${external} href="${web}">${t("Trang chủ","Home")}</a><a${external} href="${web}terms/">${t("Điều khoản","Terms")}</a><a${external} href="${web}privacy/">${t("Quyền riêng tư","Privacy")}</a><a href="mailto:support@startupbot.ai">support@startupbot.ai</a></footer>
</div><script nonce="${nonce}">${script}</script></body></html>`;
}
