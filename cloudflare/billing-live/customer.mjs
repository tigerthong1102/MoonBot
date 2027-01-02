import {creditCustomer} from './credit-customer.mjs';
import {chatBinding} from './chat-binding.mjs';
import {createHash} from 'node:crypto';
import {verifiedBuyer,json,approved} from './access.mjs';
import {createDodoApi,dodoRetryAt} from '../../apps/ai-pilot/commercial/dodo-api.mjs';
import {managedTermsRevision} from '../../apps/ai-pilot/commercial/managed-terms.mjs';
import catalog from './public-catalog.json' with {type:'json'};
const hash=v=>createHash('sha256').update(v.trim().toLowerCase()).digest('hex');
export function returnToApp(){
 return new Response(null,{status:303,headers:{Location:'https://app.startupbot.ai/#plan-updated','Referrer-Policy':'no-referrer','Cache-Control':'no-store'}});
}
export function resolveOffer(env,user){
 if(!user?.id||user.emailVerified!==true||!user.email)return;
 const h=hash(user.email);
 if(h===JSON.parse(env.PRIVATE_CONFIG).invite)return 'plus';
 if(env.PRO_PRODUCT&&h===env.PRO_INVITE)return 'pro';
 if(env.MONTHLY&&env.MONTHLY_CONFIG)return 'subscription';
}
const ledger=(env,kind)=>kind==='subscription'?env.MONTHLY.getByName('monthly-v1'):
 env.ACCEPT.getByName(kind==='pro'?'acceptance-pro-v1':'acceptance-pass-v1');
const planById=id=>catalog.find(x=>x.name.toLowerCase()===id);
const resumable=s=>s.pending===true&&s.paid===false&&s.ready===false&&s.eligible===true&&
 !s.review&&!s.retryAfter&&!s.settling&&!s.reconciling&&!s.receiptReview&&!s.renewalReview&&
 !!planById(s.plan)&&s.resumePlan===s.plan;
