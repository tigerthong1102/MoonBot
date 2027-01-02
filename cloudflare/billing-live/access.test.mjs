import {test} from 'node:test';
import {planForUser} from './app-plan.mjs';
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {handle,approved,verifiedBuyer} from './access.mjs';
import {customerForAccount,routes} from './customer.mjs';
import {managedTermsRevision} from '../../apps/ai-pilot/commercial/managed-terms.mjs';
const email='customer@example.org',token='synthetic-account',id='buyer';
function setup(){
 let calls=0,allowed=true;const issuance=[];
 const env={SEAL:randomBytes(32).toString('base64'),ENROLL:'invited',PRIVATE_CONFIG:JSON.stringify({invite:createHash('sha256').update(email).digest('hex')}),ACCOUNTS:{async fetch(url,opt){
   issuance.push(new URL(url).pathname);
   assert.equal(new URL(url).origin,'https://startupbot-accounts.startupbot-pilot-038904.workers.dev');
   assert.equal(opt.redirect,'manual');
   if(url.endsWith('/v1/me')){
    assert.equal(opt.headers.Authorization,'Bearer '+token);
    return Response.json({user:{email,emailVerified:allowed,id}});
   }
   if(url.endsWith('/sign-in/email'))return Response.json({challenge:'email-otp',challengeId:'a'.repeat(40)});
   if(url.endsWith('/send-verification-otp'))return Response.json({});
   if(url.endsWith('/sign-out'))return Response.json({});
   return Response.json({user:{id},token:'ignored'},{headers:{'set-auth-token':token}})
 }}};
 const stub={request(action,who){calls++;assert.equal(who.email,email);assert.equal(who.id,id);return {authorized:true}}};
 const post=(action,body={},cookie='')=>handle(new Request(approved+'/billing/acceptance/'+action,{method:'POST',headers:{Origin:approved,'Content-type':'application/json',cookie},body:JSON.stringify(body)}),env,stub,action);
 return {post,env,issuance,calls:()=>calls,revoke:()=>{allowed=false}};
}
test('Only the invited email can start enrollment',async()=>{
 const {env,post,issuance}=setup();
 assert.equal((await post('start',{email:'another@example.org'})).status,403);
 env.ENROLL='closed';assert.equal((await post('start',{email})).status,403);
 assert.equal(issuance.length,0);
 env.ENROLL='invited';assert.equal((await post('start',{email})).status,200);
 assert.equal(issuance.length,1);
});
test('The encrypted cookie never exposes the issuer token and each purchase needs current verified status',async()=>{
 const {post,calls,revoke}=setup();
 const r=await post('register',{email,code:'01234567',password:'Synthetic-long-fixture'});
 assert.equal(r.status,200);
 const c=r.headers.get('set-cookie');
 assert.match(c,/Path=\/; SameSite=Strict; Secure; HttpOnly/);
 assert.ok(!c.includes(token)&&!(await r.text()).includes(token));
 const cookie=c.split(';')[0];
 assert.equal((await post('status',{},cookie)).status,200);
 revoke();assert.equal((await post('purchase',{agree:true},cookie)).status,401);assert.equal(calls(),1);
 assert.match((await post('logout',{},cookie)).headers.get('set-cookie'),/Max-Age=0/);
});
test('Existing customers must complete the issuer challenge',async()=>{
 const {post}=setup();
 const r=await post('login',{email,password:'Synthetic-long-fixture'});
 assert.equal(r.headers.has('set-cookie'),false);
 const {challengeId}=await r.json();
 const sign=await post('verify',{email,challengeId,code:'01234567'});
 assert.equal(sign.status,200);assert.ok(sign.headers.has('set-cookie'));
});
test('purchase plan accepts 64 KiB drafts only, measured in bytes before JSON decode',async()=>{
 const {post,env}=setup();
 const session=await post('register',{email,code:'01234567',password:'Synthetic-long-fixture'});
 const cookie=session.headers.get('set-cookie').split(';')[0];
 const data={history:[{question:'Hello',answer:'á'.repeat(9999)}]};
 data.history[0].answer+='x'.repeat(65536-Buffer.byteLength(JSON.stringify(data)));
 const request=extra=>new Request(approved+'/billing/plan/draft',{method:'POST',headers:{cookie},body:JSON.stringify(data)+extra});
 assert.deepEqual((await verifiedBuyer(request(''),env,'draft')).body,data);
 await assert.rejects(verifiedBuyer(request(' '),env,'draft'),/too_large/);
 await assert.rejects(verifiedBuyer(request(''),env,'status'),/too_large/);
 assert.equal((await post('draft',data,cookie)).status,200);
});

