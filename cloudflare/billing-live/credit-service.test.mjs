import assert from 'node:assert/strict';
import test from 'node:test';
import {createHmac,randomBytes,randomUUID} from 'node:crypto';
import { digest } from '../../apps/ai-pilot/ledger-digest.mjs';
import {Ledger} from '../../apps/ai-pilot/ledger.mjs';
import {commercialPlans} from '../../apps/ai-pilot/commercial/catalog.mjs';
import {dodoEvents} from '../../apps/ai-pilot/commercial/billing-provider.mjs';
import {inferenceFixture} from '../../apps/ai-pilot/commercial/inference-fixture.mjs';
import {managedTermsRevision} from '../../apps/ai-pilot/commercial/managed-terms.mjs';
import {monthlyService} from './monthly-core.mjs';
import {reviewed} from './pass-routes.mjs';
import {chatBinding} from './chat-binding.mjs';

const person = id => ({id,email:id+'@example.test',emailVerified:true});
const buyer = person('buyer'), other = person('other');
const purchase = (user=buyer,cents=1000) => ({request:randomUUID(),cents,
  creditScope:digest(JSON.stringify(['extra-v2',user.id,cents,null,false])),email:user.email,agree:true,revision:'extra-v2'});
const product = 'pdt_extra', iso = ms => new Date(ms).toISOString();

async function fixture(t) {
  const now = Date.UTC(2028,1,29,12);
  t.mock.timers.enable({apis:['Date'],now});
  const ledger = new Ledger(':memory:');
  t.after(() => ledger.db.close());
  const or = inferenceFixture();
  or.s.db.close();
  const {workspace,guardrail} = or.config;
  const merchant = {environment:'live',billingProvider:'dodo',origin:'https://billing.startupbot.ai',
    admin:'admin',liveAccess:'verified',accounts:'https://accounts.example.test',
    dodo:{businessId:'bus_fixture',webhookId:'whk_fixture',
      products:Object.fromEntries(commercialPlans.map(p => [p.id,'pdt_'+p.id]))}};
  const router = {workspace,guardrail,liveFunding:{workspace,ceilingMicros:3000*1e6,reserveMicros:1e6}};
  const {id,pin,prompt,completion,input,tag,provider} = reviewed.find(r => r.id === 'openai/gpt-6-luna');
  const model = {pricing:{prompt:String(prompt/1e6),completion:String(completion/1e6),input_cache_write:String(input/1e6)},
    supported_parameters:['max_tokens'],context_length:32000};
  Object.assign(or.options,{limit:3000,policyModels:[pin],providers:[tag],receiptModel:pin,
    rows:[{...model,id,canonical_slug:pin,architecture:{input_modalities:['text'],output_modalities:['text']}}],
    dispatch:async()=>({id:or.calls.at(-1).id,model:id,provider,
      usage:{cost:0.0000033,prompt_tokens:40,completion_tokens:3,total_tokens:43,is_byok:false},
      choices:[{finish_reason:'stop',message:{content:'Hello!'}}]}),
    endpointFor:()=>({id,endpoints:[{...model,status:0,max_completion_tokens:8192,model_id:id,provider_name:provider,tag}]})});
  or.options.credits.total_credits = 3000;
  or.options.credits.total_usage = 0;
  const signing = randomBytes(32);
  const env = {MONTHLY_BUSINESS_ID:'bus_fixture',MONTHLY_CONFIG:JSON.stringify({merchant,router,extraProduct:product}),
    DODO_RUNTIME:'dodo_live_fixture',DODO_SIGNING:'whsec_'+signing.toString('base64'),
    MONTHLY_OR_MANAGER:'fixture',MONTHLY_OR_READ:'fixture-read',MONTHLY_SEAL:randomBytes(32).toString('base64'),
    MONTHLY_ENROLL:'open',MONTHLY_CREDITS:'open',MONTHLY_PLAN_CHANGES:'enabled',PASS_PRODUCT:'pdt_pass'};
  const sessions = new Map(), receipts = new Map(), subscriptions = new Map(), alarms=[], flags={};
  const base = {currency:'USD',payment_frequency_interval:'Month',payment_frequency_count:1,
    subscription_period_count:20,subscription_period_interval:'Year',tax_inclusive:false};
  async function transport(url,init) {
    assert.equal(init.redirect,'manual');
    const u = new URL(url), path = u.pathname, body = init.body && JSON.parse(init.body);
    const token = init.headers.Authorization?.slice(7);
    if (u.origin === 'https://openrouter.ai') {
      const route = path.slice('/api/v1/'.length)+u.search;
      if (route === 'credits') assert.equal(token,'fixture-read');
      if (init.method==='PATCH' && body?.limit!==undefined && flags.capAttempts) {
        flags.capAttempts.push({route,limit:body.limit});
        if (flags.capAttempts.length===1) return Response.json({},{status:429,headers:{'Retry-After':flags.capRetryAfter ?? '120'}});
      }
      const r = await or.api(route,token,body,init.method);
      if (route.startsWith('generation?')) Object.assign(r.data,{native_tokens_prompt:40,native_tokens_completion:3});
      return r instanceof Response ? r : Response.json(r);
    }
    assert.equal(u.origin,'https://live.dodopayments.com');
    assert.equal(token,env.DODO_RUNTIME);
    if (flags.limited === path) return Response.json({},{status:429,headers:{'Retry-After':'120'}});
    if (path === '/webhooks/whk_fixture') return Response.json({id:'whk_fixture',
      url:merchant.origin+'/webhooks/dodo',disabled:false,filter_types:flags.events ?? dodoEvents});
    if (path === '/webhooks/whk_fixture/secret') return Response.json({secret:env.DODO_SIGNING});
    if (path === '/products/'+product) {
      if (flags.product) await flags.product();
      return Response.json({product_id:product,business_id:'bus_fixture',is_recurring:false,is_archived:false,
        metadata:{kind:'extra',version:'extra-v2'},price:{type:'one_time_price',currency:'USD',price:1000,
          pay_what_you_want:true,tax_inclusive:false,...flags.price}});
    }
    if (path.startsWith('/products/')) {
      const product_id = path.slice(10), plan = commercialPlans.find(p => 'pdt_'+p.id === product_id);
      return Response.json({product_id,business_id:'bus_fixture',is_recurring:true,is_archived:false,metadata:{plan:plan.id},
        price:{...base,type:'recurring_price',price:plan.amount}});
    }
    if (path === '/checkouts') {
      const id = 'cks_'+(sessions.size+1), checkout_url = 'https://checkout.dodopayments.com/session/'+id;
      assert.equal(init.headers['Idempotency-Key'],body.metadata.order);
      sessions.set(id,{id,created_at:iso(Date.now()),payment_id:null,payment_status:null,body,checkout_url});
      if (flags.lost) throw Error('lost');
      return Response.json({session_id:id,checkout_url});
    }
    const key = path.split('/')[2];
    if (path.startsWith('/checkouts/')) return Response.json(sessions.get(key));
    if (path.startsWith('/payments/')) {
      if (flags.beforePaymentRead) await flags.beforePaymentRead(key);
      return Response.json(receipts.get(key));
    }
    if (flags.upgrade && (path.startsWith('/discounts') || path.includes('/change-plan')))
      return flags.upgrade(path,body,subscriptions.get(key));
    if (path.startsWith('/subscriptions/')) return Response.json(subscriptions.get(key));
    throw Error('unmapped fixture request');
  }
  function pay(session) {
    const {id,body} = session;
    const item = body.product_cart[0], product_id = item.product_id, payment_id = 'pay_'+id;
    const customer = {customer_id:'cus_'+id,email:body.customer.email};
    const p = {payment_id,checkout_session_id:id,customer,business_id:'bus_fixture',metadata:body.metadata,status:'succeeded',
      currency:'USD',tax:70,refunds:[],disputes:[],is_multi_subscription:false,includes_usage:false};
    if (product_id === product) {
      Object.assign(p,{total_amount:item.amount+70,product_cart:[{product_id,quantity:1}]});
    } else {
      const subscription_id = 'sub_'+id, start = Date.now()-1000, end = start+30*86400000;
      const plan = commercialPlans.find(plan => 'pdt_'+plan.id === product_id);
      subscriptions.set(subscription_id,{...base,subscription_id,product_id,customer,quantity:1,status:'active',
        recurring_pre_tax_amount:plan.amount,cancel_at_next_billing_date:false,previous_billing_date:iso(start),
        next_billing_date:iso(end),metadata:body.metadata});
      Object.assign(p,{charge_type:'new',subscription_id,subscription_ids:[subscription_id],total_amount:plan.amount+70,
        service_periods:[{subscription_id,starts_at:iso(start),ends_at:iso(end),proration_factor:'1'}]});
    }
    receipts.set(payment_id,p);
    Object.assign(session,{payment_id,payment_status:'succeeded'});
    return p;
  }
  function delivery(data,type='payment.succeeded') {
    const raw = Buffer.from(JSON.stringify({type,data,business_id:'bus_fixture',timestamp:iso(Date.now())}));
    const id = randomUUID(), time = String(Math.floor(Date.now()/1000));
    const sig = createHmac('sha256',signing).update(id+'.'+time+'.').update(raw).digest('base64');
    return [raw,{'webhook-id':id,'webhook-timestamp':time,'webhook-signature':'v1,'+sig}];
  }
  const init = () => monthlyService(ledger,env,at => { alarms.push(at); },transport);
  const service = await init();
  const get = (q,...args) => ledger.db.prepare(q).get(...args);
  const session = checkout => sessions.get(checkout.url.split('/').at(-1));
  async function activate(user=buyer) {
    const starter = commercialPlans[0];
    const result = await service.checkout(user,starter.id,{agree:true,revision:managedTermsRevision,language:'en',cents:starter.amount});
    assert.equal(await service.hook(...delivery(pay(session(result)))),202);
    await service.tick();
    assert.equal((await service.status(user)).ready,true);
  }
  return {service,activate,init,env,or,get,ledger,flags,pay,session,sessions,delivery,alarms};
}

