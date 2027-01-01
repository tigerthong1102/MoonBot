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
    if (path.startsWith('/payments/')) return Response.json(receipts.get(key));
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
  assert.equal(session.body.feature_flags.allow_customer_editing_email,false);
  assert.equal(session.body.feature_flags.allow_tax_id,true);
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