async function accountLedger(env,user,planId,showResume=false,allowSwitch=false,withReceipt=false) {
 const legacy=resolveOffer(env,user);
 if(!legacy)return {};
 const stub=ledger(env,legacy);
 if(legacy==='subscription'||!env.MONTHLY||!env.MONTHLY_CONFIG)return {kind:legacy,stub};
 const status=await stub.request('status',user,{});
 const held=status.pending||status.review||status.settling||status.reconciling||status.receiptReview;
 const expired=Number.isFinite(status.ends)&&status.ends<=Date.now();
 const subscription={kind:'subscription',stub:ledger(env,'subscription')};
 if(!held&&(expired||(!status.ready&&!status.paid)))return {...subscription,previous:stub};
 const active=await subscription.stub.status(user,planId,allowSwitch,withReceipt);
 if(active.paid||active.ready||active.hadPaidPeriod||
    (status.review&&(active.pending||(active.plan&&await subscription.stub.receipt(user))))){
   if(status.review||status.pending)
     return {...subscription,status:{...active,eligible:false},servicingOnly:true};
   return {...subscription,status:active,previous:stub};
 }
 // A pending order can require action in billing. Chat still uses the
 // paid pass until the monthly ledger has a period for this account.
 if(allowSwitch&&!held&&(active.termsScope||active.orderReview)&&(showResume||planId===active.plan))
   return {...subscription,status:active,previous:stub};
 const resume=showResume&&env.MONTHLY_ENROLL==='open'&&resumable(active);
 const target=resume?active.plan:planId;
 if(!held&&status.ready===true&&status.paid===true&&status.plan===legacy&&status.cents===50&&
    status.kind===(legacy==='plus'?'pass50':'pro50')&&Number.isSafeInteger(status.ends)&&
    status.ends>Date.now()&&planById(target)?.cents>planById(legacy)?.cents){
   let receipt;
   try { receipt=await stub.receipt(user) }
   catch(error) { if(!resume)throw error }
   if(receipt?.kind===status.kind&&receipt.plan===legacy&&receipt.amount===50&&receipt.paymentId){
     if(resume)return {kind:legacy,stub,status:{...status,pendingUpgrade:active.plan,canReplace:active.canReplace===true},priorReceipt:receipt};
     return {...subscription,status:active,priorReceipt:receipt,priorPass:{plan:legacy,ends:status.ends}};
   }
   if(resume)return {kind:legacy,stub,status,checkingUpgrade:true,priorReceipt:null};
 }
 return {kind:legacy,stub,status,checkingUpgrade:showResume&&active.pending};
}
export function routes(env,{passOnly=false}={}){
 async function route(op,user,data){
   const {kind,stub,status,checkingUpgrade}=await accountLedger(env,user,undefined,op==='status');
   if(passOnly&&kind!=='plus')return null;
   if(!kind)return {ready:false};
   if(op==='status'&&status)return checkingUpgrade?{...status,allowedTiers:[]}:status;
   if(kind==='subscription'){
     if(op==='status')return stub.status(user);
     if(op==='prepare')return {prepared:false};
     return stub.draft(user,data);
   }
   if(op==='stream'||op==='draft'){
     const {chatVia,chatScope,...legacy}=data;
     if(chatScope!==undefined&&chatScope!==chatBinding(chatVia,user.id))throw Error('identity');
     data=legacy;
   }
   return op==='stream'?stub.streamReply(user,data):stub.request(op,user,data);
 }
 return {request:route,streamReply:(user,data)=>route('stream',user,{...data,stream:true}),
  async hook(bytes,h){
    const codes=await Promise.all(['plus',...(env.PRO_PRODUCT?['pro']:[]),...(env.MONTHLY&&env.MONTHLY_CONFIG?['subscription']:[])].map(k=>ledger(env,k).hook(bytes,h)));
    return codes.find(c=>c>=500)??codes.find(c=>c>=400)??202;
  }};
}
const binding=(user,r)=>r?.paymentId?createHash('sha256').update(JSON.stringify(['invoice-v1',user.id,r.paymentId])).digest('hex'):null;
function invoiceAmounts(r){
 if(!r?.paymentId||!Number.isSafeInteger(r.tax)||r.tax<0)return;
 const subtotal=r.subscriptionId?r.cents:r.kind==='pro50'?r.amount:r.kind==='pass50'?r.amount-r.tax:undefined;
 if(!Number.isSafeInteger(subtotal)||subtotal<=0||!Number.isSafeInteger(subtotal+r.tax))return;
 return {currency:'USD',subtotal,tax:r.tax,total:subtotal+r.tax};
}
const waiting=n=>Response.json({error:'wait'},{status:429,headers:{'Retry-After':String(n),'Cache-Control':'private, no-store'}});
const safeHeaders={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Type':'application/pdf',
 'Content-Disposition':'attachment; filename="StartupBot-invoice.pdf"','Content-Security-Policy':"default-src 'none'; sandbox",'Referrer-Policy':'no-referrer'};