test('a refund cap job survives a two-hour provider cooldown and recovers by alarm alone',async t=>{
  const f=await fixture(t);
  await f.activate();
  const paid=f.pay(f.session(await f.service.creditCheckout(buyer,purchase())));
  assert.equal(await f.service.hook(...f.delivery(paid)),202);
  assert.equal(f.or.keys[0].limit,16);
  f.flags.capAttempts=[];
  f.flags.capRetryAfter='7200';
  const due=Date.now()+7200000;
  assert.equal(await f.service.hook(...f.delivery({payment_id:paid.payment_id},'refund.pending')),202);
  const job=()=>f.get('SELECT nextAt,attempts FROM credit_cap_jobs WHERE owner=?',buyer.id);
  const attempts=job().attempts;
  const next=await f.init();
  for(let i=0;i<8;i++){
    t.mock.timers.tick(15000*2**i);
    await next.tick();
  }
  assert.equal(job()?.nextAt,due);
  assert.equal(job().attempts,attempts);
  t.mock.timers.tick(due-Date.now()-1);
  await next.tick();
  assert.equal(f.flags.capAttempts.length,1);
  t.mock.timers.tick(1);
  await next.tick();
  assert.equal(f.or.keys[0].limit,8);
  assert.equal(job(),undefined);
  assert.deepEqual(f.flags.capAttempts,Array(2).fill({route:'keys/'+f.or.keys[0].hash,limit:8}));
});

test('a positive credit remainder below one basis point is not displayed as exhausted',async t=>{
  const f=await fixture(t);
  await f.activate();
  const initial=await f.service.creditCheckout(buyer,purchase(buyer,10000));
  await f.service.hook(...f.delivery(f.pay(f.session(initial))));
  for(const [left,percent,below] of [[8001,.01,false],[8000,.01,false],[7000,0,true],[1,0,true],[0,0,false]]){
    f.ledger.db.exec('UPDATE credit_lots SET spent=credits-'+left);
    const state=await f.service.creditStatus(buyer);
    assert.equal(state.available,left>0);
    if(!left){ assert.equal(state.lots?.length??0,0);continue; }
    assert.equal(state.lots[0].percent,percent);
    assert.equal(state.lots[0].belowBasisPoint,below||undefined);
  }
});

