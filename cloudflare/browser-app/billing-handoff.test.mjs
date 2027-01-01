import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {Window} from 'happy-dom';
import {appBilling} from './billing.mjs';
import {vault} from './auth.mjs';
import {nativePlan} from '../billing-live/native-plan.mjs';
import {claimHandoff,handoffStore,nativeCustomer} from '../billing-live/native-handoff.mjs';

const app='https://app.startupbot.ai';
const user={id:'qa-buyer',email:'buyer@example.test',emailVerified:true};
const token='Bearer native-qa-only';
const OK={limit:()=>({success:true})};
function fixture(t){
 const db=new DatabaseSync(':memory:');
 t.after(()=>db.close());
 const storage={
   sql:{exec(s,...args){const rows=db.prepare(s).all(...args);return {toArray:()=>rows}}},
   transactionSync(fn){db.exec('BEGIN');try{const value=fn();db.exec('COMMIT');return value}catch(e){db.exec('ROLLBACK');throw e}},
 };
 const state={delta:0,active:true,calls:[],cookie:'',sid:''},now=()=>Date.now()+state.delta;
 const SEAL=randomBytes(32);
 const store=handoffStore(storage,SEAL.toString('base64'));
 const billing={
   issueLink:(key,data)=>store.issue(key,data,now()),swapLink:(k,to)=>store.exchange(k,to,now()),
   readLink:key=>store.read(key,now()),
   status:()=>({eligible:true,ready:false,paid:false}),receipt:()=>null,
   creditStatus:()=>({creditScope:'b'.repeat(64),revision:'extra-v2',offer:true,active:true}),
   checkout:(who,plan,data)=>{state.calls.push({who,plan,data});return {url:'https://checkout.dodopayments.com/session/cks_fixture'}},
 };
 const env={SEAL:SEAL.toString('base64'),PRIVATE_CONFIG:'{}',MONTHLY_CONFIG:'{}',MONTHLY_ENROLL:'open',MONTHLY_CREDITS:'open',
   MONTHLY:{getByName:name=>{assert.equal(name,'monthly-v1');return billing}},
   ACCOUNTS:{fetch:async(url,opts)=>{
     assert.equal(opts.headers.Authorization,token);assert.equal(opts.redirect,'manual');
     return state.active?Response.json({user}):new Response(null,{status:401});
   }},
 };
 const web={WEB_SECRET:randomBytes(32).toString('base64'),LOGIN:OK,MUTATE:OK,
   ACCOUNT_PLANS:{claimCheckout:(...args)=>claimHandoff(env,...args),linkedOrder:(...args)=>nativeCustomer(env,...args)}};
 const request=(url,data,cookie=state.cookie,headers={})=>new Request(app+url,{method:'POST',body:JSON.stringify(data),
   headers:{origin:app,cookie,'content-type':'application/json','sec-fetch-site':'same-origin','x-startupbot-session':state.sid,...headers}});
 const issue=(target='super',extra={})=>nativePlan(new Request('https://billing.startupbot.ai/v1/plan/handoff',
   {method:'POST',headers:{authorization:token,'content-type':'application/json'},body:JSON.stringify({target,lang:'vi',...extra})}),env,{},'handoff');
 const claim=(code,cookie='',hdr)=>appBilling(request('/billing/handoff',{code},cookie,hdr),web);
 const order=(action,body,hdr)=>appBilling(request('/billing/native/'+action,body,state.cookie,hdr),web);
 async function open(target,existing=''){
   const {code}=await (await issue(target)).json();
   assert.match(code,/^[0-9a-f]{64}$/);
   const result=await claim(code,existing);
   assert.equal(result.status,200);
   const raw=result.headers.get('set-cookie');
   assert.match(raw,/^__Host-sb-order=.*; Path=\/; Secure; HttpOnly; SameSite=Strict/);
   const {path}=await result.json();
   assert.ok(![code,token,user.email].some(x=>path.includes(x)||raw.includes(x)));
   state.cookie=[raw.split(';')[0],existing].filter(Boolean).join('; ');
   state.sid=new URL(path,app).searchParams.get('flow');
   assert.ok(state.sid);
   return path;
 }
 async function login(id,seconds=600){
   const response=await vault(web,new Request(app)).set(Response.json({}),'__Host-sb-web',
     {id:crypto.randomUUID(),userId:id},seconds);
   return response.headers.get('set-cookie').split(';')[0];
 }
 return {issue,claim,order,state,open,login,web,db,store,billing};
}

