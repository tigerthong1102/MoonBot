import {chatBinding} from './chat-binding.mjs';
import {planForUser} from './app-plan.mjs';
import {customerForAccount,routes} from './customer.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHmac } from 'node:crypto';
import { Ledger } from '../../apps/ai-pilot/ledger.mjs';
import { inferenceFixture, routeFixture } from '../../apps/ai-pilot/commercial/inference-fixture.mjs';
import { managedTermsRevision } from '../../apps/ai-pilot/commercial/managed-terms.mjs';
import { commercialPlans } from '../../apps/ai-pilot/commercial/catalog.mjs';
import { dodoEvents } from '../../apps/ai-pilot/commercial/billing-provider.mjs';
import { periods } from '../../apps/ai-pilot/commercial/periods.mjs';
import { heldExposure } from '../../apps/ai-pilot/commercial/cost-risk.mjs';
import { upgradePrice } from '../../apps/ai-pilot/commercial/upgrade-pricing.mjs';
import { applyPaidUpgrade } from '../../apps/ai-pilot/commercial/upgrade-allowance.mjs';
import { monthlyService } from './monthly-core.mjs';

const hour = 3600000;
const month = 30*24*hour;
const iso = time => new Date(time).toISOString();
const user = id => ({id,email:id+'@example.test',emailVerified:true});
const buyer = user('buyer');
const terms = plan => ({agree:true,revision:managedTermsRevision,language:'en',cents:plan.amount});
const bound=(s,u=buyer,via='native')=>({chatVia:via,chatScope:chatBinding(via,u.id,s.periodTag)});
const starter = commercialPlans[0];
const ultra = commercialPlans.at(-1);

async function fixture(t,overrides={}) {
  const ledger = new Ledger(':memory:');
  t.after(() => ledger.db.close());
  const or = inferenceFixture();
  or.s.db.close();
  or.options.limit = 3000;
  or.options.credits.total_credits = 3000;
  const {workspace,guardrail,managedModels} = or.config;
  const merchant = {
    environment:'live',billingProvider:'dodo',origin:'https://billing.startupbot.ai',
    admin:'admin',liveAccess:'verified',accounts:'https://accounts.example.test',
    dodo:{businessId:'bus_fixture',webhookId:'whk_fixture',
      products:Object.fromEntries(commercialPlans.map(p => [p.id,'pdt_'+p.id]))},
  };
  const router = {workspace,guardrail,managedModels,
    liveFunding:{workspace,ceilingMicros:3000*1e6,reserveMicros:1e6}};
  const signing = randomBytes(32);
  const env = {
    MONTHLY_BUSINESS_ID:'bus_fixture', MONTHLY_CONFIG:JSON.stringify({merchant,router}),
    DODO_RUNTIME:'dodo_live_fixture', DODO_SIGNING:'whsec_'+signing.toString('base64'),
    MONTHLY_OR_MANAGER:'fixture',MONTHLY_OR_READ:'fixture-read',MONTHLY_SEAL:randomBytes(32).toString('base64'),
    MONTHLY_ENROLL:'open',PASS_PRODUCT:'pdt_pass',...overrides,
  };
  const subscriptions = new Map(), payments = new Map(), sessions = new Map();
  const calls = [], alarms = [], flags = {};
  const base = {currency:'USD',payment_frequency_interval:'Month',payment_frequency_count:1,
    subscription_period_count:20,subscription_period_interval:'Year',tax_inclusive:false};
  const send = Response.json.bind(Response);
  async function transport(url,init) {
    const u = new URL(url);
    assert.equal(init.redirect,'manual');
    const data = init.body && JSON.parse(init.body);
    const token = init.headers.Authorization?.slice(7);
    if (u.origin === 'https://openrouter.ai') {
      const path = u.pathname.slice('/api/v1/'.length)+u.search;
      if (path === 'credits') assert.equal(token,'fixture-read');
      const r = await or.api(path,token,data,init.method);
      return r instanceof Response ? r : send(r);
    }
    assert.equal(u.origin,'https://live.dodopayments.com');
    assert.equal(token,env.DODO_RUNTIME);
    const path = u.pathname;
    calls.push(path);
    if (path === flags.limited) return send({error:'throttled'},{status:429,headers:{'Retry-After':'120'}});
    if (path === '/webhooks/whk_fixture') return send({id:'whk_fixture',
      url:merchant.origin+'/webhooks/dodo',disabled:false,filter_types:flags.events??dodoEvents});
    if (path === '/webhooks/whk_fixture/secret') return send({secret:env.DODO_SIGNING});
    if (path === '/brands/bus_fixture/policies') return send({
      brand_id:flags.policyBrand??'bus_fixture',
      policies:{terms_of_service:'https://startupbot.ai/en/terms/',privacy_policy:'https://startupbot.ai/en/privacy/',
        ...flags.policy},
    },{status:flags.policyStatus??200});
    if (path.startsWith('/products/')) {
      const product = path.slice(10);
      if (product===env.PASS_PRODUCT || product===env.PRO_PRODUCT)
        return send({product_id:product,business_id:'bus_fixture',is_recurring:false,
          price:{type:'one_time_price',currency:'USD',price:50,tax_inclusive:product===env.PASS_PRODUCT},
          ...flags.passOffer});
      const p = commercialPlans.find(x => 'pdt_'+x.id === product);
      assert.ok(p);
      return send({product_id:product,business_id:'bus_fixture',is_recurring:true,is_archived:false,
        brand_id:flags.productBrand??'bus_fixture',
        metadata:{plan:p.id},price:{...base,type:'recurring_price',price:p.amount+(flags.drift??0)}});
    }
    if (path === '/checkouts') {
      const id = 'cks_'+(sessions.size+1);
      assert.equal(init.headers['Idempotency-Key'],data.metadata.order);
      assert.equal(data.return_url,merchant.origin+'/?checkout=returned');
      assert.equal(data.feature_flags.single_page,true);
      assert.equal(data.feature_flags.allow_customer_editing_business_name,true);
      assert.equal(data.feature_flags.allow_customer_editing_tax_id,true);
      assert.equal(data.minimal_address,false);
      assert.equal(data.feature_flags.allow_customer_editing_email,false);
      assert.equal(data.feature_flags.allow_tax_id,true);
      assert.equal(data.feature_flags.require_tax_id,false);
      const checkout_url = 'https://checkout.dodopayments.com/session/'+id;
      sessions.set(id,{id,created_at:iso(Date.now()),payment_id:null,payment_status:null,data,checkout_url});
      if (flags.lost) throw Error('timeout');
      return send({session_id:id,checkout_url});
    }
    if (path.startsWith('/checkouts/') && path.endsWith('/expire')) {
      const session=sessions.get(path.split('/')[2]);
      assert.equal(init.method,'POST');
      assert.equal(init.headers['Idempotency-Key'],'expire-'+session.data.metadata.order);
      session.expires_at=iso(Date.now()-1);
      const result={...session};
      if(flags.expiring)await flags.expiring(session,result);
      return send(result);
    }
    if (path.startsWith('/checkouts/')) return send(sessions.get(path.split('/')[2]));
    if (path.startsWith('/payments/')) {
      const reply=send(payments.get(path.split('/')[2]));
      await flags.onPaymentResponse?.(path);
      return reply;
    }
    if (path.startsWith('/subscriptions/')) {
      const reply=send(subscriptions.get(path.split('/')[2]));
      await flags.onSubResponse?.(path);
      return reply;
    }
    throw Error('unexpected_fixture_request');
  }
  function pay(session, renewal=false) {
    const {id,data} = session;
    const product_id = data.product_cart[0].product_id;
    const plan = commercialPlans.find(p => merchant.dodo.products[p.id] === product_id);
    const payment_id = 'pay_'+(payments.size+1);
    const subscription_id = 'sub_'+id;
    const previous = subscriptions.get(subscription_id);
    const start = renewal ? Date.parse(previous.next_billing_date) : Date.now()-1000;
    const customer = {customer_id:'cus_'+id,email:data.customer.email};
    subscriptions.set(subscription_id,{...base,subscription_id,product_id,customer,
      quantity:1,status:'active',recurring_pre_tax_amount:plan.amount,cancel_at_next_billing_date:false,
      previous_billing_date:iso(start),next_billing_date:iso(start+month),metadata:data.metadata});
    const p = {payment_id,subscription_id,subscription_ids:[subscription_id],customer,business_id:'bus_fixture',
      charge_type:renewal?'renewal':'new',status:'succeeded',currency:'USD',tax:50,total_amount:plan.amount+50,
      ...(renewal ? {} : {checkout_session_id:id,metadata:data.metadata}),
      service_periods:[{subscription_id,starts_at:iso(start),ends_at:iso(start+month),proration_factor:'1'}],
      refunds:[],disputes:[],is_multi_subscription:false,includes_usage:false};
    payments.set(payment_id,p);
    if (!renewal) Object.assign(session,{payment_id,payment_status:'succeeded'});
    return p;
  }
  function delivery(type,data,id=randomUUID()) {
    const raw = Buffer.from(JSON.stringify({type,data,business_id:'bus_fixture',timestamp:iso(Date.now())}));
    const time = String(Math.floor(Date.now()/1000));
    const sig = createHmac('sha256',signing).update(id+'.'+time+'.').update(raw).digest('base64');
    return [raw,{'webhook-id':id,'webhook-timestamp':time,'webhook-signature':'v1,'+sig}];
  }
  const init = () => monthlyService(ledger,env,async when => { alarms.push(when); },transport);
  const service = await init();
  const event = async (type,data) => {
    assert.equal(await service.hook(...delivery(type,data)),202);
    await service.tick();
  };
  async function purchase(who=buyer,p=starter) {
    const {url} = await service.checkout(who,p.id,terms(p));
    return sessions.get(url.split('/').at(-1));
  }
  const query = (q,...args) => ledger.db.prepare(q).get(...args);
  return {service,env,or,ledger,init,query,merchant,router,calls,flags,sessions,payments,subscriptions,alarms,delivery,event,purchase,pay,transport};
}

for (const plan of commercialPlans) test('monthly '+plan.id+' bills once, activates exactly one bounded key and meters chat',async t => {
  const f = await fixture(t);
  const {service,or} = f;
  const session = await f.purchase(buyer,plan);
  assert.equal(await f.purchase(buyer,plan),session);
  assert.equal(session.data.product_cart[0].product_id,'pdt_'+plan.id);
  assert.equal(f.sessions.size,1);
  assert.equal(or.keys.length,0);
  assert.equal((await service.status(buyer)).ready,false);
  assert.equal(service.receipt(buyer),null);
  const payment = f.pay(session);
  const event = f.delivery('payment.succeeded',{payment_id:payment.payment_id});
  assert.equal(await service.hook(...event),202);
  assert.equal(await service.hook(...event),202);
  assert.equal(or.keys.length,0);
  await service.tick();
  await f.event('payment.succeeded',{payment_id:payment.payment_id});
  assert.equal(or.keys.length,1);
  assert.equal(or.keys[0].limit,plan.allowance/1e6);
  assert.equal(or.keys[0].limit_reset,null);
  assert.equal(or.keys[0].policy,f.router.guardrail);
  const status = await service.status(buyer);
  assert.equal(status.ready,true);
  assert.equal(status.plan,plan.id);
  assert.equal(status.remaining,100);
  assert.equal(status.renew,true);
  assert.equal(status.autoRenew,true);
  assert.equal(status.ends,Date.parse(or.keys[0].expires_at));
  assert.equal(service.receipt(buyer).paymentId,payment.payment_id);
  assert.equal(service.receipt(buyer).tax,50);
  assert.equal(service.receipt(user('other')),null);
  assert.equal((await service.status(user('other'))).ready,false);
  assert.doesNotMatch(JSON.stringify(status),/pay_|cus_|sub_|fixture-secret|sealed|workspace|orderId/);
  const input = {...bound(status),id:randomUUID(),model:status.defaultModel,text:'Hello'};
  await assert.rejects(service.draft(user('other'),input),/inactive/);
  const answer = await service.draft(buyer,input);
  assert.equal(answer.reply,'Draft');
  await assert.rejects(service.draft(buyer,input),/work_changed/);
  assert.equal(or.calls.length,1);
  assert.ok((await service.status(buyer)).remaining<100);
  assert.equal((await f.init()).receipt(buyer).paymentId,payment.payment_id);
});

test('public registration, funding, account ownership and consent fail closed before checkout',async t => {
  const f = await fixture(t);
  f.env.MONTHLY_ENROLL = 'closed';
  await assert.rejects(f.purchase(),/monthly_closed/);
  f.env.MONTHLY_ENROLL = 'open';
  await assert.rejects(f.purchase({...buyer,emailVerified:false}),/identity/);
  await assert.rejects(f.purchase(user('admin')),/monthly_closed/);
  await assert.rejects(f.service.checkout(buyer,'plus',terms(starter)),/monthly_confirmation/);
  await assert.rejects(f.service.checkout(buyer,'pass50',terms(starter)),/monthly_confirmation/);
  await assert.rejects(f.service.checkout(buyer,'starter',{...terms(starter),agree:false}),/monthly_confirmation/);
  f.flags.drift = 1;
  await assert.rejects(f.purchase(),/price_review/);
  f.flags.drift = 0;
  f.flags.events = ['payment.succeeded'];
  await assert.rejects(f.purchase(),/dodo_webhook_config/);
  delete f.flags.events;
  f.or.options.credits.total_credits = 16.99;
  await assert.rejects(f.purchase(),/funding_low/);
  assert.equal(f.sessions.size,0);
  assert.equal(f.query('SELECT count(*) n FROM orders').n,0);
  f.env.MONTHLY_BUSINESS_ID = 'bus_other';
  await assert.rejects(f.init(),/monthly_configuration/);
});

test('one aggregate authority prevents concurrent buyers overpromising the same balance',async t => {
  const f = await fixture(t);
  f.or.options.credits.total_credits = 17;
  const orders = await Promise.allSettled([f.purchase(),f.purchase(user('other'))]);
  assert.equal(orders.filter(r => r.status === 'fulfilled').length,1);
  assert.equal(f.sessions.size,1);
  assert.equal(f.query('SELECT count(*) n FROM orders').n,1);
});

test('abandoned checkout expires after provider reread, unknown checkout stays held across restart',async t => {
  const f = await fixture(t);
  let now = Date.now();
  t.mock.method(Date,'now',() => now);
  const session = await f.purchase(buyer,ultra);
  now += 27*hour;
  session.payment_id='pay_processing';
  session.payment_status='processing';
  await f.service.tick();
  assert.equal((await f.service.status(buyer)).pending,true);
  session.payment_id=session.payment_status=null;
  now += 2*hour;
  await f.service.tick();
  assert.equal((await f.service.status(buyer)).pending,true);
  assert.equal(f.query("SELECT count(*) n FROM orders WHERE state='expired'").n,0);
  Object.assign(session,{payment_id:'pay_processing',payment_status:'failed'});
  now += 2*hour;
  await f.service.tick();
  assert.equal((await f.service.status(buyer)).pending,false);
  assert.equal(f.query("SELECT count(*) n FROM orders WHERE state='expired'").n,1);
  f.flags.lost = true;
  await assert.rejects(f.purchase(),/dodo_unavailable/);
  await assert.rejects((await f.init()).checkout(buyer,'starter',terms(starter)),/checkout_in_review/);
  assert.equal(f.sessions.size,2);
});

for (const path of ['alarm','status','resume']) test('a signed payment survives stale checkout expiry via '+path,async t=>{
  const f=await fixture(t);
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const session=await f.purchase();
  now+=23*hour;
  const payment=f.pay(session);
  session.payment_id=session.payment_status=null;
  now+=3*hour;
  const event=f.delivery('payment.succeeded',payment);
  assert.equal(await f.service.hook(...event),202);
  const service=await f.init();
  if(path==='status')await service.status(buyer);
  if(path==='resume')await assert.rejects(service.checkout(buyer,starter.id,terms(starter)));
  await service.tick();
  assert.equal(f.query('SELECT retired FROM ai_contracts WHERE orderId=?',payment.metadata.order).retired,0);
  Object.assign(session,{payment_id:payment.payment_id,payment_status:'succeeded'});
  assert.equal(await service.hook(...event),202);
  now+=120000;
  await service.tick();
  const state=await service.status(buyer);
  assert.equal(state.ready,true);
  assert.equal(service.receipt(buyer).paymentId,payment.payment_id);
  assert.equal(service.receipt(user('other')),null);
  await assert.rejects(service.checkout(buyer,starter.id,terms(starter)),/checkout_in_review/);
  assert.equal(f.sessions.size,1);
  assert.equal(f.query('SELECT count(*) n FROM grants').n,1);
  assert.equal(f.or.keys.length,1);
});

test('monthly keys rotate on contiguous paid renewals. Stopping renewal preserves current access. Refund freezes.',async t => {
  const f = await fixture(t);
  let now = Date.now();
  t.mock.method(Date,'now',() => now);
  const session = await f.purchase();
  const initial = f.pay(session);
  await f.event('payment.succeeded',initial);
  const prior = f.or.keys[0];
  now += month;
  const renewal = f.pay(session,true);
  await f.event('subscription.renewed',{subscription_id:renewal.subscription_id,payment_id:renewal.payment_id});
  await f.event('payment.succeeded',renewal);
  assert.equal(f.or.keys.length,2);
  assert.notEqual(f.or.keys[1].hash,prior.hash);
  assert.equal(prior.disabled,true);
  assert.equal(f.service.receipt(buyer).paymentId,renewal.payment_id);
  const sub = f.subscriptions.get(renewal.subscription_id);
  sub.cancel_at_next_billing_date = true;
  await f.event('subscription.updated',sub);
  const status = await f.service.status(buyer);
  assert.equal(status.renew,false);
  assert.equal(status.autoRenew,false);
  assert.equal(status.ready,true);
  await f.event('refund.succeeded',{payment_id:renewal.payment_id});
  assert.equal(f.service.receipt(buyer),null);
  assert.equal(f.or.keys[1].disabled,true);
  assert.equal((await f.service.status(buyer)).ready,false);
});

test('Dodo 429 delays duplicate payment reads and competing checkout traffic across restarts',async t => {
  const f = await fixture(t);
  let now = Date.now();
  t.mock.method(Date,'now',() => now);
  const payment = f.pay(await f.purchase());
  f.flags.limited = '/payments/'+payment.payment_id;
  await f.event('payment.succeeded',payment);
  assert.equal(f.query("SELECT nextAt FROM hosted_events WHERE state='queued'").nextAt,now+120000);
  assert.equal(f.or.keys.length,0);
  const reads = f.calls.length;
  const restarted = await f.init();
  now += 90000;
  delete f.flags.limited;
  assert.equal(await restarted.hook(...f.delivery('payment.succeeded',payment)),202);
  assert.equal(await restarted.tick(),now+30000);
  assert.equal((await restarted.status(buyer)).retryAfter,30);
  assert.deepEqual(await restarted.checkout(user('other'),starter.id,terms(starter)),{retryAfter:30});
  assert.equal(f.calls.length,reads);
  assert.equal(f.or.keys.length,0);
  now += 30000;
  await restarted.tick();
  assert.equal((await restarted.status(buyer)).ready,true);
  assert.equal(f.or.keys.length,1);
  assert.equal(f.calls.filter(p => p === '/payments/'+payment.payment_id).length,2);
});

test('a Dodo cooldown still permits signed refunds and disables a previously activated key',async t => {
  const f = await fixture(t);
  const prior = f.pay(await f.purchase());
  await f.event('payment.succeeded',prior);
  assert.equal((await f.service.status(buyer)).ready,true);
  f.flags.limited = '/products/pdt_starter';
  const interrupted = await f.service.checkout(user('other'),starter.id,terms(starter));
  assert.ok(interrupted.retryAfter > 0 && interrupted.retryAfter <= 120);
  const reads = f.calls.length;
  await f.event('refund.succeeded',{payment_id:prior.payment_id});
  assert.equal(f.or.keys[0].disabled,true);
  assert.equal(f.calls.length,reads);
  assert.equal((await f.service.status(buyer)).ready,false);
  assert.equal(f.service.receipt(buyer),null);
});

test('expired funding before dispatch releases the unsent order across restart',async t=>{
  const f=await fixture(t);
  let now=Date.now(),reads=0,delayed=false;
  t.mock.method(Date,'now',()=>now);
  const service=await monthlyService(f.ledger,f.env,async()=>{},async(url,init)=>{
    const result=await f.transport(url,init);
    const path=new URL(url).pathname;
    if(path.endsWith('/budgets/lifetime') || path.endsWith('/credits')) now+=10000;
    if(path==='/products/pdt_starter' && ++reads===2) now+=9999;
    return result;
  });
  const tx=f.ledger.tx.bind(f.ledger);
  t.mock.method(f.ledger,'tx',work=>{
    const result=tx(work);
    if(!delayed && f.query('SELECT 1 FROM hosted_orders WHERE session IS NULL')){
      delayed=true;
      now+=2;
    }
    return result;
  });
  await assert.rejects(service.checkout(buyer,starter.id,terms(starter)),/dodo_unavailable/);
  assert.equal(f.calls.filter(path=>path==='/checkouts').length,0);
  assert.equal(f.query('SELECT count(*) n FROM monthly_pending').n,0);
  const prior=f.query('SELECT id,state FROM orders WHERE owner=?',buyer.id);
  assert.equal(prior.state,'expired');
  assert.equal(f.query('SELECT retired FROM ai_contracts WHERE orderId=?',prior.id).retired,1);
  const fresh=await f.init();
  const {url}=await fresh.checkout(buyer,starter.id,terms(starter));
  const session=f.sessions.get(url.split('/').at(-1));
  assert.notEqual(session.data.metadata.order,prior.id);
  assert.equal(f.calls.filter(path=>path==='/checkouts').length,1);
});

test('a limited checkout POST stays in review and never offers a second purchase',async t => {
  const f = await fixture(t);
  let now = Date.now();
  t.mock.method(Date,'now',() => now);
  f.flags.limited = '/checkouts';
  assert.deepEqual(await f.service.checkout(buyer,starter.id,terms(starter)),{retryAfter:120});
  const restarted = await f.init();
  now += 125000;
  delete f.flags.limited;
  await restarted.tick();
  const current = await restarted.status(buyer);
  assert.equal(current.pending,true);
  assert.equal(current.review,true);
  assert.equal(current.ready,false);
  assert.equal(current.retryAfter,0);
  await assert.rejects(restarted.checkout(buyer,starter.id,terms(starter)),/checkout_in_review/);
  assert.equal(f.calls.filter(p => p === '/checkouts').length,1);
});

test('a limited checkout status read defers payment discovery without losing the order',async t => {
  const f = await fixture(t);
  let now = Date.now();
  t.mock.method(Date,'now',() => now);
  const session = await f.purchase();
  f.flags.limited = '/checkouts/'+session.id;
  now += 16000;
  assert.equal(await f.service.tick(),now+120000);
  assert.equal(f.query('SELECT nextAt FROM monthly_pending').nextAt,now+120000);
  delete f.flags.limited;
  f.pay(session);
  now += 119999;
  const restarted = await f.init();
  assert.equal((await restarted.status(buyer)).retryAfter,1);
  assert.equal(f.calls.filter(p => p === '/checkouts/'+session.id).length,1);
  now++;
  await restarted.tick();
  assert.equal((await restarted.status(buyer)).ready,true);
  assert.equal(f.sessions.size,1);
});

test('a monthly invoice uses the actual upgrade charge instead of the first product price',async t => {
  const f = await fixture(t);
  const p = f.pay(await f.purchase());
  await f.event('payment.succeeded',p);
  const s = periods(f.ledger,'live',{commercial:true,followWorkspace:true});
  const prior = s.current(buyer.id);
  const pro = commercialPlans.find(plan => plan.id === 'pro');
  const start = Date.now();
  const {amount} = upgradePrice(prior,starter,pro,start);
  applyPaidUpgrade(s,{grantId:prior.id,payment:'dodo:pay_upgrade',subscription:s.contract(buyer.id).subscription,
    plan:pro.id,amount,tax:71,start,end:start+month});
  const receipt = (await f.init()).receipt(buyer);
  assert.equal(receipt.paymentId,'pay_upgrade');
  assert.equal(receipt.plan,pro.id);
  assert.notEqual(amount,starter.amount);
  assert.equal(receipt.cents,amount);
  assert.equal(receipt.tax,71);
});

test('verified legacy passes never enter the monthly payment queue',async t => {
  const f = await fixture(t);
  for (const kind of ['pass50','pro50'])
    await f.event('payment.succeeded',{payment_id:'pay_'+kind,metadata:{kind}});
  assert.equal(f.query('SELECT count(*) n FROM hosted_events').n,0);
  assert.equal(f.calls.length,0);
  assert.equal(f.or.keys.length,0);
});

test('signed notification, order and amount are independent checks. Readback repairs a missing callback.', async t => {
  const f = await fixture(t);
  let now = Date.now();
  t.mock.method(Date,'now',() => now);
  const session = await f.purchase();
  const p = f.pay(session);
  const [raw,headers] = f.delivery('payment.succeeded',p);
  assert.equal(await f.service.hook(Buffer.concat([raw,Buffer.from(' ')]),headers),401);
  p.total_amount++;
  await f.event('payment.succeeded',p);
  assert.equal(f.or.keys.length,0);
  p.total_amount--;
  now += 30000;
  await f.service.tick();
  assert.equal(f.or.keys.length,1);
  assert.ok(f.calls.includes('/checkouts/'+session.id));
});

test('missing AI credentials cannot trigger checkout, inference or activation, signed events still persist', async t => {
  const f = await fixture(t,{MONTHLY_OR_MANAGER:undefined});
  await assert.rejects(f.purchase(),/monthly_closed/);
  await f.event('dispute.opened',{payment_id:'pay_pending'});
  assert.equal(f.query('SELECT count(*) n FROM ai_adjustment_holds').n,1);
  assert.equal(f.or.keys.length,0);
});

for(const state of ['ready','assigning','disabling'])test('expired monthly '+state+' key keeps a wake-up without AI credentials',async t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const f=await fixture(t);
  await f.event('payment.succeeded',f.pay(await f.purchase()));
  f.ledger.db.prepare('UPDATE ai_keys SET state=?').run(state);
  now+=month;
  const manager=f.env.MONTHLY_OR_MANAGER;
  delete f.env.MONTHLY_OR_MANAGER;
  const offline=await f.init();
  assert.equal(await offline.tick(),now+15*60000);
  assert.equal(f.or.keys[0].disabled,false);
  now+=15*60000;
  f.env.MONTHLY_OR_MANAGER=manager;
  assert.equal(await (await f.init()).tick(),null);
  assert.equal(f.or.keys[0].disabled,true);
  assert.equal(f.or.keys.length,1);
  delete f.env.MONTHLY_OR_MANAGER;
  assert.equal(await (await f.init()).tick(),null);
});

for(const exhausted of [false,true])test('expired monthly receipt without AI credentials '+
  (exhausted?'stops waking after eight attempts':'retains a wake-up without replaying inference'),async t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const f=await fixture(t);
  await f.event('payment.succeeded',f.pay(await f.purchase()));
  const status=await f.service.status(buyer);
  const api=f.or.api;
  f.or.api=async(path,...args)=>{
    if(path.startsWith('generation?'))throw Error('receipt unavailable');
    return api(path,...args);
  };
  const result=await f.service.draft(buyer,{...bound(status),id:randomUUID(),model:status.defaultModel,text:'paid'});
  assert.equal(result.settling,true);
  now+=month;
  await f.service.tick();
  assert.equal(f.or.keys[0].disabled,true);
  const manager=f.env.MONTHLY_OR_MANAGER;
  delete f.env.MONTHLY_OR_MANAGER;
  const offline=await f.init();
  assert.equal(f.query('SELECT attempts FROM ai_retries').attempts,1);
  assert.equal(f.query('SELECT state FROM requests').state,'held');
  if(exhausted){
    f.ledger.db.exec('UPDATE ai_retries SET attempts=8');
    assert.equal(await offline.tick(),null);
    assert.equal(f.query('SELECT state FROM requests').state,'held');
    return;
  }
  assert.equal(await offline.tick(),now+15*60000);
  assert.equal(f.query('SELECT attempts FROM ai_retries').attempts,1);
  f.or.api=api;
  now+=15*60000;
  f.env.MONTHLY_OR_MANAGER=manager;
  assert.equal(await (await f.init()).tick(),null);
  assert.equal(f.query('SELECT state FROM requests').state,'settled');
  assert.equal(f.or.calls.length,1);
});

test('different buyers share one funding authority, use different keys and can stream a chat',async t => {
  const f = await fixture(t);
  const second = user('second');
  for (const person of [buyer,second]) {
    const session = await f.purchase(person);
    const p = f.pay(session);
    await f.event('payment.succeeded',p);
    const status = await f.service.status(person);
    let streamed = '';
    const result = await f.service.draft(person,{...bound(status,person),text:'next',id:randomUUID(),model:status.defaultModel,
      history:[{question:'first',answer:'yes'}]},delta => { streamed += delta; });
    assert.equal(streamed,'Hello!');
    assert.equal(result.reply,'Hello!');
    assert.equal(result.settling,false);
  }
  assert.equal(f.or.keys.length,2);
  assert.equal(f.or.calls.length,2);
  assert.notEqual(f.or.calls[0].key,f.or.calls[1].key);
  assert.notEqual(f.service.receipt(buyer).paymentId,f.service.receipt(second).paymentId);
});

test('lost key creation never retries a POST, cohort cannot reuse the private pass workspace',async t => {
  const f = await fixture(t);
  const session = await f.purchase();
  f.or.options.lost = true;
  await f.event('payment.succeeded',f.pay(session));
  await (await f.init()).tick();
  assert.equal(f.or.keys.length,1);
  const state = await f.service.status(buyer);
  assert.equal(state.review,true);
  assert.equal(state.ready,false);
  f.env.PRIVATE_CONFIG = JSON.stringify({router:f.router});
  await assert.rejects(f.init(),/monthly_configuration/);
});