test('verified subscriptions use the normal price and the legacy purchase endpoint cannot create an order', async () => {
 const {customerAction}=await import('./customer.mjs');
 const {managedTermsRevision:revision}=await import('../../apps/ai-pilot/commercial/managed-terms.mjs');
 const {env,post,revoke}=setup();
 env.PRIVATE_CONFIG=JSON.stringify({invite:'b'.repeat(64)});
 env.MONTHLY_CONFIG='{}';
 env.MONTHLY_ENROLL='open';
 env.ENROLL='closed';
 assert.equal((await post('start',{email})).status,403);
 let eligible=false,retryAfter=0;
 const orders=[];
 const stub={
   status:async()=>({kind:'subscription',ready:false,paid:false,eligible,retryAfter}),
   receipt:async()=>null,
   checkout:async (user,plan,terms)=>{
     orders.push({owner:user.id,plan,cents:terms.cents});
     return {url:'https://checkout.dodopayments.com/session/cks_fixture'};
   },
 };
 env.MONTHLY={getByName:name=>{assert.equal(name,'monthly-v1');return stub}};
 const r=await post('register',{email,code:'01234567',password:'Synthetic-long-fixture'});
 assert.equal(r.status,200);
 const cookie=r.headers.get('set-cookie').split(';')[0];
 const terms={plan:'pro',email,cents:5000,agree:true,revision,monthly:true,language:'vi'};
 const invoke=(body=terms,action='checkout')=>customerAction(new Request(approved+'/billing/customer/'+action,{
   method:'POST',headers:{Origin:approved,'Content-Type':'application/json',cookie},body:JSON.stringify(body)
 }),env,action);
 assert.equal((await post('purchase',{agree:true},cookie)).status,403);
 assert.equal((await invoke()).status,409);
 eligible=true;
 const offer=await (await invoke({plan:'pro'},'session')).json();
 assert.equal(offer.cents,5000);
 assert.equal(offer.canPay,true);
 for (const change of [{cents:50},{monthly:false},{agree:false},{email:'another@example.org'},{revision:'old'}])
   assert.equal((await invoke({...terms,...change})).status,409);
 retryAfter=107;
 const waiting=await (await invoke({plan:'pro'},'session')).json();
 assert.equal(waiting.canPay,false);
 assert.equal(waiting.retryAfter,107);
 const slow=await invoke();
 assert.equal(slow.status,429);
 assert.equal(slow.headers.get('retry-after'),'107');
 assert.deepEqual(orders,[]);
 retryAfter=0;
 assert.equal((await invoke()).status,200);
 assert.deepEqual(orders,[{owner:id,plan:'pro',cents:5000}]);
 env.MONTHLY_ENROLL='servicing';
 assert.equal((await invoke()).status,409);
 assert.equal((await invoke({plan:'pro'},'session')).status,200);
 revoke();
 assert.equal((await invoke({plan:'pro'},'session')).status,401);
 assert.equal(orders.length,1);
});

test('retired invites keep access while considering a higher monthly plan and retain the original invoice',async()=>{
 const {customerAction,routes}=await import('./customer.mjs');
 const {env,post}=setup();
 env.ENROLL='closed';
 const response=await post('login',{email,password:'Synthetic-long-fixture'});
 assert.equal(response.status,200);
 const challenge=await response.json();
 const second=await post('verify',{email,challengeId:challenge.challengeId,code:'01234567'});
 assert.equal(second.status,200);
 const cookie=second.headers.get('set-cookie').split(';')[0];
 const who={email,emailVerified:true,id};
 const pass={ready:true,paid:true,kind:'pass50',plan:'plus',ends:Date.now()+86400000,cents:50};
 const old={request:async()=>pass,receipt:async()=>({plan:'plus',paymentId:'pay_legacy',kind:'pass50',amount:50,tax:5})};
 const monthly={status:async()=>({kind:'subscription',eligible:true,ready:false,paid:false}),receipt:async()=>null};
 Object.assign(env,{MONTHLY_CONFIG:'{}',MONTHLY_ENROLL:'open',ACCEPT:{getByName:()=>old},MONTHLY:{getByName:()=>monthly}});
 const session=async()=> (await customerAction(new Request(approved+'/billing/customer/session',{
   method:'POST',headers:{Origin:approved,'Content-Type':'application/json',cookie},body:JSON.stringify({plan:'pro'})
 }),env,'session')).json();
 const active=await session();
 assert.equal(active.ready,false);
 assert.equal(active.paid,false);
 assert.equal(active.canPay,true);
 assert.equal(active.cents,5000);
 env.MONTHLY_HOSTED_TERMS='enabled';
 assert.equal((await session()).hosted,undefined);
 const stale=await customerAction(new Request(approved+'/billing/customer/checkout',{
   method:'POST',headers:{Origin:approved,'Content-Type':'application/json',cookie},
   body:JSON.stringify({email:who.email,monthly:true,plan:'pro',cents:5000,revision:managedTermsRevision,atDodo:true})
 }),env,'checkout');
 assert.equal(stale.status,409);
 assert.deepEqual(active.priorPass,{plan:'plus',ends:pass.ends});
 assert.ok(active.invoiceScope);
 assert.deepEqual(active.invoiceAmounts,{currency:'USD',subtotal:45,tax:5,total:50});
 assert.equal((await routes(env).request('status',who,{})).kind,'pass50');
 pass.ready=false;
 pass.ends=Date.now()-100;
 pass.review=true;
 assert.equal((await session()).canPay,false);
 pass.review=false;
 const expired=await session();
 assert.equal(expired.priorPass,undefined);
 assert.equal(expired.invoiceScope,active.invoiceScope);
 assert.equal(expired.cents,5000);
 assert.equal(expired.canPay,true);
 assert.equal((await routes(env).request('status',who,{})).kind,'subscription');
 pass.paid=false;
 assert.equal((await session()).cents,5000);
 pass.review=true;
 assert.equal((await session()).canPay,false);
 monthly.status=async()=>({kind:'subscription',plan:'pro',paid:true,ready:true,eligible:false});
 monthly.receipt=async()=>({plan:'pro',paymentId:'pay_monthly',subscriptionId:'sub_fixture',cents:5000,tax:1000});
 monthly.draft=async()=>({reply:'monthly'});
 const current=await session();
 assert.equal(current.ready,true);
 assert.equal(current.invoicePlan,'pro');
 assert.deepEqual(current.invoiceAmounts,{currency:'USD',subtotal:5000,tax:1000,total:6000});
 assert.notEqual(current.invoiceScope,active.invoiceScope);
 assert.equal(current.canPay,false);
 assert.equal((await routes(env).request('status',who,{})).kind,'subscription');
 assert.equal((await routes(env).request('draft',who,{})).reply,'monthly');
 monthly.status=async()=>({kind:'subscription',plan:'pro',paid:false,ready:false,eligible:true});
 const ended=await session();
 assert.equal(ended.canPay,false);
 assert.equal(ended.invoiceScope,current.invoiceScope);

});