test('Monthly verifies the subscription owner, payment, tax, separate credit cap, readback and refund',async t => {
  const f = await fixture(t), {service,or} = f;
  assert.equal((await service.creditStatus(buyer)).offer,false);
  await f.activate();
  const terms = purchase(buyer,1234);
  const quote = await service.creditStatus(buyer,1234);
  assert.equal(quote.active,true);
  assert.equal(quote.offer,true);
  assert.equal(quote.available,false);
  const result = await service.creditCheckout(buyer,terms);
  assert.deepEqual(Object.keys(result),['url']);
  assert.deepEqual(await service.creditCheckout(buyer,terms),result);
  assert.equal(f.sessions.size,2);
  const session = f.session(result);
  assert.deepEqual(session.body.product_cart,[{product_id:product,quantity:1,amount:1234}]);
  assert.equal(session.body.return_url,'https://app.startupbot.ai/billing/return');
  assert.equal(session.body.feature_flags.single_page,true);
  assert.equal(session.body.feature_flags.allow_customer_editing_business_name,true);
  assert.equal(session.body.feature_flags.allow_customer_editing_tax_id,true);
  assert.equal(session.body.minimal_address,false);
  assert.equal(session.body.feature_flags.allow_customer_editing_email,false);
  assert.equal(session.body.feature_flags.allow_tax_id,true);
  assert.equal(session.body.minimal_address,false);
  assert.equal(session.body.custom_fields[0].required,false);
  for(const field of ['business_name','tax_id','street','city','state','zipcode','country'])
    assert.equal(session.body.feature_flags['allow_customer_editing_'+field],true);
  assert.equal(session.body.feature_flags.allow_currency_selection,false);
  assert.equal((await service.creditStatus(buyer)).pending,true);
  assert.equal((await service.creditStatus(other)).pending,false);
  const paid = f.pay(session), signed = f.delivery(paid);
  assert.equal(await service.hook(...signed),202);
  assert.equal(await service.hook(...signed),202);
  assert.equal(f.get('SELECT count(*) n FROM credit_lots').n,1);
  assert.equal(or.keys.length,1);
  assert.equal(or.keys[0].limit,17.872);
  const balance = await service.creditStatus(buyer);
  assert.equal(balance.available,true);
  assert.deepEqual(balance.lots,[{end:Date.UTC(2029,1,28,12),percent:100}]);
  assert.doesNotMatch(JSON.stringify(balance),/pay_|cks_|idempotency|spent|micros|9872000|pdt_/);
  assert.equal((await service.status(buyer)).creditAvailable,true);
  assert.equal((await service.status(buyer,'pro')).management.action,'upgrade');
  const restarted = await f.init();
  assert.equal((await restarted.creditStatus(buyer)).available,true);
  assert.equal(await restarted.hook(...f.delivery({payment_id:paid.payment_id},'refund.pending')),202);
  assert.equal(or.keys[0].limit,8);
  assert.equal((await restarted.creditStatus(buyer)).available,false);
});

for(const point of ['before-quote','during-quote','before-confirm','during-confirm','changed-key','changed-period']) {
  test('subscription upgrade keeps the same paid key across proof expiration: '+point,async t=>{
    const f=await fixture(t);
    await f.activate();
    const checkout=await f.service.creditCheckout(buyer,purchase());
    assert.equal(await f.service.hook(...f.delivery(f.pay(f.session(checkout)))),202);
    const {management:m}=await f.service.status(buyer,'pro');
    assert.equal(m.action,'upgrade');
    const input={email:buyer.email,plan:m.target,scope:m.scope,revision:managedTermsRevision,cents:m.cents,agree:true};
    let discount,previews=0,charges=0;
    f.flags.upgrade=(path,body,sub)=>{
      if(path==='/discounts'){
        discount={...body,discount_id:'dis_fixture',code:'benefit',business_id:'bus_fixture'};
        return Response.json(discount);
      }
      if(path.endsWith('/customers'))return Response.json({});
      if(path.endsWith('/preview')){
        previews++;
        const amount=m.cents-(discount?.amount??0),tax=125;
        if(point===(previews===1?'during-quote':'during-confirm'))t.mock.timers.tick(1000);
        return Response.json({new_plan:{...sub,product_id:body.product_id,recurring_pre_tax_amount:amount,
          next_billing_date:iso(Date.now()+30*86400000),discount_id:discount?.discount_id??null},
          immediate_charge:{effective_at:iso(Date.now()),summary:{currency:'USD',tax,total_amount:amount+tax}},
          future_payments:[{amount:m.cents+tax,tax,cycles:null}]});
      }
      assert.equal(body.effective_at,'immediately');
      charges++;
      return Response.json({payment_id:'pay_upgrade'});
    };
    t.mock.timers.tick(29500);
    if(point==='before-quote')t.mock.timers.tick(1000);
    const q=await f.service.manage(buyer,{...input,action:'quote'});
    assert.equal(previews,1);
    assert.equal(charges,0);
    if(point==='before-confirm'||point.startsWith('changed-'))t.mock.timers.tick(1000);
    const api=f.or.api;
    if(point.startsWith('changed-'))f.or.api=async(path,...args)=>{
      if(path.startsWith('keys/'))f.ledger.db.exec(point==='changed-key'?
        "UPDATE ai_keys SET state='disabled'":"UPDATE ai_periods SET frozen=1");
      return api(path,...args);
    };
    const confirm=f.service.manage(buyer,{...input,action:'upgrade',quote:q.quote,total:q.total});
    if(point.startsWith('changed-')){
      await assert.rejects(confirm);
      assert.equal(charges,0);
    }else{
      assert.equal((await confirm).submitted,true);
      assert.equal(charges,1);
    }
  });
}

test('Two concurrent credit purchases reserve the last headroom exactly once and block new subscriptions',async t => {
  const f = await fixture(t);
  await f.activate();
  await f.activate(other);
  f.or.options.credits.total_credits = 41;
  t.mock.timers.tick(31000);
  assert.equal((await f.service.creditStatus(buyer)).offer,true);
  assert.equal((await f.service.creditStatus(other)).offer,true);
  const both = await Promise.allSettled([buyer,other].map(user => f.service.creditCheckout(user,purchase(user))));
  assert.equal(both.filter(result => result.value?.url).length,1);
  assert.match(both.find(result => result.status === 'rejected').reason.message,/credit_funding|funding_low/);
  assert.equal(f.sessions.size,3);
  assert.equal(f.get('SELECT count(*) n FROM credit_orders').n,1);
  assert.equal((await f.service.creditStatus(buyer)).offer,false);
  assert.equal((await f.service.creditStatus(other)).offer,false);
  assert.equal((await f.service.status(person('later'),'starter')).eligible,false);
  const order = f.get('SELECT owner FROM credit_orders');
  await f.service.hook(...f.delivery(f.pay(f.session(both.find(result => result.value?.url).value))));
  const result = await f.service.creditStatus(person(order.owner));
  assert.equal(result.available,true);
  assert.equal(result.offer,false);
});

test('A signed ID-only paid event survives Dodo 429, eviction and alarm without blocking monthly orders',async t => {
  const f = await fixture(t);
  await f.activate();
  const checkout = await f.service.creditCheckout(buyer,purchase());
  const paid = f.pay(f.session(checkout));
  f.flags.limited = '/payments/'+paid.payment_id;
  assert.equal(await f.service.hook(...f.delivery({payment_id:paid.payment_id})),202);
  const restarted = await f.init();
  assert.equal((await restarted.creditStatus(buyer)).retryAfter,120);
  assert.deepEqual(await restarted.creditCheckout(buyer,purchase()),{retryAfter:120});
  assert.equal(f.get('SELECT count(*) n FROM credit_lots').n,0);
  f.flags.limited = null;
  t.mock.timers.tick(120001);
  await restarted.tick();
  assert.equal((await restarted.creditStatus(buyer)).available,true);
  assert.equal(f.get('SELECT count(*) n FROM credit_lots').n,1);
  assert.equal(f.get('SELECT count(*) n FROM hosted_payment_notices WHERE orderId IS NULL').n,0);
  assert.equal(f.sessions.size,2);
});