test('one redemption, opaque order cookie, no browser login, explicit consent on the exact target',async t=>{
 const f=fixture(t);
 for(const extra of [{email:user.email},{amount:50},{lang:'xx'},{target:'https://example.test'}])
   assert.equal((await f.issue('super',extra)).status,400);
 const {code}=await (await f.issue()).json();
 const rows=JSON.stringify(f.db.prepare('SELECT * FROM native_checkout').all());
 for(const text of [token,user.email,user.id,code])assert.equal(rows.includes(text),false);
 const claims=await Promise.all([f.claim(code),f.claim(code)]);
 assert.deepEqual(claims.map(r=>r.status).sort(),[200,401]);
 const path=await f.open('super');
 assert.match(path,/plan=super/);
 const status=await (await f.order('session',{plan:'super'})).json();
 assert.equal(status.email,user.email);
 assert.equal(status.cents,10000);
 assert.equal(status.canPay,true);
 const purchase={email:user.email,plan:'super',agree:true,cents:10000,monthly:true,revision:status.revision};
 for(const bad of [{...purchase,agree:false},{...purchase,cents:1},{...purchase,email:'another@example.test'}])
   assert.equal((await f.order('checkout',bad)).status,409);
 for(const bad of [{plan:'plus'},{credit:true,cents:1000},{}])
   assert.equal((await f.order('session',bad)).status,403);
 assert.equal((await f.order('invoice',{})).status,403);
 assert.equal(f.state.calls.length,0);
 assert.equal((await f.order('checkout',purchase)).status,200);
 assert.equal(f.state.calls.length,1);
 assert.deepEqual(f.state.calls[0].who,user);
});

test('session changes, stale tabs, revocation and invalid origins cannot switch the paying customer',async t=>{
 const f=fixture(t);
 const {code}=await (await f.issue()).json();
 assert.equal((await f.claim(code,'',{origin:'https://other.example.test'})).status,403);
 assert.equal((await f.claim(code,await f.login('different'))).status,409);
 assert.equal((await f.claim(code)).status,401);
 await f.open('super',await f.login(user.id));
 const status=()=>f.order('session',{plan:'super'});
 assert.equal((await status()).status,200);
 f.state.cookie=f.state.cookie.split(';')[0];
 assert.equal((await status()).status,401);
 const old=f.state.sid;
 await f.open('super');
 assert.equal((await f.order('session',{plan:'super'},{'x-startupbot-session':old})).status,401);
 assert.equal((await f.order('session',{plan:'super'},{'sec-fetch-site':'cross-site'})).status,403);
 assert.equal((await status()).status,200);
 f.state.active=false;
 assert.equal((await status()).status,401);
 assert.equal(f.state.calls.length,0);
});

test('a link expires at one minute, a claimed order at ten, and expired records are removed',async t=>{
 const f=fixture(t);
 const {code}=await (await f.issue()).json();
 f.state.delta=60001;
 assert.equal((await f.claim(code)).status,401);
 f.state.delta=0;
 await f.open('credits');
 assert.equal((await f.order('session',{plan:'starter'})).status,403);
 assert.equal((await f.order('session',{credit:true,cents:999})).status,422);
 assert.equal((await f.order('session',{credit:true,cents:1000})).status,200);
 f.state.delta=600001;
 assert.equal((await f.order('session',{credit:true,cents:1000})).status,401);
 assert.equal(f.store.clean(Date.now()+f.state.delta),null);
 assert.equal(f.db.prepare('SELECT count(*) AS n FROM native_checkout').get().n,0);
});

