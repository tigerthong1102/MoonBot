import {creditNote} from './credit-view.mjs';

// Server-render the purchase terms. The server revalidates both the amount and
// the individual account immediately before creating the hosted checkout.
export function creditForm(vi,entry,temporaryForm){
 const t=(a,b)=>vi?a:b, lang=t('vi','en');
 const login='/sign-in?billing=credits&amp;lang='+lang+entry;
 const plans='/billing?lang='+lang+entry+'#plans';
 const intro=`<p class="creditIntro">${t('Mua thêm lượt dùng AI cho gói tháng đang hoạt động.','Add more AI chat usage to your active monthly plan.')}</p>
 <p>${creditNote(vi)}</p>
 <p class="small">${t('Credit chỉ dùng trong StartupBot, không thể chuyển nhượng hay đổi thành tiền.','Credit is for use in StartupBot only. It cannot be transferred or redeemed for cash.')}</p>`;
 const panel=`<section id="creditCard" aria-label="Startup AI Credit">
 <form id="creditForm" method="post">
 <div id="amountEditor"><label id="amountLabel" for="amount">${t('Số tiền mua thêm','Amount to add')}</label>
 <div class="amountLine"><input id="amount" type="text" inputmode="decimal" maxlength="15" autocomplete="off" value="10" required aria-describedby="minimum creditStatus"><b>USD</b></div>
 <small id="minimum">${t('Tối thiểu 10 USD · Trả một lần','Minimum $10 · One-time payment')}</small></div>
 <div class="picks" id="amountPicks">${[10,25,50].map(n=>'<button class="alt" type="button" data-pick="'+n+'">$'+n+'</button>').join('')}</div>
 <div class="creditTotal" id="creditTotal"><span>${t('Trước thuế','Subtotal')}</span><strong id="subtotal">$10.00</strong></div>
 <small id="creditTax">${t('Dodo hiển thị thuế và tổng tiền trước khi bạn trả.','Dodo shows applicable tax and the final total before payment.')}</small>
 <div id="creditIdentity" hidden></div><div id="purchases" hidden></div>
 <div role="status" aria-live="polite" id="creditStatus"></div>
 <a id="creditLogin" class="btn" href="${login}" hidden>${t('Đăng nhập để tiếp tục','Sign in to continue')}</a>
 <a id="creditPlans" class="btn" href="${plans}" hidden>${t('Xem các gói tháng','View monthly plans')}</a>
 <label class="consent" id="creditConsent" hidden><input type="checkbox" required disabled id="creditAgree"><span>${t('Tôi đồng ý dùng credit khi hết hạn mức tuần và chấp nhận','Use my credit when my weekly allowance runs out. I agree to the')} <a href="https://startupbot.ai/${lang}/terms/#managed-ai" target="_blank" rel="noopener">${t('điều khoản','terms')}</a>.</span></label>
 <button type="submit" id="creditPay" disabled hidden>${t('Tiếp tục đến Dodo','Continue to Dodo')} →</button>
 <button type="button" id="creditRetry" class="alt" hidden>${t('Kiểm tra lại','Check again')}</button>
 </form>${temporaryForm}<noscript>${t('Bật JavaScript để tiếp tục.','Enable JavaScript to continue.')}</noscript></section>`;
 return {intro,panel};
}
export const creditStyles=`
#creditCard label[for=amount]{font-weight:650}#creditCard .amountLine{position:relative}
#creditCard .amountLine b{position:absolute;inset-inline-end:14px;top:50%;transform:translateY(-40%);color:var(--quiet);font-size:14px}
#creditCard #amount{padding:10px 62px 10px 14px;font-size:24px;font-weight:600;font-variant-numeric:tabular-nums}
#creditCard #amount[aria-invalid=true]{border-color:#c45a4c}
#creditCard small,.checkout .small,#purchases{display:block;font-size:13px;line-height:1.5;color:var(--quiet)}
#creditCard #minimum{margin-top:6px}.creditTotal,.picks{display:flex;align-items:center;justify-content:space-between;gap:8px}
.creditTotal,.picks{flex-wrap:wrap}.picks button{flex:1;min-width:max-content}.picks button[aria-pressed=true]{box-shadow:inset 0 0 0 1.5px var(--accent);color:var(--accent)}
.creditTotal{padding-top:16px;border-top:1px solid var(--line)}#subtotal{font-variant-numeric:tabular-nums}
#creditStatus:empty{display:none}#creditStatus,#creditIdentity,#creditConsent{overflow-wrap:anywhere;font-size:14px}
#creditStatus{padding:10px 12px;border-radius:10px;background:var(--soft)}#creditCard .btn{min-height:44px}
.checkout .creditIntro{font-weight:600}
`;
export function amountCents(text,vi){
 const value=text.trim();
 if(!(vi?/^\d{1,12}(?:[.,]\d{1,2})?$/:/^\d{1,12}(?:\.\d{1,2})?$/).test(value))return null;
 const [whole,fraction='']=value.split(/[.,]/);
 const n=Number(whole)*100+Number(fraction.padEnd(2,'0'));
 return n>=1000&&Number.isSafeInteger(n*8000)?n:null;
}
export const creditClient=String.raw`
(()=>{
const amountCents=${amountCents.toString()};
const vi=document.documentElement.lang==='vi', t=(a,b)=>vi?a:b;
const el=id=>document.getElementById(id), field=el('amount'), status=el('creditStatus');
const picks=[...document.querySelectorAll('[data-pick]')], agree=el('creditAgree'), pay=el('creditPay');
const money=new Intl.NumberFormat(vi?'vi-VN':'en-US',{currency:'USD',style:'currency'});
const show=(id,yes)=>el(id).hidden=!yes;
const cents=()=>amountCents(field.value,vi);
const origin='https://app.startupbot.ai', common={credentials:'same-origin',redirect:'error',cache:'no-store'};
const payLabel=pay.textContent, amountLabel=el('amountLabel').textContent;
function amountControls(locked,known=true){
 field.readOnly=locked;
 show('amountEditor',known);
 show('creditTax',known);
 show('amountPicks',!locked);
 show('minimum',!locked);
 show('creditTotal',!locked);
 for(const b of picks)b.disabled=busy||locked;
 el('amountLabel').textContent=locked?t('Đơn đang chờ thanh toán','Pending order'):amountLabel;
}
const flow=document.body?.dataset?.flow;
const stored='startup-ai-credit-amount-v3';
let order=null,busy=false,seq=0,timer,delayUntil=0,temporaryId;
const message=(a,b)=>{status.textContent=t(a,b)};
function reset(){
 if(field.readOnly){
  field.value=field.defaultValue;
  el('subtotal').textContent='';
  amountControls(true,false);
 }
 order=null;pay.textContent=payLabel;temporaryId=undefined;show('temporary',false);show('refreshWorkspace',false);
 el('leaveSession').checked=false;el('temporary').querySelector('button').disabled=false;agree.checked=false;agree.disabled=true;pay.disabled=true;
 for(const id of ['creditLogin','creditPlans','creditConsent','creditPay','creditRetry','creditIdentity','purchases'])show(id,false);
 el('creditIdentity').textContent='';el('purchases').replaceChildren();
}
function auth(){
 reset();
 if(flow)return message('Hãy mở lại Gói và thanh toán từ ứng dụng.','Reopen Plan & billing in the app.');
 status.textContent='';show('creditLogin',true);
}
function setRetry(){
 show('creditRetry',true);
 const wait=delayUntil-Date.now();
 el('creditRetry').disabled=wait>0;
 if(wait>0)timer=setTimeout(()=>{el('creditRetry').disabled=false},wait+1);
}
async function api(action,id,body,token){
 const res=await fetch((flow?'/billing/native/':'/billing/customer/')+action,{...common,method:'POST',headers:{'Content-Type':'application/json','x-startupbot-session':id},
  body:JSON.stringify({...body,credit:true}),signal:AbortSignal.timeout(action==='session'?20000:60000)});
 if(token!==seq)throw Error('stale');
 if(!res.ok){
  if(res.status===429)delayUntil=Date.now()+1000*Math.min(3600,Math.max(1,Number(res.headers.get('retry-after'))||60));
  throw Error(String(res.status));
 }
 return res.json();
}
async function check(n,token){
 if(location.origin!==origin){location.replace(origin+'/billing?view=credits&lang='+t('vi','en'));return}
 try{
  let who={id:flow};
  if(!flow){
    const r=await fetch('/api/auth/session',{...common,signal:AbortSignal.timeout(15000)});
    if(token!==seq)return;
    if(r.status===401)return auth();
    if(!r.ok)throw Error('session');
    who=await r.json();
    if(token!==seq)return;
    if(who.kind!=='session')return auth();
    if(who.id&&who.personalBotControls===true&&!who.email){
     temporaryId=who.id;status.textContent='';show('temporary',true);return;
    }
    if(!who.id||!who.email||!who.scopes?.includes('admin'))throw Error('403');
  }
  const s=await api('session',who.id,{cents:n},token);
  if(token!==seq||n!==cents())return;
  if(s.revision!=='extra-v2'||s.cents!==n||typeof s.email!=='string'||!s.email||(!flow&&s.email!==who.email))throw Error('changed');
  const editable=s.active===true&&!s.review&&!s.pending;
  amountControls(!editable,editable);
  show('creditIdentity',true);el('creditIdentity').textContent=s.email;
  for(const lot of s.lots||[]){
   const line=document.createElement('div');
   const balance=lot.belowBasisPoint===true&&lot.percent===0?t('<0,01','<0.01'):
     lot.percent.toLocaleString(t('vi-VN','en-US'),{maximumFractionDigits:2});
   line.textContent=balance+t('% còn lại · hết hạn ','% left · expires ')+new Date(lot.end).toLocaleDateString(t('vi-VN','en-US'));
   el('purchases').append(line);show('purchases',true);
  }
  if(s.review){message('Giao dịch cần được xác minh. Vui lòng liên hệ hỗ trợ và không thanh toán lại.','This payment needs review. Contact support and do not pay again.');return setRetry()}
  if(s.pending){
   if(s.resume===true&&s.active===true&&Number.isSafeInteger(s.resumeCents)&&s.resumeCents>=1000){
    amountControls(true);
    const due=money.format(s.resumeCents/100);
    field.value=(s.resumeCents/100).toFixed(2).replace('.',vi?',':'.');
    el('subtotal').textContent=due;
    for(const b of picks)b.setAttribute('aria-pressed',String(Number(b.dataset.pick)*100===s.resumeCents));
    message('Bạn có một đơn chưa hoàn tất. Chỉ tiếp tục nếu chưa thanh toán.','You have an unfinished order. Continue only if you have not paid.');
    order={id:who.id,email:s.email,creditScope:s.creditScope,cents:s.resumeCents,request:crypto.randomUUID(),resume:true};
    pay.textContent=t('Tiếp tục đơn ','Resume checkout · ')+due;
    agree.disabled=false;show('creditConsent',true);show('creditPay',true);
   }else message('Đang kiểm tra đơn. Nếu đã thanh toán, đừng thanh toán lần nữa. Bạn có thể quay lại thẻ Dodo để kiểm tra.','Your order is being checked. Check the original Dodo tab. If you have paid, do not pay again.');
   return setRetry();
  }
  if(s.active!==true){message('Cần gói tháng đang hoạt động để mua thêm credit.','You need an active monthly plan to add credit.');return show('creditPlans',true)}
  if(!s.offer){message('Hiện chưa thể nhận số tiền này. Bạn chưa bị tính phí.','This amount is currently unavailable. You have not been charged.');return setRetry()}
  status.textContent='';order={id:who.id,email:s.email,creditScope:s.creditScope,cents:n,request:crypto.randomUUID()};
  agree.disabled=false;show('creditConsent',true);show('creditPay',true);
 }catch(e){
  if(token!==seq)return;
  if(e.message==='401')return auth();
  if(e.message==='403'){
   message('Hãy xác minh email và kiểm tra quyền thanh toán của tài khoản.','Check your verified email and billing access before continuing.');
   return setRetry();
  }
  message('Chưa xác minh được tài khoản. Hãy kiểm tra lại.','We could not verify your account. Please check again.');setRetry();
 }
}
function refresh(now=false){
 if(busy)return;
 clearTimeout(timer);const token=++seq;reset();
 const n=cents();
 el('subtotal').textContent=n===null?'—':money.format(n/100);
 field.setAttribute('aria-invalid',String(n===null));
 for(const b of picks)b.setAttribute('aria-pressed',String(Number(b.dataset.pick)*100===n));
 if(n===null)return message('Nhập từ 10 USD, tối đa hai chữ số thập phân.','Enter at least $10 with up to two decimal places.');
 if(delayUntil>Date.now()){message('Vui lòng chờ trước khi kiểm tra lại.','Please wait before checking again.');return setRetry()}
 message('Đang kiểm tra tài khoản…','Checking your account…');
 if(now)check(n,token);else timer=setTimeout(()=>check(n,token),550);
}
field.addEventListener('input',()=>refresh());
for(const b of picks)b.onclick=()=>{
 if(busy||field.readOnly)return;
 const value=b.dataset.pick;
 // A second tap on the current quote is not a price change.
 if(order&&order.cents===Number(value)*100&&order.cents===cents())return;
 field.value=value;refresh();
};
el('creditRetry').onclick=()=>refresh(true);
agree.onchange=()=>{pay.disabled=!agree.checked||!order||busy};
el('creditLogin').onclick=()=>{try{if(!field.readOnly&&cents())sessionStorage.setItem(stored,JSON.stringify([Date.now(),field.value,vi]))}catch{}};
el('temporary').onsubmit=async e=>{
 e.preventDefault();
 if(busy||!temporaryId||el('temporary').hidden||!el('leaveSession').checked)return;
 const token=++seq;busy=true;field.disabled=true;for(const b of picks)b.disabled=true;
 const submit=el('temporary').querySelector('button');submit.disabled=true;
 try{
  const res=await fetch('/api/auth/logout',{...common,method:'POST',headers:{'x-startupbot-session':temporaryId,'Content-Type':'application/json'},
    body:'{}',signal:AbortSignal.timeout(15000)});
  if(!res.ok||(await res.json()).signedOut!==true)throw Error('signout');
  if(token!==seq)return;
  location.replace(el('creditLogin').href);
 }catch{
  if(token!==seq)return;
  message('Chưa xác nhận được đăng xuất. Hãy tải lại trang.','Sign-out could not be confirmed. Refresh the page.');
  show('refreshWorkspace',true);
 }
};
el('creditForm').onsubmit=async e=>{
 e.preventDefault();
 if(busy||!order||!agree.checked||order.cents!==cents())return;
 const token=++seq;busy=true;pay.disabled=agree.disabled=field.disabled=true;for(const b of picks)b.disabled=true;
 message('Đang mở Dodo…','Opening Dodo…');
 try{
  const {id,...body}=order;
  const result=await api('checkout',id,{...body,agree:true,revision:'extra-v2'},token);
  if(token!==seq)return;
  if(typeof result.url!=='string'||!/^https:\/\/checkout\.dodopayments\.com\/session\/cks_[\w-]+$/.test(result.url))throw Error('checkout');
  location.assign(result.url);
 }catch(error){
  if(token!==seq)return;
  busy=false;field.disabled=false;for(const b of picks)b.disabled=field.readOnly;reset();
  if(flow&&['401','409'].includes(error.message)){
   message('Mở lại Gói và thanh toán từ ứng dụng và kiểm tra trạng thái trước khi thử lại để tránh trả hai lần.',
     'Reopen Plan & billing in the app and check the payment status before trying again to avoid paying twice.');
   return;
  }
  message('Kiểm tra trạng thái trước khi thử lại để tránh thanh toán hai lần.','Check payment status before trying again to avoid paying twice.');setRetry();
 }
};
if(!flow)try{
 const [at,value,lang]=JSON.parse(sessionStorage.getItem(stored)||'[]');sessionStorage.removeItem(stored);
 if(lang===vi&&Date.now()-at<900000&&typeof value==='string'&&amountCents(value,vi))field.value=value;
}catch{}
addEventListener('pagehide',()=>{++seq;delayUntil=0;clearTimeout(timer);reset()});
addEventListener('pageshow',e=>{if(e.persisted){busy=false;field.disabled=false;for(const b of picks)b.disabled=field.readOnly;refresh(true)}});
refresh(true);
})();`;