test('An ambiguous POST stays reserved across restarts until signed payment and verified readback',async t => {
  const f = await fixture(t);
  await f.activate();
  f.flags.lost = true;
  const terms = purchase();
  assert.deepEqual(await f.service.creditCheckout(buyer,terms),{pending:true});
  const restarted = await f.init();
  assert.deepEqual(await restarted.creditCheckout(buyer,terms),{pending:true});
  assert.deepEqual(await restarted.creditCheckout(buyer,purchase()),{pending:true});
  assert.equal(f.sessions.size,2);
  assert.equal((await restarted.creditStatus(buyer)).available,false);
  const paid = f.pay(f.sessions.get('cks_2'));
  assert.equal(await restarted.hook(...f.delivery(paid)),202);
  const result = await restarted.creditStatus(buyer);
  assert.equal(result.available,true);
  assert.equal(result.pending,false);
  assert.equal(f.sessions.size,2);
});

test('New purchases require an eligible paid member, trusted email, active product and verified webhook',async t => {
  const f = await fixture(t);
  await assert.rejects(f.service.creditCheckout(buyer,purchase()),/credit_unavailable/);
  assert.equal((await f.service.creditStatus(person('admin'))).offer,false);
  await f.activate();
  await assert.rejects(f.service.creditCheckout(buyer,purchase(other)),/credit_confirmation/);
  await assert.rejects(f.service.creditCheckout(buyer,purchase(buyer,999)),/credit_confirmation/);
  await assert.rejects(f.service.creditCheckout({...buyer,emailVerified:false},purchase()),/identity/);
  f.flags.price = {pay_what_you_want:false};
  assert.equal((await f.service.creditStatus(buyer)).offer,false);
  await assert.rejects(f.service.creditCheckout(buyer,purchase()),/credit_product/);
  f.flags.price = {};
  f.flags.events = [];
  await assert.rejects(f.service.creditCheckout(buyer,purchase()));
  delete f.flags.events;
  f.flags.product = () => { f.env.MONTHLY_CREDITS = 'off'; };
  await assert.rejects(f.service.creditCheckout(buyer,purchase()),/credit_unavailable/);
  assert.equal(f.sessions.size,1);
  assert.equal(f.get('SELECT count(*) n FROM credit_orders').n,0);
});

test('Smart Auto consumes weekly balance first, then only the settled excess on the existing key',async t => {
  const f = await fixture(t);
  await f.activate();
  const result = await f.service.creditCheckout(buyer,purchase());
  await f.service.hook(...f.delivery(f.pay(f.session(result))));
  const state = await f.service.status(buyer);
  assert.equal(state.defaultModel,'openrouter/auto');
  const ask = () => f.service.draft(buyer,{chatVia:'native',chatScope:chatBinding('native',buyer.id,state.periodTag),
    id:randomUUID(),model:state.defaultModel,text:'Hi'});
  assert.equal((await ask()).reply,'Hello!');
  assert.equal(f.get('SELECT spent FROM grants').spent,4);
  assert.equal(f.get('SELECT spent FROM credit_lots').spent,0);
  f.ledger.db.exec('UPDATE grants SET spent=credits-1');
  t.mock.timers.tick(31000);
  assert.equal((await ask()).settling,false);
  assert.equal(f.get('SELECT credits-spent AS remaining FROM grants').remaining,0);
  assert.equal(f.get('SELECT spent FROM credit_lots').spent,3);
  const empty = await f.service.status(buyer);
  assert.equal(empty.remaining,0);
  assert.equal(empty.creditAvailable,true);
  assert.equal(empty.exhausted,false);
  assert.equal((await ask()).reply,'Hello!');
  assert.equal(f.get('SELECT spent FROM credit_lots').spent,7);
  assert.equal(f.or.keys.length,1);
  assert.equal(f.or.calls.length,3);
});

test('A readback-only payment starts at provider settlement and never at the time of an alarm',async t => {
  const f = await fixture(t);
  await f.activate();
  const checkout = await f.service.creditCheckout(buyer,purchase());
  const paid = f.pay(f.session(checkout));
  const start = Date.now()+100;
  t.mock.timers.tick(16000);
  await f.service.tick();
  assert.equal(f.get('SELECT count(*) n FROM credit_lots').n,0);
  paid.paid_at = iso(start);
  t.mock.timers.tick(61000);
  await f.service.tick();
  assert.equal(f.get('SELECT start FROM credit_lots').start,start);
  assert.equal(f.or.keys[0].limit,16);
  assert.equal((await f.service.creditStatus(buyer)).available,true);
});

test('Resume uses the existing empty session for this buyer and amount only, including after a restart',async t => {
  const f = await fixture(t);
  await f.activate();
  const input = {resume:true,cents:1234,email:buyer.email};
  await assert.rejects(f.service.creditCheckout(buyer,input),/credit_unavailable/);
  const checkout = await f.service.creditCheckout(buyer,purchase(buyer,1234));
  const service = await f.init();
  const offer = await service.creditStatus(buyer);
  assert.equal(offer.resume,true);
  input.creditScope = offer.creditScope;
  assert.equal(offer.resumeCents,1234);
  assert.equal(offer.offer,false);
  assert.equal(offer.pending,true);
  assert.doesNotMatch(JSON.stringify(offer),/cks_|checkout\.dodopayments|extra_/);
  assert.equal((await service.creditStatus(other)).resume,undefined);
  const changed = {...buyer,email:'changed@example.test'};
  assert.equal((await service.creditStatus(changed)).resume,undefined);
  await assert.rejects(service.creditCheckout(changed,{...input,email:changed.email}),/credit_unavailable/);
  await assert.rejects(service.creditCheckout(buyer,{...input,cents:1500}),/credit_unavailable/);
  assert.deepEqual(await service.creditCheckout(buyer,input),checkout);
  const paid = f.pay(f.session(checkout));
  assert.deepEqual(await service.creditCheckout(buyer,input),{pending:true});
  assert.equal((await service.creditStatus(buyer)).resume,undefined);
  assert.equal(await service.hook(...f.delivery(paid)),202);
  assert.equal((await service.creditStatus(buyer)).available,true);
  await assert.rejects(service.creditCheckout(buyer,input),/credit_unavailable/);
  assert.equal(f.sessions.size,2);
});

test('A stale pending link does not appear or dispatch a new checkout',async t => {
  const f = await fixture(t);
  await f.activate();
  await f.service.creditCheckout(buyer,purchase());
  t.mock.timers.tick(23*3600000);
  const result = await f.service.creditStatus(buyer);
  assert.equal(result.pending,true);
  assert.equal(result.resume,undefined);
  await assert.rejects(f.service.creditCheckout(buyer,{resume:true,cents:1000,email:buyer.email}),/credit_unavailable/);
  assert.equal(f.sessions.size,2);
});