test('frozen-before-success and a conflict on a webhook ID never issue a key',async t => {
  const f = await fixture(t);
  const p = f.pay(await f.purchase());
  const eventId = randomUUID();
  assert.equal(await f.service.hook(...f.delivery('dispute.opened',p,eventId)),202);
  assert.equal(await f.service.hook(...f.delivery('payment.succeeded',p,eventId)),409);
  await f.event('payment.succeeded',p);
  assert.equal(f.or.keys.length,0);
  assert.equal((await f.service.status(buyer)).ready,false);
  assert.equal(f.service.receipt(buyer),null);
});

if (process.env.MONTHLY_TEST_WRANGLER) test('workerd: SQLite DO, RPC, alarm and streamed chat',async t => {
  const {build} = await import('esbuild');
  const {realpathSync} = await import('node:fs');
  const {createRequire} = await import('node:module');
  const require = createRequire(realpathSync(process.env.MONTHLY_TEST_WRANGLER));
  const {Miniflare,Response:MockResponse,convertV4MiniflareOptions = value => value} = require('miniflare');
  const f = await fixture(t);
  const {outputFiles} = await build({
    stdin:{contents:`
      export {Monthly} from './monthly.mjs';
      import {routes} from './customer.mjs';
      import {planForUser} from './app-plan.mjs';
      export default {async fetch(request,env) {
        const {method,args,instance='monthly-v1'} = await request.json();
        const stub = env.MONTHLY.getByName(instance);
        try {
          const result = method==='chat' ?
            await planForUser(routes({...env,PRIVATE_CONFIG:'{}'}),...args) : await stub[method](...args);
          return result instanceof Response ? result : Response.json(result);
        } catch (e) {return Response.json({error:e.message},{status:503})}
      }}`,resolveDir:import.meta.dirname,loader:'js'},
    bundle:true,platform:'node',format:'esm',write:false,external:['cloudflare:workers'],
    alias:{'node:sqlite':import.meta.dirname+'/sql.mjs'},
    banner:{js:"import {Buffer} from 'node:buffer';"},
  });
  const mf = new Miniflare(convertV4MiniflareOptions({modules:true,script:outputFiles[0].text,compatibilityDate:'2026-08-11',
    compatibilityFlags:['nodejs_compat'],bindings:f.env,durableObjects:{MONTHLY:{className:'Monthly',useSQLite:true}},
    cf:false,
    outboundService:async req => {
      f.calls.push('mock:'+new URL(req.url).pathname);
      const init = {method:req.method,redirect:'manual',headers:{Authorization:req.headers.get('authorization'),
        'Idempotency-Key':req.headers.get('idempotency-key')},body:await req.text()||undefined};
      const reply = await f.transport(req.url,init).catch(error => {
        f.calls.push('fixture error: '+error.message);
        throw error;
      });
      return new MockResponse(await reply.arrayBuffer(),{status:reply.status,headers:Object.fromEntries(reply.headers)});
    },
  }));
  t.after(() => mf.dispose());
  const run = (method,args,instance) => mf.dispatchFetch('https://offline.test/',{
    method:'POST',body:JSON.stringify({method,args,instance})});
  const invoke = async (method,args) => {
    const response = await run(method,args);
    const result = await response.json();
    assert.equal(response.status,200,JSON.stringify({result,method,calls:f.calls}));
    return result;
  };
  assert.equal((await run('status',[buyer],'other-ledger')).status,503);
  const {url} = await invoke('checkout',[buyer,'starter',terms(starter)]);
  const session = f.sessions.get(url.split('/').at(-1));
  const p = f.pay(session);
  const [body,headers] = f.delivery('payment.succeeded',p);
  assert.equal(await invoke('hook',[[...body],headers]),202);
  let status;
  for(let i=0;i<30;i++){
    status = await invoke('status',[buyer]);
    if(status.ready) break;
    await new Promise(resolve => setTimeout(resolve,150));
  }
  assert.equal(status.ready,true,JSON.stringify(status));
  assert.equal((await invoke('receipt',[buyer])).paymentId,p.payment_id);
  const displayed = await invoke('chat',[buyer,'status',{},'native']);
  assert.match(displayed.chatScope,/^[a-f0-9]{64}$/);
  assert.equal(displayed.periodTag,undefined);
  const message={id:randomUUID(),text:'hello',stream:true,model:status.defaultModel};
  const stale = await run('chat',[buyer,'draft',{...message,chatScope:'0'.repeat(64)},'native']);
  assert.deepEqual(JSON.parse(await stale.text()),{error:'unavailable'});
  const stream = await run('chat',[buyer,'draft',{...message,chatScope:displayed.chatScope},'native']);
  const frames = (await stream.text()).trim().split('\n').map(line => JSON.parse(line));
  assert.ok(frames.at(-1).done,JSON.stringify(frames));
  assert.equal(frames.map(frame=> frame.text).join(''),'Hello!');
  f.flags.limited = '/products/pdt_starter';
  const another = [user('other'),'starter',terms(starter)];
  const first = await invoke('checkout',another);
  assert.ok(first.retryAfter > 0 && first.retryAfter <= 120);
  const reads = f.calls.length;
  const second = await invoke('checkout',another);
  assert.ok(second.retryAfter > 0 && second.retryAfter <= first.retryAfter);
  assert.equal(f.calls.length,reads);
});

test('first capture is bound to the original verified buyer email, independent of session and amount',async t => {
  const f = await fixture(t);
  const p = f.pay(await f.purchase());
  p.customer.email = 'another@example.test';
  await f.event('payment.succeeded',p);
  assert.equal(f.or.keys.length,0);
  assert.equal(f.service.receipt(buyer),null);
  assert.equal((await f.service.status(buyer)).ready,false);
});

test('expired funding cannot dispatch. A renewal-only shortfall preserves the current key.',async t => {
  const f = await fixture(t);
  const initial = f.pay(await f.purchase());
  await f.event('payment.succeeded',initial);
  const status = await f.service.status(buyer);
  const {defaultModel:model} = status;
  f.or.options.credits.total_credits = 10;
  await assert.rejects(f.purchase(user('blocked')),/renewal_shortfall|funding_low/);
  assert.equal((await f.service.draft(buyer,{...bound(status),id:randomUUID(),model,text:'paid'})).reply,'Draft');
  f.or.options.credits.total_credits = 0;
  await assert.rejects(f.service.draft(buyer,{...bound(status),id:randomUUID(),model,text:'stop'}),/funding_low/);
  assert.equal(f.or.calls.length,1);
});

async function monthlyAutoFixture(t,model='openai/gpt-6-luna') {
  const { reviewed }=await import('./pass-routes.mjs');
  const rule=reviewed.find(x=>x.id===model);
  const f=await fixture(t);
  delete f.router.managedModels;
  f.env.MONTHLY_CONFIG=JSON.stringify({merchant:f.merchant,router:f.router});
  const {id,pin,prompt,completion,input,tag,provider}=rule;
  const data={pricing:{prompt:String(prompt/1e6),completion:String(completion/1e6),input_cache_write:String(input/1e6)},
    supported_parameters:['max_tokens'],context_length:32000};
  const {options,calls}=f.or;
  options.policyModels=[pin];
  options.providers=[tag];
  options.rows=[{...data,id,canonical_slug:pin,architecture:{input_modalities:['text'],output_modalities:['text']}}];
  options.endpointFor=()=>({id,endpoints:[{...data,status:0,max_completion_tokens:8192,model_id:id,provider_name:provider,tag}]});
  options.receiptModel=pin;
  const api=f.or.api, reads=[];
  f.or.api=async (path,...args)=>{
    reads.push(path);
    const value=await api(path,...args);
    if(path.startsWith('generation?'))Object.assign(value.data,{native_tokens_prompt:40,native_tokens_completion:3});
    return value;
  };
  options.dispatch=async()=>({id:calls.at(-1).id,model:id,provider,
    usage:{cost:0.0000033,prompt_tokens:40,completion_tokens:3,total_tokens:43,is_byok:false},
    choices:[{finish_reason:'stop',message:{content:'Hello!'}}]});
  const service=await f.init();
  const pro=commercialPlans.find(p=>p.id==='pro');
  return {f,service,pro,options,calls,reads,id};
}

test('monthly checkout requires a live endpoint on the reviewed model and an allowed provider',async t=>{
  const {f,service,pro,options,id,reads}=await monthlyAutoFixture(t);
  const buy=()=>service.checkout(buyer,pro.id,terms(pro));
  const valid=options.providers;
  options.providers=['anthropic'];
  await assert.rejects(buy(),/model_unavailable/);
  options.providers=valid;
  options.endpointFor=()=>({id,endpoints:[]});
  await assert.rejects(buy(),/model_unavailable/);
  assert.ok(reads.includes('models/'+id+'/endpoints'));
  assert.equal(f.sessions.size,0);
  assert.equal(f.query('SELECT count(*) n FROM orders').n,0);
  assert.equal(f.or.keys.length,0);
});

test('an older endpoint response cannot undo a newer policy rejection',async t=>{
  const {f,service,pro,options}=await monthlyAutoFixture(t);
  const entered=Promise.withResolvers(), release=Promise.withResolvers();
  const api=f.or.api;
  f.or.api=async(path,...args)=>{
    const response=await api(path,...args);
    if(path.endsWith('/endpoints')){
      entered.resolve();
      await release.promise;
    }
    return response;
  };
  const previous=service.checkout(buyer,pro.id,terms(pro));
  await entered.promise;
  options.policyModels=[];
  try {
    await assert.rejects(service.checkout(user('other'),pro.id,terms(pro)),/policy_review/);
  } finally { release.resolve(); }
  await assert.rejects(previous,/model_unavailable/);
  assert.equal(f.sessions.size,0);
});

test('monthly preflight enforces the reviewed endpoint price even when the public list price is higher',async t=>{
  const {f,service,pro,options}=await monthlyAutoFixture(t,'deepseek/deepseek-v4.1-flash-1214');
  options.rows[0].pricing={prompt:'0.0000003',completion:'0.0000012'};
  const endpoint=options.endpointFor();
  endpoint.endpoints[0].pricing={prompt:'0.000000016',completion:'0.00000006'};
  options.endpointFor=()=>endpoint;
  const buy=()=>service.checkout(buyer,pro.id,terms(pro));
  await assert.rejects(buy(),/model_unavailable/);
  assert.equal(f.sessions.size,0);
  endpoint.endpoints[0].pricing.prompt='0.000000015';
  assert.ok((await buy()).url);
});

test('monthly preflight reads fresh policy, prices and endpoints even while status uses the catalogue cache',async t=>{
  const {f,service,pro,options,id,reads}=await monthlyAutoFixture(t);
  const {url}=await service.checkout(buyer,pro.id,terms(pro));
  const payment=f.pay(f.sessions.get(url.split('/').at(-1)));
  await service.hook(...f.delivery('payment.succeeded',payment));
  await service.tick();
  reads.length=0;
  for(let i=0;i<2;i++)assert.equal((await service.status(buyer)).ready,true);
  assert.deepEqual(reads,[]);
  const buy=()=>service.checkout(user('another'),pro.id,terms(pro));
  const models=options.policyModels, rows=options.rows;
  options.policyModels=[];
  await assert.rejects(buy(),/policy_review/);
  assert.equal((await service.status(buyer)).ready,false);
  options.policyModels=models;
  assert.equal((await service.status(buyer)).ready,true);
  options.rows=[];
  await assert.rejects(buy(),/model_unavailable/);
  options.rows=rows;
  assert.equal((await service.status(buyer)).ready,true);
  reads.length=0;
  options.endpointFor=()=>({id,endpoints:[]});
  await assert.rejects(buy(),/model_unavailable/);
  assert.ok(reads.some(path=>path.startsWith('guardrails/policies/model-availability/')));
  assert.ok(reads.includes('models'));
  assert.ok(reads.includes('models/'+id+'/endpoints'));
  assert.equal(f.sessions.size,1);
  assert.equal(f.or.keys.length,1);
  assert.equal(f.query('SELECT count(*) n FROM orders').n,1);
});

for (const mode of ['complete','lost-done','delivery-error','overrun'])
  test('manual monthly stream retains the final cost through '+mode,async t=>{
    let now=Date.now();
    t.mock.method(Date,'now',()=>now);
    const {f,service,pro,id,calls,options}=await monthlyAutoFixture(t);
    const {url}=await service.checkout(buyer,pro.id,terms(pro));
    const payment=f.pay(f.sessions.get(url.split('/').at(-1)));
    assert.equal(await service.hook(...f.delivery('payment.succeeded',payment)),202);
    await service.tick();
    const status=await service.status(buyer);
    const request={...bound(status),id:randomUUID(),text:'Hi',model:id};
    const cost=mode==='overrun'?1:0.0000033;
    options.receiptCost=0.000008;
    options.dispatch=async()=>{
      const frame={id:calls.at(-1).id,model:id,provider:'OpenAI',
        choices:[{delta:{content:'Yes.'},finish_reason:'stop'}],
        usage:{cost,prompt_tokens:40,completion_tokens:3,total_tokens:43,is_byok:false}};
      const done=mode==='complete'?'data: [DONE]\n\n':'';
      return new Response('data: '+JSON.stringify(frame)+'\n\n'+done,{headers:{'Content-Type':'text/event-stream'}});
    };
    const result=service.draft(buyer,request,()=>{if(mode==='delivery-error')throw Error('delivery_failed')});
    if(mode==='complete')assert.equal((await result).settling,true);
    else await assert.rejects(result,mode==='delivery-error'?/delivery_failed/:/incomplete_stream|pending_reconciliation/);
    const restarted=await f.init();
    now+=61000;
    await restarted.tick();
    const row=()=>f.query('SELECT state,cost FROM requests WHERE owner=? AND id=?',buyer.id,request.id);
    assert.equal(row().state,'held');
    assert.equal(f.query('SELECT reported FROM ai_evidence WHERE owner=? AND request=?',buyer.id,request.id).reported,
      mode==='overrun'?1000000:4);
    if(mode==='overrun')assert.equal(f.query("SELECT paused FROM ai_controls WHERE scope='inference'").paused,1);
    else {
      options.receiptCost=cost;
      now+=61000;
      await restarted.tick();
      await restarted.tick();
      assert.equal(row().state,'settled');
      assert.equal(row().cost,4);
      assert.equal(f.query('SELECT spent FROM grants WHERE owner=?',buyer.id).spent,4);
    }
    await assert.rejects(restarted.draft(buyer,request));
    assert.equal(calls.length,1);
  });

test('monthly Pro uses Auto with the paid period key and no duplicate charge on replay',async t=>{
  const {f,service,pro,id,calls}=await monthlyAutoFixture(t);
  const {url}=await service.checkout(buyer,pro.id,terms(pro));
  const payment=f.pay(f.sessions.get(url.split('/').at(-1)));
  await service.hook(...f.delivery('payment.succeeded',payment));
  await service.tick();
  const s=await service.status(buyer);
  assert.equal(s.ready,true,JSON.stringify(s));
  assert.equal(s.defaultModel,'openrouter/auto');
  assert.equal(s.attachments,true);
  assert.equal(s.images,false);
  assert.deepEqual(s.imageModels,[]);
  assert.equal(s.autoRenew,true);
  assert.equal(f.or.keys.length,1);
  assert.equal(f.or.keys[0].limit,40);
  const req={...bound(s),id:randomUUID(),text:'Hi',model:s.defaultModel};
  const result=await service.draft(buyer,req);
  assert.equal(result.reply,'Hello!');
  assert.equal(result.model,id);
  assert.equal(result.settling,false);
  assert.equal(calls[0].body.model,'openrouter/auto');
  await assert.rejects(service.draft(buyer,req));
  assert.equal(calls.length,1);
  assert.equal(f.query('SELECT spent FROM grants').spent,4);
});

for(const lost of [true,false]) test('monthly renewal preserves the previous hold without blocking a new turn after '+
  (lost?'an ambiguous dispatch':'eight failed receipt reads'),async t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const {f,service,pro,calls,options}=await monthlyAutoFixture(t);
  const {url}=await service.checkout(buyer,pro.id,terms(pro));
  const session=f.sessions.get(url.split('/').at(-1));
  const pay=async renewal=>{
    const payment=f.pay(session,renewal);
    await service.hook(...f.delivery('payment.succeeded',payment));
    await service.tick();
  };
  await pay(false);
  const request={...bound(await service.status(buyer)),id:randomUUID(),model:'openrouter/auto',text:'First'};
  const api=f.or.api,dispatch=options.dispatch;
  if(lost){
    options.dispatch=async()=>{throw Error('lost_dispatch')};
    await assert.rejects(service.draft(buyer,request),/lost_dispatch/);
    options.dispatch=dispatch;
  }else{
    f.or.api=async(path,...args)=>{
      if(path.startsWith('generation?'))throw Error('receipt_unavailable');
      return api(path,...args);
    };
    assert.equal((await service.draft(buyer,request)).settling,true);
  }
  assert.equal((await service.status(buyer)).receiptReview,false);
  const held=heldExposure({get:f.query});
  assert.ok(held>0);
  const before=f.query('SELECT id,spent FROM grants');
  assert.equal(before.spent,held);
  for(let i=0;i<8;i++){
    now+=2*hour;
    await service.tick();
  }
  f.or.api=api;
  assert.equal(f.query('SELECT coalesce(max(attempts),0) n FROM ai_retries').n,lost?0:8);
  const pending=await service.status(buyer);
  assert.equal(pending.receiptReview,true);
  assert.equal(pending.settling,true);
  assert.equal(pending.exhausted,false);
  await assert.rejects(service.draft(buyer,{...request,id:randomUUID()}),/pending_reconciliation/);
  assert.equal(calls.length,1);
  now+=month-16*hour;
  await pay(true);
  const renewed=await service.status(buyer);
  assert.equal(renewed.ready,true);
  assert.equal(renewed.remaining,100);
  assert.equal(renewed.receiptReview,false);
  assert.equal(renewed.settling,false);
  await assert.rejects(service.draft(buyer,request));
  assert.equal(calls.length,1);
  await assert.rejects(service.draft(buyer,{...request,id:randomUUID()}),/period_changed/);
  assert.equal(calls.length,1);
  const next=await service.draft(buyer,{...request,...bound(renewed),id:randomUUID(),text:'New period'});
  assert.equal(next.settling,false);
  assert.equal(calls.length,2);
  assert.equal(f.query('SELECT state FROM requests WHERE owner=? AND id=?',buyer.id,request.id).state,'held');
  assert.equal(f.query('SELECT spent FROM grants WHERE id=?',before.id).spent,held);
  assert.equal(heldExposure({get:f.query}),held);
  assert.equal(f.query('SELECT spent FROM grants WHERE id<>?',before.id).spent,4);
});

test('a refund status alone holds enrollment while the provider refund list catches up',async t=>{
  const f=await fixture(t);
  const payment=f.pay(await f.purchase());
  payment.refund_status='succeeded';
  await f.event('payment.succeeded',payment);
  const state=await f.service.status(buyer);
  assert.equal(state.ready,false);
  assert.equal(f.service.receipt(buyer),null);
  assert.equal(f.or.keys.length,0);
  assert.equal(f.query('SELECT count(*) n FROM grants').n,0);
});

test('a cooldown starting during the final product read retires only the unsent checkout',async t=>{
  const f=await fixture(t);
  let now=Date.now(),reads=0;
  t.mock.method(Date,'now',()=>now);
  const service=await monthlyService(f.ledger,f.env,async()=>{},async(url,init)=>{
    const result=await f.transport(url,init);
    if(new URL(url).pathname==='/products/pdt_starter' && ++reads===2){
      f.flags.limited='/webhooks/whk_fixture';
      assert.deepEqual(await service.checkout(user('other'),starter.id,terms(starter)),{retryAfter:120});
      delete f.flags.limited;
    }
    return result;
  });
  const posts=()=>f.calls.filter(path=>path==='/checkouts').length;
  assert.deepEqual(await service.checkout(buyer,starter.id,terms(starter)),{retryAfter:120});
  assert.equal(posts(),0);
  assert.equal(f.query('SELECT count(*) n FROM monthly_pending').n,0);
  const prior=f.query('SELECT id,state FROM orders WHERE owner=?',buyer.id);
  assert.equal(prior.state,'expired');
  assert.equal(f.query('SELECT retired FROM ai_contracts WHERE orderId=?',prior.id).retired,1);
  const restart=await f.init();
  now+=119000;
  assert.deepEqual(await restart.checkout(buyer,starter.id,terms(starter)),{retryAfter:1});
  assert.equal(posts(),0);
  now+=1000;
  const state=await restart.status(buyer);
  assert.equal(state.eligible,true);
  assert.equal(state.pending,false);
  const {url}=await restart.checkout(buyer,starter.id,terms(starter));
  const saved=f.sessions.get(url.split('/').at(-1));
  assert.notEqual(saved.data.metadata.order,prior.id);
  assert.equal(posts(),1);
  await restart.hook(...f.delivery('payment.succeeded',f.pay(saved)));
  await restart.tick();
  assert.equal((await restart.status(buyer)).ready,true);
  assert.equal(posts(),1);
});

test('the order screen checks available capacity without creating orders or asking Dodo for a preview',async t=>{
 const f=await fixture(t);
 const offer=async plan=>(await f.service.status(buyer,plan)).eligible;
 assert.equal(await offer('starter'),true);
 assert.equal(await offer('pro'),true);
 f.ledger.db.exec("UPDATE ai_controls SET paused=1 WHERE scope='checkout'");
 assert.equal(await offer('starter'),false);
 assert.equal(f.sessions.size,0);
 assert.deepEqual(f.calls,[]);
 const low=await fixture(t);
 low.or.options.credits.total_credits=20;
 assert.equal((await low.service.status(buyer,'starter')).eligible,true);
 assert.equal((await low.service.status(buyer,'pro')).eligible,false);
 assert.equal(low.sessions.size,0);
 assert.deepEqual(low.calls,[]);
});

test('a managed chat length limit is explicit with partial or empty text',async t=>{
 const f=await fixture(t);
 await f.event('payment.succeeded',f.pay(await f.purchase()));
 const model=(await f.service.status(buyer)).defaultModel;
 f.or.options.truncated=true;
 for(const reply of ['partial','']){
   f.or.options.reply=reply;
   const result=await f.service.draft(buyer,{...bound(await f.service.status(buyer)),id:randomUUID(),text:'hello',model});
   assert.equal(result.reply,reply);
   assert.equal(result.truncated,true);
   assert.equal(result.settling,false);
 }
});

const proPlan=commercialPlans.find(p=>p.id==='pro');
async function managementFixture(t,initial=starter){
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const f=await fixture(t);
  const session=await f.purchase(buyer,initial);
  const original=f.pay(session);
  await f.event('payment.succeeded',original);
  const sub=f.subscriptions.get(original.subscription_id);
  const path='/subscriptions/'+sub.subscription_id;
  const writes=[],requests=[],discounts=new Map(),tax=125;
  const send=Response.json.bind(Response);
  async function transport(url,init){
    const u=new URL(url),p=u.pathname;
    if(u.origin!=='https://live.dodopayments.com')return f.transport(url,init);
    if(init.method==='GET'){
      if(p===path)await f.flags.onSubRead?.();
      if(p==='/payments'){
        await f.flags.onListRead?.();
        return send({items:f.flags.listMissing?[]:(f.flags.paymentList??[...f.payments.values()])});
      }
      return f.transport(url,init);
    }
    const body=init.body&&JSON.parse(init.body),key=init.headers['Idempotency-Key'];
    requests.push({path:p,key,body});
    if(p==='/discounts'){
      const discount_id='dis_'+(discounts.size+1),code='credit'+discounts.size;
      const discount={...body,discount_id,code,business_id:f.merchant.dodo.businessId};
      discounts.set(code,discount);
      return send(discount);
    }
    if(p.startsWith('/discounts/')&&p.endsWith('/customers'))return send({});
    if(p===path+'/change-plan/preview'){
      const plan=commercialPlans.find(row=>'pdt_'+row.id===body.product_id);
      const d=discounts.get(body.discount_codes[0]),amount=plan.amount-(d?.amount??0);
      await f.flags.onPreview?.();
      return send({new_plan:{...sub,product_id:body.product_id,recurring_pre_tax_amount:amount,
        next_billing_date:iso(now+month),discount_id:d?.discount_id??null},
        immediate_charge:{effective_at:iso(now),summary:{currency:'USD',tax,total_amount:amount+tax+(f.flags.previewDrift??0)}},
        future_payments:[{amount:plan.amount+tax,tax,cycles:null}]});
    }
    writes.push({method:init.method,path:p,key,body});
    if(p===path+'/change-plan'&&body.effective_at==='immediately'){
      if(f.flags.ambiguous)throw Error('response lost');
      await f.flags.beforeLink?.();
      if(f.flags.link) {
        // A valid newly issued Dodo link has a readable, unpaid receipt.
        settle(false);
        return send({payment_id:'pay_upgrade',payment_link:f.flags.link,
        client_secret:'do-not-serialize',expires_on:iso(now+(f.flags.lifetime??600000))});
      }
      return send({payment_id:'pay_upgrade'});
    }
    if(p===path+'/change-plan'&&body.effective_at==='next_billing_date'){
      if(f.flags.changeLimited)return send({error:'slow'},{status:429,headers:{'Retry-After':'120'}});
      const target=commercialPlans.find(row=>'pdt_'+row.id===body.product_id);
      sub.scheduled_change={id:'chg_fixture',product_id:body.product_id,quantity:1,addons:[],
        tax_inclusive:false,payment_frequency_count:1,payment_frequency_interval:'Month',
        effective_at:sub.next_billing_date,recurring_pre_tax_amount:target.amount};
      return send({});
    }
    if(p===path+'/change-plan/scheduled'&&init.method==='DELETE'){
      if(f.flags.keepLimited)return send({error:'slow'},{status:429,headers:{'Retry-After':'120'}});
      delete sub.scheduled_change;
      return send({});
    }
    if(p===path&&init.method==='PATCH'){
      if(f.flags.cancelLimited)return send({error:'slow'},{status:429,headers:{'Retry-After':'120'}});
      sub.cancel_at_next_billing_date=body.cancel_at_next_billing_date;
      if(f.flags.cancelLost){f.flags.limited=path;throw Error('lost after acceptance')}
      return send(sub);
    }
    throw Error('unexpected_management_request');
  }
  const restart=()=>monthlyService(f.ledger,f.env,async when=>{f.alarms.push(when)},transport);
  const service=await restart();
  async function selection(plan,who=buyer){
    const {management:m}=await service.status(who,plan.id);
    return {...terms(plan),plan:plan.id,email:who.email,scope:m?.scope,action:m?.action};
  }
  function settle(paid=true){
    const {body}=writes.find(w=>w.body?.effective_at==='immediately');
    const d=discounts.get(body.discount_codes[0]);
    const target=commercialPlans.find(row=>'pdt_'+row.id===body.product_id);
    if(paid)Object.assign(sub,{metadata:body.metadata,product_id:body.product_id,recurring_pre_tax_amount:target.amount,
      previous_billing_date:iso(now),next_billing_date:iso(now+month)});
    const p={...original,charge_type:'plan_change',payment_id:'pay_upgrade',checkout_session_id:null,
      metadata:body.metadata,discount_id:d?.discount_id??null,discounts:d?[{discount_id:d.discount_id}]:[],
      tax,total_amount:target.amount-(d?.amount??0)+tax,
      service_periods:[{subscription_id:sub.subscription_id,starts_at:iso(now),ends_at:iso(now+month),proration_factor:'1'}]};
    if(!paid)p.status='requires_payment_method';
    f.payments.set(p.payment_id,p);
    return p;
  }
  return {...f,writes,requests,service,restart,selection,settle,session,sub,advance:ms=>{now+=ms}};
}

test('monthly management is opt-in and binds each upgrade quote to buyer, usage, price and period',async t=>{
  const f=await managementFixture(t);
  const {service,selection,requests}=f;
  const manage=(input,who=buyer)=>service.manage(who,input);
  assert.equal((await service.status(buyer,proPlan.id)).management,undefined);
  const estimate=(await service.status(buyer,proPlan.id)).estimate;
  assert.equal(estimate?.target,proPlan.id);
  assert.equal(estimate.list,proPlan.amount);
  assert.equal(estimate.amount+estimate.credit,estimate.list);
  assert.ok(estimate.credit>0);
  assert.equal((await service.status(buyer,estimate.from)).estimate,undefined);
  await assert.rejects(manage({...await selection(proPlan),action:'quote'}));
  assert.equal(requests.length,0);
  f.env.MONTHLY_PLAN_CHANGES='enabled';
  const input=await selection(proPlan);
  assert.equal(input.action,'upgrade');
  const request={...input,action:'quote'};
  for(const changed of [{scope:'old'},{email:'changed@example.test'},{cents:50},{revision:'stale'},{plan:'plus'}])
    await assert.rejects(manage({...request,...changed}));
  await assert.rejects(manage(request,user('other')));
  assert.equal(requests.length,0);
  const offer=await manage(request);
  assert.deepEqual(await manage(request),offer);
  assert.equal(requests.length,3);
  f.ledger.db.exec('UPDATE grants SET spent=1600000');
  await assert.rejects(manage({...input,...offer}),/upgrade_quote_changed/);
  const q=await manage(request);
  assert.notEqual(q.quote,offer.quote);
  assert.equal(q.credit,800);
  assert.equal(q.amount,4200);
  assert.equal(q.total,4325);
  assert.equal(requests[3].key,'credit-'+q.quote);
  assert.deepEqual(requests[4].body.customer_ids,[f.sub.customer.customer_id]);
  const confirm={...input,...q};
  for(const changed of [{agree:false},{total:q.total-1},{quote:'missing'},{scope:'stale'}])
    await assert.rejects(manage({...confirm,...changed}));
  assert.equal(f.writes.length,0);
  f.advance(121000);
  await assert.rejects(manage(confirm),/upgrade_quote_changed/);
  assert.equal(f.writes.length,0);
});

