import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
import {test} from "node:test";
import {invitation} from "./invite.mjs";
import {run} from "./invite-client.mjs";

test('one-time 50 cent consent, legacy price, pending, paid and draft UI',async t=>{
 const resolve=createRequire(import.meta.url).resolve;
 const {Window}=await import(pathToFileURL(resolve("happy-dom",{paths:[process.env.BILLING_DOM_MODULES||process.cwd()]})));
 const root="https://startupbot.ai/billing/acceptance";
 const w=new Window({url:root,settings:{disableJavaScriptEvaluation:true,disableJavaScriptFileLoading:true,disableCSSFileLoading:true,disableIframePageLoading:true,disableComputedStyleRendering:true}});
 t.after(()=>w.happyDOM.close());
 const d=w.document;
 const markup=await invitation(new Request(root)).text();
 d.write(markup.replaceAll("src=","data-src=").replace(/<script[^>]*>[\s\S]*?<\/script>/g,''));
 const el=id=>d.getElementById(id);
 const tick=()=>new Promise(done=>setImmediate(done));
 let signed=false,stage='new',orders=0,redirects=0,drafts=0;
 const fixture=async (path,opts)=>{
   const op=path.split('/').pop(),body=JSON.parse(opts.body);
   if(op==='status'){
     if(!signed)return Response.json({error:'login'},{status:401});
     return Response.json({email:'test@example.org',enroll:true,cents:stage==='legacy'?100:50,kind:stage==='legacy'?'monthly':'pass50',ready:stage==='active',renew:false,paid:['paid','active'].includes(stage),pending:stage==='pending',models:['openai/gpt-4.1-mini'],status:stage==='legacy'?'new':stage,remaining:100,revision:'test',ends:1800000000000});
   }
   if(op==='start')return Response.json({sent:true});
   if(op==='register'){signed=true;return Response.json({ok:true})}
   if(op==='purchase'){
     assert.deepEqual(body,{agree:true,cents:50,kind:'pass50',revision:'test'});
     orders++;stage='pending';return Response.json({url:'https://checkout.dodopayments.com/session/cks_fixture'});
   }
   if(op==='draft'){assert.equal(stage,'active');drafts++;return Response.json({reply:'Draft OK'})}
   if(op==='logout'){signed=false;return Response.json({ok:true})}
   throw Error('unexpected');
 };
 const redirect={search:"?manage=1",assign(url){assert.equal(url,'https://checkout.dodopayments.com/session/cks_fixture');redirects++}};
 const Option=w.Option??function(label,value){const o=d.createElement('option');o.value=value;o.textContent=label;return o};
 const start=new Function('window','document','location','fetch','Option','setTimeout','clearTimeout','('+run.toString()+')()');
 start(w,d,redirect,fixture,Option,()=>0,()=>{});
 const submit=async id=>{el(id).onsubmit({preventDefault(){}});await tick()};
 const refresh=async next=>{stage=next;el('refresh').onclick();await tick()};
 await tick();assert.equal(el('auth').hidden,false);
 el('mail').value='test@example.org';await submit('auth');
 el('code').value='11223344';el('pass').value='Synthetic fixture only';await submit('auth');
 assert.equal(el('order').hidden,false);assert.match(el('buy').textContent,/0,50 USD/);
 await submit('order');assert.equal(orders,0);
 await refresh('legacy');assert.equal(el('order').hidden,true);
 el('agree').checked=true;await submit('order');assert.equal(orders,0);
 await refresh('new');el('agree').checked=true;
 await Promise.all([submit('order'),submit('order')]);assert.equal(orders,1);assert.equal(redirects,1);
 await refresh('pending');assert.match(el('buy').textContent,/Mở lại/);
 await refresh('paid');assert.equal(el('order').hidden,true);assert.equal(el('ai').hidden,true);
 await refresh('active');assert.equal(el('ai').hidden,false);assert.equal(el('order').hidden,true);
 el('prompt').value='Hi';await submit('ai');assert.equal(drafts,1);assert.equal(el('reply').textContent,'Draft OK');
 el('logout').onclick();await tick();assert.equal(el('auth').hidden,false);assert.equal(el('ai').hidden,true);
 assert.equal(el('reply').textContent,'');assert.equal(orders,1);
 signed=true;stage='paid';const returned=[];
 start(w,d,{search:'?next=https://example.org',replace:u=>returned.push(u)},fixture,Option,()=>0,()=>{});
 await tick();assert.deepEqual(returned,[]);
 await refresh('active');assert.deepEqual(returned,['https://app.startupbot.ai/#plan-updated']);assert.equal(orders,1);
});
