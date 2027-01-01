import test from 'node:test';
import assert from 'node:assert/strict';
import {Window} from 'happy-dom';
import {build} from 'esbuild';
import {customerForAccount} from './customer.mjs';
import {amountCents} from './credit-form.mjs';

const user={id:'owner-id',email:'person@example.test',emailVerified:true};
const request=crypto.randomUUID();
const creditScope='a'.repeat(64);
const good={credit:true,creditScope,email:user.email,revision:'extra-v2',agree:true,request,cents:1875};
const target='https://checkout.dodopayments.com/session/cks_example';
const getEnv=(ledger,vars={})=>({PRIVATE_CONFIG:'{}',MONTHLY_CONFIG:'{}',MONTHLY_CREDITS:'open',MONTHLY:{getByName:()=>ledger},...vars});

test('integer USD cents, no rounding, exponent, ambiguous separator or subminimum',()=>{
 for(const text of ['','9.99','10.001','10,123','-19','1e3','Infinity','10,25','1 000','999999999999'])
   assert.equal(amountCents(text,false),null);
 assert.equal(amountCents('10',true),1000);
 assert.equal(amountCents('18,75',true),1875);
 assert.equal(amountCents('10.10',false),1010);
});

test('credit transport binds verified account, never accepts monthly/legacy carts, hides internal amounts',async()=>{
 let count=0;
 const ledger={async creditStatus(){return {creditScope,revision:'extra-v2',offer:true,active:true,lots:[{end:81,percent:32,id:'private',spent:13}],available:true}},
   async creditCheckout(u,body){count++;assert.equal(body.creditScope,creditScope);assert.equal(u.id,user.id);assert.equal(body.request,request);assert.equal(body.cents,1875);return {url:target,secret:'hidden'}}};
 const env=getEnv(ledger);
 const call=(action,body=good,v=env,who=user)=>customerForAccount(v,action,who,body);
 let r=await call('session');
 assert.equal(r.status,200);assert.match(r.headers.get('cache-control'),/no-store/);
 const s=await r.json();
 assert.deepEqual(s.lots,[{end:81,percent:32}]);assert.equal(s.offer,true);
 for(const patch of [{creditScope:undefined},{creditScope:'bad'},{credit:false},{agree:false},{plan:'plus'},{monthly:true},{email:'changed@example.test'},{revision:'extra-v1'},{request:'bad'},{cents:999},{cents:1050.6}]){
   assert.ok((await call('checkout',{...good,...patch})).status>=400);
 }
 assert.equal((await call('checkout',good,env,{...user,emailVerified:false})).status,403);
 assert.equal((await call('checkout',good,{...env,MONTHLY_CREDITS:'closed'})).status,409);
 assert.equal(count,0);
 assert.deepEqual(await (await call('checkout')).json(),{url:target});
 assert.equal(count,1);
 ledger.creditCheckout=async()=>({url:'https://checkout.dodopayments.com.evil.invalid/session/cks_x'});
 assert.equal((await call('checkout')).status,503);
 ledger.creditCheckout=async()=>({retryAfter:17});
 const retry=await call('checkout');
 assert.equal(retry.status,429);assert.equal(retry.headers.get('retry-after'),'17');
});

const url='https://app.startupbot.ai/billing?lang=vi&view=credits&entry=web';
const bundle=await build({entryPoints:[import.meta.dirname+'/order-page.mjs'],bundle:true,write:false,format:'esm',platform:'browser',minify:true});
const {orderPage}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
async function browser(t,offer,intercept){
 const win=new Window({url,settings:{disableJavaScriptEvaluation:true,disableCSSFileLoading:true,disableJavaScriptFileLoading:true,disableIframePageLoading:true}});
 t.after(()=>win.close());
 const doc=win.document,html=await orderPage(new Request(url)).text();
 const js=html.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1];
 doc.write(html.replace(js,''));
 const get=id=>doc.getElementById(id),calls=[],navigations=[];
 const fetcher=async (path,init)=>{
   if(path==='/api/auth/session'&&offer==='guest')return Response.json({kind:'session',personalBotControls:true,id:'temp',scopes:['client']});
   if(path==='/api/auth/session'&&offer==='denied')return Response.json({kind:'session',id:'temp',email:user.email,scopes:['client']});
   if(path==='/api/auth/session')return offer===null?new Response(null,{status:401}):Response.json({kind:'session',email:user.email,scopes:['admin'],id:'sid'});
   assert.equal(init.headers['x-startupbot-session'],'sid');
   const input=JSON.parse(init.body);
   calls.push({path,input});
   if(path.endsWith('checkout'))return intercept ? intercept() : Response.json({url:target});
   return Response.json({creditScope,email:user.email,cents:input.cents,revision:'extra-v2',active:true,offer,...(typeof offer==='object'&&offer)});
 };
 const location={origin:new URL(url).origin,assign:x=>navigations.push(x)};
 new Function('document','location','fetch','sessionStorage','localStorage','addEventListener',js)(doc,location,fetcher,win.sessionStorage,win.localStorage,win.addEventListener.bind(win));
 await new Promise(r=>setImmediate(r));
 return {win,get,calls,navigations};
}

