import {invoiceHelp} from './invoice-help.mjs';
import {purchaseSummary} from './purchase-summary.mjs';
import {planControls} from './plan-controls.mjs';
import catalog from './public-catalog.json' with {type:'json'};
import {styles} from './public-style.mjs';
import {creditClient,creditForm,creditStyles} from './credit-form.mjs';
const client=String.raw`
const el=id=>document.getElementById(id);
const vi=document.documentElement.lang==='vi',t=(a,b)=>vi?a:b;
const plan=document.body.dataset.plan,invoice=document.body.dataset.view==='invoices';
const inApp=document.body.dataset.hosted==='true';
const flow=inApp&&document.body.dataset.flow;
const servicing=invoice&&inApp&&!flow&&document.body.dataset.service==='true';
let sessionId,sessionEmail,temporaryId,receiptOwner;
const visible=(id,v)=>el(id).hidden=!v;
const renewalUnknown=t('Chưa xác minh được trạng thái tự động gia hạn.','Unable to verify auto-renewal.');
const msg=s=>{el('note').textContent=s;if(s)requestAnimationFrame(()=>el('note').scrollIntoView({block:'nearest'}))};
const waitText=d=>t('Vui lòng thử lại sau ','Please try again in ')+d+t(' giây.',Number(d)===1?' second.':' seconds.');
let busy=false,mode='login',state,challenge,refreshTimer,count=0;
const checkoutWait=new Map();
const fields=['cost','cycle','description','termsLabel'].filter(id=>el(id)).map(id=>[id,el(id).textContent]);
const heading=document.querySelector('h1'),original=heading.textContent;
const tiers=${JSON.stringify(catalog)};
${planControls}
${purchaseSummary}
const back=()=>{
 changes.reset();
 if(plan){visible('checkoutInfo',true);visible('summaryRows',false);el('summaryRows').replaceChildren()}
 clearTimeout(refreshTimer);state=null;heading.textContent=original;
 for(const [id,value] of fields)el(id).textContent=value;
 for(const id of ['cost','cycle'])if(el(id))visible(id,true);
 for(const id of ['account','download','order','retry','open'])visible(id,false);
 visible('logout',!inApp);
 el('agree').checked=false;el('who').textContent=el('state').textContent='';
};
function auth(next,factor){
 back();count=0;receiptOwner=undefined;
 mode=next;state=null;clearTimeout(refreshTimer);visible('login',true);visible('account',false);
 if(inApp){
   sessionId=sessionEmail=undefined;
   if(flow){
     visible('login',false);
     msg(t('Hãy mở lại Gói và thanh toán từ ứng dụng để xác nhận tài khoản.','Reopen Plan & billing in the app to confirm your account.'));
     return;
   }
   visible('emailLogin',!temporaryId);visible('temporary',!!temporaryId);
   el('leaveSession').checked=false;
   return;
 }
 const code=next==='verify'||next==='register',pw=next==='login'||next==='register';
 const n=factor==='totp'?6:8;
 el('email').readOnly=code;
 el('code').value='';el('code').pattern='[0-9]{'+n+'}';el('code').maxLength=n;
 el('code').disabled=!code;visible('codeBox',code);
 el('password').disabled=!pw;visible('passwordBox',pw);
 el('password').value='';el('password').autocomplete=next==='register'?'new-password':'current-password';
 el('password').minLength=next==='register'?15:1;
 el('codeLabel').textContent=factor==='totp'?t('Mã trong ứng dụng xác thực','Authenticator code'):t('Mã từ email','Code from email');
 el('passLabel').textContent=next==='register'?t('Mật khẩu mới (ít nhất 15 ký tự)','New password (15+ characters)'):t('Mật khẩu','Password');
 el('submit').textContent=next==='login'?t('Đăng nhập','Sign in'):next==='start'?t('Gửi mã xác minh','Send code'):next==='register'?t('Tạo tài khoản','Create account'):t('Xác nhận','Verify');
 el('change').textContent=next==='login'?t('Chưa có tài khoản? Đăng ký','Create an account'):t('Quay lại đăng nhập','Back to sign in');
}
function pollStatus(seconds){
 clearTimeout(refreshTimer);
 refreshTimer=setTimeout(()=>act(refresh),Math.min(2147483647,Math.max(6,seconds||0)*1000));
}
function deferCheckout(seconds){
 // A dispatched checkout may already be in review. Only re-read the session.
 if(seconds>0)checkoutWait.set(state.email,Date.now()+seconds*1000);
 state.canPay=false;
 visible('order',false);visible('retry',false);el('agree').checked=false;
 el('state').textContent=state.termsScope?
   t('Đang kiểm tra trạng thái xác nhận điều khoản.','Checking your acceptance of the updated terms.'):
   t('Kiểm tra trạng thái đơn trước khi thanh toán lại.','Check the order status before paying again.');
 pollStatus(seconds);
}
async function api(action,body={},pdf=false){
 if(servicing&&!['session','invoice'].includes(action)&&
    !(action==='manage'&&state?.paid&&body.plan===state.plan&&body.email===state.email&&
      ['cancel','keep'].includes(body.action)&&body.action===state.management?.action&&body.agree===true))throw Error('denied');
 const path=['session','checkout','invoice','manage'].includes(action)?'customer':'acceptance';
 const headers={'Content-Type':'application/json'};
 if(inApp){
   if(path!=='customer')throw Error('denied');
   if(flow)sessionId=flow;
   if(!sessionId&&action==='session'){
     const check=await fetch('/api/auth/session',{cache:'no-store',credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(15000)});
     if(!check.ok&&check.status!==401)throw Error('unavailable');
     const current=check.ok?await check.json():null;
     temporaryId=current?.kind==='session'&&current.personalBotControls===true&&!current.email?current.id:undefined;
     if(current?.kind==='session'&&current.email&&current.scopes?.includes('admin')){
       sessionId=current.id;sessionEmail=current.email;
     }
   }
   if(!sessionId){
     auth('login');
     throw Object.assign(Error('login'),{status:401});
   }
   headers['x-startupbot-session']=sessionId;
 }
 const res=await fetch('/billing/'+(flow?'native':path)+'/'+action,{method:'POST',headers,credentials:'same-origin',redirect:'error',cache:'no-store',body:JSON.stringify(path==='acceptance'?{...body,language:vi?'vi':'en'}:body),signal:AbortSignal.timeout(60000)});
 // Consent can become obsolete while the form is open. Re-read only
 // this receipt, through the same authenticated session, before showing it.
 if(res.status===409&&action==='checkout'&&body.termsScope&&receiptOwner===body.email)
   return {reloadReceipt:true};
 if(res.status===401||res.status===409){
   auth('login');
   throw Object.assign(Error(res.status===401?'login':'changed'),{status:res.status});
 }
 if(res.status===429){
   const retry=Number(res.headers.get('retry-after'));
   const d=Number.isSafeInteger(retry)&&retry>0?retry:60;
   if(action==='manage'&&body.action==='quote')changes.deferQuote(d);
   if(action==='checkout'&&state)deferCheckout(d);
   throw Error('wait '+d)}
 if(!res.ok)throw Error((await res.json()).error||'unavailable');
 if(pdf){if(!res.headers.get('content-type')?.startsWith('application/pdf'))throw Error('pdf');return res.blob()}
 const value=await res.json();
 if(servicing&&action==='session'&&(!sessionEmail||value?.email!==sessionEmail)){
   auth('login');
   throw Object.assign(Error('changed'),{status:409});
 }
 return value;
}
function syncPay(){
 el('pay').disabled=busy||!(state?.canPay||state?.termsScope)||el('order').hidden||!el('agree').checked;
}
el('agree').onchange=syncPay;
async function act(work){
 if(busy)return;busy=true;msg('');el('card').setAttribute('aria-busy','true');
 const buttons=[...document.querySelectorAll('button')];buttons.forEach(b=>b.disabled=true);
 try{await work()}catch(e){
  const code=e.message;
  if(temporaryId)visible('refreshWorkspace',true);
  msg(temporaryId?t('Không thể xác nhận đăng xuất. Tải lại trang để kiểm tra phiên.','Could not confirm sign-out. Refresh the page to check your session.'):
  code==='offer_unavailable'?t('Tạm thời chưa thể thanh toán gói này. Vui lòng thử lại sau.',
    'Checkout is temporarily unavailable for this plan. Please try again later.'):
  code==='changed'?t('Tài khoản, đơn hàng hoặc giá đã thay đổi. Vui lòng kiểm tra lại.','Your account, order or price has changed. Please check again.'):code==='login'?t('Đăng nhập bằng tài khoản StartupBot.','Sign in with your StartupBot account.'):
  code.startsWith('wait ')?waitText(code.slice(5)):
  code==='check_plan'?t('Hãy cập nhật trạng thái gói trước khi xác nhận lại.','Refresh your plan before confirming again.'):
  code==='missing'?t('Chưa có hóa đơn đã xác minh.','No verified invoice yet.'):
  code==='denied'||code==='signup'?t('Kiểm tra tài khoản và thông tin đăng nhập.','Check your account and sign-in details.'):
  state?.termsScope?t('Chưa xác nhận được điều khoản. Hãy cập nhật trạng thái đơn.',
    'Could not confirm acceptance of the terms. Refresh your order status.'):
  receiptOwner?t('Chưa thể xác minh trạng thái đơn. Hãy cập nhật lại.','Unable to verify your order. Refresh its status.'):
  t('Chưa xác minh được. Hãy kiểm tra lại trạng thái trước khi thanh toán.','Unable to verify. Check the status before paying again.'));
  if(!state&&el('account').hidden){
    if(['verify','register'].includes(mode)&&(['denied','signup'].includes(code)||code.startsWith('wait '))){
      el('code').value='';el('code').focus();
    }else auth('login');
  }
 }finally{buttons.forEach(b=>b.disabled=false);busy=false;syncPay();changes.syncButton();el('card').removeAttribute('aria-busy')}
}
// A plain URL, reload or restored tab must never open a new Dodo order.
function takeSelection(){
 if(!inApp||!plan)return;
 try{
   const marker=!flow&&location.hash?.startsWith('#purchase-')?location.hash.slice(10):'';
   if(marker)history.replaceState(null,'',location.pathname+location.search);
   const raw=sessionStorage.getItem('sb-purchase');
   sessionStorage.removeItem('sb-purchase');
   if(!raw)return;
   const item=JSON.parse(raw),age=Date.now()-item.at;
   if(!flow&&(!marker||marker!==item.navigation))return;
   if(item.plan===plan&&Number.isSafeInteger(item.at)&&age>=0&&age<60000)return item;
 }catch{}
}
let selection=takeSelection();
async function refresh(){
 const clicked=selection;
 selection=null;
 clearTimeout(refreshTimer);
 const observed=state?.email;
 const initial=!observed&&el('login').hidden&&el('account').hidden;
 try{
  let next=await api('session',{plan});
  if(typeof next?.email!=='string'||!next.email.trim())throw Error('unavailable');
  if(receiptOwner&&next.email!==receiptOwner){
    auth('login');
    throw Object.assign(Error('changed'),{status:409});
  }
  if(receiptOwner&&next.canPay)throw Error('unavailable');
  if(next.termsScope||next.orderReview)receiptOwner=next.email;
  else if(next.paid||next.ready)receiptOwner=undefined;
  if(servicing){
    if(next.paid===true&&!next.pass&&!next.pending&&!next.retryAfter&&tiers.some(p=>p.name.toLowerCase()===next.plan)){
      const selected=next.plan;
      next=await api('session',{plan:selected});
      if(next.plan!==selected)next.management=undefined;
    }else next.management=undefined;
    next.canPay=false;
  }
  back();state=next;
 }catch(e){
   back();
   if(initial&&e.status===401)return;
   if(e.status!==401&&e.status!==409){
     // A failed read cannot establish the current owner. Offer only a fresh status check.
     if(receiptOwner&&plan){
       for(const id of ['checkoutInfo','cost','cycle'])visible(id,false);
       heading.textContent=t('Trạng thái đơn hàng','Order status');
       el('description').textContent=t('Hãy cập nhật trạng thái đơn đã trả tiền.','Refresh the status of your paid order.');
     }else if(plan)el('description').textContent=renewalUnknown;
     visible('login',false);visible('account',true);visible('logout',false);
   }
   throw e;
 }
 const s=state;
 if(!invoice&&!s.paid&&!s.ready&&checkoutWait.has(s.email)){
   const now=Date.now(),until=Math.max(checkoutWait.get(s.email),now+(s.retryAfter||0)*1000);
   if(until>now){
     checkoutWait.set(s.email,until);
     s.retryAfter=Math.ceil((until-now)/1000);
   }else checkoutWait.delete(s.email);
 }
 changes.show(s);
 if(s.retryAfter>0||s.review||s.paid||s.ready)s.canPay=false;
 const managing=!el('management').hidden;
 if(plan)visible('checkoutInfo',!managing||s.management?.action==='upgrade'&&s.management.paymentLink===true);
 if(s.email!==observed)count=0;
 visible('login',false);visible('account',true);
 el('who').textContent=s.email;el('agree').checked=false;
 visible('order',!!s.canPay&&!invoice&&!s.pending);visible('retry',!!s.pending&&!!s.canPay&&!invoice);
 visible('download',(!flow||invoice)&&!!s.invoiceScope&&(invoice||(s.ready&&!s.pending&&!s.review&&s.invoicePlan===plan)));visible('open',!servicing&&!!s.ready);
 if(s.canPay){const price=new Intl.NumberFormat(vi?'vi-VN':'en-US',{minimumFractionDigits:2}).format(s.cents/100);el('pay').textContent=t('Đến Dodo · ','Continue to Dodo · ')+price+' USD'}
 const ownerPlan=s.plan||s.invoicePlan;
 const label=ownerPlan?ownerPlan.charAt(0).toUpperCase()+ownerPlan.slice(1):'';
 const mismatch=!managing&&!s.canPay&&!invoice&&!!ownerPlan&&ownerPlan!==plan&&(s.paid||s.pending);
 if(mismatch){
   if(s.pending||s.review){
     visible('cost',false);visible('cycle',false);if(s.pending)visible('checkoutInfo',false);
     heading.textContent=t('Trạng thái thanh toán','Payment status');
     el('description').textContent=t('Đang xác minh giao dịch cho ','Verifying the payment for ')+'Startup AI '+label+'.';
   }else{
     el('description').textContent=t('Gói hiện tại · ','Current plan · ')+'Startup AI '+label+'. '+
       t('Bạn vẫn dùng gói này đến hết kỳ đã thanh toán.','You keep this plan through the paid period.');
   }
 }else if(!invoice&&s.pass&&s.plan===plan){
   el('description').textContent=t('Bạn đã mua quyền sử dụng một lần, không tự gia hạn. Giá trên là giá gói tháng hiện tại.','Your one-time purchase does not renew. The price above is the current monthly price.');
 }else if(!invoice&&s.paid&&s.plan===plan){
   const description=el('description');
   if(s.pending||typeof s.autoRenew!=='boolean'||(s.management?.waiting&&s.autoRenew)){
     description.textContent=renewalUnknown;
   }else if(s.autoRenew){
     description.textContent=t('Đã bật tự động gia hạn.','Auto-renewal is on.');
   }else{
     description.textContent=t('Đã tắt tự động gia hạn.','Auto-renewal is off.');
     if(!s.management?.waiting&&s.ready&&!s.review&&Number.isSafeInteger(s.ends)&&s.ends>Date.now()&&s.ends<=8640000000000000){
       const end=new Date(s.ends).toLocaleString(vi?'vi-VN':'en-US',{dateStyle:'medium',timeStyle:'long'});
       description.textContent+=t(' Bạn có thể dùng gói đến ',' You have access until ')+end+'.';
     }
   }
 }

 el('state').textContent=s.retryAfter>0&&!invoice&&!s.ready&&!s.paid&&!s.review?
 t('Dodo đang tạm giới hạn yêu cầu. Kiểm tra lại sau ','Dodo is temporarily busy. Check again in ')+s.retryAfter+t(' giây.',' seconds.'):
 s.review&&s.renewalReview?t('Đang đối soát kỳ gia hạn. Đừng thanh toán lại. Để hủy gia hạn, mở email biên nhận của Dodo hoặc liên hệ support@startupbot.ai.',
   'Your renewal is being reviewed. Do not pay again. To cancel renewal, open your Dodo receipt email or contact support@startupbot.ai.'):
 s.review&&managing?t('Đang kiểm tra quyền sử dụng. Bạn vẫn có thể quản lý gói.','Checking access. You can still manage your plan.'):
 s.review?t('Đang đối soát giao dịch.','Your payment is being reviewed.'):
 s.ready?label+t(' đang hoạt động.',' is active.'):s.paid?t('Đã nhận tiền. Đang kiểm tra quyền sử dụng.','Payment received. Checking access.'):
 s.pending?t('Đang chờ xác nhận. Nếu đã trả tiền, đừng thanh toán lại.','Pending confirmation. Do not pay twice.'):
 s.invoiceScope&&invoice?t('Đã có hóa đơn cho ','Invoice available for ')+(s.invoicePlan||label)+'.':invoice?t('Chưa có hóa đơn.','No invoice yet.'):s.canPay?t('Xác nhận tài khoản nhận gói.','Confirm the account receiving the plan.'):
 t('Chưa thể đăng ký gói này bằng tài khoản hiện tại.','This plan is unavailable for this account.');
 showPurchase(s,managing);
 if(!invoice&&plan&&s.orderReview&&s.review&&s.pending&&!s.canPay){
   visible('checkoutInfo',false);
   for(const id of ['cost','cycle','summaryRows','retry','order'])visible(id,false);
   heading.textContent=t('Đối soát đơn hàng','Order under review');
   el('description').textContent='Startup AI '+label;
   el('state').textContent=t('Chúng tôi cần đối soát khoản thanh toán này. Vui lòng không trả tiền lần nữa. Để hủy gia hạn, mở email biên nhận của Dodo hoặc liên hệ support@startupbot.ai.',
     'We need to review this payment. Do not pay again. To cancel renewal, open your Dodo receipt email or contact support@startupbot.ai.');
   return;
 }
 if(!invoice&&plan&&s.termsScope&&s.plan===plan&&s.pending&&!s.canPay){
   visible('order',true);visible('checkoutInfo',false);
   for(const id of ['cost','cycle','summaryRows','retry'])visible(id,false);
   heading.textContent=t('Xác nhận điều khoản','Confirm updated terms');
   el('state').textContent=t('Đã nhận thanh toán. Bạn sẽ không bị trừ tiền lần nữa.',
     'Payment received. You won’t be charged again.');
   el('description').textContent=t('Để tiếp tục kích hoạt gói ','To continue activating ')+
     'Startup AI '+label+t(', hãy đọc và chấp nhận điều khoản mới.',', review and accept the updated terms.');
   el('termsLabel').textContent='';
   el('pay').textContent=t('Xác nhận điều khoản','Accept updated terms');
   return;
 }
 if(s.canPay&&s.replaceScope&&!invoice){
   const previous=tiers.find(p=>p.name.toLowerCase()===s.replacePlan);
   if(!previous)throw Error('changed');
   el('state').textContent=t('Chỉ tiếp tục nếu bạn chưa thanh toán đơn ','Continue only if you have not paid for ')+previous.name+'.';
   el('termsLabel').prepend(t('Tôi đồng ý đóng liên kết thanh toán ','I agree to close the unpaid ')+previous.name+
     t(' chưa dùng để chuyển sang gói này. ',' checkout and switch to this plan. '));
 }
 if(servicing&&s.paid&&!s.pass&&label){
   el('state').textContent+=' '+t('Gói hiện tại · ','Current plan · ')+'Startup AI '+label+'.';
   if(s.autoRenew===false)el('state').textContent+=t(' Đã tắt tự động gia hạn.',' Auto-renewal is off.');
   else if(!managing)el('state').textContent+=t(' Để kiểm tra hoặc huỷ gia hạn, liên hệ support@startupbot.ai.',
     'To check or cancel renewal, contact support@startupbot.ai.');
 }
 if(invoice&&s.invoiceScope&&!s.review&&s.invoiceAmounts?.currency==='USD'){
  const {subtotal,tax,total}=s.invoiceAmounts;
  if([subtotal,tax,total].every(v=>Number.isSafeInteger(v)&&v>=0)&&subtotal>0&&subtotal+tax===total){
   const money=new Intl.NumberFormat(vi?'vi-VN':'en-US',{style:'currency',currency:'USD',currencyDisplay:'code'});
   const rows=[[t('Trước thuế','Subtotal'),subtotal],[t('Thuế','Tax'),tax],[t('Tổng đã trả','Total paid'),total]];
   el('state').textContent+=' '+t('Hóa đơn gói gần nhất','Latest plan invoice')+' · '+rows.map(([name,n])=>name+' '+money.format(n/100)).join(' · ');
  }
 }
 if(!s.review&&((!servicing&&!s.ready&&(s.pending||s.paid||s.retryAfter>0))||s.management?.waiting)&&++count<=20)
   pollStatus(s.retryAfter);
 const selected=clicked&&(flow?clicked.flow===flow:sessionId&&clicked.session===sessionId&&sessionEmail===s.email);
 if(!initial||!selected||invoice||s.review||s.pending||s.retryAfter||Date.now()-clicked.at>=60000)return;
 // A current-plan, downgrade or resume click cannot become a purchase on expiry.
 if(managing&&s.management?.action==='upgrade'&&s.management.paymentLink&&s.autoRenew===true&&
    clicked.intent==='upgrade:'+s.plan+':'+s.ends&&s.management.ends===s.ends)return changes.preview();
 if(clicked.intent!=='buy'||s.replaceScope||managing)return;
 // Dodo cannot disclose the non-renewing pass that this purchase replaces.
 if(s.hosted===true&&s.canPay&&s.monthly&&!s.priorPass&&s.ready===false&&s.paid===false&&
    tiers.some(p=>p.name.toLowerCase()===plan&&p.cents===s.cents)){
   visible('order',false);
   el('state').textContent=t('Đang mở trang thanh toán Dodo…','Opening Dodo checkout…');
   await startCheckout({atDodo:true});
 }
}
if(inApp){
 el('temporary').onsubmit=e=>{
   e.preventDefault();
   if(!temporaryId||el('temporary').hidden||!el('leaveSession').checked)return;
   act(async()=>{
     const result=await fetch('/api/auth/logout',{method:'POST',credentials:'same-origin',redirect:'error',
       headers:{'x-startupbot-session':temporaryId,'Content-Type':'application/json'},
       body:'{}',signal:AbortSignal.timeout(15000)});
     if(!result.ok||(await result.json()).signedOut!==true)throw Error('changed');
     temporaryId=undefined;
     location.replace(el('emailSignIn').href);
   });
 };
}else{
el('change').onclick=()=>{msg('');auth(mode==='login'?'start':'login')};
el('login').onsubmit=e=>{e.preventDefault();act(async()=>{
 const email=el('email').value.trim(),password=el('password').value,code=el('code').value;
 const j=await api(mode,mode==='login'?{email,password}:mode==='start'?{email,language:vi?'vi':'en'}:mode==='register'?{email,password,code}:{email,code,challengeId:challenge});
 if(j.sent){auth('register');el('code').focus();return}
 if(j.challenge){challenge=j.challengeId;auth('verify',j.challenge);el('code').focus();return}
 if(!j.ok)throw Error('denied');
 el('password').value='';el('code').value='';await refresh();
})};
el('logout').onclick=()=>act(async()=>{await api('logout');auth('login');el('email').value='';location.reload()});
}
el('update').onclick=()=>act(refresh);
el('retry').onclick=()=>{
 if(busy||!state?.canPay||!state.pending||el('retry').hidden)return;
 clearTimeout(refreshTimer);visible('order',true);visible('retry',false);
 el('agree').checked=false;syncPay();el('agree').focus();
};
el('download').onclick=()=>act(async()=>{
 const blob=await api('invoice',{invoiceScope:state.invoiceScope},true);
 const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='StartupBot-invoice.pdf';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
 msg(t('Đã tải hóa đơn PDF.','Invoice downloaded.'));
});
async function startCheckout(consent){
 try{
   const result=await api('checkout',{email:state.email,plan,cents:state.cents,...consent,...(state.replaceScope&&{replaceScope:state.replaceScope}),revision:state.revision,monthly:state.monthly,language:vi?'vi':'en'});
   if(typeof result?.url!=='string'||!/^https:\/\/checkout\.dodopayments\.com\/session\/cks_[\w-]+$/.test(result.url))throw Error('invalid');
   visible('order',false);location.assign(result.url);
 }catch(error){
   if(state?.canPay)deferCheckout(0);
   throw error;
 }
}
el('order').onsubmit=e=>{
 e.preventDefault();
 if(!state||el('order').hidden||!el('agree').checked)return;
 if(state.termsScope)return act(async()=>{
   const result=await api('checkout',{email:state.email,plan,termsScope:state.termsScope,cents:state.termsCents,
     agree:true,monthly:true,revision:state.revision,language:vi?'vi':'en'});
   if(result?.accepted!==true&&!result?.reloadReceipt)throw Error('changed');
   await refresh();
 });
 if(state.canPay)act(()=>startCheckout({agree:true}));
};
addEventListener('pageshow',e=>{if(e.persisted)location.reload()});
act(refresh);
`;
export function orderPage(req){
 const u=new URL(req.url), vi=u.searchParams.get('lang')==='vi',t=(a,b)=>vi?a:b;
 const inApp=u.origin==='https://app.startupbot.ai';
 const service=u.searchParams.getAll('entry').includes('service');
 const entry=service?'&amp;entry=service':inApp&&u.searchParams.get('entry')==='web'?'&amp;entry=web':'';
 const lang=vi?'vi':'en',sel=u.searchParams.get('plan'),view=u.searchParams.get('view');
 const plan=catalog.find(p=>p.name.toLowerCase()===sel),credit=view==='credits',invoices=view==='invoices';
 const nonce=crypto.randomUUID();
 const headers={'Content-Type':'text/html; charset=utf-8','Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow','X-Content-Type-Options':'nosniff','Content-Security-Policy':`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src 'self' https://startupbot.ai; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`};
 if(!(plan&&!view||(invoices||credit)&&!sel)||['plan','view'].some(k=>u.searchParams.getAll(k).length>1))return new Response(null,{status:404,headers});
 if(service&&(!inApp||!invoices||u.searchParams.has('plan')||u.searchParams.getAll('entry').length!==1))return new Response(null,{status:400,headers});
 const flow=inApp&&u.searchParams.get('entry')==='native'?u.searchParams.get('flow'):'';
 if(inApp&&(u.searchParams.has('flow')||u.searchParams.getAll('entry').includes('native'))&&
    (u.searchParams.getAll('entry').length!==1||u.searchParams.getAll('flow').length!==1||
     !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(flow)))return new Response(null,{status:400,headers});
 const temporaryForm=`<form id="temporary" hidden>
 <p>${t('Bạn đang dùng phiên tạm với khóa API riêng. Để giữ phiên này, hãy mở trang này trong cửa sổ riêng tư và đăng nhập bằng email.','You are using a temporary session with your own API key. To keep it, open this page in a private window and sign in with email.')}</p>
 <label class="consent"><input id="leaveSession" type="checkbox" required>
 <span>${t('Tôi hiểu rằng đăng xuất sẽ xóa khóa đã lưu trong trình duyệt và mất quyền truy cập các cuộc trò chuyện tạm.','I understand that signing out removes my saved key from this browser and ends access to my temporary chats.')}</span></label>
 <button type="submit">${t('Đăng xuất và tiếp tục','Sign out and continue')}</button>
 <a hidden id="refreshWorkspace" href="">${t('Tải lại trang','Refresh page')}</a>
 <a href="/">${t('Giữ phiên và quay lại trò chuyện','Keep this session and return to chat')}</a></form>`;
 const topup=credit?creditForm(vi,entry,temporaryForm):null;
 const title=service?t('Gia hạn và hóa đơn','Renewal and invoices'):credit?'Startup AI Credit':invoices?t('Hóa đơn','Invoices'):'Startup AI '+plan.name;
 const account=`<section id="card" aria-label="${title}">
 ${inApp?`<div id="login" hidden>
 ${temporaryForm}
 <div id="emailLogin"><p>${t('Đăng nhập bằng tài khoản StartupBot để tiếp tục.','Sign in with your StartupBot account to continue.')}</p>
 <a id="emailSignIn" class="btn" href="/sign-in?billing=${invoices?'invoices':sel}&amp;lang=${lang}${entry}">${t('Đăng nhập','Sign in to StartupBot')}</a>
 <a href="">${t('Đã đăng nhập? Tải lại','Already signed in? Refresh')}</a></div></div>`:`
 <form id="login" hidden method="post"><h2>${t('Tài khoản StartupBot','StartupBot account')}</h2>
 <p>${t('Dùng cùng tài khoản trên web, máy tính và điện thoại.','Use the same account on the web, on desktop, and on mobile.')}</p>
 <label>Email<input id="email" type="email" maxlength="254" autocomplete="username" required></label>
 <label id="codeBox" hidden><span id="codeLabel"></span><input id="code" inputmode="numeric" autocomplete="one-time-code" required disabled></label>
 <label id="passwordBox" hidden><span id="passLabel"></span><input id="password" type="password" maxlength="128" required disabled></label>
 <button id="submit" type="submit"></button><button class="alt" id="change" type="button"></button></form>`}
 <div id="account" hidden><h2 id="who"></h2><p id="state" aria-live="polite"></p>
 <a id="open" class="btn" hidden href="https://app.startupbot.ai/#plan-updated">${t('Mở StartupBot','Open StartupBot')}</a>
 <button id="download" hidden>${t('Tải hóa đơn PDF','Download invoice PDF')}</button>
 <button id="retry" hidden>${t('Chưa thanh toán? Mở lại đơn','Unpaid? Reopen checkout')}</button>
 <div id="management" hidden>
 <div id="changeInfo" aria-live="polite"></div>
 <button type="button" id="reviewPlan" hidden></button>
 <form id="confirmPlan" method="post" hidden>
 <label class="consent"><input id="acceptChange" type="checkbox" required><span id="changeConsent"></span></label>
 <button type="submit" id="applyChange" disabled></button>
 <button type="button" class="alt" id="returnPlan">${t('Quay lại','Back')}</button>
 </form></div>
 <form id="order" method="post" hidden>
 <label class="consent"><input type="checkbox" id="agree" required><span><span id="termsLabel">${t('Tôi xác nhận gói tháng tự gia hạn cho đến khi huỷ.','I confirm a monthly subscription that renews until cancelled.')}</span>
 ${t('Tôi đồng ý với','I agree to the')} <a href="https://startupbot.ai/${lang}/terms/#managed-ai" target="_blank" rel="noopener">${t('điều khoản','terms')}</a>.</span></label>
 <button type="submit" id="pay" disabled>${t('Tiếp tục đến Dodo','Continue to Dodo')} →</button></form>
 <div class="tools"><button id="update">${t('Cập nhật','Refresh')}</button><button id="logout">${t('Đăng xuất','Sign out')}</button></div></div>
 <p id="note" role="status"></p><noscript>${t('Vui lòng bật JavaScript.','Enable JavaScript to continue.')}</noscript></section>`;
 const description=invoices?t('Tải hóa đơn gói gần nhất đã xác nhận. Với Startup AI Credit, hãy xem biên nhận của Dodo.','Download your latest verified plan invoice. For Startup AI Credit, check your Dodo receipt.'):t('Hạn mức đặt lại mỗi 7 ngày. Gói tháng tự gia hạn đến khi huỷ.','Allowance resets every 7 days. Monthly plans renew until cancelled.');
 const html=`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
 <title>${title} · StartupBot</title><meta name="application-name" content="Startup AI Plan"><style nonce="${nonce}">${styles}
 .checkout{max-width:944px;margin-inline:auto}.checkout main{display:grid;grid-template-columns:minmax(0,1.32fr) minmax(0,1fr);align-items:start;gap:clamp(20px,4vw,60px);padding:clamp(28px,7vh,76px) 0}
 .checkout section,.checkout form,.checkout #account,.checkout #emailLogin{display:grid;grid-template-columns:minmax(0,1fr);gap:15px}
 .checkout header a,.consent{min-height:44px}.checkout header a{display:flex;align-items:center}
 .checkout #account{margin:20px 0}.checkout button:disabled{cursor:default;opacity:.55}
 .checkout section{background:var(--panel);padding:24px;border:1px solid var(--line);border-radius:19px}
 .checkout p{line-height:1.55;margin:9px 0;font-size:15px}.checkout h1{margin:0 0 12px}.checkout h2{overflow-wrap:anywhere;font-size:19px}
 .checkout #cost{font-size:clamp(30px,4.5vw,48px);font-weight:680;letter-spacing:-.05em}.checkout a:not(.btn){color:var(--accent)}
 .checkout input:not([type=checkbox]){width:100%;padding:11px;font:inherit;font-size:16px;color:inherit;background:var(--paper);border:1px solid var(--line);border-radius:10px;margin-top:5px}
 .checkout #changeConsent{min-width:0;overflow-wrap:anywhere}
 .consent,.tools{display:flex;gap:9px;align-items:baseline}.checkout button{min-height:44px;background:var(--accent);color:var(--panel)}.checkout .alt,.tools button{background:var(--soft);color:var(--ink)}.tools button{flex:1}
 .consent input[type=checkbox]{flex-shrink:0;width:18px;height:18px;align-self:start;accent-color:var(--accent)}
 /* WebKit lightens native fills in dark mode but leaves the tick white.
    Preserve the native control for forced colors, focus and interaction. */
 @media(forced-colors:none){
  .consent input[type=checkbox]:checked{appearance:none;border:0;padding:0;border-radius:4px;background:#526bd2;background:light-dark(var(--accent),#526bd2)}
  .consent input[type=checkbox]:checked::after{display:block;content:"";width:5px;height:9px;border:solid #fff;border-width:0 2px 2px 0;transform:translate(6px,2px) rotate(45deg)}
 }
 #summaryRows{margin:16px 0;max-width:420px}
 #summaryRows>div{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:15px;padding:6px 0}
 #summaryRows>div:last-child{border-top:1px solid var(--line);margin-top:6px;padding-top:12px;font-size:17px;font-weight:620}
 #summaryRows strong{font-variant-numeric:tabular-nums}
 #changeInfo{line-height:1.5;margin:12px 0;font-size:14px}#changeInfo>div{display:flex;justify-content:space-between;gap:10px;padding:5px 0;flex-wrap:wrap}
 #changeInfo>div:last-of-type{border-top:1px solid currentColor;margin:5px 0;font-size:16px;font-weight:600}
 #temporary>a{display:flex;align-items:center;min-height:44px;width:fit-content;max-width:100%}
 #note:empty{display:none}.checkout #note{color:var(--accent)}[hidden]{display:none!important}
 @media(max-width:740px){.checkout main{display:block;padding-top:18px}.checkout header{min-height:54px;align-items:center}.checkout section{padding:17px;margin-top:20px}.checkout p{font-size:14px}.checkout #account,.checkout #who,.checkout #state{margin:0}}
 @media(max-width:340px){.checkout main{padding-top:6px}}
 ${credit?creditStyles:''}
 </style></head><body data-hosted="${inApp}"${flow?' data-flow="'+flow+'"':''}${service?' data-service="true"':''} data-plan="${plan?sel:''}" data-view="${view||'plan'}" data-cents="${plan?.cents??0}"><div class="wrap checkout">
 <header><a href="${inApp?'/':'/'+lang+'/'}" class="brand"><img src="https://startupbot.ai/startupbot-icon-192.png" width="28" height="28" alt="">StartupBot</a>${service?'':`<a href="/billing?lang=${lang}${entry}#plans">${t('Xem các gói','View plans')}</a>`}</header>
 <main><div><h1>${title}</h1>
 ${plan?`<div id="summaryRows" hidden></div><div id="cost">${plan.cents/100} USD</div><p id="cycle">${t('Giá mỗi tháng trước thuế','Monthly price before tax')}</p>`:''}
 ${credit?topup.intro:`<p id="description">${description}</p>`}
 <div id="checkoutInfo"${service?' hidden':''}>${invoiceHelp(t)}
 </div></div>
 ${credit?topup.panel:account}
 </main><footer><a href="https://startupbot.ai/${lang}/terms/">${t('Điều khoản','Terms')}</a><a href="https://startupbot.ai/${lang}/privacy/">${t('Quyền riêng tư','Privacy')}</a><a href="mailto:support@startupbot.ai">support@startupbot.ai</a></footer>
 </div><script nonce="${nonce}">try{const x=localStorage.getItem("startupbot-site-theme");if(x==="dark"||x==="light")document.documentElement.dataset.theme=x}catch{}
 ${credit?creditClient:client}</script></body></html>`;
 return new Response(req.method==='HEAD'?null:html,{headers});
}