test('Ultra preserves a usable positive weekly balance smaller than 0.01 percent until actual depletion',async t=>{
  const f=await fixture(t);
  await f.event('payment.succeeded',f.pay(await f.purchase(buyer,ultra)));
  f.ledger.db.exec('UPDATE grants SET spent=credits-9000');
  const left=await f.service.status(buyer);
  assert.equal(left.exhausted,false);
  assert.ok(left.remaining>0&&left.remaining<0.01);
  const result=await f.service.draft(buyer,{...bound(left),id:randomUUID(),model:left.defaultModel,text:'Hi'});
  assert.equal(result.reply,'Draft');
  assert.equal(f.or.calls.length,1);
  f.ledger.db.exec('UPDATE grants SET spent=credits');
  const empty=await f.service.status(buyer);
  assert.equal(empty.remaining,0);
  assert.equal(empty.exhausted,true);
});

test('monthly upgrade waits for a paid receipt, never replays an ambiguous POST and rotates one bounded key',async t=>{
  const f=await managementFixture(t);
  f.env.MONTHLY_PLAN_CHANGES='enabled';
  f.ledger.db.exec('UPDATE grants SET spent=1600000');
  const input=await f.selection(proPlan);
  const q=await f.service.manage(buyer,{...input,action:'quote'});
  const confirm={...input,quote:q.quote,total:q.total};
  f.flags.ambiguous=true;
  assert.equal((await f.service.manage(buyer,confirm)).submitted,true);
  assert.equal(f.writes[0].key,q.quote);
  assert.equal(f.writes[0].body.on_payment_failure,'prevent_change');
  assert.equal(f.writes[0].body.effective_at,'immediately');
  const service=await f.restart();
  f.advance(6000);
  await service.tick();
  const pending=await service.status(buyer,proPlan.id);
  assert.equal(pending.management.waiting,true);
  assert.equal(pending.plan,starter.id);
  const chat=await service.status(buyer);
  assert.equal(chat.ready,true);
  assert.equal(chat.settling,true);
  assert.equal(chat.reconciling,true);
  assert.equal(chat.receiptReview,false);
  assert.equal(chat.exhausted,false);
  assert.equal(f.or.keys.length,1);
  assert.equal(service.receipt(buyer).plan,starter.id);
  await assert.rejects(service.manage(buyer,confirm));
  await assert.rejects(service.draft(buyer,{...bound(pending),id:randomUUID(),text:'held',model:pending.defaultModel}),/upgrade_pending/);
  assert.equal(f.or.calls.length,0);
  const paid=f.settle();
  const event=f.delivery('payment.succeeded',paid);
  for(let i=0;i<2;i++){
    assert.equal(await service.hook(...event),202);
    await service.tick();
  }
  const active=await service.status(buyer,proPlan.id);
  assert.equal(active.plan,proPlan.id);
  assert.equal(active.ready,true);
  assert.equal(active.settling,false);
  const portal=routes({PRIVATE_CONFIG:'{}',MONTHLY_CONFIG:'configured',MONTHLY:{getByName:()=>service}});
  for(const via of ['app','purchase','native']){
    const displayed=await planForUser(portal,buyer,'status',{},via);
    assert.equal(displayed.chatScope,bound(active,buyer,via).chatScope);
    assert.equal(displayed.periodTag,undefined);
    for(const chatScope of [undefined,bound(pending,buyer,via).chatScope,
      bound(active,user('other'),via).chatScope,bound(active,buyer,via==='app'?'native':'app').chatScope]){
      const input={id:randomUUID(),model:active.defaultModel,stream:true,text:'prior draft',chatScope};
      await assert.rejects(planForUser(portal,buyer,'draft',input,via),/period_changed/);
    }
  }
  assert.equal(f.or.calls.length,0);
  assert.equal(active.reconciling,false);
  assert.equal(f.or.keys.length,2);
  assert.equal(f.or.keys[0].disabled,true);
  assert.equal(f.or.keys[1].limit,proPlan.allowance/1e6);
  assert.equal(Date.parse(f.or.keys[1].expires_at),active.ends);
  assert.equal(f.query('SELECT spent FROM grants ORDER BY start LIMIT 1').spent,1600000);
  assert.equal(f.query('SELECT count(*) n FROM ai_paid_upgrades').n,1);
  const receipt=service.receipt(buyer);
  assert.equal(receipt.cents+receipt.tax,q.total);
  assert.equal(receipt.paymentId,paid.payment_id);
  await assert.rejects(service.manage(buyer,confirm));
  assert.equal(f.writes.length,1);
});

for (const source of [false, true])
for (const cancel of [false, true])
test('a disputed immediate upgrade stays frozen through replay and restart, cancel=' + cancel + ', source=' + source, async t => {
  const f = await managementFixture(t);
  f.env.MONTHLY_PLAN_CHANGES = 'enabled';
  const model = (await f.service.status(buyer)).defaultModel;
  const input = await f.selection(proPlan);
  const quote = await f.service.manage(buyer, {...input, action:'quote'});
  await f.service.manage(buyer, {...input, ...quote});
  const paid = f.settle();
  assert.ok(quote.credit > 0);
  if (!source) paid.disputes = [{dispute_id:'dp_upgrade'}];
  if (cancel) f.or.options.credits.total_credits = 0;
  assert.equal(await f.service.hook(...f.delivery('payment.succeeded', paid)), 202);
  if (source) assert.equal(await f.service.hook(...f.delivery('dispute.opened', {payment_id:f.session.payment_id})), 202);
  await f.service.tick();
  const held = await f.service.status(buyer, proPlan.id);
  assert.equal(held.plan, proPlan.id);
  assert.equal(held.review, true);
  assert.equal(held.ready, false);
  assert.equal(held.management?.action, 'cancel');
  assert.equal(f.or.keys.length, 1);
  assert.equal(f.or.keys[0].disabled, true);
  const service = await f.restart();
  paid.disputes = [];
  await service.hook(...f.delivery('payment.succeeded', paid));
  f.advance(31000);
  await service.tick();
  const status = await service.status(buyer, proPlan.id);
  assert.equal(status.ready, false);
  assert.equal(status.review, true);
  assert.equal(service.receipt(buyer), null);
  assert.equal(f.query('SELECT count(*) n FROM ai_paid_upgrades').n, 1);
  assert.equal(f.query("SELECT count(*) n FROM hosted_upgrades WHERE state='pending'").n, 0);
  assert.equal(f.query("SELECT count(*) n FROM grants WHERE payment='dodo:pay_upgrade'").n, 1);
  await assert.rejects(service.draft(buyer, {...bound(status), id:randomUUID(), model, text:'held'}), /inactive/);
  await assert.rejects(service.manage(buyer, {...input, ...quote}));
  assert.equal(f.or.calls.length, 0);
  assert.equal(f.or.keys.length, 1);
  if (cancel) {
    await service.manage(buyer, await f.selection(proPlan));
    assert.equal((await service.status(buyer)).autoRenew, false);
    assert.deepEqual(f.writes.map(w => w.method), ['POST','PATCH']);
    f.or.options.credits.total_credits = 3000;
    await service.tick();
    assert.equal(f.or.keys.length, 1);
    f.advance(month);
    await service.tick();
    assert.equal(f.or.keys.length, 1);
  } else {
    f.advance(month);
    f.session.data.product_cart[0].product_id = 'pdt_' + proPlan.id;
    const renewal = f.pay(f.session, true);
    await service.hook(...f.delivery('payment.succeeded', renewal));
    await service.tick();
    const active = await service.status(buyer);
    assert.equal(active.plan, proPlan.id);
    assert.equal(active.ready, true);
    assert.equal(f.or.keys.length, 2);
    assert.equal(f.or.keys[1].limit, proPlan.allowance/1e6);
    assert.equal(service.receipt(buyer).paymentId, renewal.payment_id);
    assert.equal(f.writes.length, 1);
  }
});

test('a source dispute cannot authorize a mismatched upgrade or block an independent full-price payment', async t => {
  const f = await managementFixture(t);
  f.env.MONTHLY_PLAN_CHANGES = 'enabled';
  f.ledger.db.exec('UPDATE grants SET spent=credits');
  const input = await f.selection(proPlan);
  const quote = await f.service.manage(buyer, {...input, action:'quote'});
  assert.equal(quote.credit, 0);
  await f.service.manage(buyer, {...input, ...quote});
  const paid = f.settle();
  assert.equal(await f.service.hook(...f.delivery('dispute.opened', {payment_id:f.session.payment_id})), 202);
  paid.total_amount--;
  await f.event('payment.succeeded', paid);
  assert.equal(f.query('SELECT count(*) n FROM grants').n, 1);
  assert.equal(f.or.keys[0].disabled, true);
  assert.equal((await f.service.status(buyer)).ready, false);
  paid.total_amount++;
  await f.event('payment.succeeded', paid);
  await f.event('payment.succeeded', paid);
  const status = await f.service.status(buyer);
  assert.equal(status.plan, proPlan.id);
  assert.equal(status.ready, true);
  assert.equal(f.query('SELECT count(*) n FROM grants').n, 2);
  assert.equal(f.or.keys.length, 2);
  assert.equal(f.or.keys[1].limit, proPlan.allowance / 1e6);
});

test('monthly management schedules a downgrade, keeps the original plan or stops renewal at period end',async t=>{
  const f=await managementFixture(t,proPlan);
  f.env.MONTHLY_PLAN_CHANGES='enabled';
  f.env.MONTHLY_ENROLL='servicing';
  const input=await f.selection(starter);
  assert.equal(input.action,'change');
  const apply=body=>f.service.manage(buyer,body);
  await apply(input);
  assert.equal(f.writes[0].body.effective_at,'next_billing_date');
  await assert.rejects(apply(input));
  const keep=await f.selection(proPlan);
  assert.equal(keep.action,'keep');
  assert.equal((await f.service.status(buyer,proPlan.id)).management.scheduled,starter.id);
  assert.deepEqual((await f.service.status(buyer)).allowedTiers,[proPlan.id]);
  await apply(keep);
  assert.equal((await f.service.status(buyer)).allowedTiers,undefined);
  await assert.rejects(apply(keep));
  const cancel=await f.selection(proPlan);
  assert.equal(cancel.action,'cancel');
  await apply(cancel);
  await assert.rejects(apply(cancel));
  assert.deepEqual(f.writes.map(w=>w.method),['POST','DELETE','PATCH']);
  assert.equal(new Set(f.writes.map(w=>w.key)).size,3);
  assert.deepEqual(f.writes[2].body,{cancel_at_next_billing_date:true});
  const state=await f.service.status(buyer,proPlan.id);
  assert.equal(state.ready,true);
  assert.equal(state.autoRenew,false);
  assert.equal(state.management,undefined);
  assert.equal(f.or.keys.length,1);
  f.advance(month);
  await f.service.tick();
  assert.equal((await f.service.status(buyer)).ready,false);
  assert.equal(f.or.keys[0].disabled,true);
});

for(const event of ['refund.succeeded','dispute.opened'])test(event+' freezes access but the buyer can still stop renewal',async t=>{
  const f=await managementFixture(t,proPlan);
  f.env.MONTHLY_PLAN_CHANGES='enabled';
  const other=user('other');
  await f.event('payment.succeeded',f.pay(await f.purchase(other,proPlan)));
  const stale=await f.selection(proPlan);
  const status=()=>f.service.status(buyer,proPlan.id);
  const model=(await status()).defaultModel;
  await f.event(event,{payment_id:f.session.payment_id});
  const review=await status();
  assert.equal(review.autoRenew,true);
  assert.equal(review.review,true);
  assert.equal(review.ready,false);
  assert.equal(review.management?.action,'cancel');
  assert.notEqual(review.management.scope,stale.scope);
  const cancel=await f.selection(proPlan);
  for(const plan of [starter,ultra]){
    assert.equal((await f.selection(plan)).action,undefined);
    await assert.rejects(f.service.manage(buyer,{...cancel,plan:plan.id,cents:plan.amount,
      action:plan===ultra?'quote':'change'}),/subscription_changed/);
  }
  await assert.rejects(f.service.manage(buyer,stale),/subscription_changed/);
  await assert.rejects(f.service.manage(other,{...cancel,email:other.email}),/subscription_changed/);
  await assert.rejects(f.service.manage(buyer,{...cancel,agree:false}),/confirmation/);
  assert.equal(f.requests.length,0);
  assert.deepEqual(await f.service.manage(buyer,cancel),{submitted:true});
  await assert.rejects(f.service.manage(buyer,cancel),/subscription_changed/);
  assert.equal(f.writes.length,1);
  assert.equal(f.writes[0].method,'PATCH');
  assert.equal(f.writes[0].path,'/subscriptions/'+f.sub.subscription_id);
  assert.deepEqual(f.writes[0].body,{cancel_at_next_billing_date:true});
  const after=await status();
  assert.equal(after.autoRenew,false);
  assert.equal(after.review,true);
  assert.equal(after.ready,false);
  assert.equal(after.management,undefined);
  assert.equal(f.or.keys[0].disabled,true);
  await assert.rejects(f.service.draft(buyer,{...bound(after),id:randomUUID(),text:'hello',model}),/inactive/);
  const unrelated=await f.service.status(other,proPlan.id);
  assert.equal(unrelated.ready,true);
  assert.equal(unrelated.autoRenew,true);
});

test('a freeze with a scheduled downgrade requires separate keep and cancel confirmations',async t=>{
  const f=await managementFixture(t,proPlan);
  f.env.MONTHLY_PLAN_CHANGES='enabled';
  const manage=input=>f.service.manage(buyer,input);
  await manage(await f.selection(starter));
  const stale=await f.selection(proPlan);
  await f.event('refund.succeeded',{payment_id:f.session.payment_id});
  const keep=await f.selection(proPlan);
  assert.equal(keep.action,'keep');
  await assert.rejects(manage(stale),/subscription_changed/);
  await assert.rejects(manage({...keep,action:'cancel'}),/confirmation/);
  await manage(keep);
  assert.equal(f.sub.cancel_at_next_billing_date,false);
  const cancel=await f.selection(proPlan);
  assert.equal(cancel.action,'cancel');
  await manage(cancel);
  assert.deepEqual(f.writes.map(w=>w.method),['POST','DELETE','PATCH']);
  const after=await f.service.status(buyer,proPlan.id);
  assert.equal(after.autoRenew,false);
  assert.equal(after.ready,false);
  assert.equal(after.review,true);
});

for(const downgrade of [false,true])test('missed renewals stay in review across restart, downgrade='+downgrade,async t=>{
  const f=await managementFixture(t,proPlan);
  f.env.MONTHLY_PLAN_CHANGES='enabled';
  if(downgrade){
    await f.service.manage(buyer,await f.selection(starter));
    f.session.data.product_cart[0].product_id='pdt_starter';
  }
  f.advance(month);
  const prior=f.pay(f.session,true);
  if(downgrade)prior.charge_type='plan_change';
  f.advance(month);
  for(const p of [f.pay(f.session,true),prior]){
    await f.service.hook(...f.delivery('payment.succeeded',p));
    await f.service.tick();
  }
  const service=await f.restart();
  for(let i=0;i<20;i++){f.advance(360000);await service.tick()}
  assert.equal(f.query("SELECT count(*) n FROM hosted_events WHERE kind='payment' AND state='review'").n,2);
  const status=await service.status(buyer,downgrade?starter.id:proPlan.id);
  assert.equal(status.review,true);
  assert.equal(status.renewalReview,true);
  assert.equal(status.eligible,false);
  assert.equal(status.paid,false);
  assert.equal(status.ready,false);
  const client=routes({PRIVATE_CONFIG:'{}',MONTHLY_CONFIG:'configured',MONTHLY:{getByName:()=>service}});
  assert.deepEqual(await planForUser(client,buyer,'status',{},'app'),{ready:false,paid:false,pending:false,review:true});
  assert.equal(f.query('SELECT count(*) n FROM grants').n,1);
  assert.equal(f.or.keys.filter(k=>!k.disabled).length,0);
  assert.equal((await service.status(user('other'))).ready,false);
});
test('monthly management activates a downgrade only on the next matching paid renewal',async t=>{
  const f=await managementFixture(t,proPlan);
  f.env.MONTHLY_PLAN_CHANGES='enabled';
  await f.service.manage(buyer,await f.selection(starter));
  assert.equal((await f.service.status(buyer)).plan,proPlan.id);
  assert.equal(f.or.keys.length,1);
  f.advance(month);
  const service=await f.restart();
  await service.tick();
  assert.equal((await service.status(buyer)).ready,false);
  assert.equal(f.or.keys.length,1);
  f.session.data.product_cart[0].product_id='pdt_starter';
  const renewal=f.pay(f.session,true);
  renewal.charge_type='plan_change';
  await service.hook(...f.delivery('payment.succeeded',renewal));
  await service.tick();
  const current=await service.status(buyer,starter.id);
  assert.equal(current.plan,starter.id);
  assert.equal(current.ready,true);
  assert.equal(current.management.action,'cancel');
  assert.equal(f.or.keys.length,2);
  assert.equal(f.or.keys[1].limit,starter.allowance/1e6);
  assert.equal(service.receipt(buyer).cents,starter.amount);
  assert.equal(f.writes.length,1);
});

test('monthly upgrade requires a usable current key, an open sale and an exact provider preview',async t=>{
  const f=await managementFixture(t);
  f.env.MONTHLY_PLAN_CHANGES='enabled';
  const input=await f.selection(proPlan);
  const request={...input,action:'quote'};
  f.env.MONTHLY_ENROLL='servicing';
  await assert.rejects(f.service.manage(buyer,request));
  f.env.MONTHLY_ENROLL='open';
  f.ledger.db.exec("UPDATE ai_keys SET state='disabling'");
  assert.equal((await f.service.status(buyer,proPlan.id)).management,undefined);
  await assert.rejects(f.service.manage(buyer,request));
  assert.equal((await f.selection(starter)).action,'cancel');
  f.ledger.db.exec("UPDATE ai_keys SET state='ready',cap=cap-1");
  await assert.rejects(f.service.manage(buyer,request));
  assert.equal(f.requests.length,0);
  f.ledger.db.exec('UPDATE ai_keys SET cap=cap+1');
  f.flags.previewDrift=1;
  await assert.rejects(f.service.manage(buyer,request),/upgrade_review/);
  assert.equal(f.query('SELECT count(*) n FROM hosted_upgrades').n,0);
  assert.equal(f.writes.length,0);
});

test('monthly management recovers a cooldown before sending an upgrade without blocking the grant',async t=>{
  const f=await managementFixture(t);
  f.env.MONTHLY_PLAN_CHANGES='enabled';
  const input=await f.selection(proPlan);
  const quote=await f.service.manage(buyer,{...input,action:'quote'});
  f.flags.onPreview=async()=>{
    f.flags.limited='/webhooks/whk_fixture';
    await f.service.checkout(user('other'),starter.id,terms(starter));
    delete f.flags.limited;
  };
  assert.deepEqual(await f.service.manage(buyer,{...input,...quote}),{retryAfter:120});
  assert.equal(f.writes.length,0);
  assert.equal(f.query("SELECT count(*) n FROM hosted_upgrades WHERE state='pending'").n,0);
  f.advance(120000);
  const restart=await f.restart();
  const active=await restart.status(buyer,proPlan.id);
  assert.equal(active.management.action,'upgrade');
  assert.equal(active.ready,true);
  assert.equal(active.plan,starter.id);
});

for(const action of ['change','keep'])for(const applied of [false,true])
test('rate-limited '+action+' requires fresh confirmation and '+(applied?'recognizes a late success':'reuses only its original key'),async t=>{
  const f=await managementFixture(t,proPlan);
  f.env.MONTHLY_PLAN_CHANGES='enabled';
  f.env.MONTHLY_ENROLL='servicing';
  const keep=action==='keep',target=keep?proPlan:starter;
  if(keep)await f.service.manage(buyer,await f.selection(starter));
  const original=await f.selection(target);
  const count=f.writes.length+1;
  f.flags[action+'Limited']=true;
  assert.deepEqual(await f.service.manage(buyer,original),{retryAfter:120});
  const {key}=f.writes.at(-1);
  const event=()=>f.query('SELECT state,attempts FROM hosted_events WHERE id=?','change:'+key);
  const service=await f.restart();
  const status=async(plan=target)=> (await service.status(buyer,plan.id)).management;
  async function review(){
    const reads=f.calls.length;
    f.advance(119999);
    await service.tick();
    assert.equal(f.calls.length,reads);
    f.advance(1);
    for(let i=0;i<3;i++){
      assert.equal((await status()).waiting,true);
      const next=await service.tick();
      assert.equal(event().attempts,i+1);
      if(i<2)f.advance(next-Date.now());
    }
    assert.equal(event().state,'review');
    f.advance(8*hour);
    await service.tick();
    assert.equal((await status(keep?starter:proPlan)).waiting,true);
    assert.equal((await status(commercialPlans[1])).waiting,true);
    const m=await status();
    assert.equal(m.action,action);
    assert.equal(m.target,target.id);
    assert.ok(!JSON.stringify(m).includes(key));
    return {...original,scope:m.scope};
  }
  const recovery=await review();
  assert.notEqual(recovery.scope,original.scope);
  await assert.rejects(service.manage(buyer,original));
  await assert.rejects(service.manage(buyer,{...recovery,agree:false}));
  await assert.rejects(service.manage(user('other'),recovery));
  assert.equal(f.writes.length,count);
  assert.deepEqual(await service.manage(buyer,recovery),{retryAfter:120});
  const fresh=await review();
  assert.notEqual(fresh.scope,recovery.scope);
  await assert.rejects(service.manage(buyer,recovery));
  delete f.flags[action+'Limited'];
  const date=f.sub.next_billing_date;
  f.sub.next_billing_date=iso(Date.parse(date)+hour);
  await assert.rejects(service.manage(buyer,fresh));
  f.sub.next_billing_date=date;
  const scheduled=keep?f.sub.scheduled_change:{id:'chg_fixture',product_id:'pdt_starter',quantity:1,addons:[],
    tax_inclusive:false,payment_frequency_count:1,payment_frequency_interval:'Month',
    effective_at:date,recurring_pre_tax_amount:starter.amount};
  f.sub.scheduled_change=keep?{...scheduled,id:'chg_other'}:{...scheduled,product_id:'pdt_plus'};
  await assert.rejects(service.manage(buyer,fresh));
  assert.equal(f.writes.length,count+1);
  f.sub.scheduled_change=applied!==keep?scheduled:null;
  assert.deepEqual(await service.manage(buyer,fresh),{submitted:true});
  assert.equal(f.writes.length,count+(applied?1:2));
  assert.ok(f.writes.slice(count-1).every(w=>w.key===key && w.method===(keep?'DELETE':'POST')));
  assert.equal(event().state,'processed');
  assert.equal((await status(proPlan)).action,keep?'cancel':'keep');
  await assert.rejects(service.manage(buyer,fresh));
});

for(const action of ['change','keep'])
test('paused readback preserves manual recovery for rate-limited '+action,async t=>{
  const f=await managementFixture(t,proPlan);
  f.env.MONTHLY_PLAN_CHANGES='enabled';
  const target=action==='keep'?proPlan:starter;
  if(action==='keep')await f.service.manage(buyer,await f.selection(starter));
  const original=await f.selection(target);
  f.flags[action+'Limited']=true;
  assert.deepEqual(await f.service.manage(buyer,original),{retryAfter:120});
  const count=f.writes.length,key=f.writes.at(-1).key;
  f.sub.status='paused';
  const service=await f.restart();
  for(const ms of [120000,30000,30000]){
    f.advance(ms);
    await service.tick();
  }
  assert.equal((await service.status(buyer,target.id)).management,undefined);
  f.sub.status='active';
  assert.equal(await service.hook(...f.delivery('subscription.unpaused',f.sub)),202);
  await service.tick();
  assert.equal(f.query('SELECT state FROM hosted_events WHERE id=?','change:'+key).state,'review');
  await assert.rejects(service.manage(buyer,original));
  assert.equal(f.writes.length,count);
  delete f.flags[action+'Limited'];
  const fresh=await f.selection(target);
  assert.equal(fresh.action,action);
  assert.deepEqual(await service.manage(buyer,fresh),{submitted:true});
  assert.equal(f.writes.length,count+1);
  assert.equal(f.writes.at(-1).key,key);
});

test('a rate-limited cancellation checks renewal, then requires fresh consent to reuse the same cancellation key',async t=>{
  const f=await managementFixture(t,proPlan);
  f.env.MONTHLY_PLAN_CHANGES='enabled';
  f.env.MONTHLY_ENROLL='servicing';
  f.flags.cancelLimited=true;
  const initial=await f.selection(proPlan);
  assert.deepEqual(await f.service.manage(buyer,initial),{retryAfter:120});
  const event=()=>f.query("SELECT state,attempts FROM hosted_events WHERE id LIKE 'cancel:%'");
  const service=await f.restart();
  const status=()=>service.status(buyer,proPlan.id);
  assert.equal((await status()).management.waiting,true);
  const reads=f.calls.length;
  f.advance(119999);
  assert.equal(await service.tick(),Date.now()+500);
  assert.equal(f.calls.length,reads);
  f.advance(1);
  for(let i=0;i<3;i++){
    const next=await service.tick();
    assert.equal(event().attempts,i+1);
    if(i<2){
      assert.equal((await status()).management.waiting,true);
      assert.ok(next>Date.now());
      f.advance(next-Date.now());
    }
  }
  assert.equal(event().state,'review');
  f.advance(8*hour);
  await service.tick();
  assert.equal(f.writes.length,1);
  assert.equal((await status()).autoRenew,true);
  assert.equal((await service.status(buyer,starter.id)).management.waiting,true);
  const recovery=(await status()).management;
  assert.equal(recovery.action,'cancel');
  assert.notEqual(recovery.scope,initial.scope);
  await assert.rejects(service.manage(buyer,initial));
  const fresh={...initial,scope:recovery.scope};
  await assert.rejects(service.manage(buyer,{...fresh,agree:false}));
  assert.equal(f.writes.length,1);
  delete f.flags.cancelLimited;
  assert.deepEqual(await service.manage(buyer,fresh),{submitted:true});
  assert.equal(f.writes.length,2);
  assert.equal(f.writes[1].key,f.writes[0].key);
  assert.equal((await status()).autoRenew,false);
  assert.equal(event().state,'processed');
  assert.equal(f.query('SELECT count(*) n FROM hosted_cancellations').n,0);
});

test('near renewal a matching read opens explicit recovery, which rechecks cancellation before writing',async t=>{
  const f=await managementFixture(t);
  f.env.MONTHLY_PLAN_CHANGES='enabled';
  f.advance(month-240000);
  f.flags.cancelLimited=true;
  const initial=await f.selection(starter);
  assert.deepEqual(await f.service.manage(buyer,initial),{retryAfter:120});
  f.advance(120000);
  await f.service.tick();
  const recover=await f.selection(starter);
  assert.equal(recover.action,'cancel');
  assert.notEqual(recover.scope,initial.scope);
  f.sub.cancel_at_next_billing_date=true;
  delete f.flags.cancelLimited;
  await f.service.manage(buyer,recover);
  assert.equal((await f.service.status(buyer)).autoRenew,false);
  assert.equal(f.writes.length,1);
});

test('a cancellation applied before a lost response is reconciled by GET only',async t=>{
  const f=await managementFixture(t);
  f.env.MONTHLY_PLAN_CHANGES='enabled';
  f.flags.cancelLost=true;
  const initial=await f.selection(starter);
  assert.deepEqual(await f.service.manage(buyer,initial),{retryAfter:120});
  assert.equal(f.sub.cancel_at_next_billing_date,true);
  async function checkViews(service,expected) {
    const stub={request:()=>service.status(buyer)};
    for(const via of ['app','purchase','native']) {
      const view=await planForUser(stub,buyer,'status',{},via);
      assert.equal(view.ready,true);
      assert.equal(view.autoRenew,expected);
    }
  }
  await checkViews(f.service,undefined);
  const service=await f.restart();
  await checkViews(service,undefined);
  delete f.flags.limited;
  f.advance(120000);
  await service.tick();
  await checkViews(service,false);
  assert.equal((await service.status(buyer)).autoRenew,false);
  await assert.rejects(service.manage(buyer,initial));
  assert.equal(f.writes.length,1);
  assert.equal(f.query('SELECT count(*) n FROM hosted_cancellations').n,0);
});

for(const refund of [false,true])test('interrupted monthly key assignment is disabled on restart'+(refund?' with refund':''),async t=>{
  const f=await fixture(t);
  const payment=f.pay(await f.purchase());
  await f.event('payment.succeeded',payment);
  const key=f.or.keys[0];
  assert.equal(key.disabled,false);
  f.ledger.db.exec("UPDATE ai_keys SET state='assigning'");
  f.alarms.length=0;
  const service=await f.init();
  const scheduled=f.alarms.length;
  if(refund)assert.equal(await service.hook(...f.delivery('refund.succeeded',{payment_id:payment.payment_id})),202);
  await service.tick();
  if(refund)assert.equal(service.receipt(buyer),null);
  assert.equal(key.disabled,true);
  assert.equal(f.query('SELECT state FROM ai_keys WHERE hash=?',key.hash).state,'disabled');
  assert.ok(scheduled);
  assert.equal((await service.status(buyer)).ready,false);
  assert.equal(await service.tick(),null);
  assert.equal(f.or.keys.length,1);
  assert.equal(f.query('SELECT count(*) n FROM grants').n,1);
  assert.equal(f.calls.filter(path=>path==='/checkouts').length,1);
});

test('in-flight monthly key assignment survives another tick on the same instance',async t=>{
  const f=await fixture(t);
  const api=f.or.api;
  let during;
  f.or.api=async(path,token,body,method)=>{
    if(method==='PUT'&&path.startsWith('guardrails/policies/assignments/')){
      await f.service.tick();
      during=f.query('SELECT state FROM ai_keys').state;
    }
    return api(path,token,body,method);
  };
  await f.event('payment.succeeded',f.pay(await f.purchase()));
  assert.equal(during,'assigning');
  assert.equal((await f.service.status(buyer)).ready,true);
  assert.equal(f.or.keys.length,1);
  assert.equal(f.or.keys[0].disabled,false);
});