test('compiled form checks custom price, requires consent and dispatches only one hosted checkout',async t=>{
 const {win,get,calls,navigations}=await browser(t,true);
 assert.equal(get('creditPay').hidden,false);
 assert.equal(get('creditPay').disabled,true);
 const field=get('amount');
 field.value='8';field.dispatchEvent(new win.Event('input'));
 assert.equal(get('creditPay').hidden,true);
 field.value='18,75';field.dispatchEvent(new win.Event('input'));
 await new Promise(r=>setTimeout(r,620));
 assert.equal(calls.at(-1).input.cents,1875);
 get('creditAgree').click();assert.equal(get('creditPay').disabled,false);
 get('creditPay').click();get('creditPay').click();
 await new Promise(r=>setImmediate(r));
 assert.equal(calls.filter(v=>v.path.endsWith('checkout')).length,1);
 assert.equal(calls.at(-1).input.cents,1875);
 assert.equal(calls.at(-1).input.agree,true);assert.deepEqual(navigations,[target]);
});

test('signed-out credit link returns to the same locale and deep link, without dispatch',async t=>{
 const {get,calls}=await browser(t,null);
 assert.equal(get('creditLogin').hidden,false);
 assert.equal(get('creditLogin').href,'https://app.startupbot.ai/sign-in?billing=credits&lang=vi&entry=web');
 assert.equal(get('creditPay').hidden,true);assert.deepEqual(calls,[]);
});
test('funding unavailable keeps the form usable without dispatching to Dodo',async t=>{
 const {get,calls}=await browser(t,false);
 assert.equal(get('creditPay').hidden,true);
 assert.equal(get('creditRetry').hidden,false);
 assert.equal(calls.length,1);assert.equal(calls[0].path,'/billing/customer/session');
});
test('temporary sessions must opt in before signing out, denied users are not sent into a login loop',async t=>{
 for(const state of ['guest','denied']){
  const {get,calls}=await browser(t,state);
  assert.equal(get('creditLogin').hidden,true);
  assert.equal(get('temporary').hidden,state!=='guest');
  get('temporary').querySelector('button').click();
  assert.deepEqual(calls,[]);
 }
});
test('restoring a tab cannot redirect to a checkout from an earlier session',async t=>{
 let release;
 const late=new Promise(resolve=>{release=resolve});
 const {win,get,navigations}=await browser(t,true,()=>late);
 get('creditAgree').click();get('creditPay').click();
 win.dispatchEvent(new win.Event('pagehide'));
 const event=new win.Event('pageshow');Object.defineProperty(event,'persisted',{value:true});
 win.dispatchEvent(event);
 await new Promise(r=>setImmediate(r));
 release(Response.json({url:target}));
 await new Promise(r=>setImmediate(r));
 assert.equal(get('creditPay').disabled,true);assert.deepEqual(navigations,[]);
});
test('pending order resumes only the original amount and only on explicit selection',async t=>{
 const {get,calls,navigations}=await browser(t,{offer:false,pending:true,resume:true,resumeCents:1875});
 assert.equal(get('amount').value,'18,75');assert.equal(get('creditPay').disabled,true);
 get('creditAgree').click();get('creditPay').click();await new Promise(r=>setImmediate(r));
 assert.equal(calls.at(-1).input.resume,true);assert.equal(calls.at(-1).input.creditScope,creditScope);
 assert.equal(calls.at(-1).input.cents,1875);assert.deepEqual(navigations,[target]);
});
test('late 429 for an old checkout cannot defer a new session',async t=>{
 let release;
 const late=new Promise(resolve=>{release=resolve});
 const {win,get,calls}=await browser(t,true,()=>late);
 get('creditAgree').click();get('creditPay').click();
 win.dispatchEvent(new win.Event('pagehide'));
 const event=new win.Event('pageshow');Object.defineProperty(event,'persisted',{value:true});
 win.dispatchEvent(event);
 await new Promise(r=>setImmediate(r));
 release(new Response(null,{status:429,headers:{'retry-after':'120'}}));
 await new Promise(r=>setImmediate(r));
 const field=get('amount');
 field.value='25';field.dispatchEvent(new win.Event('input'));
 await new Promise(r=>setTimeout(r,650));
 assert.equal(calls.at(-1).input.cents,2500);
 assert.equal(get('creditRetry').hidden,true);
});