function passBridge(plan='plus'){
 const {env,post}=setup();
 const user={id,email,emailVerified:true};
 const kind=plan==='pro'?'pro50':'pass50';
 const pass={kind,plan,ready:true,paid:true,cents:50,ends:Date.now()+86400000};
 const payment={kind,plan,paymentId:'pay_pass',amount:50,tax:5};
 const status={kind:'subscription',eligible:true,ready:false,paid:false};
 const orders=[],drafts=[],offers=[];
 const prior={
   request:async(op,who)=>{
     assert.equal(who.id,id);
     if(op==='status')return pass;
     drafts.push('pass:'+op);
     return {reply:'pass'};
   },
   streamReply:async()=>{drafts.push('pass:stream');return 'stream'},
   receipt:async()=>payment,
   invoiceGate:async()=>12,
 };
 const monthly={
   status:async(who,target)=>{assert.equal(who.id,id);offers.push(target);return status},
   receipt:async()=>null,
   checkout:async(who,target,terms)=>{
     orders.push({id:who.id,target,cents:terms.cents});
     return {url:'https://checkout.dodopayments.com/session/cks_monthly'};
   },
   draft:async(who,input)=>{drafts.push(input.stream?'monthly:stream':'monthly:draft');return {reply:'monthly'}},
 };
 if(plan==='pro'){
   env.PRO_PRODUCT='pdt_pro';
   env.PRO_INVITE=JSON.parse(env.PRIVATE_CONFIG).invite;
   env.PRIVATE_CONFIG='{}';
 }
 Object.assign(env,{MONTHLY_CONFIG:'{}',MONTHLY_ENROLL:'open',ENROLL:'closed',
   ACCEPT:{getByName:name=>{assert.equal(name,plan==='pro'?'acceptance-pro-v1':'acceptance-pass-v1');return prior}},
   MONTHLY:{getByName:name=>{assert.equal(name,'monthly-v1');return monthly}}});
 const session=async plan=>(await customerForAccount(env,'session',user,{plan})).json();
 const checkout=(plan,cents,extra)=>customerForAccount(env,'checkout',user,
   {plan,cents,email,agree:true,monthly:true,language:'vi',revision:managedTermsRevision,...extra});
 return {env,user,post,session,checkout,status,pass,monthly,prior,payment,orders,drafts,offers};
}

