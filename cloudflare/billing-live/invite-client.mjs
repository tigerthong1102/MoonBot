export function run(){
 const $=id=>document.getElementById(id);
 const show=(id,visible)=>{$(id).hidden=!visible};
 const write=(id,text)=>{$(id).textContent=text};
 const message=(msg='',error=false)=>{$('msg').className=error?'error':'';write('msg',msg)};
 const date=t=>new Date(t).toLocaleString('vi-VN',{dateStyle:'short',timeStyle:'short'});
 const fail='Chưa thể xác nhận. Hãy cập nhật trạng thái trước khi thử lại. Nếu đã trả tiền, đừng thanh toán lần nữa.';
 const errors={denied:'Kiểm tra email được mời, mã xác minh hoặc mật khẩu. Nếu đã có tài khoản, hãy chọn Đăng nhập.',signup:'Nhập mã 8 chữ số và mật khẩu mới dài ít nhất 15 ký tự.',wait:'Bạn đã thử nhiều lần. Vui lòng đợi rồi thử lại.',login:'Phiên đã hết hạn. Vui lòng đăng nhập lại.'};
 let mode='start',challenge='',state,busy=false,timer,polls=0;
 const manage=location.search==='?manage=1';
 if(!manage&&(location.search||location.hash))window.history.replaceState(null,'','/billing/acceptance');
 function auth(m,factor){
   mode=m;
   const reg=m==='register',log=m==='login',verify=m==='verify',hasCode=reg||verify;
   show('auth',true);show('account',false);show('loading',false);
   show('codes',hasCode);show('passwords',reg||log);
   const len=factor==='totp'?6:8;
   $('code').value='';$('pass').value='';
   $('mail').readOnly=hasCode;
   $('code').required=hasCode;$('code').disabled=!hasCode;$('code').maxLength=len;
   $('code').pattern='[0-9]{'+len+'}';
   $('pass').disabled=!(log||reg);$('pass').required=log||reg;
   $('pass').minLength=reg?15:1;$('pass').autocomplete=reg?'new-password':'current-password';
   write('codeLabel','Mã xác minh '+len+' chữ số');
   write('passLabel',reg?'Mật khẩu mới (ít nhất 15 ký tự)':'Mật khẩu StartupBot');
   write('title',m==='start'?'Xác minh email':reg?'Tạo tài khoản':log?'Đăng nhập':'Xác minh đăng nhập');
   write('hint',m==='start'?'Dùng địa chỉ email được mời để tạo tài khoản StartupBot.':log?'Dùng tài khoản StartupBot đã được mời.':factor==='totp'?'Nhập mã trong ứng dụng xác thực.':'Nhập mã mới nhất đã gửi tới email của bạn.');
   write('submit',m==='start'?'Gửi mã xác minh':reg?'Tạo tài khoản và tiếp tục':log?'Đăng nhập':'Xác nhận');
   write('change',m==='start'?'Đã có tài khoản? Đăng nhập':log?'Tạo tài khoản':'Quay lại');
 }
 async function post(action,body={}){
   const res=await fetch('/billing/acceptance/'+action,{method:'POST',credentials:'same-origin',redirect:'error',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(60000)});
   const data=await res.json();if(!res.ok)throw Error(data.error||'service');return data;
 }
 function clear(){
   state=null;clearTimeout(timer);challenge='';polls=0;
   for(const id of ['auth','ai','order'])$(id).reset();
   for(const id of ['identity','reply','model','remaining','reset','status'])write(id,'');
   show('ai',false);show('order',false);
 }
 async function perform(fn){
   if(busy)return;
   busy=true;message();
   const buttons=Array.from(document.querySelectorAll('button'));
   buttons.forEach(b=>b.disabled=true);
   try{await fn()}catch(e){
     if(e.message==='login'){clear();auth('login')}
     if(!$('loading').hidden){auth('start')}
     message(errors[e.message]||fail,true);
   }finally{buttons.forEach(b=>b.disabled=false);$('send').disabled=!!state?.settling;busy=false}
 }
 function schedule(){
   clearTimeout(timer);
   if(polls>=36)return;
   timer=setTimeout(()=>{if(busy||document.hidden){schedule();return}polls++;perform(refresh)},5000);
 }
 async function refresh(initial=false){
   clearTimeout(timer);
   try{state=await post('status')}catch(e){
     if(initial&&e.message==='login'){auth('start');return}
     throw e;
   }
   const {email,ready,enroll,paid,pending,status,ends,remaining,next,models}=state;
   show('account',true);show('auth',false);show('loading',false);
   write('identity',email);
   if(!manage&&ready&&paid&&!state.review&&state.kind==='pass50'&&state.cents===50){
     show('order',false);show('ai',false);write('headline','Plus đã kích hoạt');
     message('Đang mở StartupBot…');
     location.replace('https://app.startupbot.ai/#plan-updated');
     return;
   }
   write('headline',ready?'Plus đã kích hoạt':paid?'Đã nhận thanh toán':pending?'Đang chờ Dodo':'Xác nhận gói');
   const mayBuy=state.kind==="pass50"&&state.cents===50&&enroll&&!paid&&!ready&&(status==='new'||pending);
   show('order',mayBuy);show('ai',ready);
   write('buy',pending?'Mở lại phiên Dodo · 0,50 USD':'Tiếp tục đến Dodo · 0,50 USD');
   write('status',ready?'Không tự gia hạn. Bạn có thể dùng AI đến '+date(ends)+'.':
    paid?(state.review?'Khoản thanh toán đang được kiểm tra. Vui lòng liên hệ hỗ trợ.':'Đang cấp quyền dùng AI. Bạn không cần thanh toán lại.') :
    status==='active'?'Lượt Plus của bạn đã kết thúc.':pending?'Nếu đã trả tiền, hãy đợi xác nhận. Chỉ mở lại Dodo khi bạn chưa thanh toán.':
    mayBuy?'Bạn sẽ chuyển đến Dodo để thanh toán cho đúng tài khoản trên.':'Tạm dừng nhận thanh toán. Liên hệ hỗ trợ nếu bạn cần kiểm tra đơn.');
   if(ready){
     const current=$('model').value;
     $('model').replaceChildren(...models.map(m=>new Option(m.split('/').pop(),m)));
     if(models.includes(current))$('model').value=current;
     write('remaining','Hạn mức còn lại trong đợt này · '+remaining.toLocaleString('vi-VN',{maximumFractionDigits:2})+'%');
     document.querySelector('progress').value=remaining;
     if(state.settling){
       message(state.receiptReview?'Đang đối soát mức sử dụng. Liên hệ hỗ trợ nếu cần.':'Đang cập nhật hạn mức…');
       if(!state.receiptReview)schedule();
     }
     write('reset',next?'Đặt lại lúc '+date(next):'Đợt cuối của kỳ sử dụng.');
   }else if(pending||paid)schedule();
 }
 $('change').onclick=()=>{message();auth(mode==='start'||mode==='verify'?'login':'start')};
 $('auth').onsubmit=e=>{e.preventDefault();perform(async()=>{
   const email=$('mail').value.trim(),code=$('code').value,password=$('pass').value;
   const body=mode==='start'?{email}:mode==='login'?{email,password}:mode==='register'?{email,code,password}:{email,challengeId:challenge,code};
   const data=await post(mode,body);
   if(data.sent){auth('register');$('code').focus();return}
   if(data.challenge){challenge=data.challengeId;auth('verify',data.challenge);$('code').focus();return}
   if(!data.ok)throw Error('denied');
   $('pass').value='';$('code').value='';await refresh();
 })};
 $('refresh').onclick=()=>{polls=0;perform(refresh)};
 $('logout').onclick=()=>perform(async()=>{await post('logout');clear();auth('login');message('Đã đăng xuất khỏi trang thanh toán.')});
 $('order').onsubmit=e=>{e.preventDefault();perform(async()=>{
   if(!state?.enroll||state.cents!==50||state.kind!=='pass50'||state.paid||!$('agree').checked)return;
   message('Đang kiểm tra giá và chuyển đến Dodo…');
   const data=await post('purchase',{agree:true,cents:50,kind:"pass50",revision:state.revision});
   if(!/^https:\/\/checkout\.dodopayments\.com\/session\/cks_[a-zA-Z0-9_-]+$/.test(data.url))throw Error('checkout');
   show('order',false);location.assign(data.url);
 })};
 $('ai').onsubmit=e=>{e.preventDefault();perform(async()=>{
   const text=$('prompt').value.trim();if(!state?.ready||state.settling||!text)return;polls=0;
   write('reply','');message('Đang tạo bản nháp…');
   try{const data=await post('draft',{id:crypto.randomUUID(),model:$('model').value,text});write('reply',data.reply);message()}
   catch(e){if(e.message==='login')throw e;message('Chưa tạo được bản nháp. Vui lòng kiểm tra hạn mức và cập nhật trạng thái.',true)}
   await refresh();
 })};
 window.addEventListener('pageshow',e=>{if(e.persisted){clear();perform(()=>refresh(true))}});
 perform(()=>refresh(true));
}