for(const fail of ['PATCH','GET'])test('active monthly grant retries failed '+fail+' during cleanup after assignment failure',async t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const f=await fixture(t);
  const api=f.or.api;
  let failed=false,attempts=0;
  f.or.api=async(path,token,body,method)=>{
    if(method==='PUT'&&path.startsWith('guardrails/policies/assignments/')){
      failed=true;
      throw Error('assignment failed');
    }
    if(failed&&path.startsWith('keys/')&&method===fail&&++attempts===1)throw Error('cleanup unavailable');
    return api(path,token,body,method);
  };
  await f.service.hook(...f.delivery('payment.succeeded',f.pay(await f.purchase())));
  assert.equal(await f.service.tick(),now+15000);
  assert.equal(f.or.keys.length,1);
  assert.equal(f.or.keys[0].disabled,false);
  assert.equal(f.query('SELECT state FROM ai_keys').state,'disabling');
  const service=await f.init();
  now+=14999;
  await service.tick();
  assert.equal(attempts,1);
  assert.equal(f.or.keys[0].disabled,false);
  now++;
  await service.tick();
  assert.equal(f.or.keys[0].disabled,true);
  assert.equal(f.query('SELECT state FROM ai_keys').state,'disabled');
  assert.equal(f.query('SELECT count(*) n FROM monthly_retry').n,0);
  assert.equal(await service.tick(),null);
  assert.equal(f.or.keys.length,1);
  assert.equal((await service.status(buyer)).review,true);
});

test('monthly upgrade defers the replacement key until the previous key is confirmed disabled',async t=>{
  const f=await managementFixture(t);
  f.env.MONTHLY_PLAN_CHANGES='enabled';
  const input=await f.selection(proPlan);
  const quote=await f.service.manage(buyer,{...input,action:'quote'});
  await f.service.manage(buyer,{...input,...quote});
  const api=f.or.api;
  let attempts=0;
  f.or.api=async(path,token,body,method)=>{
    if(path.startsWith('keys/')&&method==='PATCH'&&++attempts===1)throw Error('disable unavailable');
    return api(path,token,body,method);
  };
  const paid=f.settle();
  await f.service.hook(...f.delivery('payment.succeeded',paid));
  const next=await f.service.tick();
  assert.equal(f.or.keys.length,1);
  assert.equal(f.or.keys[0].disabled,false);
  assert.equal((await f.service.status(buyer)).ready,false);
  assert.equal(next,Date.now()+15000);
  const restart=await f.restart();
  f.advance(14999);
  await restart.tick();
  assert.equal(attempts,1);
  assert.equal(f.or.keys.length,1);
  f.advance(1);
  await restart.tick();
  await restart.tick();
  assert.equal(attempts,2);
  assert.equal(f.or.keys.length,2);
  assert.equal(f.or.keys[0].disabled,true);
  assert.equal(f.or.keys[1].limit,proPlan.allowance/1e6);
  assert.equal((await restart.status(buyer)).ready,true);
});