for(const from of ['plus','pro'])test('prepaid '+from+' can start only a higher subscription at full monthly price',async()=>{
 const f=passBridge(from);
 const plans={starter:1000,plus:2000,pro:5000,super:10000,max:20000,ultra:50000};
 for(const [target,cents] of Object.entries(plans)){
   const s=await f.session(target);
   if(cents<=plans[from]){
     assert.equal(s.canPay,false);
     assert.equal(s.priorPass,undefined);
     assert.equal(s.ready,true);
     assert.equal((await f.checkout(target,cents)).status,409);
     continue;
   }
   assert.deepEqual(s.priorPass,{plan:from,ends:f.pass.ends});
   assert.equal(s.ready,false);
   assert.equal(s.paid,false);
   assert.equal(s.monthly,true);
   assert.equal(s.canPay,true);
   assert.equal(s.cents,cents);
   assert.equal(s.invoicePlan,from);
   assert.equal(s.invoiceAmounts.total,from==='pro'?55:50);
   assert.doesNotMatch(JSON.stringify(s),/pay_pass|cks_monthly/);
   for(const change of [{cents:50},{cents:cents-50},{agree:false},{monthly:false},{email:'different@example.org'},{revision:'expired'}])
     assert.equal((await f.checkout(target,cents,change)).status,409);
   assert.equal((await f.checkout(target,cents)).status,200);
   assert.equal(f.offers.at(-1),target);
   assert.deepEqual(f.orders.at(-1),{id,target,cents});
 }
 assert.equal(f.orders.length,from==='plus'?4:3);
 assert.equal((await f.checkout('unknown',10000)).status,409);
});

test('pass conversion checks blocked and pending orders without granting or charging the target plan',async()=>{
 const f=passBridge();
 const route=routes(f.env);
 f.status.eligible=false;
 const unfunded=await f.session('max');
 assert.deepEqual(unfunded.priorPass,{plan:'plus',ends:f.pass.ends});
 assert.equal(unfunded.canPay,false);
 assert.equal(unfunded.cents,null);
 assert.equal((await f.checkout('max',20000)).status,409);
 f.status.eligible=true;
 for(const change of [{review:true},{pending:true},{reconciling:true},{settling:true},{receiptReview:true},
   {ready:false},{kind:'pro50'},{plan:'pro'},{cents:49},{ends:null}]){
   const original={...f.pass};
   Object.assign(f.pass,change);
   assert.equal((await f.session('max')).canPay,false);
   assert.equal((await f.checkout('max',20000)).status,409);
   for(const key of Object.keys(change))f.pass[key]=original[key];
 }
 f.env.MONTHLY_ENROLL='servicing';
 assert.equal((await f.checkout('max',20000)).status,409);
 f.env.MONTHLY_ENROLL='open';
 for(const receipt of [null,{...f.payment,kind:'pro50'},{...f.payment,plan:'pro'},
   {...f.payment,amount:49},{...f.payment,paymentId:null}]){
   f.prior.receipt=async()=>receipt;
   assert.equal((await f.checkout('max',20000)).status,409);
 }
 f.prior.receipt=async()=>f.payment;
 Object.assign(f.status,{pending:true,plan:'pro',review:true});
 assert.equal((await f.checkout('pro',5000)).status,409);
 f.status.review=false;
 assert.equal((await f.checkout('max',20000)).status,409);
 assert.equal((await f.session('pro')).canPay,false);
 assert.equal((await f.checkout('pro',5000)).status,409);
 f.status.resumePlan='pro';
 assert.equal((await f.session('pro')).canPay,true);
 assert.equal((await f.session('pro')).pending,true);
 assert.equal((await route.request('status',f.user,{})).kind,'pass50');
 assert.equal((await route.request('draft',f.user,{})).reply,'pass');
 assert.equal(await route.streamReply(f.user,{}),'stream');
 assert.deepEqual(f.orders,[]);
 Object.assign(f.status,{pending:false,plan:undefined});
 assert.equal((await route.request('status',f.user,{})).kind,'pass50');
 assert.equal((await f.session('max')).canPay,true);
});

test('the catalog and checkout only resume an explicitly verified unpaid order for the same plan',async()=>{
 const f=passBridge();
 f.env.PRIVATE_CONFIG='{}';
 Object.assign(f.status,{pending:true,plan:'super',resumePlan:'super'});
 const catalog=await f.session();
 assert.equal(catalog.resumePlan,'super');
 assert.equal(catalog.canPay,false);
 assert.equal((await f.session('super')).canPay,true);
 assert.equal((await f.session('max')).canPay,false);
 assert.equal((await f.checkout('max',20000)).status,409);
 for(const patch of [{resumePlan:undefined},{resumePlan:'max'},{review:true},{retryAfter:3},
   {eligible:false},{paid:true},{ready:true},{settling:true},{reconciling:true},{receiptReview:true},{renewalReview:true}]){
   const saved={...f.status};
   Object.assign(f.status,patch);
   assert.equal((await f.session()).resumePlan,undefined);
   assert.equal((await f.session('super')).canPay,false);
   assert.notEqual((await f.checkout('super',10000)).status,200);
   for(const key of Object.keys(patch))f.status[key]=saved[key];
 }
 f.env.MONTHLY_ENROLL='servicing';
 assert.equal((await f.session()).resumePlan,undefined);
 assert.equal((await f.session('super')).canPay,false);
 assert.deepEqual(f.orders,[]);
});

