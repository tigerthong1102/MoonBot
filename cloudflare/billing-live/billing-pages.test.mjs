import {test} from 'node:test';
import {build} from 'esbuild';
import {strict as assert} from 'node:assert';
import {Window} from 'happy-dom';
import page from './page.mjs';
const {outputFiles}=await build({entryPoints:[import.meta.dirname+'/entry.mjs'],bundle:true,write:false,format:'esm',platform:'browser'});
const entry=(await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'))).default;
const root='https://startupbot.ai/billing';
for (const lang of ['vi','en'])for (const path of ['','/acceptance','/credits/test-return']){
  test('Built entry '+lang+' '+(path||'/'), async()=>{
    const res=await entry.fetch(new Request(root+path,{headers:{'Accept-Language':lang}}),{});
    if(path==='/acceptance'){
      assert.equal(res.status,303);
      assert.equal(res.headers.get('location'),'https://app.startupbot.ai/#plan-updated');
      return;
    }
    assert.equal(res.status,200);
    const html=await res.text();
    assert.match(html,/12 (months|tháng)/);
    assert.doesNotMatch(html,/__name\(|bill@startupbot|dodo_live_|whsec_/);
    if(!path)assert.equal(html.split('<article>').length,7);
    if(!path){
      assert.doesNotMatch(html,/0,50 USD|0\.50 USD/);
      const nonce=html.match(/<script nonce="(.+?)">/)[1];
      assert.ok(res.headers.get('content-security-policy').includes('nonce-'+nonce));
      assert.doesNotThrow(()=>new Function(html.split('<script nonce="'+nonce+'">')[1].split('</script>')[0]));
    }
    if(path.endsWith('test-return'))assert.doesNotMatch(html,/0,50 USD|<button|<form/);
  });
}

test('hosted billing keeps the control tab for plans when invoices and orders leave the origin',async()=>{
  const res=await entry.fetch(new Request(root+'?lang=en&entry=web'),{});
  const html=await res.text();
  for (const id of ['invoiceLink','continue']) {
    const tag=html.match(new RegExp('<a [^>]+id="'+id+'"[^>]*>'))?.[0];
    assert.match(tag,/target="_blank" rel="noopener noreferrer"/);
  }
  assert.doesNotMatch(html,/By invitation|0\.50 USD/);
  assert.match(html,/id="extraCredit"/);
  assert.match(html,/data-price="5000"/);
});

async function catalog(t,state,lang='en',beforeSession,selection){
  const url='https://app.startupbot.ai/billing?lang='+lang+'&entry=web#plans';
  const w=new Window({url,width:320,height:740,settings:{
    disableJavaScriptEvaluation:true,disableJavaScriptFileLoading:true,
    disableCSSFileLoading:true,disableIframePageLoading:true,disableComputedStyleRendering:true,
  }});
  t.after(()=>w.happyDOM.close());
  const html=await (await page.fetch(new Request(url),{})).text();
  const script=html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1];
  const d=w.document,location=new URL(url),email='owner@example.test',calls=[];
  d.write(html.replaceAll('src=','data-src=').replace(/<link rel="icon"[^>]+>|<script[^>]*>[\s\S]*?<\/script>/g,''));
  location.replace=href=>calls.push(href);
  location.reload=()=>calls.push('reload');
  const fetch=async(path,options)=>{
    calls.push([path,options.body]);
    if(path==='/api/auth/session')return Response.json({kind:'session',id:'owner',email,scopes:['admin']});
    const current=typeof state==='function'?await state(options):state;
    return current instanceof Response?current:Response.json({email,...current});
  };
  if(selection){
    location.assign=url=>{selection.navigation=new URL(url).hash};
    const listen=d.addEventListener.bind(d);
    d.addEventListener=(type,fn,...args)=>{
      if(type==='click')selection.click=fn;
      return listen(type,fn,...args);
    };
  }
  const start=new Function('document','window','location','localStorage','matchMedia','addEventListener','history','fetch','sessionStorage',script);
  start(d,w,location,w.localStorage,w.matchMedia.bind(w),w.addEventListener.bind(w),w.history,fetch,w.sessionStorage);
  beforeSession?.(d,calls);
  await new Promise(done=>setImmediate(done));
  assert.deepEqual(calls,[['/api/auth/session',undefined],['/billing/customer/session','{}']]);
  assert.match(d.querySelector('#account').textContent,lang==='vi'?/hóa đơn mới nhất của gói/:/latest plan invoice/);
  assert.equal(d.querySelector('#invoiceLink').href,'https://app.startupbot.ai/billing?lang='+lang+'&view=invoices&entry=web');
  return d;
}

test('catalog binds first purchases and upward quotes to the action the customer took',async t=>{
  const ends=Date.now()+600000,paid={ready:true,paid:true,autoRenew:true,plan:'plus',ends};
  for(const [state,plan,intent] of [
    [{ready:false,paid:false},'pro','buy'],
    [paid,'plus'],[paid,'starter'],[paid,'super','upgrade:plus:'+ends],
    [{...paid,pass:'pass50',autoRenew:false},'super'],
    [{...paid,allowedTiers:['super']},'super'],
    [{ready:false,paid:false,pending:true,resumePlan:'super',plan:'super'},'super'],
  ]){
    const selection={};
    const d=await catalog(t,state,'en',undefined,selection);
    const target=d.querySelector('a.choice[href*="plan='+plan+'"]');
    assert.ok(target);
    selection.click({target,isTrusted:true,button:0,preventDefault(){}});
    const selected=JSON.parse(d.defaultView.sessionStorage.getItem('sb-purchase'));
    if(!intent)assert.equal(selected,null);
    else {
      assert.deepEqual([selected.session,selected.plan,selected.intent],['owner',plan,intent]);
      assert.equal(selection.navigation,'#purchase-'+selected.navigation);
    }
    if(state.pending){
      const shortcut=d.getElementById('pendingChoice');
      assert.equal(shortcut.hidden,false);
      d.defaultView.sessionStorage.setItem('sb-purchase','interrupted');
      selection.click({target:shortcut,isTrusted:true,button:0});
      assert.equal(d.defaultView.sessionStorage.getItem('sb-purchase'),null);
    }
  }
});

const first={plan:'super',ready:false,paid:false,pending:true,resumePlan:'super'};
test('an order under review opens only its status, never a replacement or another checkout',async t=>{
  const d=await catalog(t,{...first,orderReview:true,review:true,canPay:false},'en');
  const actions=d.querySelectorAll('.choice[href]');
  assert.equal(actions.length,1);
  assert.equal(actions[0].textContent,'View Super order');
  assert.match(actions[0].href,/plan=super/);
  assert.match(d.querySelector('#catalog .sub').textContent,/Do not pay again/);
});
for(const lang of ['en','vi'])test('verified receipt opens the terms without another payment prompt '+lang,async t=>{
  const d=await catalog(t,{...first,reviewTerms:true,canPay:false,retryAfter:20},lang);
  const links=d.querySelectorAll('.choice[href]');
  assert.equal(links.length,1);
  assert.equal(links[0].textContent,lang==='vi'?'Xem đơn hàng Super':'View Super order');
  assert.equal(d.querySelector('#pendingChoice').href,links[0].href);
  assert.match(links[0].href,/plan=super/);
  assert.equal(d.querySelector('#catalog .sub').textContent,'Startup AI Super · '+(lang==='vi'?'Điều khoản':'Terms'));
});
const pass={plan:'plus',ready:true,paid:true,pending:false,pass:'pass50',ends:Date.now()+86400000};
for(const [lang,state] of [['en',first],['vi',{...pass,pendingUpgrade:'super'}]]){
  test('only the verified order destination survives in the catalog and comparison dialog '+lang,async t=>{
    const d=await catalog(t,state,lang,d=>{
      d.querySelector('button[aria-label$="Max"]').click();
      assert.match(d.querySelector('#continue').href,/plan=max/);
    });
    const next=d.querySelector('#continue');
    assert.equal(next.hidden,true);
    assert.equal(next.hasAttribute('href'),false);
    d.querySelector('.close').click();
    const choices=d.querySelectorAll('.choice[href]');
    assert.equal(choices.length,1);
    const shortcut=d.querySelector('#pendingChoice');
    assert.equal(shortcut.hidden,false);
    assert.equal(shortcut.href,choices[0].href);
    assert.match(shortcut.textContent,/Super/);
    assert.equal(choices[0].textContent,lang==='vi'?'Tiếp tục thanh toán':'Continue checkout');
    assert.equal(choices[0].href,'https://app.startupbot.ai/billing?lang='+lang+'&plan=super&entry=web');
    assert.equal(d.querySelector('.current h2')?.textContent.trim(),state.pass?'Plus':undefined);
    assert.equal(d.querySelector('#extraCredit').hidden,true);
    assert.equal(d.querySelector('.catalogTools a').hidden,true);
    assert.match(d.querySelector('#catalog .sub').textContent,/Super/);
    assert.equal(d.querySelectorAll('.compareAction').length,6);
    for(const card of d.querySelectorAll('article')){
      card.querySelector('.compareAction').click();
      assert.ok(d.querySelector('#difference').textContent);
      const target=card.querySelector('h2').textContent.trim()==='Super';
      assert.equal(next.hidden,!target);
      assert.equal(next.getAttribute('href'),target?choices[0].href:null);
      d.querySelector('.close').click();
    }
  });
}

test('unverified orders stay in verification while comparisons and invoices remain available',async t=>{
  for(const state of [{...first,resumePlan:undefined},{...first,resumePlan:'max'},{...first,review:true},
      {...first,retryAfter:60},{...pass,checkingUpgrade:true},{...pass,pendingUpgrade:'starter'}]){
    const d=await catalog(t,state);
    assert.match(d.querySelector('#catalog .sub').textContent,/Verifying payment/);
    assert.equal(d.querySelectorAll('.choice[href]').length,0);
    d.querySelector('button[aria-label$="Super"]').click();
    assert.equal(d.querySelector('dialog').open,true);
    assert.equal(d.querySelector('#continue').hasAttribute('href'),false);
    assert.equal(d.querySelector('#continue').hidden,true);
  }
});

test('only a renewing monthly plan promises a downgrade',async t=>{
  for(const [state,label] of [[pass,'View Starter'],[{...pass,pass:null,autoRenew:false},'View Starter'],
    [{...pass,pass:null,autoRenew:true},'Downgrade to Starter']]){
    const d=await catalog(t,state);
    assert.equal(d.querySelector('.choice[href*="plan=starter"]').textContent,label);
    assert.equal(d.querySelector('.current .cap').textContent.includes('One-time pass'),!!state.pass);
    assert.equal(d.querySelectorAll('.choice[href]').length,6);
    assert.equal(d.querySelector('#extraCredit').hidden,false);
  }
});

async function reusedTab(t,state){
  const tab={state};
  const d=await catalog(t,options=>tab.state instanceof Function?tab.state(options):tab.state,'en',
    (_,calls)=>{tab.calls=calls});
  const w=d.defaultView;
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
  const tick=async ms=>{t.mock.timers.tick(ms);await new Promise(done=>setImmediate(done))};
  const message=(origin='https://app.startupbot.ai')=>w.dispatchEvent(new w.MessageEvent('message',{
    origin,data:{type:'startupbot-billing-section',section:'#plans',lang:'en'},
  }));
  const visible=yes=>{
    Object.defineProperty(d,'hidden',{value:!yes,configurable:true});
    d.dispatchEvent(new w.Event('visibilitychange'));
  };
  return Object.assign(tab,{d,w,tick,message,visible});
}

test('a reused catalog resets pending labels synchronously, preserves comparison and checks once per activation',async t=>{
  const tab=await reusedTab(t,{...pass,pendingUpgrade:'super'});
  const {d,w,tick,message,visible,calls}=tab;
  d.querySelector('button[aria-label$="Plus"]').click();
  const compare=d.querySelector('#compare'),next=d.querySelector('#continue');
  compare.value='Ultra';
  compare.dispatchEvent(new w.Event('change'));
  const difference=d.querySelector('#difference').textContent;
  assert.match(d.querySelector('#selection .cap').textContent,/Current plan/);
  assert.equal(next.hidden,true);
  message('https://example.test');
  assert.equal(d.querySelectorAll('.choice[href]').length,1);
  tab.state={...pass,pass:null,plan:'pro',autoRenew:true};
  visible(true);
  w.dispatchEvent(new w.Event('focus'));
  message();
  assert.equal(d.querySelector('.current'),null);
  assert.equal(d.querySelectorAll('.choice[href]').length,0);
  assert.doesNotMatch(d.querySelector('main').textContent,/Unfinished|Current plan|Continue checkout/);
  assert.equal(d.querySelector('#extraCredit').hidden,true);
  assert.equal(d.querySelector('.catalogTools a').hidden,true);
  assert.equal(d.querySelector('#pendingChoice').hidden,true);
  assert.equal(d.querySelector('#pendingChoice').hasAttribute('href'),false);
  assert.equal(next.hidden,true);
  assert.equal(next.hasAttribute('href'),false);
  assert.equal(calls.length,2);
  await tick(1100);
  assert.equal(calls.length,4);
  assert.equal(d.querySelector('.current h2').textContent.trim(),'Pro');
  assert.equal(d.querySelector('.choice[href*="plan=plus"]').textContent,'Downgrade to Plus');
  assert.equal(next.hidden,false);
  assert.match(next.href,/plan=plus/);
  assert.equal(d.querySelector('#extraCredit').hidden,false);
  assert.equal(d.querySelector('dialog').open,true);
  assert.equal(compare.value,'Ultra');
  assert.equal(d.querySelector('#difference').textContent,difference);
  visible(false);
  assert.equal(d.querySelector('.current'),null);
  assert.equal(d.querySelector('.choice[href*="plan=plus"]').getAttribute('aria-label'),'Choose Plus');
  await tick(2000);
  assert.equal(calls.length,4);
  tab.state={...first,resumePlan:undefined};
  visible(true);
  await tick(200);
  assert.equal(calls.length,6);
  assert.equal(next.hasAttribute('href'),false);
  assert.match(d.querySelector('#catalog .sub').textContent,/Verifying payment/);
});

test('a same-section message invalidates an old response even if the fetch ignores cancellation',async t=>{
  const tab=await reusedTab(t,pass);
  const {d,w,tick,message,calls}=tab;
  let finish,signal;
  tab.state=options=>new Promise(resolve=>{finish=resolve;signal=options.signal});
  w.dispatchEvent(new w.Event('focus'));
  assert.equal(d.querySelector('.current'),null);
  await tick(1100);
  assert.equal(signal.aborted,false);
  tab.state=first;
  message();
  assert.equal(signal.aborted,true);
  await tick(1100);
  assert.equal(calls.length,6);
  finish(pass);
  await tick(0);
  assert.equal(d.querySelector('.current'),null);
  assert.equal(d.querySelectorAll('.choice[href]').length,1);
  assert.match(d.querySelector('.choice[href]').href,/plan=super/);
  w.dispatchEvent(new w.Event('pagehide'));
  assert.equal(d.querySelectorAll('.choice[href]').length,6);
  tab.state=new Response(null,{status:401});
  w.dispatchEvent(Object.assign(new w.Event('pageshow'),{persisted:true}));
  await tick(1100);
  assert.deepEqual(calls.slice(6),[['/api/auth/session',undefined],['/billing/customer/session','{}']]);
  assert.equal(d.querySelector('.choice').textContent,'Choose plan');
});

test('refocusing a throttled catalog respects Retry-After without polling',async t=>{
  const tab=await reusedTab(t,new Response(null,{status:429,headers:{'Retry-After':'45'}}));
  const {d,w,tick,message,calls}=tab;
  tab.state=pass;
  w.dispatchEvent(new w.Event('focus'));
  message();
  await tick(44000);
  assert.equal(calls.length,2);
  await tick(1100);
  assert.equal(calls.length,4);
  assert.equal(d.querySelector('.current h2').textContent.trim(),'Plus');
  await tick(120000);
  assert.equal(calls.length,4);
});

for(const lang of ['en','vi']){
  test('a scheduled downgrade preserves comparison, current management and Credit only '+lang,async t=>{
    const state={...pass,pass:null,autoRenew:true,allowedTiers:['pro'],plan:'pro'};
    const d=await catalog(t,state,lang,d=>{
      d.querySelector('button[aria-label$="Max"]').click();
    });
    const next=d.querySelector('#continue');
    assert.equal(next.hidden,true);
    assert.equal(next.hasAttribute('href'),false);
    d.querySelector('.close').click();
    assert.equal(d.querySelectorAll('.choice[href]').length,1);
    assert.match(d.querySelector('.choice[href]').href,/plan=pro/);
    assert.match(d.querySelector('#catalog .sub').textContent,/Pro/);
    assert.equal(d.querySelector('#extraCredit').hidden,false);
    assert.match(d.querySelector('#buyCredit').href,/view=credits/);
    for(const card of d.querySelectorAll('article')){
      card.querySelector('.compareAction').click();
      const current=card.querySelector('h2').textContent.trim()==='Pro';
      assert.ok(d.querySelector('#difference').textContent);
      assert.equal(next.hidden,!current);
      assert.equal(next.hasAttribute('href'),current);
      if(current)assert.match(next.href,/plan=pro/);
      d.querySelector('.close').click();
    }
  });
}
test('a dialog reopened after removing a scheduled downgrade restores the correct purchase link',async t=>{
  const tab=await reusedTab(t,{...pass,pass:null,autoRenew:true,allowedTiers:['pro'],plan:'pro'});
  tab.d.querySelector('button[aria-label$="Super"]').click();
  const next=tab.d.querySelector('#continue');
  assert.equal(next.hasAttribute('href'),false);
  tab.state={...tab.state,allowedTiers:undefined};
  tab.visible(true);
  await tab.tick(1100);
  assert.equal(tab.d.querySelectorAll('.choice[href]').length,6);
  assert.equal(next.hidden,false);
  assert.match(next.href,/plan=super/);
});

for(const [allowed,only] of [[[],null],[['starter'],'starter'],[['pro','plus'],null],['starter',null]]){
  test('catalog pending change only links to verified recovery '+JSON.stringify(allowed),async t=>{
    const d=await catalog(t,{...pass,pass:null,plan:'pro',autoRenew:true,allowedTiers:allowed},'en');
    assert.equal(d.querySelectorAll('.choice[href]').length,only?1:0);
    if(only)assert.match(d.querySelector('.choice[href]').href,/plan=starter/);
    assert.equal(d.querySelector('.current h2').textContent.trim(),'Pro');
    assert.equal(d.querySelector('#extraCredit').hidden,false);
    assert.match(d.querySelector('#catalog .sub').textContent,only?/Starter/:/checking/);
  });
}

for(const lang of ['en','vi']){
  test('a refund hold keeps only verified management and never highlights an active plan '+lang,async t=>{
    const d=await catalog(t,{...pass,pass:null,plan:'pro',review:true,ready:false,allowedTiers:['pro']},lang,
      doc=>doc.querySelector('button[aria-label$="Max"]').click());
    assert.equal(d.querySelectorAll('.choice[href]').length,1);
    assert.match(d.querySelector('.choice[href]').href,/plan=pro/);
    assert.equal(d.querySelector('#continue').hasAttribute('href'),false);
    assert.equal(d.querySelector('.current'),null);
    assert.equal(d.querySelector('#extraCredit').hidden,true);
  });
  test('the current tier stays legible while only the downgrade can be confirmed '+lang,async t=>{
    const d=await catalog(t,{...pass,pass:null,plan:'pro',allowedTiers:['starter']},lang,
      doc=>doc.querySelector('button[aria-label$="Pro"]').click());
    const name=lang==='vi'?/Gói hiện tại/:/Current plan/;
    assert.match(d.querySelector('article[aria-current="true"] .cap').textContent,name);
    assert.match(d.querySelector('#selection .cap').textContent,name);
    assert.equal(d.querySelector('#continue').hasAttribute('href'),false);
  });
}

for(const problem of ['429','503','offline','mismatch']){
  test('a failed catalog refresh cannot expose stale actions '+problem,async t=>{
    const tab=await reusedTab(t,{...pass,pass:null,plan:'pro',autoRenew:true,allowedTiers:['pro']});
    const {d,w,tick}=tab;
    d.querySelector('button[aria-label$="Super"]').click();
    const next=d.querySelector('#continue');
    const blocked=()=>{
      assert.equal(next.hasAttribute('href'),false);
      assert.equal(d.querySelectorAll('.choice[href]').length,0);
      assert.equal(d.querySelector('#extraCredit').hidden,true);
      assert.ok(d.querySelector('#invoiceLink').hasAttribute('href'));
    };
    tab.state=problem==='offline'?()=>{throw Error('offline')}:problem==='mismatch'?
      {...pass,email:'other@example.test'}:new Response(null,{status:Number(problem),headers:{'Retry-After':'45'}});
    w.dispatchEvent(new w.Event('focus'));
    blocked();
    await tick(1100);
    blocked();
    tab.state={...pass,pass:null,plan:'pro',autoRenew:true};
    w.dispatchEvent(new w.Event('focus'));
    if(problem==='429'){await tick(44000);blocked()}
    await tick(1100);
    assert.equal(d.querySelectorAll('.choice[href]').length,6);
    assert.match(next.href,/plan=super/);
    assert.equal(d.querySelector('#extraCredit').hidden,false);
  });
}

for(const lang of ['en','vi'])test('Plus keeps Super and Ultra upgrades while Max is still unpaid · '+lang,async t=>{
 const d=await catalog(t,{...pass,pendingUpgrade:'max',canReplace:true},lang);
 const card=name=>[...d.querySelectorAll('article')].find(x=>x.querySelector('h2').textContent.trim()===name);
 for(const name of ['Pro','Super','Ultra']){
  const link=card(name).querySelector('.choice');
  assert.equal(link.hidden,false);
  assert.equal(link.textContent,(lang==='vi'?'Nâng cấp lên ':'Upgrade to ')+name);
  assert.equal(new URL(link.href).searchParams.get('plan'),name.toLowerCase());
  card(name).querySelector('.compareAction').click();
  assert.equal(d.querySelector('#continue').href,link.href);
  d.querySelector('.close').click();
 }
 assert.match(card('Plus').querySelector('.choice').textContent,/Gói hiện tại|Current plan/);
 assert.equal(card('Starter').querySelector('.choice').hidden,true);
 assert.match(card('Max').querySelector('.choice').textContent,/Tiếp tục|Continue/);
});