for (const held of [false, true])
test('monthly upgrade rejects another paying owner’s quote and a mismatched payment readback, held=' + held,async t=>{
  const f=await managementFixture(t);
  f.env.MONTHLY_PLAN_CHANGES='enabled';
  const other=user('another');
  await f.event('payment.succeeded',f.pay(await f.purchase(other)));
  const input=await f.selection(proPlan),second=await f.selection(proPlan,other);
  assert.notEqual(input.scope,second.scope);
  const q=await f.service.manage(buyer,{...input,action:'quote'});
  await assert.rejects(f.service.manage(other,{...second,quote:q.quote,total:q.total}),/upgrade_quote_changed/);
  assert.equal(f.writes.length,0);
  const confirm={...input,...q};
  const results=await Promise.allSettled([f.service.manage(buyer,confirm),f.service.manage(buyer,confirm)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(f.writes.length,1);
  const paid=f.settle();
  paid.total_amount++;
  if(held)paid.disputes=[{dispute_id:'dp_wrong_amount'}];
  await f.service.hook(...f.delivery('payment.succeeded',paid));
  await f.service.tick();
  assert.equal(f.query('SELECT count(*) n FROM ai_paid_upgrades').n,0);
  assert.equal(f.query('SELECT count(*) n FROM ai_adjustment_holds').n,0);
  assert.equal(f.or.keys.length,2);
  assert.equal(f.service.receipt(buyer).plan,starter.id);
  assert.equal(f.service.receipt(other).plan,starter.id);
  assert.equal((await f.service.status(buyer,proPlan.id)).management.waiting,true);
});

for (const path of ['signed-only-id','signed-no-session','readback-429','signed-in-flight','signed-sibling','signed-429']) test('checkout projection rewind '+path,async t=>{
 const f=await fixture(t);
 let now=Date.now();t.mock.method(Date,'now',()=>now);
 const first=await f.purchase();
 const other=user('other');
 const sibling=path==='signed-sibling'?await f.purchase(other):undefined;
 now+=23*hour;
 const p=f.pay(first);
 const notify=body=>f.service.hook(...f.delivery('payment.succeeded',body));
 if(path==='readback-429'||path==='signed-429'){
   f.flags.limited='/payments/'+p.payment_id;
   if(path==='signed-429')await notify(p);
   await f.service.tick();
   assert.equal((await f.service.status(buyer)).retryAfter,120);
   delete f.flags.limited;
 }
 first.payment_id=first.payment_status=null;
 now+=3*hour;
 let service=await f.init();
 if(path==='signed-only-id')assert.equal(await notify({payment_id:p.payment_id}),202);
 if(path==='signed-no-session')assert.equal(await notify({...p,checkout_session_id:undefined}),202);
 if(path==='signed-sibling')assert.equal(await notify(p),202);
 if(path==='signed-in-flight'){
   let notified=false;
   service=await monthlyService(f.ledger,f.env,async()=>{},async(...args)=>{
     const response=await f.transport(...args);
     if(new URL(args[0]).pathname==='/checkouts/'+first.id){
       assert.equal(await notify(p),202);notified=true;
     }
     return response;
   });
   await service.status(buyer);
   assert.equal(notified,true);
 }
 await service.tick();
 first.payment_id=p.payment_id;first.payment_status='succeeded';
 now+=120000;
 await service.tick();
 const prior=await service.status(buyer);
 await service.checkout(buyer,starter.id,terms(starter)).catch(()=>{});
 assert.equal(prior.ready,true);
 assert.equal(f.sessions.size,sibling?2:1);
 assert.equal(f.query('SELECT count(*) n FROM grants').n,1);
 if(sibling)assert.equal(f.query("SELECT state FROM orders WHERE owner=?",other.id).state,'expired');
});

for(const origin of ['fixed','dynamic'])for(const replay of ['case','switch','same','switch-case'])test('turn idempotency '+origin+' '+replay,async t=>{
 const initial=origin==='fixed'?null:await monthlyAutoFixture(t);
 const f=initial?.f??await fixture(t);
 const service=initial?.service??f.service;
 const {url}=await service.checkout(buyer,starter.id,terms(starter));
 const p=f.pay(f.sessions.get(url.split('/').at(-1)));
 await service.hook(...f.delivery('payment.succeeded',p)); await service.tick();
 const s=await service.status(buyer);
 const id='da4aac5c-301a-4fed-a67b-ed8089fe4afe';
 const model='openai/gpt-6-luna';
 const req={...bound(s),id:replay==='switch-case' && origin==='dynamic'?id.toUpperCase():id,model,text:'hey'};
 await service.draft(buyer,req);
 assert.equal(f.or.calls.length,1);
 if(replay.startsWith('switch')){
   if(origin==='fixed'){
     delete f.router.managedModels;
     const {reviewed}=await import('./pass-routes.mjs');
     const rule=reviewed.find(x=>x.id===model);
     if(!rule)throw Error('unavailable '+model);
     const {pin,prompt,completion,input,tag,provider}=rule;
     const data={pricing:{prompt:String(prompt/1e6),completion:String(completion/1e6),input_cache_write:String(input/1e6)},
       supported_parameters:['max_tokens'],context_length:32000};
     Object.assign(f.or.options,{policyModels:[pin],providers:[tag],rows:[{...data,id:model,canonical_slug:pin,architecture:{input_modalities:['text'],output_modalities:['text']}}],endpointFor:()=>({id:model,endpoints:[{...data,status:0,max_completion_tokens:8192,model_id:model,provider_name:provider,tag}]})});
   }else{
     f.router.managedModels=f.or.config.managedModels;
     for (const k of ['policyModels','providers','rows','endpointFor','dispatch','receiptModel'])delete f.or.options[k];
   }
   f.env.MONTHLY_CONFIG=JSON.stringify({merchant:f.merchant,router:f.router});
 }
 const restart=await f.init();
 const s2=await restart.status(buyer); assert.equal(s2.ready,true);
 const req2={...req,id:replay==='case'||(replay==='switch-case' && origin==='fixed')?id.toUpperCase():id};
 assert.equal(s2.periodTag,s.periodTag);assert.ok(s2.models.includes(req2.model));
 await assert.rejects(restart.draft(buyer,req2));
 assert.equal(f.or.calls.length,1);
 assert.equal(f.query('SELECT spent FROM grants').spent,4);
});

test('a complete monthly stream returns while the provider receipt is outstanding', async t=>{
  const {f,pro,options,calls,id}=await monthlyAutoFixture(t);
  const tasks=[];
  const service=await monthlyService(f.ledger,f.env,async()=>{},f.transport,task=>tasks.push(task));
  const {url}=await service.checkout(buyer,pro.id,terms(pro));
  const payment=f.pay(f.sessions.get(url.split('/').at(-1)));
  await service.hook(...f.delivery('payment.succeeded',payment));
  await service.tick();
  const status=await service.status(buyer);
  const req={...bound(status),id:randomUUID(),text:'Hi',model:status.defaultModel};
  const read=Promise.withResolvers(),started=Promise.withResolvers(),api=f.or.api;
  f.or.api=async(path,...args)=>{
    if(path.startsWith('generation?')){started.resolve();await read.promise}
    return api(path,...args);
  };
  options.dispatch=async()=>{
    const frame={id:calls.at(-1).id,model:id,provider:'OpenAI',
      choices:[{delta:{content:'Done'},finish_reason:'stop'}],
      usage:{cost:0.0000033,prompt_tokens:40,completion_tokens:3,total_tokens:43,is_byok:false}};
    return new Response('data: '+JSON.stringify(frame)+'\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
  };
  const answer=service.draft(buyer,req,()=>{});
  const row=()=>f.query('SELECT state,cost FROM requests WHERE owner=? AND id=?',buyer.id,req.id);
  try {
    await Promise.race([started.promise,answer]);
    const result=await Promise.race([answer,new Promise(resolve=>setImmediate(resolve))]);
    assert.equal(result?.reply,'Done');
    assert.equal(result?.settling,true);
    assert.equal(row().state,'held');
    assert.ok(tasks.length>0);
  } finally {
    read.resolve();
    await Promise.all([...tasks,answer]);
  }
  assert.equal(row().state,'settled');
  assert.equal(row().cost,4);
  assert.equal(calls.length,1);
});

test('an uncorrelated payment notification does not block an unrelated buyer resuming a checkout',async t=>{
  const f=await fixture(t);
  const session=await f.purchase();
  const notification=f.delivery('payment.succeeded',{payment_id:'pay_unmatched'});
  assert.equal(await f.service.hook(...notification),202);
  const restarted=await f.init();
  const resumed=await restarted.checkout(buyer,starter.id,terms(starter));
  assert.equal(resumed.url,session.checkout_url);
  assert.equal(f.sessions.size,1);
  assert.equal(f.query('SELECT count(*) n FROM grants').n,0);
});

test('an unresolved payment still protects its checkout after all payment reads were throttled',async t=>{
  const f=await fixture(t);
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const session=await f.purchase();
  now+=23*hour;
  const payment=f.pay(session);
  session.payment_id=session.payment_status=null;
  f.flags.limited='/payments/'+payment.payment_id;
  assert.equal(await f.service.hook(...f.delivery('payment.succeeded',{payment_id:payment.payment_id})),202);
  for(let i=0;i<16;i++){await f.service.tick();now+=6*60000}
  const event=f.query("SELECT state,attempts FROM hosted_events WHERE kind='payment'");
  assert.equal(event.state,'review');
  assert.equal(event.attempts,16);
  delete f.flags.limited;
  now+=2*hour;
  const service=await f.init();
  await service.tick();
  await assert.rejects(service.checkout(buyer,starter.id,terms(starter)),/checkout_in_review/);
  assert.equal(f.query('SELECT retired FROM ai_contracts WHERE orderId=?',payment.metadata.order).retired,0);
  assert.equal(f.sessions.size,1);
  assert.equal(f.or.keys.length,0);
  Object.assign(session,{payment_id:payment.payment_id,payment_status:'succeeded'});
  assert.equal(await service.hook(...f.delivery('payment.succeeded',payment)),202);
  await service.tick();
  assert.equal(service.receipt(buyer)?.paymentId,payment.payment_id);
  assert.equal(f.query('SELECT count(*) n FROM grants').n,1);
  assert.equal(f.or.keys.length,1);
});

test('Smart Auto checks a monthly catalog per snapshot, independent of the model count',async t=>{
  const {reviewed,rules}=await import('./pass-routes.mjs');
  const {f,service,pro,options}=await monthlyAutoFixture(t);
  const row=options.rows[0];
  options.providers=rules.allowed_providers;
  options.policyModels=[...new Set(rules.allowed_models)];
  options.rows=[row,...reviewed.filter(item=>item.id!==row.id).map(({id,pin,prompt,completion})=>({
    ...row,id,canonical_slug:pin,pricing:{prompt:String(prompt/1e6),completion:String(completion/1e6)}
  }))];
  const {url}=await service.checkout(buyer,pro.id,terms(pro));
  const payment=f.pay(f.sessions.get(url.split('/').at(-1)));
  await service.hook(...f.delivery('payment.succeeded',payment));
  await service.tick();
  const s=await service.status(buyer);
  assert.equal(s.defaultModel,'openrouter/auto');
  assert.ok(s.models.length>100);
  const db=f.ledger.db,prepare=db.prepare.bind(db);
  let total=0,reads=0;
  t.mock.method(db,'prepare',query=>{
    total++;
    if(query.includes('SELECT * FROM ai_catalog WHERE revision='))reads++;
    return prepare(query);
  });
  const result=await service.draft(buyer,{...bound(s),id:randomUUID(),text:'Hi',model:s.defaultModel});
  assert.equal(result.reply,'Hello!');
  t.diagnostic(JSON.stringify({models:s.models.length,preparations:total,catalogReads:reads}));
  assert.ok(reads>0 && reads<20,'avoid per-model reads across each fresh authorization snapshot');
  assert.ok(total<500,'avoid SQL work proportional to model inventory');
});

for(const kind of ['pass50','pro50'])test('sparse pass '+kind+' releases unrelated expired checkouts only after a verified read',async t=>{
  const f=await fixture(t,{PRO_PRODUCT:'pdt_legacy_pro'});
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  await f.purchase();
  await f.purchase(user('second'));
  now+=23*hour;
  const product=kind==='pass50'?f.env.PASS_PRODUCT:f.env.PRO_PRODUCT;
  const tax=kind==='pass50'?0:5;
  const p={business_id:'bus_fixture',payment_id:'pay_legacy',metadata:{order:randomUUID(),kind},
    customer:{customer_id:'cus_legacy',email:'legacy@example.test'},status:'succeeded',currency:'USD',
    total_amount:50+tax,tax,checkout_session_id:'cks_legacy',product_cart:[{product_id:product,quantity:1}],
    refunds:[],disputes:[]};
  f.payments.set(p.payment_id,p);
  const notice=()=>f.query('SELECT orderId FROM hosted_payment_notices WHERE payment=?',p.payment_id);
  f.flags.limited='/payments/'+p.payment_id;
  await f.event('payment.succeeded',{payment_id:p.payment_id});
  if(kind==='pro50')for(let i=1;i<16;i++){now+=6*60000;await f.service.tick()}
  now+=4*hour;
  const service=await f.init();
  if(kind==='pro50')assert.equal(await service.hook(...f.delivery('payment.succeeded',p)),202);
  assert.equal(notice().orderId,null);
  delete f.flags.limited;
  await service.tick();
  assert.equal(notice(),undefined);
  assert.ok(f.calls.includes('/products/'+product));
  now+=hour;
  await service.tick();
  assert.equal(f.query("SELECT count(*) n FROM orders WHERE state='expired'").n,2);
  assert.equal(f.query('SELECT count(*) n FROM grants').n,0);
  assert.equal(f.or.keys.length,0);
  assert.equal(f.sessions.size,2);
});

test('a sparse pass with a conflicting, incomplete or unverified receipt cannot retire monthly orders',async t=>{
  const f=await fixture(t);
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const checkout=await f.purchase();
  const p={business_id:'bus_fixture',payment_id:'pay_legacy',metadata:{order:randomUUID(),kind:'pass50'},
    customer:{customer_id:'cus_legacy',email:'legacy@example.test'},status:'succeeded',currency:'USD',
    total_amount:50,tax:0,checkout_session_id:'cks_legacy',product_cart:[{product_id:f.env.PASS_PRODUCT,quantity:1}],
    refunds:[],disputes:[]};
  now+=26*hour;
  const notify=async(overrides={},hint={})=>{
    f.payments.set(p.payment_id,{...p,...overrides});
    assert.equal(await f.service.hook(...f.delivery('payment.succeeded',{payment_id:p.payment_id,...hint})),202);
    await f.service.tick();
    return f.query('SELECT orderId FROM hosted_payment_notices WHERE payment=?',p.payment_id);
  };
  for(const change of [{payment_id:'pay_else'},{business_id:'bus_else'},{total_amount:51},{subscription_id:'sub_new'},
    {product_cart:[{product_id:'pdt_other',quantity:1}]},{checkout_session_id:checkout.id},
    {subscription_ids:['sub_new']},{service_periods:[{}]},{refunds:[{}]},{customer:null},
    {metadata:{...p.metadata,order:checkout.data.metadata.order}}])assert.equal((await notify(change)).orderId,null);
  f.flags.passOffer={is_recurring:true};
  assert.equal((await notify()).orderId,null);
  delete f.flags.passOffer;
  assert.equal((await notify({},{checkout_session_id:checkout.id})).orderId,checkout.data.metadata.order);
  await assert.rejects(f.service.checkout(buyer,starter.id,terms(starter)),/checkout_in_review/);
  assert.equal(f.query('SELECT retired FROM ai_contracts').retired,0);
  assert.equal(f.query('SELECT count(*) n FROM grants').n,0);
});

test('a verified late pass wakes only expired checkouts held solely by its unbound notice',async t=>{
  const f=await fixture(t,{PRO_PRODUCT:'pdt_legacy_pro'});
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const expired=await f.purchase(),processing=await f.purchase(user('processing'));
  const boundOrder=await f.purchase(user('bound'));
  Object.assign(processing,{payment_id:'pay_busy',payment_status:'processing'});
  const p={business_id:'bus_fixture',payment_id:'pay_legacy',metadata:{order:randomUUID(),kind:'pro50'},
    customer:{customer_id:'cus_legacy',email:'legacy@example.test'},status:'succeeded',currency:'USD',
    total_amount:55,tax:5,checkout_session_id:'cks_legacy',product_cart:[{product_id:f.env.PRO_PRODUCT,quantity:1}],
    refunds:[],disputes:[]};
  f.payments.set(p.payment_id,p);
  now+=23*hour;
  f.flags.limited='/payments/'+p.payment_id;
  await f.event('payment.succeeded',{payment_id:p.payment_id});
  for(let i=1;i<16;i++){now+=6*60000;await f.service.tick()}
  delete f.flags.limited;
  const boundPayment=f.pay(boundOrder);
  boundOrder.payment_id=boundOrder.payment_status=null;
  f.payments.set(boundPayment.payment_id,{...boundPayment,refunds:[{}]});
  await f.event('payment.succeeded',boundPayment);
  for(let i=0;i<64;i++){
    const next=await f.service.tick();
    if(next===null)break;
    now=next;
  }
  assert.equal(await f.service.tick(),null);
  assert.equal(f.query('SELECT count(*) n FROM monthly_pending WHERE attempts=24').n,3);
  assert.equal(f.query('SELECT review FROM monthly_pending WHERE orderId=?',expired.data.metadata.order).review,2);
  for (const blocked of [processing,boundOrder]) {
    assert.equal(f.query('SELECT review FROM monthly_pending WHERE orderId=?',blocked.data.metadata.order).review,1);
  }
  assert.equal((await f.service.status(buyer,starter.id)).review,true);
  assert.equal(f.query("SELECT count(*) n FROM orders WHERE state='expired'").n,0);
  const service=await f.init();
  processing.payment_id=processing.payment_status=null;
  const reads=()=>f.calls.filter(p=>p.startsWith('/checkouts/'));
  const before=reads().length;
  assert.equal(await service.hook(...f.delivery('payment.succeeded',p)),202);
  const next=await service.tick();
  assert.equal(f.query('SELECT count(*) n FROM hosted_payment_notices WHERE orderId IS NULL').n,0);
  assert.equal(f.query("SELECT count(*) n FROM orders WHERE state='expired'").n,0);
  assert.ok(next>Date.now());
  now=next;
  assert.equal(await service.tick(),null);
  assert.deepEqual(reads().slice(before),['/checkouts/'+expired.id]);
  assert.equal(f.query('SELECT state FROM orders WHERE id=?',expired.data.metadata.order).state,'expired');
  assert.equal(f.query('SELECT count(*) n FROM monthly_pending WHERE review=1').n,2);
  assert.equal(f.query('SELECT count(*) n FROM grants').n,0);
  assert.equal(f.calls.filter(path=>path==='/checkouts').length,3);
});

for(const scheduled of [false,true])test('a frozen buyer can stop renewal after a throttled downgrade, late schedule='+scheduled,async t=>{
  const f=await managementFixture(t,proPlan);
  f.env.MONTHLY_PLAN_CHANGES='enabled';
  const stale=await f.selection(proPlan);
  const downgrade=await f.selection(starter);
  f.flags.changeLimited=true;
  assert.deepEqual(await f.service.manage(buyer,downgrade),{retryAfter:120});
  assert.deepEqual((await f.service.status(buyer)).allowedTiers,[]);
  delete f.flags.changeLimited;
  f.advance(120000);
  for(let i=0;i<3;i++){await f.service.tick();f.advance(30000)}
  assert.equal((await f.selection(starter)).action,'change');
  assert.deepEqual((await f.service.status(buyer)).allowedTiers,[starter.id]);
  await f.service.hook(...f.delivery('dispute.lost',{payment_id:f.session.payment_id}));
  const service=await f.restart();
  await service.tick();
  f.advance(10*hour);
  await service.tick();
  const status=()=>service.status(buyer,proPlan.id);
  const next=async()=>({...stale,...(await status()).management});
  const active=await status();
  assert.equal(active.autoRenew,true);
  assert.equal(active.review,true);
  assert.equal(active.management.action,'cancel');
  await assert.rejects(service.manage(buyer,stale));
  await assert.rejects(service.manage(buyer,downgrade));
  assert.deepEqual(f.writes.map(w=>w.method),['POST']);
  const consent=await next();
  if(scheduled){
    f.sub.scheduled_change={id:'chg_late',product_id:'pdt_'+starter.id,quantity:1,addons:[],
      tax_inclusive:false,payment_frequency_count:1,payment_frequency_interval:'Month',
      effective_at:f.sub.next_billing_date,recurring_pre_tax_amount:starter.amount};
    await assert.rejects(service.manage(buyer,consent),/subscription_changed/);
    assert.equal((await status()).management.action,'keep');
    assert.deepEqual(f.writes.map(w=>w.method),['POST']);
    await service.manage(buyer,await next());
    await assert.rejects(service.manage(buyer,consent));
    assert.equal((await status()).management.action,'cancel');
  }
  await service.manage(buyer,await next());
  assert.equal((await status()).autoRenew,false);
  assert.equal((await status()).ready,false);
  assert.deepEqual(f.writes.map(w=>w.method),scheduled?['POST','DELETE','PATCH']:['POST','PATCH']);
  assert.equal(f.query('SELECT count(*) n FROM hosted_plan_changes').n,0);
});

for (const noticeFirst of [false, true])
test('held initial payment can be canceled and does not block a later clean period, notice=' + noticeFirst, async t => {
  const f = await fixture(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  f.env.MONTHLY_PLAN_CHANGES = 'enabled';
  const session = await f.purchase();
  const payment = f.pay(session);
  payment.disputes = [{dispute_id:'dp_initial'}];
  if (noticeFirst) await f.event('dispute.opened', {payment_id:payment.payment_id});
  await f.event('payment.succeeded', payment);
  await f.event('payment.succeeded', payment);
  const status = await f.service.status(buyer, starter.id);
  assert.equal(status.ready, false);
  assert.equal(status.review, true);
  assert.equal(status.management?.action, 'cancel');
  assert.equal(f.query('SELECT count(*) n FROM grants').n, 1);
  assert.equal(f.or.keys.length, 0);
  assert.equal(f.service.receipt(buyer), null);
  now += month;
  await f.event('payment.succeeded', f.pay(session, true));
  assert.equal((await f.service.status(buyer)).ready, true);
  assert.equal(f.or.keys.length, 1);
  assert.equal(f.query('SELECT count(*) n FROM grants').n, 2);
});

for (const metadata of [{}, {upgrade:'unknown'}])
test('an unmatched held plan change cannot advance the period, upgrade=' + !!metadata.upgrade, async t => {
  const f = await managementFixture(t, proPlan);
  f.advance(month);
  f.session.data.product_cart[0].product_id = 'pdt_' + starter.id;
  const held = f.pay(f.session, true);
  held.charge_type = 'plan_change';
  held.metadata = {...held.metadata, ...metadata};
  held.disputes = [{dispute_id:'dp_other'}];
  await f.event('payment.succeeded', held);
  assert.equal(f.query('SELECT count(*) n FROM grants').n, 1);
  assert.equal(f.or.keys.length, 1);
});

for(const adjustment of [{refund_status:'succeeded'},{refunds:[{refund_id:'rf_single'}]},{disputes:[{dispute_id:'dp_single'}]}])
test('a verified held renewal preserves cancellation and continuity: '+Object.keys(adjustment)[0],async t=>{
  const f=await fixture(t);
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  f.env.MONTHLY_PLAN_CHANGES='enabled';
  const session=await f.purchase();
  await f.event('payment.succeeded',f.pay(session));
  now+=month;
  const held=Object.assign(f.pay(session,true),adjustment);
  await f.event('payment.succeeded',held);
  await f.event('payment.succeeded',held);
  const status=await f.service.status(buyer,starter.id);
  assert.equal(status.ready,false);
  assert.equal(status.autoRenew,true);
  assert.equal(status.management?.action,'cancel');
  assert.equal(status.review,true);
  assert.equal(f.query('SELECT count(*) n FROM grants').n,2);
  assert.equal(f.or.keys.length,1);
  assert.equal(f.or.keys[0].disabled,true);
  assert.equal(f.service.receipt(buyer),null);
  now+=month;
  await f.event('payment.succeeded',f.pay(session,true));
  assert.equal((await f.service.status(buyer)).ready,true);
  assert.equal(f.or.keys.length,2);
  assert.equal(f.query('SELECT count(*) n FROM grants').n,3);
});

test('lost cancellation remains uncertain through disabled controls and exhausted readbacks',async t=>{
  const f=await managementFixture(t);
  f.env.MONTHLY_PLAN_CHANGES='enabled';
  f.flags.cancelLost=true;
  assert.deepEqual(await f.service.manage(buyer,await f.selection(starter)),{retryAfter:120});
  assert.equal(f.sub.cancel_at_next_billing_date,true);
  f.env.MONTHLY_PLAN_CHANGES='disabled';
  const service=await f.restart();
  const status=()=>service.status(buyer,starter.id);
  assert.equal((await status()).management,undefined);
  assert.equal((await status()).cancellationPending,true);
  for(let i=0;i<16;i++){
    f.advance(6*60000);
    await service.tick();
  }
  f.advance(6*60000);
  f.env.MONTHLY_PLAN_CHANGES='enabled';
  const recovery=await status();
  assert.equal(recovery.management.action,'cancel');
  assert.equal(recovery.cancellationPending,true);
  delete f.flags.limited;
  await service.manage(buyer,await f.selection(starter));
  const confirmed=await status();
  assert.equal(confirmed.cancellationPending,false);
  assert.equal(confirmed.autoRenew,false);
  assert.equal(f.writes.length,1);
});

for(const later of ['absent','scheduled','cancelled'])test('a delayed downgrade survives a second 429 on cancellation: '+later,async t=>{
  const f=await managementFixture(t,proPlan);
  f.env.MONTHLY_PLAN_CHANGES='enabled';
  f.flags.changeLimited=true;
  assert.deepEqual(await f.service.manage(buyer,await f.selection(starter)),{retryAfter:120});
  delete f.flags.changeLimited;
  async function waitUntilReview(service){
    f.advance(120000);
    for(let i=0;i<3;i++){await service.tick();f.advance(30000)}
  }
  await waitUntilReview(f.service);
  await f.event('dispute.lost',{payment_id:f.session.payment_id});
  const consent=await f.selection(proPlan);
  assert.equal(consent.action,'cancel');
  f.flags.cancelLimited=true;
  assert.deepEqual(await f.service.manage(buyer,consent),{retryAfter:120});
  delete f.flags.cancelLimited;
  if(later==='scheduled')f.sub.scheduled_change={id:'chg_late',product_id:'pdt_'+starter.id,
    quantity:1,addons:[],tax_inclusive:false,payment_frequency_count:1,payment_frequency_interval:'Month',
    effective_at:f.sub.next_billing_date,recurring_pre_tax_amount:starter.amount};
  if(later==='cancelled')f.sub.cancel_at_next_billing_date=true;
  const service=await f.restart();
  await waitUntilReview(service);
  const status=()=>service.status(buyer,proPlan.id);
  const next=async()=>({...consent,...(await status()).management});
  assert.deepEqual(f.writes.map(w=>w.method),['POST','PATCH']);
  await assert.rejects(service.manage(buyer,consent));
  if(later==='scheduled'){
    assert.equal((await next()).action,'keep');
    await service.manage(buyer,await next());
  }
  if(later!=='cancelled'){
    assert.equal((await next()).action,'cancel');
    await service.manage(buyer,await next());
    if(later==='absent')assert.equal(f.writes[1].key,f.writes.at(-1).key);
  }
  assert.equal((await status()).autoRenew,false);
  assert.equal((await status()).ready,false);
  assert.equal(f.query('SELECT count(*) n FROM hosted_plan_changes').n,0);
  assert.equal(f.query('SELECT count(*) n FROM hosted_cancellations').n,0);
  assert.equal(f.writes.filter(w=>w.method==='POST').length,1);
});

for (const discovered of ['readback', 'fresh confirmation']) {
  test('a late downgrade must not hide a still later confirmed cancellation via ' + discovered, async t => {
    const f = await managementFixture(t, proPlan);
    f.env.MONTHLY_PLAN_CHANGES = 'enabled';
    const status = () => f.service.status(buyer, proPlan.id);
    async function settleReads() {
      f.advance(120000);
      for (let i = 0; i < 3; i++) {
        await f.service.tick();
        f.advance(30000);
      }
    }
    f.flags.changeLimited = true;
    assert.deepEqual(await f.service.manage(buyer, await f.selection(starter)), {retryAfter:120});
    delete f.flags.changeLimited;
    await settleReads();
    await f.event('dispute.lost', {payment_id:f.session.payment_id});
    const cancel = await f.selection(proPlan);
    assert.equal(cancel.action, 'cancel');
    f.flags.cancelLimited = true;
    assert.deepEqual(await f.service.manage(buyer, cancel), {retryAfter:120});
    delete f.flags.cancelLimited;

    if (discovered === 'fresh confirmation') await settleReads();
    f.sub.scheduled_change = {
      id:'chg_late', product_id:'pdt_' + starter.id, quantity:1, addons:[],
      tax_inclusive:false, payment_frequency_count:1, payment_frequency_interval:'Month',
      effective_at:f.sub.next_billing_date, recurring_pre_tax_amount:starter.amount,
    };
    if (discovered === 'readback') {
      f.advance(120000);
      await f.service.tick();
    } else {
      const fresh = await f.selection(proPlan);
      assert.equal(fresh.action, 'cancel');
      await assert.rejects(f.service.manage(buyer, fresh), /subscription_changed/);
    }
    assert.deepEqual(f.writes.map(w => w.method), ['POST', 'PATCH']);
    delete f.sub.scheduled_change;
    f.sub.cancel_at_next_billing_date = true;
    await f.event('subscription.updated', {subscription_id:f.sub.subscription_id});
    const view = async () => {
      const s = await status();
      return {
        autoRenew:s.autoRenew,
        cancellationPending:!!s.cancellationPending,
        action:s.management?.action ?? null,
        nextPlan:f.query('SELECT nextPlan FROM ai_contracts').nextPlan,
        ready:s.ready,
        changes:f.query('SELECT count(*) AS n FROM hosted_plan_changes').n,
        cancellations:f.query('SELECT count(*) AS n FROM hosted_cancellations').n,
      };
    };
    const first = await view();
    for (let i = 0; i < 16; i++) {
      f.advance(6 * 60000);
      await f.service.tick();
    }
    const last = await view();
    const expected = {autoRenew:false, cancellationPending:false, action:null,
      nextPlan:null, ready:false, changes:0, cancellations:0};
    assert.deepEqual(f.writes.map(w => w.method), ['POST', 'PATCH']);
    assert.deepEqual({first, last}, {first:expected, last:expected});
  });
}

for (const first of ['active', 'cancelled']) {
  test('a verified downgrade remains identifiable on terminal readback after ' + first, async t => {
    const f = await managementFixture(t, proPlan);
    f.env.MONTHLY_PLAN_CHANGES = 'enabled';
    await f.service.manage(buyer, await f.selection(starter));
    assert.equal((await f.selection(proPlan)).action, 'keep');
    const subscription_id = f.sub.subscription_id;
    delete f.sub.scheduled_change;
    f.sub.cancel_at_next_billing_date = true;
    if (first === 'active') await f.event('subscription.updated', {subscription_id});
    f.advance(month);
    Object.assign(f.sub, {
      status:'cancelled', product_id:'pdt_' + starter.id, recurring_pre_tax_amount:starter.amount,
    });
    if (first === 'cancelled') await f.event('subscription.updated', {subscription_id});
    await f.event('subscription.cancelled', {subscription_id});
    for (let i = 0; i < 16; i++) {
      f.advance(6 * 60000);
      await f.service.tick();
    }
    const s = await f.service.status(buyer, proPlan.id);
    const pending = f.query("SELECT count(*) n FROM hosted_events WHERE kind='subscription' AND state<>'processed'").n;
    assert.deepEqual({
      status:s.status, eligible:s.eligible, ready:s.ready, autoRenew:s.autoRenew, pending,
      grants:f.query('SELECT count(*) n FROM grants').n,
      writes:f.writes.map(w => w.method),
    }, {
      status:'canceled', eligible:true, ready:false, autoRenew:false, pending:0,
      grants:1, writes:['POST'],
    });
    const newSession = await f.purchase(buyer, proPlan);
    const count = f.sessions.size;
    const resumed = await f.service.status(buyer);
    assert.equal(resumed.hadPaidPeriod, true);
    assert.equal(resumed.paid, false);
    assert.equal(resumed.ready, false);
    assert.equal(resumed.resumePlan, proPlan.id);
    assert.deepEqual(await planForUser({request:async()=>resumed},buyer,'status',{},'native'),
      {ready:false,resumePlan:proPlan.id});
    assert.equal((await f.service.status(buyer, starter.id)).eligible, false);
    assert.equal((await f.purchase(buyer, proPlan)).id, newSession.id);
    assert.equal(f.sessions.size, count);
  });
}


test('portal cancellation after an uncertain schedule preserves the active period', async t => {
  const f = await managementFixture(t, proPlan);
  f.env.MONTHLY_PLAN_CHANGES = 'enabled';
  f.flags.changeLimited = true;
  assert.deepEqual(await f.service.manage(buyer, await f.selection(starter)), {retryAfter:120});
  delete f.flags.changeLimited;
  f.sub.cancel_at_next_billing_date = true;
  f.advance(120000);
  await f.event('subscription.updated', {subscription_id:f.sub.subscription_id});
  for (let i = 0; i < 17; i++) { f.advance(360000); await f.service.tick(); }
  const status = await f.service.status(buyer, proPlan.id);
  assert.equal(status.autoRenew, false);
  assert.equal(status.ready, true);
  assert.equal(status.management, undefined);
  assert.equal(f.query("SELECT count(*) n FROM hosted_events WHERE kind='subscription' AND state='review'").n, 0);
});

test('a past upgrade reference cannot turn a held downgrade into another upgrade', async t => {
  const f = await managementFixture(t);
  f.env.MONTHLY_PLAN_CHANGES = 'enabled';
  const input = await f.selection(proPlan);
  const quote = await f.service.manage(buyer, {...input, action:'quote'});
  await f.service.manage(buyer, {...input, ...quote});
  const paid = f.settle();
  await f.event('payment.succeeded', paid);
  assert.equal((await f.service.status(buyer)).plan, proPlan.id);
  await f.service.manage(buyer, await f.selection(starter));
  delete f.sub.scheduled_change;
  f.advance(month);
  f.session.data.product_cart[0].product_id = 'pdt_' + starter.id;
  const held = f.pay(f.session, true);
  held.charge_type = 'plan_change';
  held.metadata = {...paid.metadata};
  assert.ok(held.metadata.upgrade);
  held.disputes = [{dispute_id:'dp_held'}];
  await f.event('payment.succeeded', held);
  const state = await f.service.status(buyer, starter.id);
  assert.equal(state.ready, false);
  assert.equal(state.review, true);
  assert.equal(state.management?.action, 'cancel');
  assert.equal(f.query('SELECT count(*) n FROM grants').n, 3);
  assert.equal(f.or.keys.length, 2);
  f.advance(month);
  await f.event('payment.succeeded', f.pay(f.session, true));
  assert.equal((await f.service.status(buyer)).ready, true);
  assert.equal(f.query('SELECT count(*) n FROM grants').n, 4);
});

for (const charge of ['renewal', 'plan_change'])
for (const retired of [false, true])
test('a disputed downgrade stays frozen without breaking the next renewal, ' + charge + ', retired=' + retired, async t => {
  const f = await managementFixture(t, proPlan);
  f.env.MONTHLY_PLAN_CHANGES = 'enabled';
  await f.service.manage(buyer, await f.selection(starter));
  delete f.sub.scheduled_change;
  if (retired) {
    f.sub.cancel_at_next_billing_date = true;
    await f.event('subscription.updated', {subscription_id:f.sub.subscription_id});
  }
  f.advance(month);
  f.session.data.product_cart[0].product_id = 'pdt_' + starter.id;
  const held = f.pay(f.session, true);
  held.charge_type = charge;
  held.disputes = [{dispute_id:'dp_late'}];
  await f.event('payment.succeeded', held);
  await f.event('payment.succeeded', held);
  const status = await f.service.status(buyer, starter.id);
  assert.equal(status.ready, false);
  assert.equal(status.review, true);
  assert.equal(status.management?.action, 'cancel');
  assert.equal(f.query('SELECT count(*) n FROM grants').n, 2);
  assert.equal(f.or.keys.length, 1);
  assert.equal(f.or.keys[0].disabled, true);
  f.advance(month);
  await f.event('payment.succeeded', f.pay(f.session, true));
  assert.equal((await f.service.status(buyer)).ready, true);
  assert.equal(f.query('SELECT count(*) n FROM grants').n, 3);
});

for (const schedule of ['uncertain', 'confirmed', 'stale'])
test('an exact paid downgrade after cancellation reconciles once, schedule=' + schedule, async t => {
  const f = await managementFixture(t, proPlan);
  f.env.MONTHLY_PLAN_CHANGES = 'enabled';
  if (schedule === 'uncertain') {
    f.flags.changeLimited = true;
    await f.service.manage(buyer, await f.selection(starter));
    delete f.flags.changeLimited;
    f.advance(120000);
    for (let i = 0; i < 3; i++) { await f.service.tick(); f.advance(30000); }
    await f.event('dispute.lost', {payment_id:f.session.payment_id});
    await f.service.manage(buyer, await f.selection(proPlan));
    assert.equal((await f.service.status(buyer)).autoRenew, false);
  } else {
    await f.service.manage(buyer, await f.selection(starter));
    delete f.sub.scheduled_change;
    f.sub.cancel_at_next_billing_date = true;
    await f.event('subscription.updated', {subscription_id:f.sub.subscription_id});
    if (schedule === 'stale') {
      f.sub.cancel_at_next_billing_date = false;
      await f.event('subscription.updated', {subscription_id:f.sub.subscription_id});
      f.sub.cancel_at_next_billing_date = true;
      assert.equal(f.query('SELECT nextPlan FROM ai_contracts').nextPlan, null);
      assert.equal(f.or.keys.length, 1);
    }
  }
  f.advance(month);
  f.session.data.product_cart[0].product_id = 'pdt_' + starter.id;
  const receipt = f.pay(f.session, true);
  receipt.charge_type = 'plan_change';
  f.subscriptions.get(receipt.subscription_id).cancel_at_next_billing_date = true;
  await f.event('payment.succeeded', receipt);
  assert.equal(f.query('SELECT nextPlan FROM ai_contracts').nextPlan, null);
  assert.equal(f.query('SELECT count(*) n FROM hosted_ending_products').n, 0);
  await f.event('payment.succeeded', receipt);
  for (let i = 0; i < 16; i++) {
    f.advance(6 * 60000);
    await f.service.tick();
  }
  const s = await (await f.restart()).status(buyer, starter.id);
  assert.deepEqual({
    plan:s.plan, ready:s.ready, autoRenew:s.autoRenew, grants:f.query('SELECT count(*) n FROM grants').n,
    pending:f.query("SELECT count(*) n FROM hosted_events WHERE kind='payment' AND state<>'processed'").n,
  }, {plan:starter.id, ready:true, autoRenew:false, grants:2, pending:0});
});

test('a retired downgrade cannot be used to deliver a different product', async t => {
  const f = await managementFixture(t, proPlan);
  f.env.MONTHLY_PLAN_CHANGES = 'enabled';
  await f.service.manage(buyer, await f.selection(starter));
  delete f.sub.scheduled_change;
  f.sub.cancel_at_next_billing_date = true;
  await f.event('subscription.updated', {subscription_id:f.sub.subscription_id});
  assert.equal(f.query('SELECT nextPlan FROM ai_contracts').nextPlan, null);
  f.advance(month);
  f.session.data.product_cart[0].product_id = 'pdt_' + ultra.id;
  const receipt = f.pay(f.session, true);
  receipt.charge_type = 'plan_change';
  await f.event('payment.succeeded', receipt);
  assert.equal(f.query('SELECT count(*) n FROM grants').n, 1);
  assert.equal(f.query('SELECT nextPlan FROM ai_contracts').nextPlan, null);
  assert.equal(f.query('SELECT plan FROM hosted_ending_products').plan, starter.id);
  assert.equal((await f.service.status(buyer, ultra.id)).ready, false);
});

test('first unpaid session remains resumable on the original plan without creating a second order',async t=>{
 const f=await fixture(t);
 await f.purchase();
 assert.equal((await f.service.status(buyer)).resumePlan,'starter');
 assert.equal((await f.service.status(buyer,'starter')).eligible,true);
 assert.equal((await f.service.status(buyer,'plus')).eligible,false);
 await f.service.checkout(buyer,'starter',terms(starter));
 assert.equal(f.sessions.size,1);
});

for (const observed of ['webhook','readback','processing']) {
  test('monthly resume waits for payment reconciliation after '+observed,async t=>{
    let now=Date.now();
    t.mock.method(Date,'now',()=>now);
    const f=await fixture(t);
    const session=await f.purchase();
    const other=user('unpaid');
    await f.purchase(other);
    if (observed==='processing') {
      Object.assign(session,{payment_id:'pay_processing',payment_status:'processing'});
    } else {
      const payment=f.pay(session);
      if (observed==='webhook') {
        assert.equal(await f.service.hook(...f.delivery('payment.succeeded',payment)),202);
        session.payment_id=session.payment_status=null;
      }
    }
    now+=20000;
    for (const load of [()=>f.service,f.init]) {
      const service=await load();
      const status=await service.status(buyer,starter.id);
      assert.equal(status.pending,true);
      assert.equal(status.ready,false);
      assert.equal(status.eligible,false);
      assert.equal(status.resumePlan,undefined);
      const client=routes({PRIVATE_CONFIG:'{}',MONTHLY_CONFIG:'configured',MONTHLY:{getByName:()=>service}});
      assert.deepEqual(await planForUser(client,buyer,'status',{},'native'),
        {ready:false,paid:false,pending:true,review:false});
      assert.equal((await service.status(other)).resumePlan,starter.id);
    }
    if (observed==='processing') {
      session.payment_status='failed';
      now+=60000;
      assert.equal((await f.service.status(buyer)).resumePlan,starter.id);
      assert.equal((await f.purchase()).id,session.id);
    }
    assert.equal(f.sessions.size,2);
  });
}

test('do not advertise an old checkout before attributing an ID-only payment',async t=>{
  const f=await fixture(t);
  const session=await f.purchase();
  const payment=f.pay(session);
  session.payment_id=session.payment_status=null;
  assert.equal(await f.service.hook(...f.delivery('payment.succeeded',{payment_id:payment.payment_id})),202);
  const service=await f.init();
  assert.equal((await service.status(buyer)).resumePlan,undefined);
  await service.tick();
  assert.equal((await service.status(buyer)).paid,true);
  assert.equal(f.sessions.size,1);
});

test('seller-managed checkout uses real prices for every tier and issues paid keys at full allowance',async t=>{
  const f=await fixture(t,{MONTHLY_FUNDING_MODE:'seller-managed'});
  f.or.options.credits.total_credits=1.756876;
  f.or.options.credits.total_usage=0;
  for (const plan of commercialPlans) {
    const who=user('account-'+plan.id);
    assert.equal((await f.service.status(who,plan.id)).eligible,true);
    const session=await f.purchase(who,plan);
    assert.equal(session.data.product_cart[0].product_id,'pdt_'+plan.id);
    assert.equal(session.data.confirm,undefined);
    const p=f.pay(session);
    assert.equal(p.total_amount,plan.amount+p.tax);
    await f.event('payment.succeeded',{payment_id:p.payment_id});
    assert.equal(f.or.keys.at(-1).limit,plan.allowance/1e6);
    assert.equal((await f.service.status(who)).ready,true);
  }
  assert.equal(f.or.keys.length,6);
  assert.equal(f.sessions.size,6);
  const low=await fixture(t,{MONTHLY_FUNDING_MODE:'seller-managed'});
  low.or.options.credits.total_credits=1;
  assert.equal((await low.service.status(buyer,'starter')).eligible,false);
  await assert.rejects(low.purchase(),/funding_low/);
  assert.equal(low.sessions.size,0);
});

for(const proof of ['valid','policy','stale','brand','missing-date']) test('Dodo checkout requires verified policy acceptance before activation: '+proof,async t=>{
  const accepted=proof==='valid';
  const f=await fixture(t,{MONTHLY_HOSTED_TERMS:'enabled'});
  const plan=commercialPlans.find(p=>p.id==='max');
  const intent={atDodo:true,language:'en',revision:managedTermsRevision,cents:plan.amount};
  const {url}=await f.service.checkout(buyer,plan.id,intent);
  const session=f.sessions.get(url.split('/').at(-1));
  assert.equal(session.data.feature_flags.require_terms_acceptance,true);
  assert.equal(session.data.feature_flags.allow_customer_editing_business_name,true);
  assert.equal(session.data.feature_flags.single_page,true);
  assert.equal(f.or.keys.length,0);
  const count=()=>f.ledger.db.prepare("SELECT count(*) AS n FROM ai_history WHERE action='managed_model_terms'").get().n;
  assert.equal(count(),0);
  const paid=f.pay(session);
  Object.assign(paid,{terms_accepted:true,terms_accepted_at:proof==='missing-date'?null:iso(Date.now()-(proof==='stale'?3600000:0)),
    accepted_policies:[{brand_id:proof==='brand'?'bus_other':'bus_fixture',
      terms_of_service:proof==='policy'?'https://example.org/terms':'https://startupbot.ai/en/terms/'}]});
  const cold=await f.init();
  assert.equal(await cold.hook(...f.delivery('payment.succeeded',{payment_id:paid.payment_id})),202);
  await cold.tick();
  assert.equal(count(),Number(accepted));
  assert.equal((await cold.status(buyer)).ready,accepted);
  assert.equal(f.or.keys.length,Number(accepted));
});

for(const valid of [true,false]) test('upgrade via Dodo link never uses a saved card and only resumes the bound quote, valid='+valid,async t=>{
  const f=await managementFixture(t);
  f.env.MONTHLY_PLAN_CHANGES='enabled';
  f.env.MONTHLY_UPGRADE_CHECKOUT='hosted';
  f.flags.link=valid?'https://checkout.dodopayments.com/payment/pay_upgrade':'https://checkout.dodopayments.com.example.org/';
  const input=await f.selection(proPlan);
  assert.equal((await f.service.status(buyer,proPlan.id)).management.paymentLink,true);
  const quote=await f.service.manage(buyer,{...input,action:'quote'});
  assert.equal(quote.amount+quote.credit,proPlan.amount);
  assert.equal(quote.total,quote.amount+quote.tax);
  const confirm={...input,quote:quote.quote,total:quote.total};
  const result=await f.service.manage(buyer,confirm);
  assert.equal(result.url,valid?f.flags.link:undefined);
  assert.doesNotMatch(JSON.stringify(result),/client_secret|do-not-serialize/);
  assert.equal(f.writes.length,1);
  assert.equal(f.writes[0].body.collect_via_payment_link,true);
  assert.equal(f.writes[0].body.return_url,'https://app.startupbot.ai/billing/return');
  assert.equal(f.writes[0].body.on_payment_failure,'prevent_change');
  const cold=await f.restart();
  const pending=await cold.status(buyer,proPlan.id);
  assert.equal(pending.plan,starter.id);
  assert.equal(pending.management.resumeUrl,valid?f.flags.link:undefined);
  assert.equal((await cold.status(buyer)).resumeUpgrade,valid?proPlan.id:undefined);
  assert.equal((await cold.status(buyer,'ultra')).management.resumeUrl,undefined);
  assert.equal((await cold.status(user('other'),proPlan.id)).management,undefined);
  await assert.rejects(cold.manage(buyer,confirm));
  assert.equal(f.writes.length,1);
  f.advance(600001);
  assert.equal((await cold.status(buyer,proPlan.id)).management.resumeUrl,undefined);
});

for (const mode of ['delayed','stale-scope','other-id','declined']) test('bound checkout link outcome: '+mode,async t=>{
  const f=await managementFixture(t);
  f.env.MONTHLY_PLAN_CHANGES='enabled';
  f.env.MONTHLY_UPGRADE_CHECKOUT='hosted';
  f.flags.link='https://checkout.dodopayments.com/payment/pay_upgrade';
  const input=await f.selection(proPlan);
  const quote=await f.service.manage(buyer,{...input,action:'quote'});
  const confirm={...input,quote:quote.quote,total:quote.total};
  if(mode==='stale-scope'){
    delete f.env.MONTHLY_UPGRADE_CHECKOUT;
    await assert.rejects((await f.restart()).manage(buyer,confirm),/subscription_changed/);
    assert.equal(f.writes.length,0);
    return;
  }
  await f.service.manage(buyer,confirm);
  const initial={...f.sub};
  f.advance(520000);
  const payment=f.settle();
  const cold=await f.restart();
  if(mode==='declined'){
    Object.assign(f.sub,initial);
    payment.status='failed';
    f.advance(90001);
    await cold.tick();
    assert.equal((await cold.status(buyer,'pro')).upgradePending,true);
    f.advance(60000);
    await cold.tick();
    const state=await cold.status(buyer,'pro');
    assert.equal(state.plan,'starter');
    assert.equal(state.upgradePending,false);
    assert.equal(state.management.action,'upgrade');
    return;
  }
  if(mode==='other-id'){
    payment.payment_id='pay_other';
    f.payments.delete('pay_upgrade');
    f.payments.set(payment.payment_id,payment);
  }
  const event=f.delivery('payment.succeeded',payment);
  for(let i=0;i<2;i++){
    assert.equal(await cold.hook(...event),202);
    await cold.tick();
  }
  const state=await cold.status(buyer);
  assert.equal(state.plan,mode==='delayed'?'pro':'starter');
  assert.equal(state.upgradePending,mode!=='delayed');
  assert.equal(f.writes.length,1);
});


for (const timing of ['before-response','invalid-url']) for(const status of ['failed','succeeded'])
test('hosted upgrade ignores an unrelated '+status+' payment with identical metadata: '+timing,async t=>{
  const f=await managementFixture(t);
  Object.assign(f.env,{MONTHLY_PLAN_CHANGES:'enabled',MONTHLY_UPGRADE_CHECKOUT:'hosted'});
  f.flags.link=timing==='invalid-url'?'https://example.org/':'https://checkout.dodopayments.com/payment/pay_upgrade';
  const input=await f.selection(proPlan);
  const quote=await f.service.manage(buyer,{...input,action:'quote'});
  const original={...f.sub};
  async function unrelated(){
    f.advance(6000);
    const p=f.settle();
    f.payments.delete('pay_upgrade');
    p.payment_id='pay_second';
    p.status=status;
    f.payments.set(p.payment_id,p);
    if(status==='failed')Object.assign(f.sub,original);
    const cold=await f.restart();
    await cold.hook(...f.delivery('payment.'+status,p));
    await cold.tick();
    const state=await cold.status(buyer);
    assert.equal(state.plan,'starter');
    assert.equal(state.upgradePending,true);
  }
  let caught,checked=false;
  if(timing==='before-response')f.flags.beforeLink=async()=>{try{await unrelated();checked=true}catch(error){caught=error}};
  const response=await f.service.manage(buyer,{...input,quote:quote.quote,total:quote.total});
  if(caught)throw caught;
  if(timing==='before-response')assert.ok(checked);
  if(timing==='invalid-url')await unrelated();
  // The second success changed the provider subscription in this fixture.
  // Do not direct the buyer to pay again. It still cannot settle this link.
  assert.equal(response.url,timing==='invalid-url'||status==='succeeded'?undefined:f.flags.link);
  assert.equal(f.ledger.db.prepare("SELECT linkPayment FROM hosted_upgrades WHERE state='pending'").get().linkPayment,'pay_upgrade');
  assert.equal(f.writes.length,1);
  const correct=f.settle();
  const cold=await f.restart();
  await cold.hook(...f.delivery('payment.succeeded',correct));
  await cold.tick();
  assert.equal((await cold.status(buyer)).plan,'pro');
});

async function hostedChange(t,mode){
  const f=await managementFixture(t);
  Object.assign(f.env,{MONTHLY_PLAN_CHANGES:'enabled',MONTHLY_UPGRADE_CHECKOUT:'hosted'});
  f.flags.link='https://checkout.dodopayments.com/payment/pay_upgrade';
  f.flags.ambiguous=mode==='lost';
  if(mode==='boundary'){
    // Dodo returned an unexpectedly long link despite adequate headroom.
    f.flags.lifetime=960000;
    f.advance(Date.parse(f.sub.next_billing_date)-Date.now()-720000);
  }
  const input=await f.selection(proPlan);
  const quote=await f.service.manage(buyer,{...input,action:'quote'});
  const result=await f.service.manage(buyer,{...input,quote:quote.quote,total:quote.total});
  assert.equal(result.url,['lost','boundary'].includes(mode)?undefined:f.flags.link);
  return f;
}

for(const mode of ['lost','boundary'])test('hosted upgrade settles once even across '+mode,async t=>{
  const f=await hostedChange(t,mode);
  const end=Date.parse(f.sub.next_billing_date);
  f.advance(mode==='boundary'?1120000:520000);
  const p=f.settle();
  const service=await f.restart();
  const delivery=f.delivery('payment.succeeded',p);
  for(let i=0;i<3;i++){
    await service.hook(...delivery);
    await service.tick();
    f.advance(30000);
  }
  const status=await service.status(buyer);
  assert.equal(status.plan,'pro');
  assert.equal(status.upgradePending,false);
  assert.equal(f.writes.length,1);
  const grants=f.ledger.db.prepare('SELECT start,end FROM grants ORDER BY start').all();
  assert.equal(grants.length,2);
  if(mode==='boundary'){
    assert.equal(grants[0].end,end);
    assert.equal(grants[1].start,end+400000);
  }
});

for(const mode of ['expired','lost','processing','race'])test('hosted upgrade checks provider release before unlock: '+mode,async t=>{
  const f=await hostedChange(t,mode);
  const sub={...f.sub};
  const p=f.settle();
  Object.assign(f.sub,sub);
  p.status=mode==='processing'?'processing':'requires_payment_method';
  if(mode==='lost')f.payments.delete(p.payment_id);
  const service=await f.restart();
  f.advance(660001);
  f.flags.onPreview=()=>{throw Error('PENDING_PLAN_CHANGE_EXISTS')};
  await service.tick();
  assert.equal((await service.status(buyer)).upgradePending,true);
  f.flags.onPreview=()=>{if(mode==='race')p.status='processing'};
  f.advance(300000);
  await service.tick();
  const status=await service.status(buyer,proPlan.id);
  const held=['processing','race'].includes(mode);
  assert.equal(status.upgradePending,held);
  assert.equal(status.plan,'starter');
  if(!held){
    assert.equal(status.management.action,'upgrade');
    assert.equal((await service.status(buyer,starter.id)).management.action,'cancel');
  }
  assert.equal(f.writes.length,1);
});

for(const [key,changed] of Object.entries({
  product:{productBrand:'other'},brand:{policyBrand:'other'},unavailable:{policyStatus:403},
  terms:{policy:{terms_of_service:'https://example.org/terms'}},privacy:{policy:{privacy_policy:null}},
}))test('hosted checkout checks brand and current policies before creating the order: '+key,async t=>{
  const f=await fixture(t,{MONTHLY_HOSTED_TERMS:'enabled'});
  Object.assign(f.flags,changed);
  const intent={atDodo:true,language:'en',revision:managedTermsRevision,cents:starter.amount};
  await assert.rejects(f.service.checkout(buyer,starter.id,intent),/price_review|model_terms_required|dodo_unavailable/);
  assert.equal(f.calls.includes('/checkouts'),false);
  assert.equal(f.ledger.db.prepare('SELECT COUNT(*) n FROM orders').get().n,0);
  for(const prop of Object.keys(changed))delete f.flags[prop];
  assert.ok((await f.service.checkout(buyer,starter.id,intent)).url);
});

for(const mode of ['expired','lost','processing'])test('hosted expiry never wins against settlement during subscription read: '+mode,async t=>{
  const f=await hostedChange(t,mode);
  const sub={...f.sub},payment=f.settle(),paid={...f.sub};
  Object.assign(f.sub,sub);
  payment.status='requires_payment_method';
  if(mode==='lost')f.payments.delete(payment.payment_id);
  const service=await f.restart();
  f.advance(661000);
  let observed=false;
  f.flags.onSubRead=async()=>{
    delete f.flags.onSubRead;
    // The payment projection can lag behind a success notice during this GET.
    if(mode==='processing')payment.status='processing';
    else assert.equal(await service.hook(...f.delivery('payment.succeeded',{...payment,status:'succeeded'})),202);
    observed=true;
  };
  await service.tick();
  assert.ok(observed);
  assert.equal((await service.status(buyer)).upgradePending,true);
  Object.assign(f.sub,paid);
  payment.status='succeeded';
  f.payments.set(payment.payment_id,payment);
  for(let i=0;i<3;i++){f.advance(300001);await service.tick()}
  const status=await service.status(buyer);
  assert.equal(status.plan,'pro');
  assert.equal(status.upgradePending,false);
  assert.equal(f.ledger.db.prepare('SELECT count(*) n FROM grants').get().n,2);
  assert.equal(f.writes.length,1);
});

test('hosted checkout recovers a genuinely paid upgrade despite a declined lookalike and a lost response',async t=>{
  const f=await hostedChange(t,'lost');
  const sub={...f.sub},p=f.settle();
  Object.assign(f.sub,sub);
  f.payments.delete(p.payment_id);
  f.payments.set('pay_second',{...p,payment_id:'pay_second',status:'failed'});
  const service=await f.restart();
  f.flags.onPreview=()=>{throw Error('PENDING_PLAN_CHANGE_EXISTS')};
  for(const delay of [61000,460000]){
    f.advance(delay);
    await service.tick();
    assert.equal((await service.status(buyer)).upgradePending,true);
    assert.equal(f.ledger.db.prepare("SELECT linkPayment FROM hosted_upgrades WHERE state='pending'").get().linkPayment,'');
  }
  const paid=f.settle();
  await service.hook(...f.delivery('payment.succeeded',paid));
  await service.tick();
  assert.equal((await service.status(buyer)).plan,'pro');
  assert.equal(f.writes.length,1);
});

for(const enabled of ['enabled','disabled'])test('hosted checkout releases an abandoned payment in servicing with changes '+enabled,async t=>{
  const f=await hostedChange(t,'expired');
  const sub={...f.sub},p=f.settle();
  Object.assign(f.sub,sub);
  p.status='requires_payment_method';
  f.env.MONTHLY_ENROLL='servicing';
  f.env.MONTHLY_PLAN_CHANGES=enabled;
  const service=await f.restart();
  f.advance(661000);
  await service.tick();
  assert.equal((await service.status(buyer)).upgradePending,false);
  assert.equal((await service.status(buyer,starter.id)).management?.action,enabled==='enabled'?'cancel':undefined);
  assert.equal((await service.status(buyer,proPlan.id)).management,undefined);
  assert.equal(f.writes.length,1);
});

test('ID-only success outlives stale subscription and payment list after a lost hosted response',async t=>{
  const f=await hostedChange(t,'lost');
  const sub={...f.sub},p=f.settle(),paid={...f.sub};
  Object.assign(f.sub,sub);
  f.flags.listMissing=true;
  let service=await f.restart();
  f.advance(661000);
  let delivered=false;
  f.flags.onSubRead=async()=>{
    delete f.flags.onSubRead;
    assert.equal(await service.hook(...f.delivery('payment.succeeded',{payment_id:p.payment_id})),202);
    delivered=true;
  };
  for(let i=0;i<3;i++){
    await service.tick();
    f.advance(2100);
    service=await f.restart();
  }
  assert.equal(delivered,true);
  assert.equal((await service.status(buyer)).upgradePending,true);
  assert.equal(f.ledger.db.prepare("SELECT linkNotice FROM hosted_upgrades WHERE state='pending'").get().linkNotice,1);
  Object.assign(f.sub,paid);
  f.flags.listMissing=false;
  await service.tick();
  f.advance(300001);
  await service.tick();
  assert.equal((await service.status(buyer)).plan,'pro');
  assert.equal(f.ledger.db.prepare('SELECT count(*) n FROM grants').get().n,2);
  assert.equal(f.writes.length,1);
});

test('lost checkout rechecks payment state after the final list read',async t=>{
  const f=await hostedChange(t,'lost');
  const sub={...f.sub},payment=f.settle(),paid={...f.sub};
  Object.assign(f.sub,sub);
  payment.status='requires_payment_method';
  let lists=0;
  f.flags.onListRead=()=>{if(++lists===2)payment.status='succeeded'};
  const service=await f.restart();
  f.advance(661000);
  await service.tick();
  assert.equal(lists,2);
  assert.equal((await service.status(buyer)).upgradePending,true);
  Object.assign(f.sub,paid);
  await service.hook(...f.delivery('payment.succeeded',payment));
  await service.tick();
  assert.equal((await service.status(buyer)).plan,'pro');
  assert.equal(f.writes.length,1);
});

test('a lost expired upgrade waits for an unrelated notice without exhausting retries and resumes after attribution',async t=>{
  const f=await hostedChange(t,'lost');
  const db=f.ledger.db;
  f.advance(661000);
  db.prepare("INSERT INTO hosted_payment_notices VALUES('pay_unknown',NULL,?)").run(Date.now());
  db.prepare("UPDATE hosted_events SET attempts=15 WHERE kind='upgrade'").run();
  const state=()=>db.prepare("SELECT state FROM hosted_events WHERE kind='upgrade'").get().state;
  const service=await f.restart();
  await service.tick();
  assert.equal(state(),'waiting_notice');
  for(let i=0;i<17;i++){f.advance(300001);await service.tick()}
  assert.equal(state(),'waiting_notice');
  assert.equal((await service.status(buyer)).upgradePending,true);
  db.prepare("DELETE FROM hosted_payment_notices WHERE payment='pay_unknown'").run();
  const cold=await f.restart();
  await cold.tick();
  assert.equal(state(),'processed');
  const status=await cold.status(buyer,starter.id);
  assert.equal(status.upgradePending,false);
  assert.equal(status.management.action,'cancel');
  assert.equal(f.writes.length,1);
});

test('a delayed paid upgrade is polled even if another ID-only receipt stays unattributed',async t=>{
  const f=await hostedChange(t,'lost');
  const db=f.ledger.db, old={...f.sub};
  const p=f.settle(),paid={...f.sub};
  Object.assign(f.sub,old);
  f.flags.listMissing=true;
  f.advance(661000);
  db.prepare("INSERT INTO hosted_payment_notices VALUES('pay_unassigned',NULL,?)").run(Date.now());
  db.prepare("UPDATE hosted_events SET attempts=15 WHERE kind='upgrade'").run();
  const service=await f.restart();
  const event=()=>db.prepare("SELECT state,nextAt FROM hosted_events WHERE kind='upgrade'").get();
  assert.equal(await service.tick(),event().nextAt);
  assert.equal(event().state,'waiting_notice');
  assert.ok(event().nextAt>Date.now() && event().nextAt<=Date.now()+300000);
  f.flags.listMissing=false;
  Object.assign(f.sub,paid);
  f.advance(300001);
  const cold=await f.restart();
  await cold.tick();
  assert.equal((await cold.status(buyer)).plan,'pro');
  assert.equal(event().state,'processed');
  assert.ok(db.prepare("SELECT 1 FROM hosted_payment_notices WHERE payment='pay_unassigned'").get());
  await cold.hook(...f.delivery('payment.succeeded',p));
  await cold.tick();
  assert.equal(db.prepare('SELECT count(*) n FROM grants').get().n,2);
  assert.equal(f.writes.length,1);
});

for(const source of ['session','read','webhook'])test('positive evidence survives stale expiry and hides paid upgrade link: '+source,async t=>{
  const f=await hostedChange(t,source==='session'?'lost':'normal');
  const original={...f.sub},payment=f.settle(),paid={...f.sub};
  Object.assign(f.sub,original);
  const service=await f.restart();
  if(source==='session'){
    f.flags.listMissing=true;
    f.payments.delete(payment.payment_id);
    await service.hook(...f.delivery('payment.succeeded',{payment_id:payment.payment_id,checkout_session_id:'cks_upgrade'}));
  }else{
    if(source==='webhook'){
      await service.hook(...f.delivery('payment.succeeded',{payment_id:payment.payment_id}));
    }else{
      f.advance(6000);
      await service.tick();
    }
    const status=await service.status(buyer,proPlan.id);
    assert.equal(status.management.resumeUrl,undefined);
    assert.deepEqual(status.allowedTiers,[]);
    payment.status='requires_payment_method';
  }
  f.advance(661000);
  const cold=await f.restart();
  await cold.tick();
  assert.equal((await cold.status(buyer)).upgradePending,true);
  Object.assign(f.sub,paid);
  f.flags.listMissing=false;
  payment.status='succeeded';
  f.payments.set(payment.payment_id,payment);
  f.advance(300001);
  await cold.tick();
  assert.equal((await cold.status(buyer)).plan,'pro');
  assert.equal(f.ledger.db.prepare('SELECT count(*) n FROM grants').get().n,2);
  assert.equal(f.writes.length,1);
});

for(const status of ['failed','cancelled','requires_payment_method','processing'])test('each declined upgrade retry verified before release: '+status,async t=>{
  const f=await hostedChange(t,'lost');
  const sub={...f.sub},p=f.settle();
  Object.assign(f.sub,sub);
  p.status='failed';
  f.payments.set('pay_retry',{...p,payment_id:'pay_retry',status});
  const service=await f.restart();
  f.advance(661000);
  f.flags.onPreview=()=>{throw Error('PENDING_PLAN_CHANGE_EXISTS')};
  await service.tick();
  assert.equal((await service.status(buyer)).upgradePending,true);
  delete f.flags.onPreview;
  f.advance(300001);
  await service.tick();
  const state=await service.status(buyer,starter.id);
  assert.equal(state.upgradePending,status==='processing');
  if(status!=='processing')assert.equal(state.management.action,'cancel');
  assert.equal(f.writes.length,1);
});

for(const data of [{payment_id:'pay_upgrade'},{payment_id:'pay_upgrade',checkout_session_id:'cks_new'},
  {payment_id:'pay_second'}])test('a success during link creation suppresses only its exact payment '+JSON.stringify(data),async t=>{
  const f=await managementFixture(t);
  Object.assign(f.env,{MONTHLY_PLAN_CHANGES:'enabled',MONTHLY_UPGRADE_CHECKOUT:'hosted'});
  f.flags.link='https://checkout.dodopayments.com/payment/pay_upgrade';
  const input=await f.selection(proPlan);
  const quote=await f.service.manage(buyer,{...input,action:'quote'});
  f.flags.beforeLink=async()=>{await f.service.hook(...f.delivery('payment.succeeded',data))};
  const result=await f.service.manage(buyer,{...input,quote:quote.quote,total:quote.total});
  const received=data.payment_id==='pay_upgrade';
  assert.equal(result.url,received?undefined:f.flags.link);
  const service=await f.restart();
  assert.equal((await service.status(buyer,proPlan.id)).management.resumeUrl,received?undefined:f.flags.link);
  assert.equal((await service.status(buyer)).resumeUpgrade,received?undefined:proPlan.id);
  assert.equal(f.writes.length,1);
});

for(const status of ['processing','failed','cancelled'])test('bound link stays held until Dodo release or success · '+status,async t=>{
  const f=await hostedChange(t,'expired');
  const original={...f.sub},p=f.settle(),upgraded={...f.sub};
  Object.assign(f.sub,original);
  p.status=status;
  const service=await f.restart();
  f.advance(12000);
  await service.tick();
  const state=await service.status(buyer,proPlan.id);
  assert.equal(state.upgradePending,true);
  assert.equal(state.resumeUpgrade,undefined);
  assert.equal(state.management?.resumeUrl,undefined);
  if(status==='processing'){
    p.status='requires_payment_method';
    f.advance(60000);
    await service.tick();
    assert.equal((await service.status(buyer,proPlan.id)).management.resumeUrl,f.flags.link);
  }
  Object.assign(f.sub,upgraded);
  p.status='succeeded';
  await service.hook(...f.delivery('payment.succeeded',p));
  await service.tick();
  assert.equal((await service.status(buyer)).plan,'pro');
});

for(const paid of [true,false])test('renewal cannot reject a payable hosted upgrade · '+paid,async t=>{
  const f=await hostedChange(t,'boundary');
  f.advance(720000);
  const renewal=f.pay(f.session,true);
  const service=await f.restart();
  await service.hook(...f.delivery('payment.succeeded',renewal));
  await service.tick();
  const state=()=>f.query('SELECT state FROM hosted_upgrades').state;
  assert.equal(f.query('SELECT count(*) n FROM hosted_renewal_holds').n,1);
  assert.equal(state(),'pending');
  f.advance(7000);
  const p=f.settle();
  if(paid){
    f.subscriptions.set(p.subscription_id,f.sub);
    await service.hook(...f.delivery('payment.succeeded',{payment_id:renewal.payment_id}));
    await service.hook(...f.delivery('payment.succeeded',p));
  }else{
    p.status='cancelled';
    f.advance(540000);
  }
  for(let i=0;i<4;i++){await service.tick();f.advance(30000)}
  const hold=f.query('SELECT * FROM hosted_renewal_holds');
  if(paid){
    assert.equal(hold.payment,'dodo:'+renewal.payment_id);
    assert.equal(hold.amount+hold.tax,renewal.total_amount);
    assert.equal(f.query("SELECT state FROM hosted_events WHERE kind='payment' AND resource=?",renewal.payment_id).state,'review');
    const notice=()=>f.query('SELECT 1 FROM hosted_payment_notices WHERE payment=?',renewal.payment_id);
    assert.equal(notice(),undefined);
    const selected=await f.selection(ultra);
    const quote=await service.manage(buyer,{...selected,action:'quote'});
    f.flags.ambiguous=true;
    await service.manage(buyer,{...selected,quote:quote.quote,total:quote.total});
    await service.hook(...f.delivery('payment.succeeded',{payment_id:renewal.payment_id}));
    assert.equal(notice(),undefined);
    // A stale notice may have been persisted before this version started.
    f.ledger.db.prepare('INSERT INTO hosted_payment_notices VALUES(?,NULL,?)').run(renewal.payment_id,Date.now());
    for(let i=0;i<8;i++){await (await f.restart()).tick();f.advance(300001)}
    assert.equal(notice(),undefined);
    assert.deepEqual(f.query('SELECT * FROM hosted_renewal_holds'),hold);
    assert.equal(f.query('SELECT state FROM hosted_upgrades WHERE request=?',quote.quote).state,'rejected');
  }else assert.equal(hold,undefined);
  assert.equal(state(),paid?'paid':'rejected');
  assert.equal((await service.status(buyer)).plan,paid?'pro':'starter');
  assert.equal(f.query('SELECT count(*) n FROM grants').n,2);
});

for(const wait of [false,true])test('ordinary renewal with order metadata waits for an unacknowledged link without losing retries · '+wait,async t=>{
  const f=await hostedChange(t,'lost');
  f.advance(Date.parse(f.sub.next_billing_date)-Date.now());
  const renewal=f.pay(f.session,true);
  renewal.metadata=f.session.data.metadata;
  const service=await f.restart(),db=f.ledger.db;
  const payment=()=>db.prepare("SELECT state,attempts FROM hosted_events WHERE kind='payment' AND resource=?").get(renewal.payment_id);
  if(wait)db.prepare("INSERT INTO hosted_payment_notices VALUES(?,NULL,?)").run('pay_unrelated',Date.now());
  await service.hook(...f.delivery('payment.succeeded',renewal));
  for(let i=0;i<20;i++){await service.tick();f.advance(300001)}
  assert.equal(f.query('SELECT linkNotice FROM hosted_upgrades').linkNotice,0);
  if(wait){
    assert.equal(payment().state,'waiting_upgrade');
    assert.equal(payment().attempts,0);
    db.prepare("DELETE FROM hosted_payment_notices WHERE payment='pay_unrelated'").run();
    for(let i=0;i<3;i++){await service.tick();f.advance(300001)}
  }
  assert.equal(payment().state,'processed');
  assert.equal(f.query('SELECT state FROM hosted_upgrades').state,'rejected');
  assert.equal(f.query('SELECT count(*) n FROM grants').n,2);
  assert.equal((await service.status(buyer)).plan,'starter');
});

test('an initiated hosted payment can finish processing after the link expires',async t=>{
  const f=await hostedChange(t,'expired');
  const original={...f.sub},p=f.settle();
  Object.assign(f.sub,original);
  p.status='processing';
  f.advance(12000);
  const service=await f.restart();
  await service.tick();
  assert.equal((await service.status(buyer,proPlan.id)).resumeUpgrade,undefined);
  f.advance(900000);
  const receipt=f.settle();
  await service.hook(...f.delivery('payment.succeeded',receipt));
  await service.tick();
  assert.equal((await service.status(buyer)).plan,'pro');
  assert.equal(f.query('SELECT count(*) n FROM grants').n,2);
});

for(const outcome of ['empty','failed','cancelled','processing','paid','notice','wrong-id','still-open','rate-limit']){
 test('switch a verified unfinished checkout only after Dodo closure · '+outcome,async t=>{
  const f=await fixture(t);
  const old=await f.purchase(buyer,ultra);
  old.created_at=iso(Date.now()-60000);
  old.expires_at=iso(Date.now()+3600000);
  if (outcome==='failed'||outcome==='cancelled') Object.assign(old,{payment_id:'pay_declined',payment_status:outcome});
  const current=await f.service.status(buyer,proPlan.id,true);
  assert.equal(current.canReplace,true);
  assert.equal(current.resumePlan,ultra.id);
  const request={...terms(proPlan),replaceScope:current.replaceScope};
  const submit=()=>f.service.checkout(buyer,proPlan.id,request);
  await assert.rejects(f.service.checkout(buyer,starter.id,{...terms(starter),replaceScope:request.replaceScope}));
  await assert.rejects(f.service.checkout(buyer,proPlan.id,terms(proPlan)));
  assert.equal(f.calls.filter(c=>c.endsWith('/expire')).length,0);
  f.flags.expiring=async(session,response)=>{
    if(outcome==='wrong-id')response.id='cks_other';
    if(outcome==='still-open')session.expires_at=iso(Date.now()+1800000);
    if(outcome==='processing')Object.assign(session,{payment_id:'pay_active',payment_status:'processing'});
    if(outcome==='paid')f.pay(session);
    if(outcome==='notice')await f.service.hook(...f.delivery('payment.succeeded',{payment_id:'pay_unknown'}));
  };
  if(outcome==='rate-limit')f.flags.limited='/checkouts/'+old.id+'/expire';
  if(['empty','failed','cancelled'].includes(outcome)){
    const {url}=await submit();
    const target=f.sessions.get(url.split('/').at(-1));
    assert.equal(target.data.product_cart[0].product_id,'pdt_'+proPlan.id);
    assert.equal(f.query('SELECT state FROM orders WHERE id=?',old.data.metadata.order).state,'expired');
    await assert.rejects(submit());
    assert.equal(f.sessions.size,2);
  }else{
    if(outcome==='rate-limit')assert.ok((await submit()).retryAfter>0);
    else await assert.rejects(submit());
    assert.equal(f.sessions.size,1);
    assert.equal(f.query('SELECT retired FROM ai_contracts WHERE orderId=?',old.data.metadata.order).retired,0);
    if(outcome==='paid'){
      await f.service.tick();
      assert.equal((await f.service.status(buyer)).plan,ultra.id);
      assert.equal(f.query('SELECT count(*) n FROM grants').n,1);
    }
  }
  assert.equal(f.calls.filter(c=>c.endsWith('/expire')).length,1);
 });
}

test('no hosted link is requested when the current month ends in two minutes',async t=>{
  const f=await managementFixture(t);
  Object.assign(f.env,{MONTHLY_PLAN_CHANGES:'enabled',MONTHLY_UPGRADE_CHECKOUT:'hosted'});
  f.advance(Date.parse(f.sub.next_billing_date)-Date.now()-120000);
  const input=await f.selection(proPlan);
  assert.equal(input.action,undefined);
  await assert.rejects(f.service.manage(buyer,{...input,action:'quote'}));
  assert.equal(f.writes.length,0);
  assert.equal((await f.selection(starter)).action,'cancel');
});

test('closing sales removes the resume link but preserves the original pending payment',async t=>{
  const f=await hostedChange(t,'normal');
  assert.equal((await f.service.status(buyer,proPlan.id)).management.resumeUrl,f.flags.link);
  f.env.MONTHLY_ENROLL='servicing';
  const read=await f.service.status(buyer,proPlan.id);
  assert.equal(read.management?.resumeUrl,undefined);
  assert.deepEqual(read.allowedTiers,[]);
  assert.equal(read.upgradePending,true);
  assert.equal(f.writes.length,1);
});

test('slow processing reaches a verified decline after sixteen checks without resubmission',async t=>{
  const f=await hostedChange(t,'expired');
  const original={...f.sub},p=f.settle();
  Object.assign(f.sub,original);
  p.status='processing';
  for(let i=0;i<17;i++){f.advance(901000);await f.service.tick()}
  const row=f.query("SELECT state,attempts,nextAt FROM hosted_events WHERE kind='upgrade'");
  assert.equal(row.state,'queued');assert.ok(row.attempts>=16&&row.nextAt>Date.now());
  p.status='failed';f.advance(901000);
  await (await f.restart()).tick();
  assert.equal(f.query("SELECT state FROM hosted_upgrades").state,'rejected');
  assert.equal(f.writes.length,1);
});

for(const status of ['expired','cancelled'])test('a terminal subscription unlocks a cancelled hosted payment · '+status,async t=>{
  const f=await hostedChange(t,'expired');
  const original={...f.sub},p=f.settle();
  Object.assign(f.sub,original,{status});
  p.status='cancelled';
  f.advance(700000);
  const cold=await f.restart();
  await cold.tick();
  assert.equal(f.query('SELECT state FROM hosted_upgrades').state,'rejected');
  assert.equal(f.query('SELECT state FROM ai_contracts').state,'canceled');
  assert.equal(f.writes.length,1);
});

for(const paymentFirst of [true,false])test('two payments in the same tick keep the overlapping receipt · '+paymentFirst,async t=>{
  const f=await hostedChange(t,'boundary');
  f.advance(720000);
  const renewal=f.pay(f.session,true);
  f.advance(6000);
  const paid=f.settle();
  f.subscriptions.set(paid.subscription_id,f.sub);
  const cold=await f.restart();
  for(const item of paymentFirst?[paid,renewal]:[renewal,paid])
    await cold.hook(...f.delivery('payment.succeeded',item));
  for(let n=0;n<3;n++){await cold.tick();f.advance(60000)}
  assert.equal(f.query('SELECT count(*) n FROM grants').n,2);
  assert.equal(f.query('SELECT payment FROM hosted_renewal_holds').payment,'dodo:'+renewal.payment_id);
  assert.equal(f.query("SELECT state FROM hosted_events WHERE kind='payment' AND resource=?",renewal.payment_id).state,'review');
  assert.equal(f.query('SELECT state FROM hosted_upgrades').state,'paid');
});

test('a disputed old-tier renewal is retained while awaiting a hosted payment decision',async t=>{
  const f=await hostedChange(t,'lost');
  f.advance(Date.parse(f.sub.next_billing_date)-Date.now());
  const renewal=f.pay(f.session,true);
  renewal.disputes=[{status:'open'}];
  f.ledger.db.prepare("INSERT INTO hosted_payment_notices VALUES('pay_unrelated',NULL,?)").run(Date.now());
  const cold=await f.restart();
  await cold.hook(...f.delivery('payment.succeeded',renewal));
  for(let n=0;n<17;n++){await cold.tick();f.advance(300001)}
  assert.equal(f.query("SELECT state FROM hosted_events WHERE kind='payment' AND resource=?",renewal.payment_id).state,'waiting_upgrade');
  f.ledger.db.prepare("DELETE FROM hosted_payment_notices WHERE payment='pay_unrelated'").run();
  for(let n=0;n<3;n++){await cold.tick();f.advance(300001)}
  assert.equal(f.query("SELECT frozen FROM ai_periods p JOIN grants g ON g.id=p.grantId WHERE g.payment=?",'dodo:'+renewal.payment_id).frozen,1);
});

for (const result of ['lost','stale','older-cache','paid','processing','still-open','notice']) {
  test('restart after an interrupted checkout switch · '+result, async t=>{
    let now=Date.now();
    t.mock.method(Date,'now',()=>now);
    const f=await fixture(t);
    const old=await f.purchase(buyer,ultra);
    const order=old.data.metadata.order;
    old.created_at=iso(now-60000);
    old.expires_at=iso(now+hour);
    now+=30000;
    await f.service.tick(); // Persist the original (later) deadline.
    const {replaceScope}=await f.service.status(buyer,proPlan.id,true);
    assert.ok(replaceScope);
    f.flags.expiring=async(session,reply)=>{
      if (result==='stale') { reply.expires_at=iso(now+hour); return; }
      if (result==='still-open') session.expires_at=iso(now+hour);
      throw Error('interrupted while closing');
    };
    await assert.rejects(f.service.checkout(buyer,proPlan.id,{...terms(proPlan),replaceScope}));
    if (result==='older-cache') old.expires_at=iso(now-10000);
    if (result==='paid') f.pay(old);
    if (result==='processing') Object.assign(old,{payment_id:'pay_active',payment_status:'processing'});
    if (result==='notice') await f.service.hook(...f.delivery('payment.succeeded',{payment_id:'pay_other'}));
    now+=61000;
    const service=await f.init();
    await service.tick();
    const released=result==='lost'||result==='stale';
    assert.equal(f.query("SELECT state FROM orders WHERE id=?",order).state==='expired',released);
    assert.equal(f.calls.filter(c=>c.endsWith('/expire')).length,1);
    assert.equal(f.sessions.size,1);
    if (released) {
      assert.equal(f.query('SELECT count(*) n FROM grants').n,0);
      await service.checkout(buyer,proPlan.id,terms(proPlan));
      assert.equal(f.sessions.size,2);
    }
  });
}

test('delayed upgrade attribution survives missing link and a stale subscription read',async t=>{
  const f=await hostedChange(t,'lost');
  const sub={...f.sub},p=f.settle(),paid={...f.sub},metadata=p.metadata;
  p.metadata={order:metadata.order};
  Object.assign(f.sub,sub);
  f.flags.listMissing=true;
  let service=await f.restart();
  await service.hook(...f.delivery('payment.succeeded',{payment_id:p.payment_id}));
  await service.tick();
  f.advance(661000);
  service=await f.restart();
  await service.tick();
  assert.equal((await service.status(buyer)).upgradePending,true);
  assert.equal(f.query('SELECT orderId FROM hosted_payment_notices WHERE payment=?',p.payment_id).orderId,metadata.order);
  Object.assign(f.sub,paid);
  p.metadata=metadata;
  f.flags.listMissing=false;
  f.advance(300001);
  await service.tick();
  assert.equal((await service.status(buyer)).plan,'pro');
  assert.equal(f.query('SELECT count(*) n FROM grants').n,2);
  assert.equal(f.writes.length,1);
});

test('delisting leaves the original checkout usable but never issues a switch',async t=>{
  const f=await fixture(t);
  const old=await f.purchase(buyer,ultra);
  const {replaceScope}=await f.service.status(buyer,proPlan.id,true);
  assert.ok(replaceScope);
  const config=JSON.parse(f.env.MONTHLY_CONFIG);
  Object.assign(config.merchant,{liveAccess:'listed',owners:['other']});
  f.env.MONTHLY_CONFIG=JSON.stringify(config);
  const service=await f.init();
  assert.equal((await service.status(buyer,proPlan.id,true)).eligible,false);
  assert.equal((await service.status(buyer,undefined,true)).canReplace,undefined);
  assert.equal((await service.status(buyer,ultra.id,true)).resumePlan,ultra.id);
  await assert.rejects(service.checkout(buyer,proPlan.id,{...terms(proPlan),replaceScope}));
  assert.equal(f.calls.some(url=>url.endsWith('/expire')),false);
  assert.equal(f.query('SELECT retired FROM ai_contracts WHERE orderId=?',old.data.metadata.order).retired,0);
});

for (const [limit,cash,expected] of [[881,881,true],[880,880,false],[881,2,true],[880,2,false],[881,1,false]]) {
  test('switch projects only its own reservation with limit '+limit+' and cash '+cash,async t=>{
    const f=await fixture(t);
    const old=await f.purchase(buyer,commercialPlans.find(p=>p.id==='max'));
    const other=await f.purchase(user('other'),proPlan);
    for(const session of [old,other]) session.created_at=iso(Date.now()-60000);
    f.or.options.credits.total_credits=cash;
    f.or.options.limit=limit;
    if(cash!==limit) f.env.MONTHLY_FUNDING_MODE='seller-managed';
    const service=await f.init();
    const offer=await service.status(buyer,ultra.id,true);
    assert.equal(offer.eligible,expected);
    if(expected) {
      const next=await service.checkout(buyer,ultra.id,{...terms(ultra),replaceScope:offer.replaceScope});
      assert.ok(next.url);
    }
    assert.equal(f.sessions.size,expected?3:2);
    assert.equal(f.query('SELECT retired FROM ai_contracts WHERE orderId=?',other.data.metadata.order).retired,0);
  });
}

test('a stale checkout expiry cannot override a later observed deadline during a switch',async t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const f=await fixture(t);
  const old=await f.purchase(buyer,ultra);
  old.created_at=iso(now-60000);
  old.expires_at=iso(now+hour);
  now+=30000;
  await f.service.tick();
  const {replaceScope}=await f.service.status(buyer,proPlan.id,true);
  assert.ok(replaceScope);
  old.expires_at=iso(now-10000);
  f.flags.limited='/checkouts/'+old.id+'/expire';
  const attempt=await f.service.checkout(buyer,proPlan.id,{...terms(proPlan),replaceScope});
  assert.equal(f.sessions.size,1);
  assert.ok(attempt.retryAfter>0);
  assert.equal(f.calls.filter(c=>c.endsWith('/expire')).length,1);
  const cold=await f.init();
  now+=300000;
  await cold.tick();
  assert.equal(f.query('SELECT retired FROM ai_contracts WHERE orderId=?',old.data.metadata.order).retired,0);
});

for(const status of ['expired','cancelled'])for(const race of [false,true])for(const response of ['lost','expired'])
test('a terminal contract with an abandoned upgrade rechecks attempts before release · '+status+' race='+race+' '+response,async t=>{
  const f=await hostedChange(t,response);
  const original={...f.sub},p=f.settle();
  Object.assign(f.sub,original,{status});
  p.status='requires_payment_method';
  f.advance(659000);
  const cold=await f.restart();
  await cold.tick();
  assert.equal(f.query('SELECT state FROM hosted_upgrades').state,'pending');
  if(race)f.flags.onSubRead=()=>{p.status='processing'};
  f.advance(61000);
  await cold.tick();
  assert.equal(f.query('SELECT state FROM hosted_upgrades').state,race?'pending':'rejected');
  assert.equal(f.query('SELECT state FROM ai_contracts').state,race?'active':'canceled');
  assert.equal(f.writes.length,1);
});

test('a pinned hosted checkout requires explicit current consent before resuming across revisions',async t=>{
  const f=await fixture(t,{MONTHLY_HOSTED_TERMS:'enabled'});
  const intent={atDodo:true,revision:managedTermsRevision,language:'en',cents:starter.amount};
  const {url}=await f.service.checkout(buyer,starter.id,intent);
  const session=f.sessions.get(url.split('/').at(-1));
  const id=session.data.metadata.order;
  f.ledger.db.prepare("UPDATE monthly_hosted_terms SET revision='older' WHERE orderId=?").run(id);
  const cold=await f.init();
  await assert.rejects(cold.checkout(buyer,starter.id,intent));
  await assert.rejects(cold.checkout(buyer,starter.id,{...terms(starter),revision:'older'}));
  assert.equal(f.query('SELECT revision FROM monthly_hosted_terms WHERE orderId=?',id).revision,'older');
  const resumed=await cold.checkout(buyer,starter.id,terms(starter));
  assert.equal(resumed.url,url);
  assert.equal(f.sessions.size,1);
  assert.equal(f.query('SELECT revision FROM monthly_hosted_terms WHERE orderId=?',id).revision,managedTermsRevision);
  const paid=f.pay(session);
  Object.assign(paid,{terms_accepted:true,terms_accepted_at:iso(Date.now()),
    accepted_policies:[{brand_id:'bus_fixture',terms_of_service:'https://startupbot.ai/en/terms/'}]});
  const again=await f.init();
  await again.hook(...f.delivery('payment.succeeded',{payment_id:paid.payment_id}));
  await again.tick();
  assert.equal((await again.status(buyer)).ready,true);
  assert.equal(f.or.keys.length,1);
});

for(const failure of ['rate-limit','conflict'])test('delayed earlier deadline after a switch never proves closure · '+failure,async t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const f=await fixture(t);
  const old=await f.purchase(buyer,ultra);
  const order=old.data.metadata.order;
  const earlier=now+95000;
  old.expires_at=iso(earlier);
  now+=31000;
  await f.service.tick();
  if(failure==='conflict'){
    old.expires_at=iso(now+hour);
    now+=61000;
    await f.service.tick();
  }
  const {replaceScope}=await f.service.status(buyer,proPlan.id,true);
  assert.ok(replaceScope);
  if(failure!=='conflict')f.flags.limited='/checkouts/'+old.id+'/expire';
  else f.flags.expiring=()=>{throw Error('response lost')};
  const start=f.service.checkout(buyer,proPlan.id,{...terms(proPlan),replaceScope});
  if(failure==='conflict')await assert.rejects(start);
  else assert.ok((await start).retryAfter>0);
  assert.equal(f.query('SELECT count(*) n FROM hosted_close_requests WHERE orderId=?',order).n,0);
  delete f.flags.limited;
  old.expires_at=iso(failure==='rate-limit'?now:earlier);
  now+=310000;
  const cold=await f.init();
  await cold.tick();
  assert.equal(f.query('SELECT retired FROM ai_contracts WHERE orderId=?',order).retired,0);
  assert.equal(f.sessions.size,1);
});

test('verify the new price before closing a valid checkout on a switch',async t=>{
  const f=await fixture(t);
  const old=await f.purchase(buyer,ultra);
  const {replaceScope}=await f.service.status(buyer,proPlan.id,true);
  assert.ok(replaceScope);
  f.flags.drift=1;
  await assert.rejects(f.service.checkout(buyer,proPlan.id,{...terms(proPlan),replaceScope}),/price_review/);
  assert.equal(f.query('SELECT retired FROM ai_contracts WHERE orderId=?',old.data.metadata.order).retired,0);
  assert.equal(f.sessions.size,1);
  assert.equal(f.calls.some(url=>url.endsWith('/expire')),false);
});

for(const result of ['processing','success','missing-order','missing-upgrade','missing-payment'])
test('fresh read before another device resumes upgrade · '+result,async t=>{
  const f=await hostedChange(t,'normal');
  const p=f.payments.get('pay_upgrade');
  assert.equal((await f.service.status(buyer,proPlan.id)).management.resumeUrl,f.flags.link);
  p.status=result==='processing'?'processing':'succeeded';
  if(result==='missing-payment')f.payments.delete('pay_upgrade');
  if(result==='missing-order')p.metadata={upgrade:p.metadata.upgrade};
  if(result==='missing-upgrade')p.metadata={order:p.metadata.order};
  f.advance(1500);
  const cold=await f.restart();
  const state=await cold.status(buyer,proPlan.id);
  assert.equal(state.management.resumeUrl,undefined);
  assert.equal(state.resumeUpgrade,undefined);
  assert.equal(state.upgradePending,true);
  assert.equal(f.writes.length,1);
  assert.equal(f.query('SELECT count(*) n FROM grants').n,1);
});

test('switching to an affordable tier excludes only the reservation being replaced',async t=>{
  const f=await fixture(t);
  const old=await f.purchase(buyer,ultra);
  old.created_at=iso(Date.now()-60000);
  f.or.options.credits.total_credits=100;
  f.or.options.limit=100;
  const cold=await f.init();
  const {eligible,replaceScope}=await cold.status(buyer,proPlan.id,true);
  assert.ok(eligible && replaceScope);
  const next=await cold.checkout(buyer,proPlan.id,{...terms(proPlan),replaceScope});
  assert.ok(next.url);
  assert.equal(f.sessions.size,2);
  assert.equal(f.query('SELECT retired FROM ai_contracts WHERE orderId=?',old.data.metadata.order).retired,1);
});

for(const lag of [3,60])test('a later observed deadline revokes interrupted expiry recovery · '+lag,async t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const f=await fixture(t),old=await f.purchase(buyer,ultra);
  const order=old.data.metadata.order;
  now+=31000;
  old.expires_at=iso(now+lag*1000);
  await f.service.tick();
  const {replaceScope}=await f.service.status(buyer,proPlan.id,true);
  assert.ok(replaceScope);
  const earlier=iso(now+3000),later=iso(now+hour);
  f.flags.expiring=()=>{old.expires_at=later;throw Error('unconfirmed')};
  await assert.rejects(f.service.checkout(buyer,proPlan.id,{...terms(proPlan),replaceScope}));
  now+=61000;
  await (await f.init()).tick();
  assert.equal(f.query('SELECT retireAfter FROM hosted_checkout_windows WHERE orderId=?',order).retireAfter,Date.parse(later));
  now+=310000;
  old.expires_at=earlier;
  await (await f.init()).tick();
  assert.equal(f.query('SELECT retired FROM ai_contracts WHERE orderId=?',order).retired,0);
});

for(const key of ['order','upgrade'])test('partial success followed by stale unpaid read after restart · '+key,async t=>{
  const f=await hostedChange(t,'normal');
  const p=f.payments.get('pay_upgrade'),metadata=p.metadata;
  p.status='succeeded';
  p.metadata={[key]:metadata[key]};
  f.advance(7000);
  await f.service.tick();
  p.status='requires_payment_method';
  p.metadata=metadata;
  const state=await (await f.restart()).status(buyer,proPlan.id);
  assert.equal(state.management?.resumeUrl,undefined);
  assert.equal(state.resumeUpgrade,undefined);
  assert.equal(f.query('SELECT count(*) n FROM grants').n,1);
  const receipt=f.settle();
  f.advance(32000);
  await f.service.hook(...f.delivery('payment.succeeded',receipt));
  await f.service.tick();
  assert.equal(f.query('SELECT count(*) n FROM grants').n,2);
});

for (const held of [false,true]) for (const latest of ['processing','failed'])
test('an older link response cannot overwrite a new hold · already held='+held+' · '+latest,async t=>{
  const f=await hostedChange(t,'normal');
  f.advance(6000);
  const payment=f.payments.get('pay_upgrade');
  if(held){
    payment.status='processing';
    assert.equal((await f.service.status(buyer,proPlan.id)).resumeUpgrade,undefined);
    payment.status='requires_payment_method';
  }
  const gate=Promise.withResolvers(),started=Promise.withResolvers();
  f.flags.onPaymentResponse=async path=>{
    if(path!=='/payments/pay_upgrade')return;
    delete f.flags.onPaymentResponse;
    started.resolve();
    await gate.promise;
  };
  const first=f.service.status(buyer,proPlan.id);
  await started.promise;
  if(held){
    await f.service.tick();
    assert.equal(f.query('SELECT linkProcessing FROM hosted_upgrades').linkProcessing,0);
    f.advance(1100);
  }
  payment.status=latest;
  await f.service.tick();
  const second=f.service.status(buyer,proPlan.id);
  gate.resolve();
  for(const state of await Promise.all([first,second])){
    assert.equal(state.management?.resumeUrl,undefined);
    assert.equal(state.resumeUpgrade,undefined);
  }
  payment.status='requires_payment_method';
  assert.equal((await f.service.status(buyer,proPlan.id)).management.resumeUrl,f.flags.link);
});

for (const missing of ['order','upgrade','both','customer','subscription_id','subscription_ids','charge_type'])
test('a partial success on a lost upgrade link vetoes release until the full receipt arrives · '+missing,async t=>{
  const f=await hostedChange(t,'lost');
  const original={...f.sub},p=f.settle(),upgraded={...f.sub},metadata=p.metadata;
  Object.assign(f.sub,original);
  // The subscription list and individual payment may converge separately.
  f.flags.paymentList=[{...p}];
  const saved={...p};
  if(missing==='both')p.metadata={};
  else if(missing==='order')p.metadata={upgrade:metadata.upgrade};
  else if(missing==='upgrade')p.metadata={order:metadata.order};
  else delete p[missing];
  f.advance(61000);
  await f.service.tick();
  assert.equal(f.query('SELECT linkPayment FROM hosted_upgrades').linkPayment,'');
  assert.equal(f.query('SELECT count(*) n FROM grants').n,1);
  delete f.flags.paymentList;
  Object.assign(p,saved);
  p.status='requires_payment_method';
  f.advance(610000);
  const cold=await f.restart();
  await cold.tick();
  assert.equal(f.query('SELECT state FROM hosted_upgrades').state,'pending');
  Object.assign(f.sub,upgraded);
  p.status='succeeded';
  const event=f.delivery('payment.succeeded',p);
  await cold.hook(...event);
  await cold.tick();
  await cold.hook(...event);
  await cold.tick();
  assert.equal(f.query('SELECT count(*) n FROM grants').n,2);
  assert.equal(f.writes.length,1);
});

for (const ack of [false,true]) test('a missing prior deadline requires a positive expiry response · '+ack,async t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const f=await fixture(t),old=await f.purchase(buyer,ultra);
  old.created_at=iso(now-60000);
  assert.equal(old.expires_at,undefined);
  const {replaceScope}=await f.service.status(buyer,proPlan.id,true);
  assert.ok(replaceScope);
  f.flags.expiring=()=>{
    if(!ack)throw Error('response lost');
    f.flags.limited='/checkouts/'+old.id;
  };
  const started=f.service.checkout(buyer,proPlan.id,{...terms(proPlan),replaceScope});
  if(ack)assert.ok((await started).retryAfter>0);
  else await assert.rejects(started);
  delete f.flags.limited;
  now+=180000;
  const next=await f.init();
  await next.tick();
  assert.equal(f.query('SELECT retired FROM ai_contracts WHERE orderId=?',old.data.metadata.order).retired,Number(ack));
  assert.equal(f.calls.filter(x=>x.endsWith('/expire')).length,1);
  assert.equal(f.sessions.size,1);
});