test('a catalog keeps a paid pass and invoice while the verified upgrade is pending',async()=>{
 const f=passBridge();
 const initial=await f.session();
 Object.assign(f.status,{pending:true,plan:'super',resumePlan:'super'});
 const pending=await f.session();
 assert.equal(pending.plan,'plus');
 assert.equal(pending.pass,'pass50');
 assert.equal(pending.paid,true);
 assert.equal(pending.pendingUpgrade,'super');
 assert.equal(pending.resumePlan,undefined);
 assert.equal(pending.invoiceScope,initial.invoiceScope);
 assert.equal(pending.invoicePlan,'plus');
 assert.equal((await f.session('')).pendingUpgrade,undefined);
 assert.equal((await f.session('super')).canPay,true);
 assert.equal((await f.session('max')).canPay,false);
 for(const patch of [{review:true},{retryAfter:3},{eligible:false},{resumePlan:'max'},
   {resumePlan:undefined},{reconciling:true},{plan:'starter',resumePlan:'starter'}]){
   const saved={...f.status};
   Object.assign(f.status,patch);
   const checking=await f.session();
   assert.equal(checking.pendingUpgrade,undefined);
   assert.equal(checking.checkingUpgrade,true);
   assert.equal(checking.plan,'plus');
   assert.equal(checking.invoiceScope,initial.invoiceScope);
   for(const key of Object.keys(patch))f.status[key]=saved[key];
 }
 for(const receipt of [null,{...f.payment,plan:'pro'},'unavailable']){
   let reads=0;
   f.prior.receipt=async()=>{reads++;if(receipt==='unavailable')throw Error('offline');return receipt};
   const missing=await f.session();
   assert.equal(reads,1);
   assert.equal(missing.pendingUpgrade,undefined);
   assert.equal(missing.checkingUpgrade,true);
   assert.equal(missing.invoiceScope,null);
 }
 assert.deepEqual(f.orders,[]);
});

test('payment retires all pass routes even during provisioning, holds and expiry, preserving invoice scope',async()=>{
 const f=passBridge();
 const route=routes(f.env);
 const original=await f.session('pro');
 const login=await f.post('register',{email,code:'01234567',password:'Synthetic-long-fixture'});
 const cookie=login.headers.get('set-cookie').split(';')[0];
 const legacy=action=>handle(new Request(approved+'/billing/acceptance/'+action,{
   method:'POST',headers:{cookie,Origin:approved,'content-type':'application/json'},body:'{}'
 }),f.env,routes(f.env,{passOnly:true}),action);
 assert.equal((await legacy('draft')).status,200);
 Object.assign(f.status,{paid:true,ready:false,plan:'pro',eligible:false});
 f.monthly.receipt=async()=>({paymentId:'pay_monthly',plan:'pro',subscriptionId:'sub_paid',cents:5000,tax:100});
 const paid=await f.session('pro');
 assert.equal(paid.paid,true);
 assert.equal(paid.canPay,false);
 assert.equal(paid.priorPass,undefined);
 assert.equal(paid.invoicePlan,'pro');
 assert.notEqual(paid.invoiceScope,original.invoiceScope);
 const invoice=invoiceScope=>customerForAccount(f.env,'invoice',f.user,{invoiceScope},async()=>f.user);
 assert.equal((await invoice('stale')).status,409);
 assert.equal((await invoice(original.invoiceScope)).status,429);
 assert.equal((await route.request('status',f.user,{})).kind,'subscription');
 assert.equal((await route.request('prepare',f.user,{})).prepared,false);
 f.status.ready=true;
 await route.request('draft',f.user,{});
 await route.streamReply(f.user,{});
 assert.deepEqual(f.drafts,['pass:draft','monthly:draft','monthly:stream']);
 f.pass.review=true;
 f.status.estimate={from:'pro',target:'super',list:10000,amount:6000,credit:4000};
 const restricted=await f.session('super');
 assert.equal(restricted.ready,true);
 assert.equal(restricted.invoicePlan,'pro');
 assert.equal(restricted.estimate,undefined);
 assert.equal((await route.request('status',f.user,{})).kind,'subscription');
 f.pass.review=false;
 for(const change of [{ready:false,review:true},{paid:false,hadPaidPeriod:true}]){
   Object.assign(f.status,change);
   f.monthly.receipt=async()=>null;
   assert.equal((await f.session('super')).invoiceScope,null);
   assert.equal((await route.request('status',f.user,{})).kind,'subscription');
   assert.equal((await legacy('draft')).status,403);
   assert.equal((await legacy('status')).status,403);
 }
 assert.deepEqual(f.drafts,['pass:draft','monthly:draft','monthly:stream']);
 assert.deepEqual(f.orders,[]);
});

