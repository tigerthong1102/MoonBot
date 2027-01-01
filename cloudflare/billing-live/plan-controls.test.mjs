import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {test} from 'node:test';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {orderPage} from './order-page.mjs';
import portal from './page.mjs';

const resolve=createRequire(import.meta.url).resolve;
const {Window}=await import(pathToFileURL(resolve('happy-dom',{paths:[process.env.BILLING_DOM_MODULES||process.cwd()]})));
const email='buyer@example.org',revision='terms-fixture',scope='plan-fixture';
const now=Date.UTC(2031,1,10),day=86400000;
const upgrade={action:'upgrade',scope,from:'plus',target:'pro',cents:5000,ends:now+14*day};
const quote={quote:'quote-1',amount:3975,credit:1025,tax:398,total:4373,nextAt:now+30*day,expiresAt:now+120000};
const payload={scope,plan:'pro',email,cents:5000,revision};
const tick=()=>new Promise(done=>setImmediate(done));
const compact=el=>el.textContent.replace(/\s/g,'');

async function fixture(t,{lang='en',m=upgrade,query='plan='+m.target,render=orderPage,service=false,selection}={}){
  const url=service?'https://app.startupbot.ai/billing?lang='+lang+'&view=invoices&entry=service':
    (selection?'https://app.startupbot.ai':'https://startupbot.ai')+'/billing?lang='+lang+'&'+query;
  const w=new Window({url,settings:{disableJavaScriptEvaluation:true,disableJavaScriptFileLoading:true,
    disableCSSFileLoading:true,disableIframePageLoading:true,disableComputedStyleRendering:true}});
  t.after(()=>w.happyDOM.close());
  const d=w.document,el=id=>d.getElementById(id);
  const response=await render(new Request(url));
  assert.equal(response.status,200);
  const html=await response.text();
  const script=html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1];
  d.write(html.replaceAll('src=','data-src=').replace(/<script[^>]*>[\s\S]*?<\/script>/g,''));
  const calls=[],timers=new Map();
  let clock=now;
  const session={email,revision,management:m,plan:m.from,ends:m.ends,ready:true,paid:true,canPay:false};
  const page={el,calls,session,timers,clock:n=>{clock=n},reply:body=>body.action==='quote'?quote:{submitted:true}};
  async function request(path,opts){
    if((service||selection)&&path==='/api/auth/session')return Response.json({kind:'session',email,id:'web-id',scopes:['admin']});
    if(service)assert.equal(opts.headers['x-startupbot-session'],'web-id');
    const body=JSON.parse(opts.body);
    calls.push({path,body,method:opts.method,credentials:opts.credentials});
    if(path==='/billing/customer/session')return page.readSession?page.readSession(body):Response.json(session);
    if(path==='/billing/customer/checkout'&&page.checkout)return page.checkout(body);
    if(path!=='/billing/customer/manage')return Response.json({error:'denied'},{status:403});
    const result=await page.reply(body);
    return result instanceof Response?result:Response.json(result);
  }
  page.changes=()=>calls.filter(c=>c.path==='/billing/customer/manage').map(c=>c.body);
  page.click=async id=>{el(id).click();await tick()};
  page.submit=()=>el('confirmPlan').onsubmit({preventDefault(){}});
  page.confirm=async()=>{el('acceptChange').checked=true;page.submit();await tick()};
  const navigation=crypto.randomUUID();
  const location={assign:url=>{page.resumed=url},pathname:'/billing',search:'?'+query,
    hash:selection?.hash??'#purchase-'+navigation};
  const history={replaceState:(_state,_title,path)=>{page.cleanPath=path}};
  if(selection){
    Object.assign(session,selection.state);
    w.sessionStorage.setItem('sb-purchase',JSON.stringify({session:'web-id',plan:m.target,at:now,navigation,intent:selection.intent}));
  }
  const start=new Function('document','fetch','Date','localStorage','requestAnimationFrame','addEventListener','setTimeout','clearTimeout','location','sessionStorage','history',script);
  start(d,request,class extends Date{static now(){return clock}},w.localStorage,()=>{},()=>{},
    (fn,ms)=>{timers.set(fn,ms);return fn},fn=>timers.delete(fn),location,w.sessionStorage,history);
  await tick();
  assert.equal(calls[0].path,'/billing/customer/session');
  assert.equal(el('account').hidden,false);
  return page;
}

test('expiry and a changed entitlement never turn a prior selection into a new checkout or quote',async t=>{
  const inactive={management:null,paid:false,ready:false,monthly:true,hosted:true,canPay:true,cents:5000};
  const intent='upgrade:plus:'+upgrade.ends;
  for(const hash of ['','#purchase-other','#plans']){
    const p=await fixture(t,{selection:{intent:'buy',state:inactive,hash}});
    assert.deepEqual(p.calls.map(c=>c.path),['/billing/customer/session']);
    assert.equal(p.el('order').hidden,false);
  }
  for(const original of [undefined,intent]){
    const p=await fixture(t,{selection:{intent:original,state:inactive}});
    assert.deepEqual(p.calls.map(c=>c.path),['/billing/customer/session']);
    assert.equal(p.el('order').hidden,false);
    assert.equal(p.el('agree').checked,false);
    assert.equal(p.el('pay').disabled,true);
  }
  for(const original of ['buy','upgrade:plus:'+(upgrade.ends-1),'upgrade:starter:'+upgrade.ends,intent]){
    const p=await fixture(t,{m:{...upgrade,paymentLink:true},selection:{intent:original,state:{autoRenew:true}}});
    assert.deepEqual(p.changes().map(c=>c.action),original===intent?['quote']:[]);
    assert.equal(p.cleanPath,'/billing?plan=pro');
  }
});