test('landing discards the fragment before exchange and rejects cross-site navigation',async t=>{
 const f=fixture(t);
 const url=app+'/billing/handoff';
 assert.equal((await appBilling(new Request(url,{headers:{'sec-fetch-site':'cross-site'}}),f.web)).status,403);
 const r=await appBilling(new Request(url,{headers:{'sec-fetch-site':'none'}}),f.web);
 assert.equal(r.headers.get('referrer-policy'),'no-referrer');
 const script=(await r.text()).match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1];
 const {code}=await (await f.issue('plus')).json();
 let cleaned=false,destination;
 const done=Promise.withResolvers();
 const login=async(path,init)=>{
   assert.equal(cleaned,true);
   assert.equal(path,'/billing/handoff');
   return f.claim(JSON.parse(init.body).code);
 };
 const loc={hash:'#'+code,replace:path=>{destination=path;done.resolve()}};
 const doc={getElementById:()=>({set textContent(s){done.reject(Error(s))}})};
 new Function('location','history','fetch','document',script)(loc,{replaceState:()=>{cleaned=true}},login,doc);
 await done.promise;
 assert.match(destination,/plan=plus/);
 assert.ok(!destination.includes(code));
});

for(const target of ['starter','plus','pro','super','max','ultra','billing','credits']){
 test('native checkout page opens '+target+' without a browser login or implicit purchase',async t=>{
   const f=fixture(t);
   const path=await f.open(target);
   const url=app+path;
   const html=await (await appBilling(new Request(url),f.web)).text();
   const w=new Window({url,settings:{disableJavaScriptEvaluation:true,disableJavaScriptFileLoading:true,disableCSSFileLoading:true}});
   t.after(()=>w.happyDOM.close());
   const d=w.document;
   const script=html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1];
   d.write(html.replaceAll('src=','data-src=').replace(/<script[^>]*>[\s\S]*?<\/script>/g,''));
   assert.equal(d.body.dataset.flow,f.state.sid);
   const paths=[];
   const request=async(path,init)=>{
     paths.push(path);
     return f.order(path.split('/').pop(),JSON.parse(init.body),Object.fromEntries(new Headers(init.headers)));
   };
   new Function('document','fetch','location','localStorage','sessionStorage','requestAnimationFrame','addEventListener',script)(
     d,request,w.location,w.localStorage,w.sessionStorage,()=>{},()=>{});
   const id=target==='credits'?'creditIdentity':'who';
   for(let i=0;i<100&&!d.getElementById(id).textContent;i++)await new Promise(r=>setTimeout(r,10));
   assert.deepEqual(paths,['/billing/native/session']);
   assert.equal(d.getElementById(id).textContent,user.email);
   if(target==='credits'){
     f.state.active=false;
     d.getElementById('creditAgree').checked=true;
     await d.getElementById('creditForm').onsubmit({preventDefault(){}});
     assert.match(d.getElementById('creditStatus').textContent,/Gói và thanh toán/);
     assert.equal(d.getElementById('creditIdentity').hidden,true);
     assert.equal(d.getElementById('creditIdentity').textContent,'');
   }
   assert.equal(f.state.calls.length,0);
 });
}

for(const phase of ['status','checkout','web session']) test('expiry during '+phase+' never creates a late or duplicate order',async t=>{
 const f=fixture(t);
 let now=Date.now();
 t.mock.method(Date,'now',()=>now);
 await f.open('starter',phase==='web session'?await f.login(user.id,1):'');
 const status=await (await f.order('session',{plan:'starter'})).json();
 const purchase={email:user.email,plan:'starter',agree:true,cents:1000,monthly:true,revision:status.revision};
 const step=phase==='web session'?'status':phase;
 const original=f.billing[step];
 f.billing[step]=(...args)=>{const result=original(...args);now+=phase==='web session'?2000:601000;return result};
 const first=await f.order('checkout',purchase);
 assert.equal(first.status,step==='status'?401:200);
 assert.equal((await f.order('checkout',purchase)).status,401);
 assert.equal(f.state.calls.length,step==='status'?0:1);
});