test('a disputed pass permits scoped noncharging management of a separate paid subscription only',async()=>{
 const {customerAction}=await import('./customer.mjs');
 const {managedTermsRevision:revision}=await import('../../apps/ai-pilot/commercial/managed-terms.mjs');
 const {env,post}=setup();
 const response=await post('register',{email,code:'01234567',password:'Synthetic-long-fixture'});
 const cookie=response.headers.get('set-cookie').split(';')[0];
 const writes=[],ends=Date.now()+86400000;
 const old={request:async()=>({kind:'pass50',plan:'plus',review:true,paid:true,ends:Date.now()-1000})};
 let paid=true,scheduled=null;
 const monthly={
   status:async(user,target)=>{
     assert.equal(user.id,id);
     const action=target==='super'?'upgrade':target==='plus'?'change':scheduled?'keep':'cancel';
     const cents={super:10000,plus:2000,pro:5000}[target];
     const management=paid&&target?{action,from:'pro',target,cents,ends,scheduled,scope:'current-'+action}:undefined;
     return {kind:'subscription',plan:'pro',paid,ready:paid,eligible:!paid,management};
   },
   receipt:async()=>({plan:'pro',paymentId:'pay_monthly'}),
   manage:async(user,body)=>{writes.push([user.id,body.action]);return {submitted:true}},
   checkout:async()=>assert.fail('disputed pass must not authorize checkout'),
 };
 Object.assign(env,{ENROLL:'closed',MONTHLY_CONFIG:'{}',MONTHLY_ENROLL:'servicing',MONTHLY_PLAN_CHANGES:'enabled',
   ACCEPT:{getByName:()=>old},MONTHLY:{getByName:()=>monthly}});
 const invoke=(action,body)=>customerAction(new Request(approved+'/billing/customer/'+action,{
   method:'POST',headers:{cookie,Origin:approved,'content-type':'application/json'},body:JSON.stringify(body)
 }),env,action);
 const session=async plan=>(await invoke('session',{plan})).json();
 for(const [action,plan,cents] of [['cancel','pro',5000],['change','plus',2000],['keep','pro',5000]]){
   scheduled=action==='keep'?'plus':null;
   const s=await session(plan);
   assert.equal(s.management?.action,action);
   assert.equal(s.canPay,false);
   assert.equal(s.invoicePlan,'pro');
   const change={action,plan,cents,email,revision,scope:s.management.scope,agree:true};
   for(const invalid of [{scope:'stale'},{action:'upgrade'},{action:'quote'},{agree:false},{cents:50}])
     assert.equal((await invoke('manage',{...change,...invalid})).status,409);
   assert.equal((await invoke('manage',change)).status,200);
 }
 env.MONTHLY_ENROLL='open';
 scheduled=null;
 const order={plan:'super',email,cents:10000,revision,agree:true};
 assert.equal((await session('super')).management,undefined);
 for(const action of ['quote','upgrade'])
   assert.equal((await invoke('manage',{...order,action,scope:'current-upgrade'})).status,409);
 paid=false;
 assert.equal((await session('super')).canPay,false);
 assert.equal((await invoke('checkout',{...order,monthly:true})).status,409);
 assert.deepEqual(writes,[[id,'cancel'],[id,'change'],[id,'keep']]);
});

test('temporary issuer failures preserve the browser session while revoked tokens require login',async()=>{
 const {purchasePlan}=await import('./app-plan.mjs');
 const {env,post}=setup();
 const response=await post('register',{email,code:'01234567',password:'Synthetic-long-fixture'});
 const cookie=response.headers.get('set-cookie').split(';')[0];
 for(const status of [429,503,401,403]){
   env.ACCOUNTS.fetch=async()=>new Response(null,{status});
   const req=new Request(approved+'/billing/plan/status',{method:'POST',body:'{}',
     headers:{cookie,Origin:'https://app.startupbot.ai','content-type':'application/json'}});
   const result=await purchasePlan(req,'status',r=>verifiedBuyer(r,env,'status'));
   assert.equal(result.status,status===401||status===403?401:503);
 }
});