for(const lang of ['en','vi'])test('web servicing keeps invoices and noncharging confirmations available during review '+lang,async t=>{
  const cancel={...upgrade,target:'plus',action:'cancel',cents:2000};
  const keep={...cancel,action:'keep',scheduled:'starter',scope:'keep-scope'};
  const p=await fixture(t,{lang,m:keep,service:true}),{el}=p;
  Object.assign(p.session,{paid:true,ready:false,review:true,autoRenew:true,invoiceScope:'invoice-only'});
  await p.click('update');
  assert.deepEqual(p.calls.map(c=>c.body.plan),['','plus','','plus']);
  assert.equal(el('who').textContent,email);
  assert.equal(el('download').hidden,false);
  assert.equal(el('open').hidden,true);
  assert.equal(el('order').hidden,true);
  assert.equal(el('reviewPlan').hidden,false);
  assert.equal(el('card').ownerDocument.querySelector('a[href*="#plans"]'),null);
  assert.match(el('changeInfo').textContent,/separately|huỷ riêng/);
  assert.ok(el('changeConsent').textContent.includes(email));
  assert.equal(p.timers.size,0);
  await p.click('reviewPlan');
  p.submit();await tick();
  assert.deepEqual(p.changes(),[]);
  p.reply=body=>{
    p.session.management=body.action==='keep'?cancel:null;
    p.session.autoRenew=body.action==='keep';
    return {submitted:true};
  };
  await p.confirm();
  assert.deepEqual(p.changes(),[{plan:'plus',email,cents:2000,revision,scope:keep.scope,action:'keep',agree:true}]);
  assert.equal(el('acceptChange').checked,false);
  assert.equal(el('confirmPlan').hidden,true);
  assert.match(el('reviewPlan').textContent,/Cancel plan|Huỷ gói/);
  await p.click('reviewPlan');
  assert.equal(el('acceptChange').checked,false);
  await p.confirm();
  assert.deepEqual(p.changes()[1],{plan:'plus',email,cents:2000,revision,scope,action:'cancel',agree:true});
  assert.match(el('state').textContent,/Auto-renewal is off|Đã tắt tự động gia hạn/);
  assert.match(el('description').textContent,/Startup AI Credit/);
  assert.equal(el('management').hidden,true);
  assert.equal(el('download').hidden,false);
  assert.ok(p.calls.every(c=>['/billing/customer/session','/billing/customer/manage'].includes(c.path)));
});

test('web servicing refuses paid changes, stale identities, wrong tiers and checkout offers',async t=>{
  const p=await fixture(t,{service:true}),{el}=p;
  const cancel={...upgrade,action:'cancel',target:'plus',cents:2000};
  for(const management of [upgrade,{...cancel,action:'change'},{...cancel,target:'starter'},{...cancel,cents:1}]){
    p.session.management=management;
    await p.click('update');
    assert.equal(el('reviewPlan').hidden,true);
  }
  Object.assign(p.session,{paid:false,ready:false,canPay:true,management:cancel});
  await p.click('update');
  assert.equal(el('order').hidden,true);
  assert.equal(el('reviewPlan').hidden,true);
  Object.assign(p.session,{paid:true,autoRenew:true,canPay:false,invoiceScope:'old'});
  await p.click('update');
  assert.equal(el('reviewPlan').hidden,false);
  await p.click('reviewPlan');
  p.readSession=({plan})=>Response.json({...p.session,email:plan?'another@example.test':email});
  await p.click('update');
  for(const id of ['account','management','confirmPlan','download','order'])assert.equal(el(id).hidden,true);
  assert.equal(el('who').textContent,'');
  assert.equal(el('login').hidden,false);
  assert.equal(el('emailSignIn').href,'https://app.startupbot.ai/sign-in?billing=invoices&lang=en&entry=service');
  await p.confirm();
  assert.deepEqual(p.changes(),[]);
});

test('provisioning keeps invoice and cancellation access until the web login ends',async t=>{
  const m={...upgrade,target:'plus',action:'cancel',cents:2000};
  const p=await fixture(t,{service:true,m}),{el}=p;
  Object.assign(p.session,{ready:false,review:false,autoRenew:true,invoiceScope:'verified'});
  await p.click('update');
  assert.equal(el('download').hidden,false);
  assert.equal(el('open').hidden,true);
  assert.equal(p.timers.size,0);
  assert.match(el('changeInfo').textContent,/Access remains under review/);
  await p.click('reviewPlan');
  p.reply=()=>new Response(null,{status:401});
  await p.confirm();
  assert.equal(p.changes().length,1);
  assert.equal(el('login').hidden,false);
  assert.equal(el('who').textContent,'');
  for(const id of ['account','management','confirmPlan','download','order'])assert.equal(el(id).hidden,true);
});

test('the service marker is exclusive to the web invoice page',async()=>{
  for(const path of ['?entry=service&plan=starter','?entry=service&view=credits',
      '?entry=service&view=invoices&entry=native','?entry=service&view=invoices&flow=anything']){
    assert.equal(orderPage(new Request('https://app.startupbot.ai/billing'+path)).status,400);
  }
  assert.equal(orderPage(new Request('https://startupbot.ai/billing?entry=service&view=invoices')).status,400);
});

for(const lang of ['en','vi'])test('upgrade '+lang+' reviews the exact tax-inclusive charge once, only with fresh consent',async t=>{
  const p=await fixture(t,{lang}),{el}=p;
  assert.equal(el('order').hidden,true);
  assert.equal(el('checkoutInfo').hidden,true);
  assert.equal(el('confirmPlan').hidden,true);
  await p.click('reviewPlan');
  assert.deepEqual(p.changes(),[{...payload,action:'quote'}]);
  const amounts=[...el('changeInfo').querySelectorAll('strong')].map(compact);
  assert.deepEqual(amounts,lang==='vi'?['50,00USD','-10,25USD','3,98USD','43,73USD']:['USD50.00','-USD10.25','USD3.98','USD43.73']);
  assert.ok(el('changeInfo').textContent.includes(lang==='vi'?'Thuế':'Tax'));
  assert.ok(compact(el('applyChange')).endsWith(amounts.at(-1)));
  assert.equal(el('acceptChange').checked,false);
  assert.equal(el('applyChange').disabled,true);
  el('acceptChange').click();
  assert.equal(el('applyChange').disabled,false);
  el('acceptChange').click();
  assert.equal(el('applyChange').disabled,true);
  p.submit();await tick();assert.equal(p.changes().length,1);
  el('acceptChange').checked=true;
  await p.click('returnPlan');
  assert.equal(el('reviewPlan').ownerDocument.activeElement.id,'reviewPlan');
  assert.equal(el('confirmPlan').hidden,true);
  assert.equal(el('acceptChange').checked,false);
  assert.equal(p.timers.size,0);
  assert.equal(el('changeInfo').querySelector('strong'),null);
  let finish;
  p.reply=body=>body.action==='quote'?{...quote,quote:'quote-2'}:new Promise(done=>{finish=done});
  await p.click('reviewPlan');
  assert.equal(el('acceptChange').checked,false);
  el('acceptChange').checked=true;
  el('applyChange').click();p.submit();await tick();
  assert.equal(el('applyChange').disabled,true);
  assert.equal(el('confirmPlan').hidden,true);
  assert.deepEqual(p.changes().slice(1),[{...payload,action:'quote'},{...payload,action:'upgrade',agree:true,quote:'quote-2',total:4373}]);
  p.session.management={waiting:true};finish({submitted:true});await tick();
  assert.equal(p.calls.length,5);
  assert.equal(p.calls.at(-1).path,'/billing/customer/session');
  assert.ok(p.calls.every(c=>c.method==='POST'&&c.credentials==='same-origin'));
  assert.equal(el('reviewPlan').hidden,true);
  assert.match(el('changeInfo').textContent,/Verifying|xác minh/);
  assert.equal(el('state').textContent.includes('Pro'),false);
  assert.equal(el('card').hasAttribute('aria-busy'),false);
});