for(const step of ['POST','GET'])
test('a later checkout deadline vetoes retiring the first order during '+step,async t=>{
  let now=Date.now();t.mock.method(Date,'now',()=>now);
  const f=await fixture(t);
  const old=await f.purchase(buyer,ultra);
  old.created_at=iso(now-60000);
  old.expires_at=iso(now+hour);
  const {replaceScope}=await f.service.status(buyer,proPlan.id,true);
  now+=20000;
  let reads=0;
  const service=await monthlyService(f.ledger,f.env,async()=>{},async(url,init)=>{
    const result=await f.transport(url,init);
    const target='/checkouts/'+old.id;
    if(url.endsWith(target))reads++;
    if(step==='GET'?url.endsWith(target)&&reads===2:url.endsWith(target+'/expire')){
      old.expires_at=iso(now+hour);
      await service.tick();
      assert.equal(f.query('SELECT count(*) n FROM hosted_close_requests').n,0);
    }
    return result;
  });
  await assert.rejects(service.checkout(buyer,proPlan.id,{...terms(proPlan),replaceScope}),/checkout_in_review/);
  assert.ok(reads>=(step==='POST'?2:3));
  assert.equal(f.sessions.size,1);
  assert.equal(f.query('SELECT retired FROM ai_contracts WHERE orderId=?',old.data.metadata.order).retired,0);
});