test('monthly management uses the signed-in buyer, requires opt-in and forwards a durable cooldown',async()=>{
 const {customerAction}=await import('./customer.mjs');
 const {env,post,revoke}=setup();
 const offers=[],writes=[];
 const management={action:'upgrade',scope:'scope',cents:5000,target:'pro'};
 const estimate={amount:4110,credit:890};
 const stub={
   status:async(user,plan)=>{
     offers.push({owner:user.id,plan});
     return {kind:'subscription',plan:'starter',paid:true,ready:true,management,estimate};
   },
   receipt:async()=>null,
   manage:async(user,body)=>{
     writes.push({owner:user.id,action:body.action});
     return {retryAfter:117};
   },
 };
 Object.assign(env,{PRIVATE_CONFIG:'{}',ENROLL:'closed',MONTHLY_CONFIG:'{}',MONTHLY_ENROLL:'open',
   MONTHLY:{getByName:()=>stub}});
 const challenge=await post('register',{email,code:'01234567',password:'Synthetic-long-fixture'});
 const cookie=challenge.headers.get('set-cookie').split(';')[0];
 const invoke=action=>customerAction(new Request(approved+'/billing/customer/'+action,{
   method:'POST',headers:{cookie,Origin:approved,'content-type':'application/json'},
   body:JSON.stringify({owner:'other',plan:'pro',action:'quote'})
 }),env,action);
 assert.equal((await (await invoke('session')).json()).management,undefined);
 assert.equal((await invoke('manage')).status,409);
 assert.deepEqual(writes,[]);
 env.MONTHLY_PLAN_CHANGES='enabled';
 const current=await (await invoke('session')).json();
 assert.deepEqual(current.management,management);
 assert.deepEqual(current.estimate,estimate);
 assert.equal(current.canPay,false);
 assert.deepEqual(offers.at(-1),{owner:id,plan:'pro'});
 const result=await invoke('manage');
 assert.equal(result.status,429);
 assert.equal(result.headers.get('Retry-After'),'117');
 assert.deepEqual(writes,[{owner:id,action:'quote'}]);
 for(const changes of [{pending:true},{paid:false},{review:true}]){
   stub.status=async()=>({kind:'subscription',plan:'starter',paid:true,estimate,...changes});
   assert.equal((await (await invoke('session')).json()).estimate,undefined);
 }
 revoke();
 assert.equal((await invoke('manage')).status,401);
 assert.equal(writes.length,1);
});

test('customer sessions report verified auto-renewal separately from checkout and access',async()=>{
 const {customerAction}=await import('./customer.mjs');
 const {env,post}=setup();
 const status={kind:'subscription',plan:'pro',status:'active',paid:true,ready:true,autoRenew:true,ends:Date.now()+86400000};
 const monthly={status:async()=>status,receipt:async()=>null};
 Object.assign(env,{PRIVATE_CONFIG:'{}',MONTHLY_CONFIG:'{}',MONTHLY_ENROLL:'servicing',MONTHLY:{getByName:()=>monthly}});
 const sign=await post('register',{email,code:'01234567',password:'Synthetic-long-fixture'});
 const cookie=sign.headers.get('set-cookie').split(';')[0];
 const session=async()=> (await customerAction(new Request(approved+'/billing/customer/session',{
   method:'POST',headers:{cookie,Origin:approved,'Content-Type':'application/json'},
   body:JSON.stringify({plan:'pro',autoRenew:!status.autoRenew})
 }),env,'session')).json();
 assert.equal((await session()).autoRenew,true);
 status.autoRenew=false;
 for(const review of [false,true]){
   Object.assign(status,{review,ready:!review});
   const s=await session();
   assert.equal(s.autoRenew,false);
   assert.equal(s.ends,status.ends);
   assert.equal(s.ready,!review);
   assert.equal(s.review,review);
   assert.equal(s.canPay,false);
   assert.equal(s.monthly,false);
   assert.equal(s.management,undefined);
 }
 env.MONTHLY_PLAN_CHANGES='enabled';
 for(const management of [undefined,{action:'cancel',scope:'recovery'}]){
   monthly.status=async()=>({...status,review:false,ready:true,autoRenew:true,cancellationPending:true,management});
   const s=await session();
   assert.equal(s.autoRenew,undefined);
   assert.deepEqual(s.management,management);
 }
 monthly.status=async()=>({...status,paid:false,ready:false,review:true,renewalReview:true,eligible:true,autoRenew:true});
 const missed=await session();
 assert.equal(missed.renewalReview,true);
 assert.equal(missed.autoRenew,undefined);
 assert.equal(missed.canPay,false);
 assert.equal(missed.review,true);
 const verified={...status};
 const changing={...status,review:false,ready:true,management:{waiting:true},upgradePending:true,autoRenew:false};
 monthly.status=async()=>changing;
 assert.equal((await session()).autoRenew,false);
 for(const patch of [{autoRenew:true},{autoRenew:undefined},{pending:true},{cancellationPending:true},{status:'paused'}]){
   monthly.status=async()=>({...changing,...patch});
   assert.equal((await session()).autoRenew,undefined);
 }
 for(const change of [{autoRenew:'false'},{autoRenew:undefined},{status:'paused'},{paid:false},{management:{waiting:true}}]){
   monthly.status=async()=>({...verified,...change});
   assert.equal((await session()).autoRenew,undefined);
 }
});