test('expiry clears consent, including a delayed browser timer',async t=>{
  const p=await fixture(t),{el}=p;
  await p.click('reviewPlan');
  el('acceptChange').checked=true;
  const [[expire,delay]]=p.timers;
  assert.equal(delay,120000);
  p.clock(quote.expiresAt);expire();
  assert.match(el('note').textContent,/expired/);
  assert.equal(el('acceptChange').checked,false);
  assert.equal(el('reviewPlan').hidden,false);
  p.reply=()=>({...quote,expiresAt:quote.expiresAt+1000});
  await p.click('reviewPlan');
  p.clock(quote.expiresAt+1000);
  await p.confirm();
  assert.deepEqual(p.changes().map(c=>c.action),['quote','quote']);
  assert.equal(el('confirmPlan').hidden,true);
  assert.match(el('note').textContent,/expired/);
});

test('invalid price, negative tax, invalid dates and stale quotes never reach confirmation',async t=>{
  const p=await fixture(t);
  for(const bad of [{total:10},{credit:12},{tax:-5,total:3970},{tax:0.5,total:3975.5},{quote:''},
    {expiresAt:undefined},{expiresAt:now},{nextAt:0}]){
    p.reply=()=>({...quote,...bad});
    await p.click('reviewPlan');
    assert.equal(p.el('confirmPlan').hidden,true);
    assert.ok(p.el('note').textContent);
  }
  assert.ok(p.changes().every(c=>c.action==='quote'));
});

test('declined payment does not retry or keep an approved amount after refresh',async t=>{
  const p=await fixture(t),{el}=p;
  await p.click('reviewPlan');
  p.reply=()=>Response.json({error:'check_plan'},{status:422});
  await p.confirm();
  assert.match(el('note').textContent,/Refresh/);
  assert.equal(el('acceptChange').checked,false);
  assert.equal(el('management').hidden,true);
  await p.click('update');
  assert.equal(el('reviewPlan').hidden,false);
  p.reply=()=>Response.json({error:'wait'},{status:429,headers:{'retry-after':'85'}});
  await p.click('reviewPlan');
  assert.match(el('note').textContent,/85 seconds/);
  assert.equal(el('confirmPlan').hidden,true);
  assert.deepEqual(p.changes().map(c=>c.action),['quote','upgrade','quote']);
});

test('early timer wake cannot leave an expired quote cooldown notice',async t=>{
  const p=await fixture(t),{el}=p;
  p.reply=()=>Response.json({error:'wait'},{status:429,headers:{'retry-after':'8'}});
  await p.click('reviewPlan');
  p.clock(now+1000);
  await p.click('update');
  assert.match(el('note').textContent,/7 seconds/);
  const [early]=p.timers.keys();
  p.clock(now+7999);
  early();
  assert.equal(el('reviewPlan').disabled,true);
  assert.deepEqual([...p.timers.values()],[1]);
  const [release]=p.timers.keys();
  p.clock(now+8000);
  release();
  assert.equal(el('reviewPlan').disabled,false);
  assert.match(el('note').textContent,/request a new quote/);
  assert.deepEqual(p.changes(),[{...payload,action:'quote'}]);
});

test('quote cooldown survives refresh, then enables manual review without replaying the request',async t=>{
  const p=await fixture(t),{el}=p;
  p.reply=()=>Response.json({error:'wait'},{status:429,headers:{'retry-after':'85'}});
  await p.click('reviewPlan');
  assert.match(el('note').textContent,/85 seconds/);
  assert.equal(el('reviewPlan').disabled,true);
  assert.equal(el('confirmPlan').hidden,true);
  assert.deepEqual([...p.timers.values()],[85000]);
  await p.click('reviewPlan');
  p.clock(now+84000);
  await p.click('update');
  assert.equal(el('reviewPlan').disabled,true);
  assert.match(el('note').textContent,/1 second\./);
  assert.deepEqual([...p.timers.values()],[1000]);
  await p.click('reviewPlan');
  assert.deepEqual(p.changes(),[{...payload,action:'quote'}]);
  const requests=p.calls.length;
  p.clock(now+85000);
  const [release]=p.timers.keys();
  release();await tick();
  assert.equal(p.calls.length,requests);
  assert.equal(el('reviewPlan').disabled,false);
  assert.match(el('note').textContent,/request a new quote/);
  assert.equal(el('confirmPlan').hidden,true);
  p.reply=()=>quote;
  await p.click('reviewPlan');
  assert.deepEqual(p.changes().map(c=>c.action),['quote','quote']);
  assert.equal(el('confirmPlan').hidden,false);
  assert.equal(el('acceptChange').checked,false);
});

for(const [action,target,cents,scheduled,words] of [
  ['change','plus',2000,null,/Downgrade to Plus/],
  ['cancel','pro',5000,null,/Cancel plan/],
  ['keep','pro',5000,'plus',/Keep Pro/],
])test(action+' requires a separate confirmation, no upgrade quote or payment',async t=>{
  const p=await fixture(t,{m:{...upgrade,from:'pro',target,cents,scheduled,action}}),{el}=p;
  assert.match(el('reviewPlan').textContent,words);
  if(action==='keep'){
    assert.match(el('changeInfo').textContent,/switch to Plus/);
    assert.match(el('changeInfo').textContent,/confirm cancellation separately/);
  }
  if(action==='change')assert.ok(compact(el('changeInfo')).includes('USD20.00'));
  await p.click('reviewPlan');
  assert.match(el('changeConsent').textContent,/Nothing is due today/);
  p.submit();await tick();
  await p.click('returnPlan');assert.deepEqual(p.changes(),[]);
  assert.equal(el('reviewPlan').ownerDocument.activeElement.id,'reviewPlan');
  await p.click('reviewPlan');
  p.session.management=null;
  await p.confirm();
  assert.deepEqual(p.changes(),[{...payload,action,plan:target,cents,agree:true}]);
  assert.equal(el('management').hidden,true);
});