for(const link of ['known','lost'])
test('a delayed upgrade receipt blocks only its contract while a second buyer switches · '+link,async t=>{
  const f=await managementFixture(t);
  Object.assign(f.env,{MONTHLY_PLAN_CHANGES:'enabled',MONTHLY_UPGRADE_CHECKOUT:'hosted'});
  const other=user('other');
  await f.purchase(other,ultra);
  if(link==='known')f.flags.link='https://checkout.dodopayments.com/payment/pay_upgrade';
  else f.flags.ambiguous=true;
  const input=await f.selection(proPlan);
  const quote=await f.service.manage(buyer,{...input,action:'quote'});
  await f.service.manage(buyer,{...input,quote:quote.quote,total:quote.total});
  assert.equal((await f.service.status(other,starter.id,true)).canReplace,true);
  const p=f.settle();
  f.payments.delete(p.payment_id);
  await f.service.hook(...f.delivery('payment.succeeded',link==='lost'?p:{payment_id:p.payment_id}));
  await f.service.tick();
  const notice=()=>f.query('SELECT orderId FROM hosted_payment_notices WHERE payment=?',p.payment_id);
  assert.equal(notice()?.orderId,f.session.data.metadata.order);
  const cold=await f.restart();
  assert.equal((await cold.status(other,starter.id,true)).canReplace,true);
  assert.equal(f.query('SELECT state FROM hosted_upgrades').state,'pending');
  f.payments.set(p.payment_id,p);
  const {linkRecoverAt}=f.query('SELECT linkRecoverAt FROM hosted_upgrades');
  f.advance(Math.max(3000,linkRecoverAt-Date.now()+1000));
  await cold.tick();
  assert.equal(notice(),undefined);
  assert.equal((await cold.status(buyer)).plan,proPlan.id);
});

test('a paid checkout spanning a terms revision can confirm the new terms without another order',async t=>{
  let now=Date.now();t.mock.method(Date,'now',()=>now);
  const f=await fixture(t,{MONTHLY_HOSTED_TERMS:'enabled'});
  const intent={atDodo:true,revision:managedTermsRevision,language:'en',cents:starter.amount};
  const {url}=await f.service.checkout(buyer,starter.id,intent);
  const session=f.sessions.get(url.split('/').at(-1));
  const id=session.data.metadata.order;
  f.ledger.db.prepare("UPDATE monthly_hosted_terms SET revision='older' WHERE orderId=?").run(id);
  const paid=f.pay(session);
  Object.assign(paid,{terms_accepted:true,terms_accepted_at:iso(Date.now()),
    accepted_policies:[{brand_id:'bus_fixture',terms_of_service:'https://startupbot.ai/en/terms/'}]});
  const cold=await f.init();
  await cold.hook(...f.delivery('payment.succeeded',{payment_id:paid.payment_id}));
  await cold.tick();
  const grantCount=()=>f.query('SELECT count(*) n FROM grants').n;
  const {termsScope,canReplace}=await cold.status(buyer,starter.id,true);
  assert.ok(termsScope);
  assert.equal(canReplace,undefined);
  assert.equal(grantCount(),0);
  const retry={...terms(starter),termsScope};
  await assert.rejects(cold.checkout(buyer,starter.id,{...intent,termsScope}));
  await assert.rejects(cold.checkout(buyer,starter.id,{...retry,termsScope:'stale'}));
  await assert.rejects(cold.checkout(user('other'),starter.id,retry));
  await assert.rejects(cold.checkout(buyer,proPlan.id,{...terms(proPlan),termsScope}));
  assert.equal(grantCount(),0);
  assert.equal(f.query('SELECT revision FROM monthly_hosted_terms WHERE orderId=?',id).revision,'older');
  const again=await f.init();
  const api={...f.env,PRIVATE_CONFIG:'{}',MONTHLY:{getByName:()=>again}};
  const invoke=(body,action='checkout',before)=>customerForAccount(api,action,buyer,body,undefined,before);
  const view=async body=>(await invoke(body,'session')).json();
  const catalog=await view({});
  assert.equal(catalog.resumePlan,starter.id);
  assert.equal(catalog.reviewTerms,true);
  assert.equal(catalog.termsScope,undefined);
  const shown=await view({plan:starter.id});
  assert.equal(shown.termsScope,termsScope);
  const appStatus=via=>planForUser(routes(api),buyer,'status',{},via);
  assert.deepEqual(await appStatus('native'),{ready:false,resumePlan:starter.id});
  assert.equal((await appStatus('web')).termsScope,undefined);
  assert.equal((await appStatus('web')).resumePlan,undefined);
  assert.equal(shown.canPay,false);
  assert.equal(shown.termsCents,starter.amount);
  const body={...retry,plan:starter.id,monthly:true,email:buyer.email};
  assert.equal((await invoke({...body,agree:false})).status,409);
  assert.equal((await invoke({...body,email:'other@example.test'})).status,409);
  assert.equal((await invoke(body,'checkout',async()=>false)).status,401);
  assert.deepEqual(await (await invoke(body)).json(),{accepted:true});
  assert.equal((await invoke(body)).status,409);
  await assert.rejects(again.checkout(buyer,starter.id,retry));
  now+=61000;
  await (await f.init()).tick();
  assert.equal(grantCount(),1);
  assert.equal(f.sessions.size,1);
  assert.equal(f.query('SELECT revision FROM monthly_hosted_terms WHERE orderId=?',id).revision,managedTermsRevision);
  assert.equal((await again.status(buyer,starter.id,true)).termsScope,undefined);
});

test('an alarm cannot recover an expiry request which later returns 429',async t=>{
  let now=Date.now();t.mock.method(Date,'now',()=>now);
  const f=await fixture(t),old=await f.purchase(buyer,ultra);
  old.created_at=iso(now-60000);
  const end=old.expires_at=iso(now+hour);
  const {replaceScope}=await f.service.status(buyer,proPlan.id,true);
  now+=20000;
  const service=await monthlyService(f.ledger,f.env,async()=>{},async(url,init)=>{
    if(!url.endsWith('/expire'))return f.transport(url,init);
    old.expires_at=iso(now);
    await service.tick();
    old.expires_at=end;
    return Response.json({error:'limited'},{status:429,headers:{'Retry-After':'120'}});
  });
  assert.ok((await service.checkout(buyer,proPlan.id,{...terms(proPlan),replaceScope})).retryAfter>0);
  now+=150000;
  await (await f.init()).tick();
  assert.equal(f.query('SELECT retired FROM ai_contracts WHERE orderId=?',old.data.metadata.order).retired,0);
  assert.equal(f.query('SELECT count(*) n FROM hosted_close_requests').n,0);
  assert.equal(f.sessions.size,1);
});

for(const timing of ['before','after'])test('a renewal crossing terms confirmation goes to receipt review · '+timing,async t=>{
  let now=Date.now();t.mock.method(Date,'now',()=>now);
  const f=await fixture(t,{MONTHLY_HOSTED_TERMS:'enabled'});
  const intent={atDodo:true,revision:managedTermsRevision,language:'en',cents:starter.amount};
  const {url}=await f.service.checkout(buyer,starter.id,intent);
  const session=f.sessions.get(url.split('/').at(-1));
  f.ledger.db.prepare("UPDATE monthly_hosted_terms SET revision='older' WHERE orderId=?").run(session.data.metadata.order);
  const paid=f.pay(session);
  Object.assign(paid,{terms_accepted:true,terms_accepted_at:iso(now),
    accepted_policies:[{brand_id:'bus_fixture',terms_of_service:'https://startupbot.ai/en/terms/'}]});
  await f.service.hook(...f.delivery('payment.succeeded',{payment_id:paid.payment_id}));
  await f.service.tick();
  const {termsScope}=await f.service.status(buyer,starter.id);
  assert.ok(termsScope);
  const input={...terms(starter),termsScope};
  if(timing==='before')assert.deepEqual(await f.service.checkout(buyer,starter.id,input),{accepted:true});
  now+=month+1;
  const renewal=f.pay(session,true);
  const cold=await f.init();
  await cold.hook(...f.delivery('payment.succeeded',{payment_id:renewal.payment_id}));
  await cold.tick();
  await assert.rejects(cold.checkout(buyer,starter.id,input));
  const next=await cold.status(buyer,starter.id);
  assert.equal(next.renewalReview,true);
  assert.equal(next.termsScope,undefined);
  assert.equal(f.query('SELECT count(*) n FROM grants').n,0);
  assert.equal(f.sessions.size,1);
  const api={...f.env,PRIVATE_CONFIG:'{}',MONTHLY:{getByName:()=>cold}};
  const view=await (await customerForAccount(api,'session',buyer,{})).json();
  assert.equal(view.review,true);
  assert.equal(view.orderReview,true);
  assert.equal(view.canPay,false);
  assert.deepEqual(await planForUser(routes(api),buyer,'status',{},'native'),{ready:false,resumePlan:starter.id});
});

async function paidWithOlderTerms(t){
  let now=Date.now();t.mock.method(Date,'now',()=>now);
  const f=await fixture(t,{MONTHLY_HOSTED_TERMS:'enabled'});
  const intent={atDodo:true,revision:managedTermsRevision,language:'en',cents:starter.amount};
  const {url}=await f.service.checkout(buyer,starter.id,intent);
  const session=f.sessions.get(url.split('/').at(-1));
  const id=session.data.metadata.order;
  f.ledger.db.prepare("UPDATE monthly_hosted_terms SET revision='older' WHERE orderId=?").run(id);
  const paid=f.pay(session);
  Object.assign(paid,{terms_accepted:true,terms_accepted_at:iso(Date.now()),
    accepted_policies:[{brand_id:'bus_fixture',terms_of_service:'https://startupbot.ai/en/terms/'}]});
  return {f,id,paid,advance:ms=>{now+=ms}};
}

for(const adjustment of [{refunds:[{refund_id:'rf_1',status:'succeeded'}]},{disputes:[{dispute_id:'dp_1'}]},{refund_status:'succeeded'}])
for(const missing of ['none','service_periods','subscription_ids','customer','charge_type','metadata','checkout_session_id'])
test('pending terms keep the first payment hold: '+Object.keys(adjustment)[0]+' without '+missing,async t=>{
  const {f,paid,advance}=await paidWithOlderTerms(t);
  const saved={...paid};
  Object.assign(paid,adjustment);
  delete paid[missing];
  const cold=await f.init();
  await cold.hook(...f.delivery('payment.succeeded',{payment_id:paid.payment_id}));
  await cold.tick();
  assert.equal(f.query('SELECT count(*) n FROM ai_adjustment_holds').n,1);
  const api={...f.env,PRIVATE_CONFIG:'{}',MONTHLY:{getByName:()=>cold}};
  const during=await (await customerForAccount(api,'session',buyer,{plan:starter.id})).json();
  assert.equal(during.orderReview,true);
  assert.equal(during.canPay,false);
  assert.equal(during.termsScope,undefined);
  await assert.rejects(cold.checkout(buyer,starter.id,terms(starter)));
  Object.assign(paid,saved,{refunds:[],disputes:[],refund_status:null});
  advance(61000);
  const again=await f.init();
  await again.tick();
  const next=await again.status(buyer,starter.id,true);
  assert.equal(next.termsScope,undefined);
  assert.equal(next.orderReview,true);
  await assert.rejects(again.checkout(buyer,starter.id,{...terms(starter),termsScope:'stale'}));
  assert.equal(f.query('SELECT count(*) n FROM grants').n,0);
  assert.equal(f.or.keys.length,0);
  assert.equal(f.sessions.size,1);
});

for(const adjusted of [false,true])
test('restoring the originally accepted terms rechecks only unheld paid orders: '+adjusted,async t=>{
  const {f,id,paid,advance}=await paidWithOlderTerms(t);
  if(adjusted)paid.disputes=[{dispute_id:'dp_hold'}];
  await f.service.hook(...f.delivery('payment.succeeded',{payment_id:paid.payment_id}));
  await f.service.tick();
  assert.equal(!!(await f.service.status(buyer)).termsScope,!adjusted);
  f.ledger.db.prepare('UPDATE monthly_hosted_terms SET revision=? WHERE orderId=?').run(managedTermsRevision,id);
  paid.disputes=[];
  advance(61000);
  const again=await f.init();
  for(let i=0;i<3;i++){await again.tick();advance(60000)}
  const state=await again.status(buyer);
  assert.equal(state.ready,!adjusted);
  assert.equal(f.sessions.size,1);
  assert.equal(f.or.keys.length,adjusted?0:1);
  assert.equal(f.query('SELECT count(*) n FROM grants').n,adjusted?0:1);
});

for(const adjustment of [{refunds:[{refund_id:'rf_status',status:'succeeded'}]},{disputes:[{dispute_id:'dp_status'}]}])
test('hosted upgrade keeps adjustment evidence across stale settlement: '+Object.keys(adjustment)[0],async t=>{
  const f=await hostedChange(t,'normal');
  f.advance(6000);
  const paid=Object.assign(f.settle(),adjustment);
  let reads=0;
  f.flags.onPaymentResponse=async path=>{
    if(path.endsWith('/'+paid.payment_id)){reads++;paid.refunds=[];paid.disputes=[]}
  };
  await f.service.tick();
  f.advance(61000);
  const again=await f.restart();
  await again.tick();
  assert.ok(reads>=2);
  assert.equal(f.query('SELECT count(*) n FROM ai_adjustment_holds WHERE payment=?','dodo:'+paid.payment_id).n,1);
  assert.equal((await again.status(buyer)).ready,false);
  assert.equal(f.or.keys.length,1);
});

for(const field of ['business_id','payment_id'])
test('a mismatched '+field+' cannot flag a different checkout',async t=>{
  const {f,paid}=await paidWithOlderTerms(t);
  const payment_id=paid.payment_id;
  paid[field]+='_other';
  paid.refunds=[{refund_id:'rf_wrong'}];
  await f.service.hook(...f.delivery('payment.succeeded',{payment_id}));
  await f.service.tick();
  assert.equal(f.query('SELECT count(*) n FROM ai_adjustment_holds').n,0);
  assert.equal(f.query('SELECT count(*) n FROM dodo_adjustments_seen').n,0);
  assert.equal(f.or.keys.length,0);
});

for(const field of ['refunds','disputes'])
test('an upgrade adjustment arriving after a concurrent grant freezes that grant: '+field,async t=>{
  const f=await hostedChange(t,'normal');
  f.advance(6000);
  const p=f.settle();
  p[field]=[{refund_id:'rf_1',dispute_id:'dp_1'}];
  const wait=Promise.withResolvers(),read=Promise.withResolvers();
  f.flags.onPaymentResponse=async path=>{
    if(path!=='/payments/pay_upgrade')return;
    delete f.flags.onPaymentResponse;
    read.resolve();
    await wait.promise;
  };
  const inflight=f.service.status(buyer,'pro');
  await read.promise;
  try {
    p[field]=[];
    await f.service.hook(...f.delivery('payment.succeeded',p));
    await f.service.tick();
    assert.equal(f.query('SELECT count(*) n FROM grants WHERE payment=?','dodo:pay_upgrade').n,1);
  } finally { wait.resolve(); }
  await inflight;
  await f.service.tick();
  assert.equal(f.query('SELECT count(*) n FROM ai_adjustment_holds WHERE payment=?','dodo:pay_upgrade').n,1);
  assert.equal((await f.service.status(buyer)).ready,false);
});

for(const when of ['before','during'])
test('a signed adjustment '+when+' a payment read vetoes both resume and release',async t=>{
  const f=await hostedChange(t,'normal');
  const adjust=()=>f.service.hook(...f.delivery('refund.succeeded',{payment_id:'pay_upgrade'}));
  if(when==='before')await adjust();
  else f.flags.onPaymentResponse=async path=>{
    if(path!=='/payments/pay_upgrade')return;
    delete f.flags.onPaymentResponse;
    await adjust();
  };
  const view=await f.service.status(buyer,'pro');
  assert.ok(!view.resumeUpgrade&&!view.management?.resumeUrl);
  assert.equal(f.query('SELECT count(*) n FROM ai_adjustment_holds WHERE payment=?','dodo:pay_upgrade').n,1);
  f.advance(661000);
  await f.service.tick();
  assert.equal(f.query('SELECT state FROM hosted_upgrades').state,'pending');
});

for(const target of ['source','link'])
test('a '+target+' dispute while creating the upgrade link retains only its payment identity',async t=>{
  const f=await managementFixture(t);
  Object.assign(f.env,{MONTHLY_PLAN_CHANGES:'enabled',MONTHLY_UPGRADE_CHECKOUT:'hosted'});
  f.flags.link='https://checkout.dodopayments.com/payment/pay_upgrade';
  const input=await f.selection(proPlan);
  const q=await f.service.manage(buyer,{...input,action:'quote'});
  f.flags.beforeLink=async()=>{
    await f.service.hook(...f.delivery('dispute.opened',{payment_id:target==='source'?f.session.payment_id:'pay_upgrade'}));
  };
  const result=await f.service.manage(buyer,{...input,quote:q.quote,total:q.total});
  assert.ok(q.credit>0);
  assert.equal(result.url,undefined);
  const row=f.query('SELECT linkPayment,linkUrl FROM hosted_upgrades');
  assert.equal(row.linkPayment,'pay_upgrade');
  assert.equal(row.linkUrl,null);
  f.advance(5000);
  const p=f.settle();
  await f.service.hook(...f.delivery('payment.succeeded',p));
  await f.service.tick();
  assert.equal(f.query("SELECT frozen FROM ai_periods p JOIN grants g ON g.id=p.grantId WHERE g.payment=?",'dodo:pay_upgrade').frozen,1);
});