export async function invoice(env,user,stub,again,scope){
 const r=await stub.receipt(user);
 if(!r||!/^pay_[\w-]{1,124}$/.test(r.paymentId))return json({error:'missing'},404);
 const k=binding(user,r);
 if(!k||scope!==k)return json({error:'changed'},409);
 const token=crypto.randomUUID();
 const delay=await stub.invoiceGate(k,token);
 if(delay>0)return waiting(delay);
 let wait=0;
 try{
 const {merchant}=JSON.parse(r.subscriptionId?env.MONTHLY_CONFIG:env.PRIVATE_CONFIG);
 const api=createDodoApi({environment:'live',businessId:merchant.dodo.businessId,apiKey:env.DODO_RUNTIME,webhookSecret:env.DODO_SIGNING,fetchImpl:async(url,init)=>{
   const response=await fetch(url,{...init,redirect:'manual'});
   if(response.status===429)wait=Math.max(1,Math.ceil((dodoRetryAt(response)-Date.now())/1000));
   return response;
 }});
   const p=await api.payment(r.paymentId);
   if(p.disputes?.length||p.refunds?.length||p.refund_status||p.business_id!==merchant.dodo.businessId||p.payment_id!==r.paymentId||p.status!=='succeeded'||
     p.customer?.customer_id!==r.customerId||!p.customer.email||hash(p.customer.email)!==hash(user.email)||
     (r.subscriptionId?p.subscription_id!==r.subscriptionId||p.currency!=='USD'||p.total_amount!==r.cents+r.tax||(p.tax??0)!==r.tax:
        (p.checkout_session_id!==r.session||p.metadata?.order!==r.orderId||p.metadata.kind!==r.kind||
         p.product_cart?.length!==1||p.product_cart[0].product_id!==r.product||p.product_cart[0].quantity!==1||
         p.currency!=='USD'||p.total_amount!==r.amount+(r.kind==='pro50'?r.tax:0)||(p.tax??0)!==r.tax)))
     return json({error:'missing'},404);
   const pdf=await api.invoice(r.paymentId);
   const fresh=await again();
   if(!fresh||fresh.id!==user.id||hash(fresh.email)!==hash(user.email)||fresh.emailVerified!==true||
     (await stub.receipt(fresh))?.paymentId!==r.paymentId)return json({error:'login'},401);
   return new Response(pdf,{headers:safeHeaders});
 }catch{return wait?waiting(wait):json({error:'invoice_unavailable'},503)}finally{await stub.invoiceGate(k,token,true,wait)}
}
export async function customerAction(req,env,action){
 if(req.method!=='POST'||req.headers.get('origin')!==approved||req.headers.get('content-type')!=='application/json'||!['same-origin',null].includes(req.headers.get('sec-fetch-site')))return json({error:'denied'},403);
 const buyer=await verifiedBuyer(req,env,action);
 if(!buyer)return json({error:'login'},401);
 return customerForAccount(env,action,buyer.user,buyer.body,async()=>
   (await verifiedBuyer(new Request(req.url,{headers:req.headers,method:'POST',body:'{}'}),env,action))?.user);
}
export async function customerForAccount(env,action,user,body,again,beforeMutation){
 if(!['session','checkout','manage','invoice'].includes(action)||!user?.id||!user.emailVerified||
    typeof user.email!=='string'||!user.email||!body||typeof body!=='object'||Array.isArray(body)||
    (action==='invoice'&&typeof again!=='function'))return json({error:'denied'},403);
 if(Object.hasOwn(body,'credit')){
   if(body.credit!==true)return json({error:'invalid_credit'},422);
   return creditCustomer(env,user,await accountLedger(env,user),action,body,waiting,beforeMutation);
 }
 const planId=action==='invoice'?undefined:body.plan;
 const catalogView=action==='session'&&planId===undefined;
 const {kind,stub,status,previous,servicingOnly,priorPass,priorReceipt,checkingUpgrade}=await accountLedger(env,user,planId,catalogView,true,action==='session');
 if(!kind)return json({error:'closed'},403);
 if(action==='invoice'){
   // Never accept a ledger or a provider ID from the caller. Re-derive the
   // binding from the authenticated user's own records after any transition.
   const old=previous&&await previous.receipt(user);
   const source=old&&binding(user,old)===body.invoiceScope ? previous : stub;
   return invoice(env,user,source,again,body.invoiceScope);
 }
 const s=status??await (kind==='subscription'?stub.status(user,planId,true,action==='session'):stub.request('status',user,{}));
 const selected=planById(body.plan);
 // A separate pass dispute or key review must not disable cancellation.
 // Match the current noncharging selection again on submit, even for a quote
 // obtained before the dispute. The monthly ledger rechecks the owner and scope.
 const restricted=servicingOnly||s.review;
 const m=s.management;
 const serviceAction=selected&&!s.pending&&!m?.waiting&&['cancel','change','keep'].includes(m?.action)&&
   typeof m.scope==='string'&&m.scope.trim()&&m.from===s.plan&&m.target===planId&&m.cents===selected.cents&&m.ends>Date.now();
 if(action==='manage'){
   if(env.MONTHLY_PLAN_CHANGES!=='enabled')return json({error:'changed'},409);
   if(kind!=='subscription'||!s.paid||s.retryAfter>0)return s.retryAfter>0?waiting(s.retryAfter):json({error:'changed'},409);
   if(restricted&&(!serviceAction||body.action!==m.action||body.scope!==m.scope||body.cents!==m.cents||
     body.agree!==true||body.email!==user.email||body.revision!==managedTermsRevision))return json({error:'changed'},409);
   try{
     if(beforeMutation&&!await beforeMutation())return json({error:'expired'},401);
     const result=await stub.manage(user,body);
     return result?.retryAfter>0?waiting(result.retryAfter):json(result);
   }
   catch(error){
     if(error?.retryAt>Date.now())return waiting(Math.ceil((error.retryAt-Date.now())/1000));
     return json({error:'check_plan'},422);
   }
 }
 // Reconfirming terms for a verified receipt must never fall through to
 // checkout, even if a different session activated it in the meantime.
 const reconfirm=kind==='subscription'&&!servicingOnly&&s.pending&&!s.paid&&!s.ready&&
   typeof s.termsScope==='string'&&s.termsScope&&planById(s.plan);
 if(action==='checkout'&&(reconfirm||body.termsScope!==undefined)){
   if(!reconfirm||!selected||s.plan!==planId||body.email!==user.email||body.termsScope!==s.termsScope||
      body.agree!==true||body.revision!==managedTermsRevision||body.monthly!==true||
      body.cents!==selected.cents||body.atDodo!==undefined||body.replaceScope!==undefined)
     return json({error:'changed'},409);
   if(beforeMutation&&!await beforeMutation())return json({error:'expired'},401);
   const result=await stub.checkout(user,body.plan,body);
   return result?.accepted===true?json({accepted:true}):json({error:'changed'},409);
 }
 if(action==='checkout'&&s.retryAfter>0)return waiting(s.retryAfter);
 const canResume=!restricted&&kind==='subscription'&&env.MONTHLY_ENROLL==='open'&&resumable(s);
 const replacing=canResume&&s.canReplace===true&&!!selected&&s.plan!==planId&&typeof s.replaceScope==='string'&&!!s.replaceScope;
 // A previously offered replacement may still match the same pending order
 // even though it can no longer be purchased. It must never be submitted.
 if(action==='checkout'&&s.offerUnavailable===true&&s.eligible===false&&!restricted&&!s.paid&&!s.ready&&
    kind==='subscription'&&selected&&body.monthly===true&&body.email===user.email&&
    body.cents===selected.cents&&body.revision===managedTermsRevision){
   const sameReplacement=s.pending&&s.plan!==planId&&typeof s.unavailableReplaceScope==='string'&&
     !!s.unavailableReplaceScope&&body.replaceScope===s.unavailableReplaceScope&&body.agree===true&&body.atDodo===undefined;
   const direct=!priorPass&&!s.pending&&env.MONTHLY_HOSTED_TERMS==='enabled'&&body.atDodo===true&&body.agree===undefined;
   const samePlan=body.replaceScope===undefined&&(!s.pending||s.plan===planId)&&(body.agree===true||direct);
   if(sameReplacement||samePlan)return json({error:'offer_unavailable'},503);
 }
 if(action==='checkout'&&(replacing?body.replaceScope!==s.replaceScope||body.agree!==true:body.replaceScope!==undefined))return json({error:'changed'},409);
 const monthly=!reconfirm&&!restricted&&!(s.retryAfter>0)&&kind==='subscription'&&env.MONTHLY_ENROLL==='open'&&s.eligible===true&&!!selected&&(!s.pending||replacing||(canResume&&s.plan===body.plan))&&!s.paid&&!s.ready;
 const cents=monthly?selected.cents:null;
 const hosted=monthly&&!priorPass&&!s.pending&&!s.review&&env.MONTHLY_HOSTED_TERMS==='enabled';
 if(action==='session'){
 const receipt=priorReceipt!==undefined?priorReceipt:
   kind==='subscription'&&Object.hasOwn(s,'invoiceReceipt')?s.invoiceReceipt:
   await stub.receipt(user)??(!s.paid&&!s.hadPaidPeriod?await previous?.receipt(user):null);
 const management=kind==='subscription'&&s.paid&&env.MONTHLY_PLAN_CHANGES==='enabled'&&(!restricted||serviceAction)?m:undefined;
 // A paused or missing contract also reports false. Only describe renewal
 // for a paid, active subscription, including one whose access is under review.
 // A pending hosted upgrade reports false only after a fresh provider
 // read confirms the source no longer renews. The checkout still waits.
 const stoppedDuringUpgrade=s.upgradePending===true&&s.autoRenew===false;
 const autoRenew=kind==='subscription'&&s.paid===true&&s.status==='active'&&!s.pending&&!s.cancellationPending&&
   (!m?.waiting||stoppedDuringUpgrade)&&typeof s.autoRenew==='boolean'?s.autoRenew:undefined;
 return json({management,autoRenew,priorPass,...(hosted&&{hosted:true}),invoiceAmounts:invoiceAmounts(receipt),
   ...(catalogView&&kind==='subscription'&&s.paid&&s.allowedTiers&&{allowedTiers:s.allowedTiers}),
   ...(reconfirm&&catalogView&&{resumePlan:s.plan,reviewTerms:true}),
   ...(kind==='subscription'&&s.orderReview&&{orderReview:true,...(catalogView&&{resumePlan:s.plan})}),
   ...(reconfirm&&selected&&s.plan===planId&&{termsScope:s.termsScope,termsCents:selected.cents}),
   ...(catalogView&&canResume&&{resumePlan:s.resumePlan}),
   ...(catalogView&&(canResume||s.pendingUpgrade)&&s.canReplace===true&&{canReplace:true}),
   ...(replacing&&{replaceScope:s.replaceScope,replacePlan:s.plan}),
   ...(catalogView&&kind!=='subscription'&&priorReceipt&&s.pendingUpgrade&&{pendingUpgrade:s.pendingUpgrade}),
   ...(catalogView&&checkingUpgrade&&{checkingUpgrade:true}),
   ...(kind==='subscription'&&s.paid&&!restricted&&!s.pending&&s.estimate&&{estimate:s.estimate}),
   ...(kind==='subscription'&&s.review&&s.renewalReview&&!s.paid&&{renewalReview:true}),
   retryAfter:s.retryAfter||0,invoiceScope:binding(user,receipt),invoicePlan:receipt?.plan,pass:kind!=='subscription'&&s.paid&&s.cents===50?s.kind:null,email:user.email,plan:s.plan,ready:s.ready===true,paid:s.paid===true,pending:!!s.pending&&!replacing,review:!!s.review&&!reconfirm,ends:s.ends,canPay:monthly,cents,monthly,revision:managedTermsRevision});
 }
 if(action!=='checkout'||!selected||!monthly||body.cents!==cents||
   !(body.agree===true||(hosted&&body.atDodo===true&&body.agree===undefined))||body.revision!==managedTermsRevision||body.monthly!==monthly||body.email!==user.email)return json({error:'changed'},409);
 if(beforeMutation&&!await beforeMutation())return json({error:'expired'},401);
 // The provider rechecks live capacity at submission even if the status
 // read used a warm snapshot. Keep unrelated order conflicts distinct.
 let result;
 try { result=await stub.checkout(user,body.plan,body); }
 catch (error) {
   if (!['funding_low','funding_unknown','model_unavailable'].includes(error?.message)) throw error;
   return json({error:'offer_unavailable'},503);
 }
 if(result?.retryAfter>0)return waiting(result.retryAfter);
 if(result?.offerUnavailable===true)return json({error:'offer_unavailable'},503);
 if(!/^https:\/\/checkout\.dodopayments\.com\/session\/cks_[\w-]+$/.test(result?.url))return json({error:'unavailable'},503);
 return json({url:result.url});
}