test('key review preserves scoped noncharging controls and never permits a payment',async t=>{
  for(const [action,target,cents,scheduled] of [['cancel','pro',5000,null],['change','plus',2000,null],['keep','pro',5000,'plus']]){
    const m={...upgrade,action,from:'pro',target,cents,scheduled};
    const p=await fixture(t,{m}),{el}=p;
    Object.assign(p.session,{ready:false,review:true});
    await p.click('update');
    assert.equal(el('management').hidden,false);
    assert.equal(el('reviewPlan').hidden,false);
    assert.equal(el('order').hidden,true);
    assert.equal(el('open').hidden,true);
    assert.equal(el('checkoutInfo').hidden,true);
    if(action==='cancel')assert.match(el('changeInfo').textContent,/Access remains under review/);
    if(action==='keep')assert.match(el('changeInfo').textContent,/confirm cancellation separately/);
    await p.click('reviewPlan');
    assert.match(el('changeConsent').textContent,/Nothing is due today/);
    await p.confirm();
    for(const invalid of [null,{...m,scope:' '},{...m,from:'starter'},{...m,action:'upgrade'}]){
      p.session.management=invalid;
      await p.click('update');
      assert.equal(el('management').hidden,true);
      assert.equal(el('reviewPlan').hidden,true);
      assert.equal(el('checkoutInfo').hidden,false);
    }
    assert.deepEqual(p.changes(),[{...payload,action,plan:target,cents,agree:true}]);
  }
});

test('refresh, changed account, review and invoices cannot reuse a previous quote',async t=>{
  const p=await fixture(t);
  await p.click('reviewPlan');
  p.session.email='another@example.org';p.session.review=true;
  await p.click('update');await p.confirm();
  assert.equal(p.el('management').hidden,true);
  assert.deepEqual(p.changes(),[{...payload,action:'quote'}]);
  const inv=await fixture(t,{query:'view=invoices'});
  assert.equal(inv.el('management').hidden,true);assert.deepEqual(inv.changes(),[]);
});

test('the built entry works with bundled name helpers and minification',async t=>{
  const {outputFiles}=await build({entryPoints:[import.meta.dirname+'/entry.mjs'],platform:'browser',format:'esm',
    write:false,bundle:true,keepNames:true,minify:true});
  const entry=(await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'))).default;
  const p=await fixture(t,{render:req=>entry.fetch(req,{})});
  await p.click('reviewPlan');
  assert.equal(p.el('confirmPlan').hidden,false);
  assert.equal(compact(p.el('applyChange')),'PaynowUSD43.73');
});

test('zero credit and zero tax stay unsigned and a refused submission cannot reuse consent',async t=>{
  const p=await fixture(t);
  p.reply=body=>body.action==='quote'?{...quote,credit:0,tax:0,amount:5000,total:5000}:{submitted:false};
  await p.click('reviewPlan');
  assert.deepEqual([...p.el('changeInfo').querySelectorAll('strong')].map(compact),['USD50.00','USD0.00','USD0.00','USD50.00']);
  await p.confirm();await p.confirm();
  assert.equal(p.changes().length,2);
  assert.equal(p.changes()[1].total,5000);
  assert.match(p.el('note').textContent,/Refresh/);
  assert.equal(p.el('management').hidden,true);
});

for(const lang of ['vi','en'])test('billing links to the current plan without promising a change '+lang,async t=>{
  const url='https://billing.startupbot.ai/?lang='+lang+'&entry=web#billing';
  const w=new Window({url,settings:{disableJavaScriptEvaluation:true,disableJavaScriptFileLoading:true,
    disableCSSFileLoading:true,disableIframePageLoading:true,disableComputedStyleRendering:true}});
  t.after(()=>w.happyDOM.close());
  const d=w.document,html=await (await portal.fetch(new Request(url),{})).text();
  const script=html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1];
  d.write(html.replaceAll('src=','data-src=').replace(/<link rel="icon"[^>]+>|<script[^>]*>[\s\S]*?<\/script>/g,''));
  const start=new Function('document','window','location','localStorage','matchMedia','addEventListener',script);
  start(d,w,w.location,w.localStorage,w.matchMedia.bind(w),w.addEventListener.bind(w));
  const link=d.querySelector('#account a[href="#plans"]');
  assert.ok(link);
  assert.equal(link.target,'');
  assert.equal(d.getElementById('catalog').hidden,true);
  link.click();
  w.dispatchEvent(new w.Event('hashchange'));
  assert.equal(w.location.hash,'#plans');
  assert.equal(d.getElementById('catalog').hidden,false);
  assert.equal(d.activeElement.tagName,'H1');
  d.querySelector('article button[aria-label$="Pro"]').click();
  assert.equal(d.getElementById('continue').href,'https://app.startupbot.ai/billing?lang='+lang+'&plan=pro');
  const p=await fixture(t,{lang,m:{...upgrade,from:'pro',action:'cancel'}});
  assert.equal(p.el('reviewPlan').hidden,false);
  p.session.management=undefined;
  await p.click('update');
  assert.equal(p.el('reviewPlan').hidden,true);
  assert.equal(p.el('order').hidden,true);
  assert.deepEqual(p.changes(),[]);
});

test('only status is polled for an unresolved change, with the provider delay respected',async t=>{
  const p=await fixture(t);
  p.session.management={waiting:true};
  p.session.retryAfter=90;
  await p.click('update');
  assert.match(p.el('changeInfo').textContent,/90 seconds/);
  const account=p.el('account'),w=account.ownerDocument.defaultView;
  w.happyDOM.settings.disableComputedStyleRendering=false;
  const layout=w.getComputedStyle(account);
  assert.equal(layout.marginLeft,'0px');
  assert.equal(layout.marginRight,'0px');
  assert.equal(p.el('reviewPlan').hidden,true);
  const [[poll,delay]]=p.timers;
  assert.equal(delay,90000);
  p.session.retryAfter=0;
  p.session.management=null;
  poll();await tick();
  assert.equal(p.el('management').hidden,true);
  assert.equal(p.calls.length,3);
  assert.deepEqual(p.changes(),[]);
});