test('stale account tabs cannot start a new order after a refund hold',async t=>{
  const f=await fixture(t);
  await f.activate();
  const first=await f.service.creditCheckout(buyer,purchase());
  const paid=f.pay(f.session(first));
  await f.service.hook(...f.delivery(paid));
  const approved=await f.service.creditStatus(buyer,1500);
  assert.equal(approved.offer,true);
  await f.service.hook(...f.delivery({payment_id:paid.payment_id},'refund.pending'));
  assert.equal((await f.service.creditStatus(buyer,1500)).offer,false);
  await assert.rejects(f.service.creditCheckout(buyer,purchase(buyer,1500)),/credit_unavailable/);
  assert.equal(f.sessions.size,2);
});

test('idempotent retry reads the checkout before returning a link even before a paid webhook',async t=>{
  const f=await fixture(t),terms=purchase(buyer,1234);
  await f.activate();
  const first=await f.service.creditCheckout(buyer,terms);
  const paid=f.pay(f.session(first));
  assert.deepEqual(await f.service.creditCheckout(buyer,terms),{pending:true});
  assert.equal(f.sessions.size,2);
  await f.service.hook(...f.delivery(paid));
  assert.equal(f.get('SELECT count(*) n FROM credit_lots').n,1);
});

test('another tab cannot convert a pending-order retry into a new sale as payment clears',async t=>{
  const f=await fixture(t);
  await f.activate();
  const terms=purchase(buyer);
  const link=await f.service.creditCheckout(buyer,terms);
  const otherTab=f.service.creditCheckout(buyer,purchase(buyer));
  const signed=f.delivery(f.pay(f.session(link)));
  await f.service.hook(...signed);
  assert.deepEqual(await otherTab,{pending:true});
  assert.equal(f.sessions.size,2);
  assert.equal(f.get('SELECT count(*) n FROM credit_orders').n,1);
});

for (const otherPending of [false,true]) for (const limited of [false,true]) {
  test('late ID-only success protects an expired credit order, other pending='+otherPending+', 429='+limited,async t=>{
    const f=await fixture(t);
    await f.activate();
    if (otherPending) await f.activate(other);
    const session=f.session(await f.service.creditCheckout(buyer,purchase()));
    t.mock.timers.tick(3600000);
    const p=f.pay(session);
    p.paid_at=iso(Date.now());
    Object.assign(session,{payment_id:null,payment_status:null});
    t.mock.timers.tick(25*3600000);
    await f.service.tick();
    const row=()=>f.get('SELECT state,manual FROM credit_orders WHERE owner=?',buyer.id);
    assert.equal(row().state,'expired');
    if (otherPending) await f.service.creditCheckout(other,purchase(other));
    Object.assign(session,{payment_id:p.payment_id,payment_status:'succeeded'});
    if (limited) f.flags.limited='/payments/'+p.payment_id;
    assert.equal(await f.service.hook(...f.delivery({payment_id:p.payment_id})),202);
    if (limited) assert.ok(f.get('SELECT nextAt FROM credit_notices WHERE payment=?',p.payment_id).nextAt);
    f.flags.limited=null;
    const restarted=await f.init();
    t.mock.timers.tick(600000);
    await restarted.tick();
    assert.equal(row().state,'review');
    assert.equal(row().manual,1);
    assert.equal((await restarted.creditStatus(buyer)).offer,false);
    assert.equal(f.get('SELECT count(*) n FROM credit_lots').n,0);
    if (otherPending) assert.equal(f.get('SELECT state FROM credit_orders WHERE owner=?',other.id).state,'pending');
  });
}

test('stale offers and resume links cannot open a different purchase of the same amount',async t=>{
  const f=await fixture(t);
  await f.activate();
  const quote=await f.service.creditStatus(buyer);
  const old={...purchase(),creditScope:quote.creditScope};
  const a=await f.service.creditCheckout(buyer,{...old,request:randomUUID()});
  const resumeA={...purchase(),resume:true,creditScope:(await f.service.creditStatus(buyer)).creditScope};
  await f.service.hook(...f.delivery(f.pay(f.session(a))));
  await assert.rejects(f.service.creditCheckout(buyer,old),/credit_unavailable/);
  const current=await f.service.creditStatus(buyer);
  const b=await f.service.creditCheckout(buyer,{...purchase(),creditScope:current.creditScope});
  assert.notEqual(b.url,a.url);
  await assert.rejects(f.service.creditCheckout(buyer,resumeA),/credit_unavailable/);
  const resumeB={...resumeA,creditScope:(await f.service.creditStatus(buyer)).creditScope};
  assert.deepEqual(await f.service.creditCheckout(buyer,resumeB),b);
  assert.equal(f.sessions.size,3);
});

for (const type of ['dispute.opened','refund.pending']) {
  test(type+' freezes a monthly grant before resolving an unrelated credit notice',async t=>{
    const f=await fixture(t);
    await f.activate();
    await f.activate(other);
    await f.service.creditCheckout(other,purchase(other));
    const pid=f.sessions.get('cks_1').payment_id;
    const entered=Promise.withResolvers(), release=Promise.withResolvers();
    f.flags.beforePaymentRead=async key=>{
      if(key===pid){entered.resolve();await release.promise;}
    };
    const webhook=f.service.hook(...f.delivery({payment_id:pid},type));
    try {
      await Promise.race([entered.promise,webhook]);
      const st=await f.service.status(buyer,'pro');
      const outcome=await f.service.draft(buyer,{
        chatVia:'native',chatScope:chatBinding('native',buyer.id,st.periodTag),
        id:randomUUID(),model:'openrouter/auto',text:'Hello'
      }).then(()=> 'dispatched',()=> 'blocked');
      assert.deepEqual({
        ready:st.ready,upgrade:st.management?.action==='upgrade',
        holds:f.get('SELECT count(*) n FROM ai_adjustment_holds WHERE payment=?','dodo:'+pid).n,
        dispatches:f.or.calls.length,outcome,
      },{ready:false,upgrade:false,holds:1,dispatches:0,outcome:'blocked'});
    } finally {
      release.resolve();
      assert.equal(await webhook,202);
    }
    assert.equal((await f.service.status(buyer)).ready,false);
  });
}

test('a signed ID-only monthly success blocks stale checkout expiry during credit attribution',async t=>{
  const f=await fixture(t);
  await f.activate(other);
  await f.service.creditCheckout(other,purchase(other));
  const plan=commercialPlans[0];
  const terms={agree:true,revision:managedTermsRevision,language:'en',cents:plan.amount};
  const checkout=await f.service.checkout(buyer,plan.id,terms);
  const session=f.session(checkout);
  t.mock.timers.tick(3600000);
  const payment=f.pay(session);
  Object.assign(session,{payment_status:null,payment_id:null});
  t.mock.timers.tick(25*3600000);
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  f.flags.beforePaymentRead=async key=>{
    if(key===payment.payment_id){entered.resolve();await release.promise;}
  };
  const webhook=f.service.hook(...f.delivery({payment_id:payment.payment_id}));
  let during;
  try {
    await Promise.race([entered.promise,webhook]);
    await f.service.status(buyer,plan.id);
    during=f.get('SELECT state FROM orders WHERE owner=?',buyer.id).state;
  } finally {
    release.resolve();
    assert.equal(await webhook,202);
  }
  Object.assign(session,{payment_status:'succeeded',payment_id:payment.payment_id});
  await f.service.tick();
  t.mock.timers.tick(600000);
  await f.service.tick();
  const current=await f.service.status(buyer,plan.id);
  const second=await f.service.checkout(buyer,plan.id,terms).then(x=>!!x?.url,()=>false);
  assert.deepEqual({
    expired:during==='expired',paid:current.paid,
    grants:f.get('SELECT count(*) n FROM grants WHERE owner=?',buyer.id).n,second,
    sessions:f.sessions.size,
  },{expired:false,paid:true,grants:1,second:false,sessions:3});
});