for(const adjustment of [{refund_status:'succeeded'},{disputes:[{dispute_id:'dp_provider',status:'open'}]},
  {refunds:[{refund_id:'rf_partial'}]}])
test('an unpaid status alongside '+Object.keys(adjustment)[0]+' cannot reopen or release a hosted link',async t=>{
  const f=await hostedChange(t,'normal');
  const p=f.payments.get('pay_upgrade');
  assert.equal(p.status,'requires_payment_method');
  Object.assign(p,adjustment);
  const view=await f.service.status(buyer,'pro');
  assert.ok(!view.resumeUpgrade&&!view.management?.resumeUrl);
  assert.equal(f.query('SELECT count(*) n FROM grants').n,1);
  assert.equal(f.query('SELECT frozen FROM ai_periods').frozen,0);
  // A later response without flags does not settle a disputed payment.
  Object.assign(p,{refund_status:null,disputes:[],refunds:[]});
  const again=await f.restart();
  assert.ok(!(await again.status(buyer,'pro')).management?.resumeUrl);
  f.advance(661000);
  await again.tick();
  assert.equal(f.query('SELECT state FROM hosted_upgrades').state,'pending');
  assert.equal(f.query('SELECT count(*) n FROM grants').n,1);
});

for(const change of ['cancelled','expired','paused','past_due','on_hold','expiry','renewed','product','customer','scheduled'])
test('a pending hosted link is withheld after a live subscription change: '+change,async t=>{
  const f=await hostedChange(t,'normal');
  const original={...f.sub};
  if(change==='expiry')f.sub.cancel_at_next_billing_date=true;
  else if(change==='renewed')f.sub.next_billing_date=iso(Date.parse(f.sub.next_billing_date)+month);
  else if(change==='product')f.sub.product_id='pdt_other';
  else if(change==='customer')f.sub.customer={customer_id:'cus_other'};
  else if(change==='scheduled')f.sub.scheduled_change={id:'chg_future',product_id:'pdt_other',quantity:1,addons:[],
    tax_inclusive:false,payment_frequency_count:1,payment_frequency_interval:'Month',
    effective_at:f.sub.next_billing_date,recurring_pre_tax_amount:5000};
  else f.sub.status=change;
  f.advance(6100);
  await f.service.hook(...f.delivery(change==='cancelled'?'subscription.cancelled':'subscription.updated',f.sub));
  await f.service.tick();
  const s=await f.service.status(buyer,proPlan.id);
  assert.equal(s.management?.resumeUrl,undefined);
  assert.equal(s.resumeUpgrade,undefined);
  if(['cancelled','expired','expiry'].includes(change))assert.equal(s.autoRenew,false);
  else assert.equal(s.autoRenew,undefined);
  assert.equal(f.query('SELECT state FROM hosted_upgrades').state,'pending');
  assert.equal(f.query('SELECT count(*) n FROM grants').n,1);
  assert.equal(f.writes.length,1);
  assert.equal(original.status,'active');
});

test('a pending subscription event during the upgrade POST requires a fresh read before redirect',async t=>{
  const f=await managementFixture(t);
  Object.assign(f.env,{MONTHLY_PLAN_CHANGES:'enabled',MONTHLY_UPGRADE_CHECKOUT:'hosted'});
  f.flags.link='https://checkout.dodopayments.com/payment/pay_upgrade';
  const input=await f.selection(proPlan);
  const q=await f.service.manage(buyer,{...input,action:'quote'});
  f.flags.beforeLink=async()=>{
    f.sub.cancel_at_next_billing_date=true;
    await f.service.hook(...f.delivery('subscription.updated',f.sub));
  };
  const result=await f.service.manage(buyer,{...input,quote:q.quote,total:q.total});
  assert.equal(result.url,undefined);
  assert.equal((await f.service.status(buyer,proPlan.id)).resumeUpgrade,undefined);
  f.sub.cancel_at_next_billing_date=false;
  assert.equal((await f.service.status(buyer,proPlan.id)).management.resumeUrl,f.flags.link);
  assert.equal(f.writes.length,1);
});

for(const phase of ['processing','failed','429','expired','lost','restored'])
test('never revive an unverified auto-renew flag during a pending upgrade: '+phase,async t=>{
  const f=await hostedChange(t,phase==='lost'?'lost':'normal');
  f.sub.cancel_at_next_billing_date=true;
  await f.service.hook(...f.delivery('subscription.updated',f.sub));
  await f.service.tick();
  const initial=await f.service.status(buyer,proPlan.id);
  assert.notEqual(initial.autoRenew,true);
  if(phase==='processing'||phase==='failed')f.payments.get('pay_upgrade').status=phase;
  if(phase==='429')f.flags.limited='/subscriptions/'+f.sub.subscription_id;
  if(phase==='expired')f.advance(602000);
  if(phase==='restored'){
    f.sub.cancel_at_next_billing_date=false;
    await f.service.hook(...f.delivery('subscription.updated',f.sub));
  }
  const cold=await f.restart();
  f.advance(7000);
  const portal=routes({...f.env,PRIVATE_CONFIG:'{}',MONTHLY:{getByName:()=>cold}});
  for(const via of ['app','native']){
    const state=await planForUser(portal,buyer,'status',{},via);
    assert.equal(state.plan,starter.id);
    assert.equal(state.ready,true);
    if(phase==='restored')assert.equal(state.autoRenew,true);
    else {
      assert.notEqual(state.autoRenew,true);
      assert.equal(state.resumeUpgrade,undefined);
    }
  }
  assert.equal(f.writes.length,1);
});

for(const phase of ['cancelled','cancel-scheduled','limited'])
test('a delayed webhook cannot authorize the first redirect after the source changed: '+phase,async t=>{
  const f=await managementFixture(t);
  Object.assign(f.env,{MONTHLY_PLAN_CHANGES:'enabled',MONTHLY_UPGRADE_CHECKOUT:'hosted'});
  f.flags.link='https://checkout.dodopayments.com/payment/pay_upgrade';
  const input=await f.selection(proPlan);
  const q=await f.service.manage(buyer,{...input,action:'quote'});
  f.flags.beforeLink=async()=>{
    if(phase==='limited')f.flags.limited='/subscriptions/'+f.sub.subscription_id;
    else if(phase==='cancelled')f.sub.status='cancelled';
    else f.sub.cancel_at_next_billing_date=true;
  };
  const result=await f.service.manage(buyer,{...input,quote:q.quote,total:q.total});
  assert.equal(result.submitted,true);
  assert.equal(result.url,undefined);
  assert.equal(f.query('SELECT linkPayment FROM hosted_upgrades').linkPayment,'pay_upgrade');
  assert.equal(f.query('SELECT count(*) n FROM grants').n,1);
  assert.equal(f.writes.length,1);
});

for(const evidence of ['list-paid','list-processing','receipt-processing','list-held',
  'partial-customer','partial-charge_type','partial-metadata','partial-total_amount','partial-subscription_id','partial-subscription_ids','partial-bare'])
test('lost upgrade remembers '+evidence+' across stale readbacks and restarts',async t=>{
  const f=await hostedChange(t,'lost');
  const source={...f.sub},p=f.settle(),upgraded={...f.sub};
  Object.assign(f.sub,source);
  const partial=evidence.startsWith('partial-');
  p.status=evidence==='receipt-processing'||partial?'processing':'requires_payment_method';
  f.flags.paymentList=[{...p,status:evidence==='list-paid'?'succeeded':
    evidence==='list-processing'?'processing':'requires_payment_method',
    refunds:evidence==='list-held'?[{refund_id:'rf_late'}]:[]}];
  if(partial){
    const {payment_id,business_id,status}=p;
    const incomplete=evidence==='partial-bare'?{payment_id,business_id,status}:{...p};
    delete incomplete[evidence.slice('partial-'.length)];
    f.payments.set(payment_id,incomplete);
  }
  f.advance(61000);
  await f.service.tick();
  const attempt=f.query('SELECT * FROM hosted_upgrade_attempts');
  assert.equal(attempt.payment,p.payment_id);
  if(partial)assert.equal(attempt.processing,1);
  f.payments.set(p.payment_id,p);
  f.flags.listMissing=true;
  p.status='requires_payment_method';
  f.advance(660000);
  const cold=await f.restart();
  await cold.tick();
  assert.equal(f.query('SELECT state FROM hosted_upgrades').state,'pending');
  assert.equal(f.query('SELECT count(*) n FROM grants').n,1);
  f.flags.listMissing=false;
  delete f.flags.paymentList;
  p.status='succeeded';
  Object.assign(f.sub,upgraded);
  f.advance(300001);
  await cold.hook(...f.delivery('payment.succeeded',p));
  await cold.tick();
  assert.equal(f.writes.length,1);
  assert.equal(f.query('SELECT count(*) n FROM grants').n,2);
  const granted=f.query('SELECT frozen FROM ai_periods p JOIN grants g ON p.grantId=g.id WHERE g.payment=?','dodo:pay_upgrade');
  assert.equal(granted.frozen,evidence==='list-held'?1:0);
});

test('a recovered processing charge can close after a verified final decline',async t=>{
  const f=await hostedChange(t,'lost');
  const p=f.settle(false);
  p.status='processing';
  f.advance(61000);
  await f.service.tick();
  p.status='failed';
  f.flags.listMissing=true;
  f.advance(661000);
  const cold=await f.restart();
  await cold.tick();
  assert.equal(f.query('SELECT state FROM hosted_upgrades').state,'rejected');
  assert.equal(f.query('SELECT count(*) n FROM grants').n,1);
  assert.equal(f.writes.length,1);
});

test('an older subscription read cannot resume checkout after a hold was imposed and cleared',async t=>{
  const f=await hostedChange(t,'normal');
  f.advance(7000);
  const gate=Promise.withResolvers(),started=Promise.withResolvers();
  f.flags.onSubResponse=async()=>{
    delete f.flags.onSubResponse;
    started.resolve();
    await gate.promise;
  };
  const previous=f.service.status(buyer,'pro');
  await started.promise;
  try{
    f.sub.cancel_at_next_billing_date=true;
    await f.service.hook(...f.delivery('subscription.updated',f.sub));
    assert.equal(f.query('SELECT linkProcessing FROM hosted_upgrades').linkProcessing,1);
    await f.service.tick();
    assert.equal(f.query('SELECT linkProcessing FROM hosted_upgrades').linkProcessing,0);
    const fresh=await f.service.status(buyer,'pro');
    assert.equal(fresh.autoRenew,false);
    assert.equal(fresh.management?.resumeUrl,undefined);
  }finally{gate.resolve()}
  const stale=await previous;
  assert.equal(stale.resumeUpgrade,undefined);
  assert.equal(stale.management?.resumeUrl,undefined);
  assert.equal(stale.autoRenew,undefined);
  assert.equal(f.writes.length,1);
});

for(const status of ['processing','succeeded','failed','cancelled'])
test('two devices cannot reuse unpaid evidence during a subscription GET · '+status,async t=>{
  const f=await hostedChange(t,'normal');
  const read=Promise.withResolvers(),release=Promise.withResolvers();
  f.flags.onSubResponse=async()=>{
    delete f.flags.onSubResponse;
    read.resolve();
    await release.promise;
  };
  const first=f.service.status(buyer,'pro');
  await read.promise;
  f.payments.get('pay_upgrade').status=status;
  const second=f.service.status(buyer,'pro');
  release.resolve();
  for(const s of await Promise.all([first,second])){
    assert.equal(s.management?.resumeUrl,undefined);
    assert.equal(s.resumeUpgrade,undefined);
    assert.notEqual(s.autoRenew,true);
  }
  assert.equal(f.writes.length,1);
  assert.equal(f.query('SELECT count(*) n FROM grants').n,1);
});

for(const status of ['failed','cancelled'])
test('a subscription cancellation during the second '+status+' GET cannot restore eligibility',async t=>{
  const f=await hostedChange(t,'normal');
  f.payments.get('pay_upgrade').status=status;
  f.advance(662000);
  let reads=0;
  f.flags.onPaymentResponse=async path=>{
    if(path!=='/payments/pay_upgrade'||++reads!==2)return;
    f.sub.status='cancelled';
    await f.service.hook(...f.delivery('subscription.cancelled',f.sub));
  };
  await f.service.tick();
  assert.equal(reads,2);
  assert.equal(f.query('SELECT state FROM hosted_upgrades').state,'pending');
  const s=await f.service.status(buyer,'pro');
  assert.notEqual(s.autoRenew,true);
  assert.equal(s.management?.action,undefined);
  assert.equal(s.management?.resumeUrl,undefined);
  f.advance(301000);
  const cold=await f.restart();
  await cold.tick();
  const fresh=await cold.status(buyer,'pro');
  assert.notEqual(fresh.autoRenew,true);
  assert.equal(fresh.management?.action,undefined);
  assert.equal(f.query('SELECT state FROM hosted_upgrades').state,'rejected');
  assert.equal(f.writes.length,1);
});

test('a verified earlier upgrade payment survives a lost POST and a conflicting success on restart',async t=>{
  const f=await hostedChange(t,'lost');
  f.advance(10000);
  const listed=f.settle(),first={...listed,payment_id:'pay_first'};
  f.payments.set(first.payment_id,first);
  f.flags.paymentList=[listed];
  await f.service.hook(...f.delivery('payment.succeeded',first));
  await f.service.tick();
  assert.equal(f.query('SELECT paid FROM hosted_upgrade_attempts WHERE payment=?',first.payment_id).paid,1);
  f.advance(61000);
  const cold=await f.restart();
  await cold.tick();
  await cold.hook(...f.delivery('payment.succeeded',listed));
  await cold.tick();
  assert.equal(f.query('SELECT count(*) n FROM hosted_upgrade_attempts WHERE paid=1').n,2);
  assert.equal(f.query('SELECT state FROM hosted_upgrades').state,'pending');
  assert.equal(f.query('SELECT count(*) n FROM grants').n,1);
  assert.equal(f.writes.length,1);
});

test('the resumable upgrade and its invoice use one paid session snapshot',async t=>{
  const f=await hostedChange(t,'normal');
  let calls=0;
  const stub={status:(...args)=>{calls++;return f.service.status(...args)},
    receipt:()=>assert.fail('separate invoice RPC after verifying a payment link')};
  const env={...f.env,PRIVATE_CONFIG:'{}',MONTHLY:{getByName:()=>stub}};
  const session=async()=> (await customerForAccount(env,'session',buyer,{plan:'pro'})).json();
  const before=await session();
  assert.equal(calls,1);
  assert.equal(before.management.resumeUrl,f.flags.link);
  assert.equal(before.invoicePlan,starter.id);
  assert.ok(before.invoiceScope);
  assert.equal(before.invoiceReceipt,undefined);
  assert.equal((await f.service.status(buyer,'pro')).invoiceReceipt,undefined);
  const paid=f.settle();
  await f.service.hook(...f.delivery('payment.succeeded',paid));
  await f.service.tick();
  const after=await session();
  assert.equal(calls,2);
  assert.equal(after.management?.resumeUrl,undefined);
  assert.equal(after.plan,proPlan.id);
  assert.equal(after.invoicePlan,proPlan.id);
  assert.notEqual(before.invoiceScope,after.invoiceScope);
  assert.equal(after.invoiceReceipt,undefined);
});

for(const notice of ['payment','dispute','processing'])
test('a stale cancellation cannot hide an intervening upgrade · '+notice,async t=>{
  const f=await hostedChange(t,'normal');
  f.sub.cancel_at_next_billing_date=true;
  f.flags.onSubResponse=async()=>{
    delete f.flags.onSubResponse;
    if(notice==='processing')f.payments.get('pay_upgrade').status=notice;
    else if(notice==='dispute')await f.service.hook(...f.delivery('dispute.opened',{payment_id:'pay_upgrade'}));
    else{
      f.sub.cancel_at_next_billing_date=false;
      const p=f.settle();
      await f.service.hook(...f.delivery('payment.succeeded',p));
    }
  };
  const state=await f.service.status(buyer,'pro');
  assert.equal(state.autoRenew,undefined);
  assert.equal(state.management?.resumeUrl,undefined);
  assert.equal(f.writes.length,1);
  if(notice==='payment'){
    await f.service.tick();
    const after=await f.service.status(buyer,'pro');
    assert.equal(after.plan,proPlan.id);
    assert.equal(after.autoRenew,true);
  }
});

test('a positive balance below one short AI request does not open a seller-managed checkout',async t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const f=await fixture(t,{MONTHLY_FUNDING_MODE:'seller-managed'});
  f.or.options.credits.total_credits=1.000001;
  assert.equal((await f.service.status(buyer,'starter')).eligible,false);
  await assert.rejects(f.purchase(),/funding_low/);
  assert.equal(f.sessions.size,0);
  f.or.options.credits.total_credits=1.004;
  now+=31000;
  const p=f.pay(await f.purchase());
  await f.event('payment.succeeded',{payment_id:p.payment_id});
  const s=await f.service.status(buyer);
  assert.equal(s.ready,true);
  assert.equal((await f.service.draft(buyer,{...bound(s),id:randomUUID(),model:s.defaultModel,text:'Hi'})).reply,'Draft');
});

test('a verified endpoint price changes seller-managed admission for a new purchase',async t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const {f,pro,options}=await monthlyAutoFixture(t,'openai/gpt-6.3-astra');
  f.env.MONTHLY_FUNDING_MODE='seller-managed';
  options.credits.total_credits=1.005;
  const service=await f.init();
  assert.equal((await service.status(buyer,pro.id)).eligible,false);
  await assert.rejects(service.checkout(buyer,pro.id,terms(pro)),/funding_low/);
  assert.equal(f.sessions.size,0);
  options.credits.total_credits=1.10;
  now+=31000;
  // Enough for this model manually, but not as the default Auto first turn.
  assert.equal((await service.status(buyer,pro.id)).eligible,false);
  await assert.rejects(service.checkout(buyer,pro.id,terms(pro)),/funding_low/);
  assert.equal(f.sessions.size,0);
  options.credits.total_credits=1.25;
  now+=31000;
  assert.equal((await service.status(buyer,pro.id)).eligible,true);
  const {url}=await service.checkout(buyer,pro.id,terms(pro));
  const paid=f.pay(f.sessions.get(url.split('/').at(-1)));
  await service.hook(...f.delivery('payment.succeeded',paid));
  await service.tick();
  const s=await service.status(buyer);
  assert.equal(s.defaultModel,'openrouter/auto');
  assert.equal((await service.draft(buyer,{...bound(s),id:randomUUID(),model:s.defaultModel,text:'Hi'})).reply,'Hello!');
});

for(const hosted of [true,false]) test('a funding change does not invalidate a signed-in checkout, hosted='+hosted,async t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const f=await fixture(t,{MONTHLY_FUNDING_MODE:'seller-managed',MONTHLY_HOSTED_TERMS:hosted?'enabled':'disabled'});
  const api={...f.env,PRIVATE_CONFIG:'{}',MONTHLY:{getByName:()=>f.service}};
  const call=(action,body)=>customerForAccount(api,action,buyer,body);
  const view=await (await call('session',{plan:starter.id})).json();
  assert.equal(view.canPay,true);
  const body={plan:starter.id,email:buyer.email,cents:view.cents,revision:view.revision,
    language:'en',monthly:true,...(hosted?{atDodo:true}:{agree:true})};
  f.or.options.credits.total_credits=1;
  now+=31000;
  const response=await call('checkout',body);
  assert.equal(response.status,503);
  assert.equal((await response.json()).error,'offer_unavailable');
  assert.equal((await call('checkout',{...body,email:'other@example.test'})).status,409);
  assert.equal((await call('checkout',{...body,cents:1})).status,409);
  assert.equal(f.sessions.size,0);
  assert.equal((await (await call('session',{plan:starter.id})).json()).canPay,false);
});

test('exhausted hosted acceptance verification puts only the attributed order into review',async t=>{
  const f=await fixture(t,{MONTHLY_HOSTED_TERMS:'enabled'});
  const {url}=await f.service.checkout(buyer,starter.id,{atDodo:true,revision:managedTermsRevision,language:'en',cents:starter.amount});
  const paid=f.pay(f.sessions.get(url.split('/').at(-1)));
  paid.terms_accepted=false;
  await f.service.hook(...f.delivery('payment.succeeded',{payment_id:paid.payment_id}));
  await f.service.tick();
  assert.equal((await f.service.status(buyer)).orderReview,undefined);
  f.ledger.db.prepare("UPDATE hosted_events SET attempts=15,nextAt=0 WHERE kind='payment' AND state='queued'").run();
  const service=await f.init();
  await service.tick();
  const api={...f.env,PRIVATE_CONFIG:'{}',MONTHLY:{getByName:()=>service}};
  const view=await (await customerForAccount(api,'session',buyer,{})).json();
  assert.equal(view.orderReview,true);
  assert.equal(view.review,true);
  assert.equal(view.canPay,false);
  assert.equal(view.termsScope,undefined);
  assert.equal((await service.status(user('other'))).orderReview,undefined);
  assert.deepEqual(await planForUser(routes(api),buyer,'status',{},'native'),{ready:false,resumePlan:starter.id});
  assert.equal(f.or.keys.length,0);
  assert.equal(f.sessions.size,1);
});

test('only resume an unpaid checkout when its default model can still serve a turn',async t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const {f,pro,options}=await monthlyAutoFixture(t,'openai/gpt-6.3-astra');
  f.env.MONTHLY_FUNDING_MODE='seller-managed';
  const first=await f.init();
  const {url}=await first.checkout(buyer,pro.id,terms(pro));
  now+=66000;
  options.credits.total_credits=1.10;
  const cold=await f.init();
  assert.equal((await cold.status(buyer)).resumePlan,undefined);
  assert.equal((await cold.status(buyer,pro.id)).eligible,false);
  await assert.rejects(cold.checkout(buyer,pro.id,terms(pro)),/funding_low/);
  options.credits.total_credits=1.25;
  now+=31000;
  assert.equal((await cold.status(buyer)).resumePlan,pro.id);
  assert.equal((await cold.checkout(buyer,pro.id,terms(pro))).url,url);
  assert.equal(f.sessions.size,1);
});

test('a pending upgrade only advertises its link while another first turn is affordable',async t=>{
  const f=await hostedChange(t,'normal');
  f.env.MONTHLY_FUNDING_MODE='seller-managed';
  f.or.options.credits.total_credits=1.000001;
  f.advance(66000);
  const cold=await f.restart();
  const held=await cold.status(buyer,proPlan.id);
  assert.equal(held.upgradePending,true);
  assert.equal(held.management?.resumeUrl,undefined);
  assert.equal(held.resumeUpgrade,undefined);
  f.or.options.credits.total_credits=1.25;
  f.advance(31000);
  assert.equal((await cold.status(buyer,proPlan.id)).management.resumeUrl,f.flags.link);
  assert.equal(f.writes.length,1);
});

test('a matching replacement keeps the buyer signed in when funding drops, preserving the original order',async t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const f=await fixture(t,{MONTHLY_FUNDING_MODE:'seller-managed'});
  const api={...f.env,PRIVATE_CONFIG:'{}',MONTHLY:{getByName:()=>f.service}};
  const {url}=await f.service.checkout(buyer,starter.id,terms(starter));
  const call=(action,body)=>customerForAccount(api,action,buyer,body);
  const offer=await (await call('session',{plan:proPlan.id})).json();
  assert.ok(offer.replaceScope);
  const intent={email:buyer.email,plan:proPlan.id,monthly:true,replaceScope:offer.replaceScope,...terms(proPlan)};
  f.or.options.credits.total_credits=1;
  now+=66000;
  f.service=await f.init();
  const result=await call('checkout',intent);
  assert.equal(result.status,503);
  assert.equal((await result.json()).error,'offer_unavailable');
  const held=await (await call('session',{plan:proPlan.id})).json();
  assert.equal(held.canPay,false);
  assert.equal(held.replaceScope,undefined);
  assert.equal(held.unavailableReplaceScope,undefined);
  for(const changed of [{replaceScope:'old'},{email:'other@example.test'},{plan:ultra.id,cents:ultra.amount},
      {cents:99},{agree:false},{revision:'old'},{replaceScope:undefined}])
    assert.equal((await call('checkout',{...intent,...changed})).status,409);
  f.or.options.credits.total_credits=2;
  now+=31000;
  assert.equal((await f.service.checkout(buyer,starter.id,terms(starter))).url,url);
  assert.equal(f.sessions.size,1);
});

test('an AI outage keeps an existing checkout visible without offering a new or replacement order',async t=>{
  const f=await fixture(t);
  const original=await f.purchase();
  const replaceScope=(await f.service.status(buyer,proPlan.id,true)).replaceScope;
  assert.ok(replaceScope);
  const manager=f.env.MONTHLY_OR_MANAGER;
  delete f.env.MONTHLY_OR_MANAGER;
  const offline=await f.init();
  const api={...f.env,PRIVATE_CONFIG:'{}',MONTHLY:{getByName:()=>offline}};
  for (const body of [{},{plan:starter.id},{plan:proPlan.id}]) {
    const response=await customerForAccount(api,'session',buyer,body);
    assert.equal(response.status,200);
    const status=await response.json();
    assert.equal(status.pending,true);
    assert.equal(status.canPay,false);
    for (const k of ['canReplace','replaceScope','resumePlan']) assert.equal(status[k],undefined);
  }
  const post=body=>customerForAccount(api,'checkout',buyer,body);
  const resume={email:buyer.email,plan:starter.id,monthly:true,...terms(starter)};
  const replace={email:buyer.email,plan:proPlan.id,monthly:true,replaceScope,...terms(proPlan)};
  for(const body of [resume,replace]) {
    const reply=await post(body);
    assert.equal(reply.status,503);
    assert.equal((await reply.json()).error,'offer_unavailable');
    for(const change of [{email:'other@example.org'},{cents:1},{revision:'old'},{replaceScope:'old'}])
      assert.equal((await post({...body,...change})).status,409);
  }
  assert.equal((await post({...replace,replaceScope:undefined})).status,409);
  await assert.rejects(offline.checkout(buyer,proPlan.id,replace),/monthly_closed/);
  await assert.rejects(offline.checkout(buyer,starter.id,terms(starter)),/monthly_closed/);
  f.env.MONTHLY_OR_MANAGER=manager;
  const restored=await f.init();
  assert.equal((await restored.checkout(buyer,starter.id,terms(starter))).url,original.checkout_url);
  assert.equal(f.sessions.size,1);
});

test('explicit model admission uses only verified endpoints and the same cash ceiling as dispatch',async t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const f=await fixture(t,{MONTHLY_FUNDING_MODE:'seller-managed'});
  const {options}=f.or;
  let completion='0.000003';
  options.endpointFor=id=>{
    const route=routeFixture(id);
    Object.assign(route.endpoints[0].pricing,{prompt:'0.000001',completion});
    return route;
  };
  options.credits.total_credits=1.01;
  assert.equal((await f.service.status(buyer,starter.id)).eligible,false);
  const api={...f.env,PRIVATE_CONFIG:'{}',MONTHLY:{getByName:()=>f.service}};
  const body={email:buyer.email,plan:starter.id,monthly:true,...terms(starter)};
  const result=await customerForAccount(api,'checkout',buyer,body);
  assert.equal(result.status,503);
  assert.equal((await result.json()).error,'offer_unavailable');
  assert.equal((await customerForAccount(api,'checkout',buyer,{...body,cents:1})).status,409);
  await assert.rejects(f.purchase(),/model_unavailable/);
  completion='0.000002';
  now+=66000;
  options.credits.total_credits=1.003583;
  await assert.rejects(f.purchase(),/funding_low/);
  assert.equal(f.sessions.size,0);
  options.credits.total_credits=1.003585;
  now+=66000;
  const paid=f.pay(await f.purchase());
  await f.event('payment.succeeded',paid);
  const state=await f.service.status(buyer);
  assert.equal(state.ready,true);
  assert.equal((await f.service.draft(buyer,{...bound(state),id:randomUUID(),model:state.defaultModel,text:'Hi'})).reply,'Draft');
});

for(const mode of ['new','resume','replace']) for(const change of ['model','funds'])
test('warm checkout keeps the account on a first submission after a capacity change · '+mode+' · '+change,async t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const f=await fixture(t,{MONTHLY_FUNDING_MODE:'seller-managed'});
  const {options}=f.or;
  options.credits.total_credits=1.02;
  const old=mode==='new'?undefined:await f.purchase();
  const target=mode==='replace'?proPlan:starter;
  const api={...f.env,PRIVATE_CONFIG:'{}',MONTHLY:{getByName:()=>f.service}};
  const call=(action,body)=>customerForAccount(api,action,buyer,body);
  const offer=await (await call('session',{plan:target.id})).json();
  assert.equal(offer.canPay,true);
  if(mode==='replace')assert.ok(offer.replaceScope);
  const body={email:buyer.email,plan:target.id,monthly:true,...terms(target),
    ...(mode==='replace'&&{replaceScope:offer.replaceScope})};
  if(change==='funds')options.credits.total_credits=1.0001;
  else options.endpointFor=id=>{
    const route=routeFixture(id);
    route.endpoints[0].pricing.completion='0.000003';
    return route;
  };
  now+=2000;
  for(let i=0;i<2;i++){
    const response=await call('checkout',body);
    assert.equal(response.status,503);
    assert.equal((await response.json()).error,'offer_unavailable');
  }
  assert.equal((await call('checkout',{...body,cents:1})).status,409);
  assert.equal(f.calls.filter(p=>p==='/checkouts').length,old?1:0);
  assert.equal(f.calls.some(p=>p.endsWith('/expire')),false);
  if(old)assert.equal(f.query('SELECT retired FROM ai_contracts WHERE orderId=?',old.data.metadata.order).retired,0);
});