for(const [lang,pending] of [['en',false],['vi',true]])test('checkout 429 '+lang+' keeps payment closed until a fresh session after cooldown',async t=>{
  const p=await fixture(t,{lang}),{el}=p;
  Object.assign(p.session,{management:null,ready:false,paid:false,plan:'pro',cents:5000,monthly:true,canPay:true,pending});
  const orders=[];
  p.checkout=body=>{
    orders.push(body);
    return Response.json({error:'wait'},{status:429,headers:{'retry-after':'85'}});
  };
  const poll=async delay=>{
    assert.deepEqual([...p.timers.values()],[delay]);
    const [next]=p.timers.keys();
    next();await tick();
    assert.equal(p.calls.at(-1).path,'/billing/customer/session');
  };
  const reopen=async()=>{
    assert.equal(el('retry').hidden,!pending);
    if(pending){
      assert.equal(el('order').hidden,true);
      await p.click('retry');
      assert.equal(p.timers.size,0);
    }
    assert.equal(el('order').hidden,false);
    assert.equal(el('agree').checked,false);
    await p.click('pay');
    assert.equal(el('pay').disabled,true);
    await p.click('agree');
    assert.equal(el('pay').disabled,false);
    await p.click('agree');
    assert.equal(el('pay').disabled,true);
    await p.click('agree');
    await p.click('pay');
  };
  await p.click('update');
  await reopen();
  assert.equal(orders.length,1);
  assert.deepEqual(orders[0],{plan:'pro',email,revision,cents:5000,monthly:true,agree:true,language:lang});
  assert.equal(el('order').hidden,true);
  assert.equal(el('retry').hidden,true);
  assert.equal(el('agree').checked,false);
  assert.match(el('note').textContent,/85/);
  assert.deepEqual([...p.timers.values()],[85000]);
  // A stale payable session must not shorten the provider's Retry-After.
  p.clock(now+30000);
  await p.click('update');
  assert.match(el('state').textContent,/55/);
  await p.click('retry');
  assert.equal(el('order').hidden,true);
  assert.equal(el('retry').hidden,true);
  el('agree').checked=true;
  el('order').onsubmit({preventDefault(){}});
  await tick();
  assert.equal(orders.length,1);
  p.clock(now+85000);
  p.session.retryAfter=12;
  await poll(55000);
  assert.equal(el('order').hidden,true);
  assert.equal(el('retry').hidden,true);
  p.clock(now+87000);
  p.session.retryAfter=0;
  await p.click('update');
  assert.equal(el('order').hidden,true);
  assert.equal(el('retry').hidden,true);
  p.clock(now+97000);
  await poll(10000);
  assert.equal(orders.length,1);
  await reopen();
  assert.equal(orders.length,2);
  Object.assign(p.session,{canPay:false,pending:true,review:true});
  p.clock(now+182000);
  await poll(85000);
  assert.equal(el('order').hidden,true);
  assert.equal(el('retry').hidden,true);
  assert.equal(el('agree').checked,false);
  assert.match(el('state').textContent,/reviewed|đối soát/);
  assert.equal(p.timers.size,0);
  assert.equal(orders.length,2);
});

async function payable(t){
  const p=await fixture(t);
  Object.assign(p.session,{management:null,ready:false,paid:false,plan:'pro',cents:5000,monthly:true,canPay:true});
  await p.click('update');
  await p.click('agree');
  p.orders=()=>p.calls.filter(c=>c.path==='/billing/customer/checkout');
  p.poll=async ms=>{
    assert.deepEqual([...p.timers.values()],[ms]);
    const [read]=p.timers.keys();
    read();await tick();
    assert.equal(p.calls.at(-1).path,'/billing/customer/session');
  };
  return p;
}

for(const [reason,reply] of [
  ['lost response',()=>{throw new TypeError('network error')}],
  ['503',()=>Response.json({error:'unavailable'},{status:503})],
  ['invalid URL',()=>Response.json({url:'https://example.org/session/cks_wrong'})],
])test('checkout '+reason+' clears consent and checks status without another payment',async t=>{
  const p=await payable(t),{el}=p;
  p.checkout=reply;
  await p.click('pay');
  assert.equal(el('agree').checked,false);
  assert.equal(el('order').hidden,true);
  assert.equal(el('retry').hidden,true);
  el('agree').checked=true;
  el('order').onsubmit({preventDefault(){}});
  await tick();
  assert.equal(p.orders().length,1);
  Object.assign(p.session,{pending:true,review:true,canPay:false});
  await p.poll(6000);
  assert.equal(el('order').hidden,true);
  assert.equal(el('retry').hidden,true);
  assert.match(el('state').textContent,/reviewed/);
  assert.equal(p.orders().length,1);
  assert.equal(p.timers.size,0);
  Object.assign(p.session,{pending:false,review:false,canPay:true});
  await p.click('update');
  assert.equal(el('order').hidden,false);
  assert.equal(el('agree').checked,false);
  await p.click('pay');
  assert.equal(p.orders().length,1);
});

test('a failed checkout status read allows a fresh check without showing stale account or payment controls',async t=>{
  const p=await payable(t),{el}=p;
  p.checkout=()=>Response.json({error:'wait'},{status:429,headers:{'retry-after':'85'}});
  await p.click('pay');
  p.clock(now+85000);
  p.readSession=()=>Response.json({error:'unavailable'},{status:503});
  await p.poll(85000);
  assert.equal(el('login').hidden,true);
  assert.equal(el('account').hidden,false);
  assert.equal(el('who').textContent,'');
  assert.equal(el('logout').hidden,true);
  assert.equal(el('update').disabled,false);
  assert.equal(el('agree').checked,false);
  for(const id of ['order','retry','download','open','management'])assert.equal(el(id).hidden,true);
  await p.click('update');
  assert.equal(el('login').hidden,true);
  p.readSession=undefined;
  p.session.email='other@example.org';
  await p.click('update');
  assert.equal(el('who').textContent,p.session.email);
  assert.equal(el('logout').hidden,false);
  assert.equal(el('order').hidden,false);
  assert.equal(el('agree').checked,false);
  assert.equal(p.orders().length,1);
});

for(const status of [401,409])test('checkout and status '+status+' still return to sign-in',async t=>{
  for(const duringCheckout of [true,false]){
    const p=await payable(t),{el}=p;
    const denied=()=>Response.json({error:'login'},{status});
    if(duringCheckout)p.checkout=denied;
    else p.readSession=denied;
    await p.click(duringCheckout?'pay':'update');
    assert.equal(el('login').hidden,false);
    assert.equal(el('account').hidden,true);
    assert.equal(el('order').hidden,true);
    assert.equal(el('agree').checked,false);
    assert.equal(p.timers.size,0);
  }
});