test('missing AI guardrail keeps paid webhooks and holds available with credit intake off',async t=>{
  const f=await fixture(t);
  await f.activate();
  const result=await f.service.creditCheckout(buyer,purchase());
  const paid=f.pay(f.session(result));
  const config=JSON.parse(f.env.MONTHLY_CONFIG);
  delete config.router.guardrail;
  f.env.MONTHLY_CONFIG=JSON.stringify(config);
  f.env.MONTHLY_CREDITS='off';
  const restored=await f.init();
  assert.equal(await restored.hook(...f.delivery(paid)),202);
  assert.equal(f.get('SELECT count(*) n FROM credit_lots').n,1);
  const monthly=f.sessions.get('cks_1').payment_id;
  assert.equal(await restored.hook(...f.delivery({payment_id:monthly},'refund.pending')),202);
  assert.equal(f.get('SELECT frozen FROM ai_periods').frozen,1);
  assert.equal((await restored.status(buyer)).ready,false);
  assert.equal(f.or.calls.length,0);
});

for (const failure of ['failed','cancelled']) {
  test('a verified '+failure+' credit payment does not reserve a completed checkout forever',async t=>{
    const f=await fixture(t);
    await f.activate();
    const session=f.session(await f.service.creditCheckout(buyer,purchase()));
    const payment=f.pay(session);
    payment.status=failure;
    session.payment_status=failure;
    t.mock.timers.tick(16000);
    await f.service.tick();
    assert.equal(f.get('SELECT count(*) n FROM credit_lots').n,0);
    for(let hour=0;hour<40;hour++){
      t.mock.timers.tick(3600001);
      await f.service.tick();
    }
    const service=await f.init();
    const status=await service.creditStatus(buyer);
    const row=f.get('SELECT state,manual,nextAt FROM credit_orders');
    assert.deepEqual({
      pending:status.pending,review:!!status.review,offer:status.offer,
      order:row.state,manual:row.manual,scheduled:row.nextAt!=null,
      lots:f.get('SELECT count(*) n FROM credit_lots').n,sessions:f.sessions.size,
    },{pending:false,review:false,offer:true,order:'expired',manual:0,scheduled:false,lots:0,sessions:2});
  });
}
for(const lag of ['empty','different failure','provider expiry']) {
  test('monthly checkout preserves earlier payment and session evidence after '+lag,async t=>{
    const f=await fixture(t);
    const plan=commercialPlans[0];
    const terms={agree:true,revision:managedTermsRevision,language:'en',cents:plan.amount};
    const original=await f.service.checkout(buyer,plan.id,terms);
    const session=f.session(original);
    const long=lag==='provider expiry';
    if(long)session.expires_at=iso(Date.now()+40*3600000);
    else Object.assign(session,{payment_status:'processing',payment_id:'pay_cks_1'});
    t.mock.timers.tick(20000);
    const before=await f.service.status(buyer,plan.id);
    if(!long)assert.equal(before.resumePlan,undefined);

    Object.assign(session,lag==='different failure' ?
      {payment_status:'failed',payment_id:'pay_other'} : {payment_status:null,payment_id:null});
    t.mock.timers.tick(61000);
    const service=await f.init();
    const early=await service.status(buyer,plan.id);
    t.mock.timers.tick(26*3600000);
    const later=await service.status(buyer,plan.id);
    const state=f.get('SELECT state FROM orders WHERE owner=?',buyer.id).state;
    const another=await service.checkout(buyer,plan.id,terms).then(x=>!!x?.url&&x.url!==original.url,()=>false);
    assert.deepEqual({
      earlyResume:!long&&!!early.resumePlan,
      pending:later.pending,
      expired:state==='expired',
      another,
      sessions:f.sessions.size,
    },{earlyResume:false,pending:true,expired:false,another:false,sessions:1});
  });
}


test('monthly checkout only releases a hold for its own terminal attempt and keeps the same URL',async t=>{
  const f=await fixture(t);
  const plan=commercialPlans[0];
  const terms={agree:true,revision:managedTermsRevision,language:'en',cents:plan.amount};
  const original=await f.service.checkout(buyer,plan.id,terms);
  const session=f.session(original);
  for(const [id,status,canResume] of [
    ['pay_one','processing',false],['pay_two','requires_capture',false],
    ['pay_two','failed',false],['pay_one','cancelled',true],
  ]){
    Object.assign(session,{payment_id:id,payment_status:status});
    t.mock.timers.tick(10*60000);
    const state=await f.service.status(buyer,plan.id);
    assert.equal(state.resumePlan,canResume?plan.id:undefined);
    if(!canResume)await assert.rejects(f.service.checkout(buyer,plan.id,terms),/checkout_in_review/);
  }
  assert.equal((await f.service.checkout(buyer,plan.id,terms)).url,original.url);
  assert.equal(f.sessions.size,1);
});

for(const lifetime of [1,40])test('monthly remembers provider expiry of '+lifetime+'h through sparse reads',async t=>{
  const f=await fixture(t);
  const plan=commercialPlans[0];
  const terms={agree:true,revision:managedTermsRevision,language:'en',cents:plan.amount};
  const original=await f.service.checkout(buyer,plan.id,terms);
  const session=f.session(original);
  session.expires_at=iso(Date.now()+lifetime*3600000);
  t.mock.timers.tick(20000);
  await f.service.status(buyer,plan.id);
  delete session.expires_at;
  const service=await f.init();
  t.mock.timers.tick((lifetime===1?2:26)*3600000);
  const s=await service.status(buyer,plan.id);
  assert.equal(s.pending,true);
  if(lifetime===1) {
    assert.equal(s.resumePlan,undefined);
    await assert.rejects(service.checkout(buyer,plan.id,terms),/checkout_in_review/);
  }else{
    assert.equal(s.resumePlan,plan.id);
    assert.equal((await service.checkout(buyer,plan.id,terms)).url,original.url);
    for(let i=0;i<16;i++) {
      t.mock.timers.tick(30*60000);
      await service.status(buyer,plan.id);
    }
  }
  t.mock.timers.tick(26*3600000);
  assert.equal((await service.status(buyer,plan.id)).pending,false);
  assert.equal(f.sessions.size,1);
});