test('a paused upgrade keeps the paid pass in chat and only suggests the unpaid higher tier in native billing',async()=>{
 const f=passBridge();
 const route=routes(f.env);
 Object.assign(f.pass,{email,remaining:45,models:['openrouter/auto']});
 Object.assign(f.status,{pending:true,plan:'super',resumePlan:'super',review:false,retryAfter:0});
 const view=via=>planForUser(route,f.user,'status',{},via);
 const native=await view('native');
 assert.equal(native.pendingUpgrade,'super');
 assert.equal(native.plan,'plus');
 assert.equal(native.ready,true);
 assert.equal(native.autoRenew,false);
 assert.equal(native.chatScope,undefined);
 assert.equal((await view('app')).pendingUpgrade,undefined);
 assert.equal((await route.request('draft',f.user,{})).reply,'pass');
 for(const patch of [{review:true},{retryAfter:3},{pending:false},{eligible:false},
                     {resumePlan:'max'},{plan:'starter',resumePlan:'starter'}]){
   const saved={...f.status};
   Object.assign(f.status,patch);
   const locked=await view('native');
   assert.equal(locked.pendingUpgrade,undefined);
   assert.deepEqual(locked.allowedTiers,patch.pending===false?undefined:[]);
   assert.equal(locked.ready,true);
   Object.assign(f.status,saved);
 }
 let lookups=0;
 for(const receipt of [null,{...f.payment,paymentId:null},{...f.payment,amount:4999},'unavailable']){
   f.prior.receipt=async()=>{lookups++;if(receipt==='unavailable')throw Error('unavailable');return receipt};
   const snapshot=await view('native');
   assert.equal(snapshot.pendingUpgrade,undefined);
   assert.deepEqual(snapshot.allowedTiers,[]);
   assert.equal(snapshot.plan,'plus');
   assert.equal(snapshot.ready,true);
   assert.equal((await route.request('draft',f.user,{})).reply,'pass');
 }
 assert.equal(lookups,4);
 assert.deepEqual(f.orders,[]);
});

test('a scheduled monthly change reaches both the web catalog and the native plan picker',async()=>{
 const f=passBridge();
 Object.assign(f.status,{kind:'subscription',status:'active',paid:true,ready:true,email:f.user.email,
   plan:'pro',autoRenew:true,periodTag:'qa-period',ends:Date.now()+86400000,models:['openrouter/auto']});
 for(const allowed of [['pro'],[],['starter'],undefined]){
   f.status.allowedTiers=allowed;
   const snapshot=await f.session();
   const native=await planForUser(routes(f.env),f.user,'status',{},'native');
   for(const view of [native,snapshot]){
     assert.deepEqual(view.allowedTiers,allowed);
     assert.equal(view.plan,'pro');
     assert.equal(view.autoRenew,true);
     assert.equal(view.ready,true);
   }
 }
});

test('verified Plus pass can review a different upgrade while Max checkout is open',async()=>{
 const f=passBridge();
 Object.assign(f.status,{pending:true,plan:'max',resumePlan:'max',canReplace:true,replaceScope:'quote-super'});
 assert.equal((await f.session()).canReplace,true);
 const offer=await f.session('super');
 assert.equal(offer.canPay,true);
 assert.equal(offer.replacePlan,'max');
 assert.equal(offer.replaceScope,'quote-super');
 assert.equal(offer.priorPass.plan,'plus');
 assert.equal(offer.hosted,undefined);
 assert.equal(offer.cents,10000);
 assert.equal(offer.pending,false);
 assert.equal((await f.checkout('super',10000)).status,409);
 assert.equal((await f.checkout('super',10000,{replaceScope:'old'})).status,409);
 assert.equal((await f.checkout('super',10000,{replaceScope:offer.replaceScope,agree:false})).status,409);
 assert.equal(f.orders.length,0);
 assert.equal((await f.checkout('super',10000,{replaceScope:offer.replaceScope})).status,200);
 assert.equal(f.orders.length,1);
});

for(const pass of ['plus','pro'])for(const reason of ['orderReview','termsScope'])
test('an active '+pass+' pass stays usable during a separate monthly '+reason,async()=>{
 const f=passBridge(pass);
 const route=routes(f.env);
 Object.assign(f.pass,{email,remaining:45,models:['openrouter/auto']});
 Object.assign(f.status,{pending:true,plan:'max',retryAfter:0,review:reason==='orderReview',eligible:false,
   [reason]:reason==='orderReview'?true:'a'.repeat(64)});
 for(const via of ['native','app']){
   const view=await planForUser(route,f.user,'status',{},via);
   assert.equal(view.plan,pass);
   assert.equal(view.ready,true);
   assert.equal(view.resumePlan,undefined);
 }
 assert.equal((await route.request('draft',f.user,{})).reply,'pass');
 const catalog=await f.session();
 assert.equal(catalog.resumePlan,'max');
 assert.equal(catalog.canPay,false);
 assert.equal(reason==='orderReview'?catalog.orderReview:catalog.reviewTerms,true);
 const view=await f.session('max');
 assert.equal(view.canPay,false);
 assert.equal(view.plan,'max');
 assert.equal(view[reason],f.status[reason]);
 assert.deepEqual(f.orders,[]);
});