test('a temporary read failure and account switch preserve the original checkout cooldown',async t=>{
  const p=await payable(t),{el}=p;
  p.checkout=()=>Response.json({error:'wait'},{status:429,headers:{'retry-after':'85'}});
  await p.click('pay');
  p.clock(now+15000);
  p.readSession=()=>{throw new TypeError('disconnected')};
  await p.click('update');
  assert.equal(el('who').textContent,'');
  assert.equal(el('login').hidden,true);
  p.readSession=undefined;
  p.session.email='other@example.org';
  await p.click('update');
  assert.equal(el('order').hidden,false);
  assert.equal(el('agree').checked,false);
  await p.click('agree');
  p.checkout=()=>Response.json({error:'wait'},{status:429,headers:{'retry-after':'10'}});
  await p.click('pay');
  p.session.email=email;
  p.clock(now+30000);
  await p.click('update');
  assert.equal(el('order').hidden,true);
  assert.equal(el('agree').checked,false);
  p.clock(now+85000);
  await p.poll(55000);
  assert.equal(el('order').hidden,false);
  assert.equal(el('agree').checked,false);
  assert.deepEqual(p.orders().map(c=>c.body.email),[email,'other@example.org']);
});

for(const lang of ['en','vi'])test('missed renewal shows how to stop recurring payments '+lang,async t=>{
  const p=await fixture(t,{lang});
  Object.assign(p.session,{paid:false,ready:false,management:undefined,review:true,renewalReview:true,canPay:true});
  await p.click('update');
  assert.equal(p.el('order').hidden,true);
  assert.equal(p.el('retry').hidden,true);
  assert.match(p.el('state').textContent,/Dodo/);
  assert.match(p.el('state').textContent,lang==='vi'?/hủy gia hạn/i:/cancel renewal/i);
});
for(const lang of ['en','vi'])test('verified renewal status after cancellation '+lang+' respects access and the paid end',async t=>{
  const m={...upgrade,action:'cancel',from:'pro'};
  const p=await fixture(t,{lang,m}),{el}=p;
  const description=()=>el('description').textContent;
  const off=lang==='vi'?/Đã tắt tự động gia hạn/:/Auto-renewal is off/;
  const on=lang==='vi'?/Đã bật tự động gia hạn/:/Auto-renewal is on/;
  const until=lang==='vi'?/dùng gói đến/:/access until/;
  const unavailable=lang==='vi'?/Chưa xác minh được trạng thái tự động gia hạn/:/Unable to verify auto-renewal/;
  p.session.autoRenew=true;
  await p.click('update');
  assert.match(description(),on);
  await p.click('reviewPlan');
  p.session.management={waiting:true};
  await p.confirm();
  assert.match(description(),unavailable);
  assert.equal(el('reviewPlan').hidden,true);
  // A verified stop and a pending upgrade can coexist. Neither the
  // duration of access nor a second checkout should be promised yet.
  p.session.autoRenew=false;
  await p.click('update');
  assert.match(description(),off);
  assert.doesNotMatch(description(),until);
  assert.equal(el('reviewPlan').hidden,true);
  assert.equal(el('order').hidden,true);
  p.session.management=null;
  await p.click('update');
  assert.match(description(),off);
  assert.match(description(),until);
  assert.ok(description().includes(new Date(m.ends).toLocaleString(lang==='vi'?'vi-VN':'en-US',{dateStyle:'medium',timeStyle:'long'})));
  assert.equal(el('open').hidden,false);
  assert.equal(el('order').hidden,true);
  assert.equal(el('management').hidden,true);
  assert.deepEqual(p.changes().map(body=>body.action),['cancel']);
  p.readSession=()=>Response.json({error:'unavailable'},{status:503});
  await p.click('update');
  assert.match(description(),unavailable);
  assert.doesNotMatch(description(),until);
  assert.equal(el('who').textContent,'');
  p.readSession=undefined;
  for(const review of [true,false]){
    Object.assign(p.session,{review,ready:false});
    await p.click('update');
    assert.match(description(),off);
    assert.doesNotMatch(description(),until);
    assert.equal(el('open').hidden,true);
    assert.match(el('state').textContent,review?/reviewed|đối soát/:/Checking access|kiểm tra quyền sử dụng/);
  }
  for(const ends of [now,undefined,9e15]){
    Object.assign(p.session,{ready:true,ends});
    await p.click('update');
    assert.doesNotMatch(description(),until);
    assert.doesNotMatch(description(),/Invalid Date/);
  }
  Object.assign(p.session,{autoRenew:undefined,ends:m.ends});
  await p.click('update');
  assert.match(description(),unavailable);
  Object.assign(p.session,{pass:'pro50',autoRenew:false});
  await p.click('update');
  assert.match(description(),/one-time|một lần/);
  assert.doesNotMatch(description(),off);
});

test('renewal copy stays off unrelated plan and invoice views',async t=>{
  for(const query of ['plan=starter','view=invoices']){
    const p=await fixture(t,{query});
    Object.assign(p.session,{management:null,autoRenew:false});
    await p.click('update');
    assert.match(p.el('description').textContent,query.startsWith('plan')?/Current plan · Startup AI Plus/:/latest verified plan invoice/);
    assert.doesNotMatch(p.el('description').textContent,/Auto-renewal/);
  }
});

for(const lang of ['en','vi'])for(const failure of [429,422,'network'])
test('uncertain cancellation '+lang+' '+failure+' hides the old renewal state until a fresh read',async t=>{
  const m={...upgrade,action:'cancel',from:'pro'};
  const p=await fixture(t,{lang,m}),{el}=p;
  const vi=lang==='vi';
  const description=()=>el('description').textContent;
  p.session.autoRenew=true;
  await p.click('update');
  await p.click('reviewPlan');
  assert.match(description(),vi?/Đã bật tự động gia hạn/:/Auto-renewal is on/);
  const reads=p.calls.length;
  p.reply=()=>{
    if(failure==='network')throw TypeError('connection lost');
    return Response.json({error:failure===429?'wait':'check_plan'},{status:failure,headers:{'retry-after':'120'}});
  };
  await p.confirm();
  assert.match(description(),vi?/Chưa xác minh được trạng thái tự động gia hạn/:/Unable to verify auto-renewal/);
  assert.match(el('note').textContent,failure===429?/120/:vi?/cập nhật|kiểm tra lại/:/Refresh|Check the status/);
  assert.equal(el('management').hidden,true);
  assert.equal(el('acceptChange').checked,false);
  assert.equal(el('confirmPlan').hidden,true);
  assert.equal(el('reviewPlan').hidden,true);
  p.submit();await tick();
  assert.equal(p.calls.length,reads+1);
  assert.equal(p.timers.size,0);
  Object.assign(p.session,{management:null,autoRenew:false});
  await p.click('update');
  assert.match(description(),vi?/Đã tắt tự động gia hạn/:/Auto-renewal is off/);
  assert.deepEqual(p.changes().map(c=>c.action),['cancel']);
});