for (const target of ['route','funding','manual-endpoint','keys','weekly','grant-changed','key-changed','refund']) {
  test('credit proof crosses the 30s boundary at '+target,async t=>{
    const f=await fixture(t);
    await f.activate();
    const result=await f.service.creditCheckout(buyer,purchase());
    const receipt=f.pay(f.session(result));
    assert.equal(await f.service.hook(...f.delivery(receipt)),202);
    if(target!=='weekly')f.ledger.db.exec('UPDATE grants SET spent=credits');
    const state=await f.service.status(buyer);
    assert.equal(state.creditAvailable,true);
    assert.equal(state.remaining>0,target==='weekly');
    const api=f.or.api;
    let delayed=false,reads=0;
    f.or.api=async(path,...args)=>{
      const key=path.startsWith('keys/');
      if(key)reads++;
      if(!delayed&&(target==='route'?path==='models':target==='funding'?path==='credits':
          target==='manual-endpoint'?path.endsWith('/endpoints'):key)){
        delayed=true;
        t.mock.timers.tick(1000);
      }
      if(reads===2&&key){
        if(target==='grant-changed')f.ledger.db.exec('UPDATE ai_periods SET frozen=1');
        if(target==='key-changed')f.ledger.db.exec("UPDATE ai_keys SET state='disabled'");
        if(target==='refund')f.ledger.db.exec("UPDATE credit_lots SET frozen=1");
      }
      return api(path,...args);
    };
    t.mock.timers.tick(29500);
    const ask=()=>f.service.draft(buyer,{
      chatVia:'native',chatScope:chatBinding('native',buyer.id,state.periodTag),
      id:randomUUID(),model:target==='manual-endpoint'?state.models.find(m=>m!==state.defaultModel):state.defaultModel,text:'Hi',
    });
    if(['grant-changed','key-changed','refund'].includes(target)){
      await assert.rejects(ask());
      assert.equal(reads,2);
      assert.equal(f.or.calls.length,0);
      assert.equal(f.get('SELECT spent FROM credit_lots').spent,0);
      return;
    }
    assert.equal((await ask()).reply,'Hello!');
    assert.ok(delayed);
    assert.equal(f.or.calls.length,1);
    assert.equal(f.get('SELECT spent FROM credit_lots').spent,target==='weekly'?0:4);
    if(target==='weekly')assert.equal(f.get('SELECT spent FROM grants').spent,4);
  });
}
for(const target of ['quote','checkout'])test('cap TTL crosses product read during a second credit '+target,async t=>{
  const f=await fixture(t);
  await f.activate();
  const result=await f.service.creditCheckout(buyer,purchase());
  assert.equal(await f.service.hook(...f.delivery(f.pay(f.session(result)))),202);
  const quote=await f.service.creditStatus(buyer);
  assert.equal(quote.offer,true);
  const input={...purchase(),creditScope:quote.creditScope};
  let delayed=false;
  f.flags.product=async()=>{if(!delayed){delayed=true;t.mock.timers.tick(1000);}};
  t.mock.timers.tick(29500);
  const call=()=>target==='quote'?f.service.creditStatus(buyer):f.service.creditCheckout(buyer,input);
  const response=await call();
  assert.ok(delayed);
  assert.ok(target==='quote'?response.offer:response.url);
});

for (const mode of ['auto','manual','failed-read','grant-changed','still-slow']) {
  test('funding sample ages while verifying a credit cap: '+mode,async t=>{
    const f=await fixture(t);
    await f.activate();
    const checkout=await f.service.creditCheckout(buyer,purchase());
    assert.equal(await f.service.hook(...f.delivery(f.pay(f.session(checkout)))),202);
    const state=await f.service.status(buyer);
    const api=f.or.api;
    let balances=0,proof=false;
    f.or.api=async(path,...args)=>{
      if(path==='credits') {
        balances++;
        if(balances===1)t.mock.timers.tick(29500);
        if(balances===2) {
          if(mode==='failed-read')throw Error('balance failed');
          if(mode==='grant-changed')f.ledger.db.exec('UPDATE ai_periods SET frozen=1');
          if(mode==='still-slow')t.mock.timers.tick(31000);
        }
      } else if(balances && !proof && path.startsWith('keys/')) {
        proof=true;
        t.mock.timers.tick(1000);
      }
      return api(path,...args);
    };
    t.mock.timers.tick(1000);
    const model=mode==='manual'?state.models.find(m=>m!==state.defaultModel):state.defaultModel;
    const ask=f.service.draft(buyer,{chatVia:'native',chatScope:chatBinding('native',buyer.id,state.periodTag),
      id:randomUUID(),model,text:'Hi'});
    const send=mode==='auto'||mode==='manual';
    if(send)assert.equal((await ask).reply,'Hello!');
    else await assert.rejects(ask);
    assert.ok(proof);
    assert.equal(balances,2);
    assert.equal(f.or.calls.length,send?1:0);
    assert.equal(f.get('SELECT spent FROM grants').spent,send?4:0);
    assert.equal(f.get('SELECT spent FROM credit_lots').spent,0);
  });
}

test('settlement during credit resume cannot reopen the old checkout',async t=>{
  const f=await fixture(t);
  await f.activate();
  const checkout=await f.service.creditCheckout(buyer,purchase());
  const quote=await f.service.creditStatus(buyer);
  const paid=f.pay(f.session(checkout));
  paid.paid_at=iso(Date.now());
  const result=await f.service.creditCheckout(buyer,{resume:true,cents:1000,email:buyer.email,creditScope:quote.creditScope});
  assert.deepEqual(result,{pending:true});
  assert.equal(f.sessions.size,2);
  assert.equal(f.get('SELECT count(*) n FROM credit_lots').n,1);
});

for (const kind of ['refund','dispute','wrong owner','wrong amount']) {
  test('overlapping credit readback after settlement: '+kind,async t=>{
    const f=await fixture(t);
    await f.activate();
    const p=f.pay(f.session(await f.service.creditCheckout(buyer,purchase())));
    const delivery=f.delivery(p);
    const entered=Promise.withResolvers(),release=Promise.withResolvers();
    let reads=0;
    f.flags.beforePaymentRead=async id=>{
      if(id===p.payment_id&&++reads===1){entered.resolve();await release.promise;}
    };
    const delayed=f.service.hook(...delivery);
    const valid=kind==='refund'||kind==='dispute';
    try {
      await Promise.race([entered.promise,delayed]);
      assert.equal(await f.service.hook(...f.delivery(p)),202);
      assert.equal(f.get('SELECT frozen FROM credit_lots').frozen,0);
      if(kind==='dispute')p.disputes.push({status:'opened'});
      else p.refunds.push({status:'succeeded'});
      if(kind==='wrong owner')p.customer.email=other.email;
      if(kind==='wrong amount')p.total_amount++;
    } finally { release.resolve(); }
    assert.equal(await delayed,valid?202:503);
    assert.equal(reads,2);
    const restarted=await f.init();
    assert.equal(await restarted.hook(...delivery),202);
    const state=await restarted.creditStatus(buyer);
    assert.equal(state.available,!valid);
    assert.equal(!!state.review,valid);
    assert.equal(f.get('SELECT count(*) n FROM credit_lots').n,1);
    assert.equal(f.get('SELECT frozen FROM credit_lots').frozen,Number(valid));
    assert.equal(f.or.keys[0].limit,valid?8:16);
    assert.equal(f.sessions.size,2);
  });
}