for(const [lang,section,query] of [['en','pro','plan=pro'],['vi','invoices','view=invoices']])
test('a temporary provider workspace requires a deliberate switch for '+section,async t=>{
  const url='https://app.startupbot.ai/billing?lang='+lang+'&'+query+'&entry=web';
  const w=new Window({url,settings:{disableJavaScriptEvaluation:true,disableJavaScriptFileLoading:true,
    disableCSSFileLoading:true,disableIframePageLoading:true,disableComputedStyleRendering:true}});
  t.after(()=>w.happyDOM.close());
  const d=w.document,el=id=>d.getElementById(id);
  const html=await orderPage(new Request(url)).text();
  const script=html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1];
  d.write(html.replaceAll('src=','data-src=').replace(/<script[^>]*>[\s\S]*?<\/script>/g,''));
  const calls=[],destinations=[];
  let changed=true;
  const request=async(path,options)=>{
    calls.push(path);
    if(path==='/api/auth/session')return Response.json({kind:'session',id:'temporary-1',personalBotControls:true,
      webConnected:lang==='en',scopes:['client']});
    assert.equal(path,'/api/auth/logout');
    assert.equal(options.method,'POST');
    assert.equal(options.headers['x-startupbot-session'],'temporary-1');
    return changed?new Response(null,{status:401}):Response.json({signedOut:true});
  };
  const start=new Function('document','fetch','location','localStorage','requestAnimationFrame','addEventListener',script);
  start(d,request,{replace:href=>destinations.push(href)},w.localStorage,()=>{},()=>{});
  await tick();
  assert.equal(el('login').hidden,false);
  assert.equal(el('temporary').hidden,false);
  assert.equal(el('emailLogin').hidden,true);
  assert.equal(el('order').hidden,true);
  assert.equal(d.querySelector('header a:last-child').getAttribute('href'),'/billing?lang='+lang+'&entry=web#plans');
  const submit=()=>el('temporary').onsubmit({preventDefault(){}});
  submit();await tick();
  assert.deepEqual(calls,['/api/auth/session']);
  el('leaveSession').checked=true;submit();await tick();
  assert.deepEqual(destinations,[]);
  assert.equal(el('leaveSession').checked,false);
  assert.equal(el('refreshWorkspace').hidden,false);
  assert.doesNotMatch(el('note').textContent,/price changed|giá đã thay đổi/);
  changed=false;
  el('leaveSession').checked=true;submit();submit();await tick();
  assert.deepEqual(calls,['/api/auth/session','/api/auth/logout','/api/auth/logout']);
  assert.deepEqual(destinations,['https://app.startupbot.ai/sign-in?billing='+section+'&lang='+lang+'&entry=web']);
});

const tiers=[['starter',1000],['plus',2000],['pro',5000],['super',10000],['max',20000],['ultra',50000]];
test('each of 15 higher-tier selections shows the account estimate immediately and never authorizes a charge',async t=>{
  for(const [target,list] of tiers.slice(1)){
    const p=await fixture(t,{query:'plan='+target});
    for(const [from,price] of tiers.filter(([,amount])=>amount<list)){
      const credit=price/2;
      Object.assign(p.session,{plan:from,management:{...upgrade,target,from,cents:list},
        estimate:{target,from,list,amount:list-credit,credit}});
      await p.click('update');
      const d=p.el('who').ownerDocument;
      assert.equal(d.querySelector('h1').textContent.toLowerCase(),'upgrade to startup ai '+target);
      assert.equal(p.el('summaryRows').hidden,false);
      assert.deepEqual([...p.el('summaryRows').querySelectorAll('strong')].map(compact),
        [list,-credit,list-credit].map(v=>(v<0?'-':'')+'USD'+(Math.abs(v)/100).toFixed(2)));
      assert.equal(p.el('reviewPlan').hidden,false);
      assert.equal(p.el('confirmPlan').hidden,true);
      assert.equal(p.el('open').hidden,true);
      assert.equal(p.el('order').hidden,true);
      assert.deepEqual(p.changes(),[]);
    }
    p.session.estimate.amount++;
    await p.click('update');
    assert.equal(p.el('summaryRows').hidden,true);
    assert.equal(p.el('summaryRows').children.length,0);
  }
});

test('prepaid Plus to Super displays full subscription price, not a second order or a $20 monthly discount',async t=>{
  const p=await fixture(t,{lang:'vi',query:'plan=super'});
  Object.assign(p.session,{management:undefined,plan:undefined,priorPass:{plan:'plus',ends:now+day},invoicePlan:'plus',
    paid:false,ready:false,invoiceScope:'old',canPay:false});
  await p.click('update');
  const {el}=p;
  assert.equal(el('who').ownerDocument.querySelector('h1').textContent,'Nâng lên Startup AI Super');
  assert.equal(compact(el('cost')),'100,00USD');
  assert.equal(el('cost').hidden,false);
  assert.match(el('description').textContent,/Plus là gói mua một lần/);
  assert.doesNotMatch(el('description').textContent,/giao dịch khác/);
  assert.equal(el('order').hidden,true);
  assert.equal(el('open').hidden,true);
  Object.assign(p.session,{monthly:true,cents:10000,canPay:true});
  await p.click('update');
  assert.equal(el('order').hidden,false);
  assert.match(compact(el('pay')),/100,00USD/);
  assert.equal(el('agree').checked,false);
  assert.ok(p.calls.every(c=>c.path.endsWith('/session')));
});

test('all six first purchases show the chosen subtotal, even if a prior invoice exists or checkout is paused',async t=>{
  for(const [target,cents] of tiers){
    const p=await fixture(t,{query:'plan='+target});
    Object.assign(p.session,{management:null,plan:undefined,invoicePlan:'plus',invoiceScope:'previous',ready:false,paid:false});
    await p.click('update');
    const {el}=p;
    assert.equal(compact(el('cost')),'USD'+(cents/100).toFixed(2));
    assert.equal(el('cost').hidden,false);
    assert.match(el('cycle').textContent,/First payment before tax/);
    assert.equal(el('order').hidden,true);
    Object.assign(p.session,{cents,monthly:true,canPay:true});
    await p.click('update');
    assert.equal(el('order').hidden,false);
    assert.equal(el('agree').checked,false);
    assert.ok(p.calls.every(c=>c.path.endsWith('/session')));
  }
});

test('held passes cannot claim subscription credit and another pending order keeps its real product',async t=>{
  const p=await fixture(t,{query:'plan=super'}),{el}=p;
  Object.assign(p.session,{pass:'pass50',management:null});
  await p.click('update');
  assert.match(el('description').textContent,/one-time pass/);
  assert.doesNotMatch(el('description').textContent,/credit reflects/);
  Object.assign(p.session,{pass:null,paid:false,ready:false,plan:'pro',pending:true,priorPass:{plan:'plus',ends:now+day}});
  await p.click('update');
  assert.match(el('description').textContent,/Startup AI Pro/);
  assert.equal(el('cost').hidden,true);
  assert.equal(el('order').hidden,true);
  assert.equal(el('retry').hidden,true);
  assert.ok(!el('who').ownerDocument.querySelector('h1').textContent.includes('Super'));
});

for(const exit of ['back','expiry'])for(const estimate of [true,false])
test('hosted quote restores price and labels the estimated renewal on '+exit+' estimate='+estimate,async t=>{
  const p=await fixture(t,{m:{...upgrade,paymentLink:true}});
  if(estimate)p.session.estimate={target:'pro',from:'plus',list:5000,credit:1000,amount:4000};
  await p.click('update');
  const hidden=()=>['summaryRows','cost','cycle'].map(id=>p.el(id).hidden);
  const prior=hidden();
  assert.equal(prior[0],!estimate);
  await p.click('reviewPlan');
  assert.match(p.el('changeInfo').textContent,/Estimated renewal on/);
  assert.deepEqual(hidden(),[true,true,true]);
  if(exit==='back')await p.click('returnPlan');
  else{
    p.clock(quote.expiresAt);
    const [[expire]]=p.timers;
    expire();
  }
  assert.deepEqual(hidden(),prior);
  assert.equal(p.el('changeInfo').textContent,'Review tax and the final total before confirming.');
  assert.equal(p.el('confirmPlan').hidden,true);
  assert.equal(p.el('reviewPlan').hidden,false);
});

for(const lang of ['en','vi'])test('hosted confirmation keeps the agreed total while Dodo opens '+lang,async t=>{
  const p=await fixture(t,{lang,m:{...upgrade,paymentLink:true}});
  p.session.estimate={target:'pro',from:'plus',list:5000,credit:1000,amount:4000};
  await p.click('update');
  await p.click('reviewPlan');
  let finish;
  p.reply=()=>new Promise(resolve=>{finish=resolve});
  await p.confirm();
  assert.equal(p.changes().at(-1).total,4373);
  for(const id of ['summaryRows','cost','cycle'])assert.equal(p.el(id).hidden,true);
  assert.match(compact(p.el('note')),/Dodo.*43[.,]73/);
  assert.equal(p.el('acceptChange').checked,false);
  finish({submitted:true});
  await tick();
});

for(const action of ['valid','changed','settled','review','unavailable','replaced','expired'])test('resume requires a fresh matching session · '+action,async t=>{
  const resumeUrl='https://checkout.dodopayments.com/fixture';
  const m={waiting:true,resumeUrl,expires:now+60000,from:'plus',target:'pro'};
  const p=await fixture(t,{m});
  assert.equal(p.el('reviewPlan').hidden,false);
  if(action==='changed')p.session.email='other@example.org';
  if(action==='settled')delete p.session.management;
  if(action==='review')p.session.review=true;
  if(action==='unavailable')p.session.ready=false;
  if(action==='replaced')m.resumeUrl+='/new';
  if(action==='expired')p.clock(now+61000);
  await p.click('reviewPlan');
  assert.equal(p.calls.length,2);
  assert.equal(p.resumed,action==='valid'?resumeUrl:undefined);
});

test('business invoice guidance has independent, initially collapsed country details', async t=>{
  const {styles}=await import('./public-style.mjs');
  const p=await fixture(t);
  const outer=p.el('checkoutInfo').querySelector('details.invoice-help');
  const inner=outer.querySelector('details');
  assert.equal(outer.open,false);
  outer.open=true;
  assert.equal(inner.open,false);
  assert.match(inner.textContent,/EIN/);
  assert.match(inner.textContent,/GSTIN/);
  assert.match(inner.textContent,/PO number/);
  assert.match(styles,/details\[open\]\s*>\s*summary:after/);
  assert.doesNotMatch(styles,/details\[open\]\s+summary:after/);
  assert.equal(p.changes().length,0);
});

test('reopening an unpaid pass upgrade retains the no-credit disclosure and duplicate-payment warning',async t=>{
  const p=await fixture(t,{query:'plan=max'}),{el}=p;
  Object.assign(p.session,{management:null,pass:null,paid:false,ready:false,pending:true,plan:'max',
    monthly:true,canPay:true,cents:20000,priorPass:{plan:'plus',ends:now+day}});
  await p.click('update');
  assert.equal(el('order').hidden,true);
  assert.equal(el('retry').hidden,false);
  await p.click('retry');
  assert.match(el('description').textContent,/Plus is a one-time pass with no subscription fee to credit/);
  assert.equal(compact(el('cost')),'USD200.00');
  assert.match(el('state').textContent,/Do not pay twice/);
  assert.equal(el('order').hidden,false);
  assert.equal(el('agree').checked,false);
  assert.ok(p.calls.every(c=>c.path.endsWith('/session')));
});

for(const mode of ['conflict','unavailable','changed account'])
test('recheck a paid terms receipt without restarting checkout: '+mode,async t=>{
  const p=await fixture(t),{el}=p;
  Object.assign(p.session,{management:null,ready:false,paid:false,pending:true,plan:'pro',termsScope:'receipt',termsCents:5000});
  await p.click('update');
  p.checkout=()=>mode==='unavailable'?Response.json({accepted:true}):Response.json({}, {status:409});
  p.readSession=()=>mode==='unavailable'?Response.json({}, {status:503}):Response.json({
    email:mode==='conflict'?email:'other@example.org',pending:true,review:true,orderReview:true,plan:'pro'});
  await p.click('agree');
  await p.click('pay');
  assert.equal(p.calls.filter(x=>x.path.endsWith('/checkout')).length,1);
  assert.equal(p.calls.at(-1).path,'/billing/customer/session');
  assert.equal(el('order').hidden,true);
  assert.equal(el('login').hidden,mode!=='changed account');
  if(mode==='changed account')return assert.equal(el('who').textContent,'');
  assert.equal(el('cost').hidden,true);
  assert.equal(el('checkoutInfo').hidden,true);
  assert.equal(el('account').hidden,false);
  if(mode==='conflict')assert.match(el('state').textContent,/Do not pay again/);
  else assert.match(el('note').textContent,/Refresh its status/);
});