for (const field of ['paid_at','succeeded_at','settled_at','refund_status','refunds','disputes','status']) {
  test('contradictory credit failure survives sparse restart: '+field,async t=>{
    const f=await fixture(t);
    await f.activate();
    const session=f.session(await f.service.creditCheckout(buyer,purchase()));
    const p=f.pay(session);
    p.status=session.payment_status=field.endsWith('_at')?'failed':'cancelled';
    if(field==='status')p.status='succeeded';
    else if(Array.isArray(p[field]))p[field].push({id:field});
    else p[field]=field==='refund_status'?'succeeded':iso(Date.now());
    let reads=0;
    f.flags.beforePaymentRead=async id=>{if(id===p.payment_id)reads++;};
    t.mock.timers.tick(26*3600000);
    await f.service.tick();
    assert.equal(reads,1);
    if(field==='status')p.status=session.payment_status;
    else if(Array.isArray(p[field]))p[field]=[];
    else delete p[field];
    const service=await f.init();
    for(let i=0;i<2;i++){
      t.mock.timers.tick(3600001);
      await service.tick();
    }
    const status=await service.creditStatus(buyer);
    assert.ok(reads>1);
    assert.equal(status.review,true);
    assert.equal(status.offer,false);
    assert.equal(status.available,false);
    const {creditCommitments}=await import('../../apps/ai-pilot/commercial/credit-usage.mjs');
    assert.deepEqual(creditCommitments({get:f.get},Date.now()),{pending:8000000,paid:0});
    assert.equal(f.get('SELECT count(*) n FROM credit_lots').n,0);
    assert.equal(f.sessions.size,2);
    if(field==='paid_at'||field==='disputes'){
      p.status=session.payment_status='succeeded';
      const delivery=f.delivery(p);
      assert.equal(await service.hook(...delivery),202);
      assert.equal(await service.hook(...delivery),202);
      assert.equal(f.get('SELECT count(*) n FROM credit_lots').n,field==='paid_at'?1:0);
      assert.equal((await service.creditStatus(buyer)).available,field==='paid_at');
    }
  });
}

for(const mismatch of ['owner','amount'])test('contradictory credit failure requires matching '+mismatch,async t=>{
  const f=await fixture(t);
  await f.activate();
  const session=f.session(await f.service.creditCheckout(buyer,purchase()));
  const p=f.pay(session);
  p.status=session.payment_status='failed';
  p.paid_at=iso(Date.now());
  const total=p.total_amount;
  if(mismatch==='owner')p.customer.email=other.email;
  else p.total_amount++;
  t.mock.timers.tick(26*3600000);
  await f.service.tick();
  assert.equal(f.get('SELECT count(*) n FROM credit_notices WHERE payment=?',p.payment_id).n,0);
  assert.equal(f.get('SELECT state FROM credit_orders').state,'pending');
  p.customer.email=buyer.email;
  p.total_amount=total;
  delete p.paid_at;
  t.mock.timers.tick(3600001);
  await (await f.init()).tick();
  assert.equal(f.get('SELECT state FROM credit_orders').state,'expired');
  assert.equal(f.get('SELECT count(*) n FROM credit_lots').n,0);
});

test('rejected cap PATCH on a verified payment recovers once after retry time across restart',async t=>{
  const f=await fixture(t);
  await f.activate();
  f.flags.capAttempts=[];
  const session=f.session(await f.service.creditCheckout(buyer,purchase()));
  assert.equal(await f.service.hook(...f.delivery(f.pay(session))),202);
  assert.equal((await f.service.status(buyer)).ready,false);
  const next=await f.init();
  t.mock.timers.tick(119999);
  await next.tick();
  assert.equal((await next.status(buyer)).ready,false);
  assert.equal(f.flags.capAttempts.length,1);
  t.mock.timers.tick(1);
  await next.tick();
  const status=await next.status(buyer);
  assert.equal(status.ready,true);
  assert.equal(status.creditAvailable,true);
  assert.equal(f.get('SELECT count(*) n FROM credit_lots').n,1);
  assert.equal(f.sessions.size,2);
  assert.equal(f.or.keys[0].limit,16);
  assert.deepEqual(f.flags.capAttempts,[{route:'keys/'+f.or.keys[0].hash,limit:16},{route:'keys/'+f.or.keys[0].hash,limit:16}]);
});

for(const related of [false,true])test('credit expiry waits for ID-only attribution after 36h, related='+related,async t=>{
  const f=await fixture(t);
  await f.activate();
  const session=f.session(await f.service.creditCheckout(buyer,purchase()));
  session.expires_at=iso(Date.now()+36*3600000);
  const plan=commercialPlans[0];
  const target=related?session:f.session(await f.service.checkout(other,plan.id,
    {agree:true,revision:managedTermsRevision,language:'en',cents:plan.amount}));
  const payment=f.pay(target);
  target.payment_id=target.payment_status=null;
  f.flags.beforePaymentRead=async id=>{if(id===payment.payment_id)throw Error('unavailable');};
  assert.equal(await f.service.hook(...f.delivery({payment_id:payment.payment_id})),202);
  f.ledger.db.exec('UPDATE credit_orders SET attempts=36');
  t.mock.timers.tick(36*3600000);
  await f.service.tick();
  assert.equal(f.get('SELECT state FROM credit_orders').state,'pending');
  assert.equal(f.get('SELECT count(*) n FROM credit_notices WHERE orderId IS NULL').n,1);
  const service=await f.init();
  f.flags.beforePaymentRead=null;
  t.mock.timers.tick(3600001);
  await service.tick();
  assert.equal(f.get('SELECT count(*) n FROM credit_notices WHERE orderId IS NULL').n,0);
  assert.equal(f.get('SELECT state FROM credit_orders').state,related?'pending':'expired');
  assert.equal((await service.creditStatus(buyer)).offer,!related);
  if(related){
    Object.assign(session,{payment_id:payment.payment_id,payment_status:'succeeded'});
    t.mock.timers.tick(3600001);
    await service.tick();
    assert.equal(f.get('SELECT state FROM credit_orders').state,'paid');
    assert.equal(f.get('SELECT count(*) n FROM credit_lots').n,1);
  }
});
