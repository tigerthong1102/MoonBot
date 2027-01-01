import assert from 'node:assert/strict';
import {createHmac, randomBytes, randomUUID} from 'node:crypto';
import test from 'node:test';
import {Ledger} from '../../apps/ai-pilot/ledger.mjs';
import {periods} from '../../apps/ai-pilot/commercial/periods.mjs';
import {createDodoApi,dodoRateLimit} from '../../apps/ai-pilot/commercial/dodo-api.mjs';
import {creditLots} from './credit-lots.mjs';

const buyer = {id:'buyer',email:'buyer@example.test',emailVerified:true};
const amount = (cents = 1234) => ({request:randomUUID(),cents,agree:true,revision:'extra-v2',email:buyer.email});
const iso = ms => new Date(ms).toISOString();
const hour = 3600000;
const product = 'pdt_extra';
const businessId = 'bus_credit_fixture';

function fixture(t) {
  const ledger = new Ledger(':memory:');
  t.after(() => ledger.db.close());
  const s = periods(ledger,'live',{commercial:true,followWorkspace:true});
  let clock = Date.UTC(2028,1,29,12);
  const now = () => clock;
  const pending = new Map(), payments = new Map(), posts = [], wakes = [], checks = [], reads = [];
  const secret = randomBytes(32);
  const verifier = createDodoApi({environment:'live',businessId,apiKey:'dodo_live_fixture',
    webhookSecret:secret.toString('base64'),fetchImpl:async () => assert.fail('network')});
  const offer = {business_id:businessId,product_id:product,is_archived:false,is_recurring:false,
    metadata:{kind:'extra',version:'extra-v2'},price:{currency:'USD',type:'one_time_price',
      price:1000,pay_what_you_want:true,tax_inclusive:false}};
  const api = {environment:'live',businessId,product:async id => {
    assert.equal(id,product);
    return structuredClone(offer);
  },creditCheckout:async input => {
    assert.equal(input.returnUrl,'https://app.startupbot.ai/billing/return');
    assert.equal(input.metadata.kind,'extra');
    assert.equal(input.metadata.version,'extra-v2');
    assert.equal(input.metadata.order,input.idempotencyKey);
    assert.equal(input.email,buyer.email);
    assert.equal(input.productId,product);
    assert.equal(s.get('SELECT state FROM credit_orders WHERE id=?',input.idempotencyKey).state,'pending');
    const id = 'cks_'+posts.length;
    posts.push(input);
    pending.set(id,{id,created_at:iso(now()),payment_id:null,payment_status:null});
    return {id,url:'https://checkout.dodopayments.com/session/'+id};
  },checkoutStatus:async id => {
    reads.push(id);
    return structuredClone(pending.get(id));
  },payment:async id => {
    reads.push(id);
    return structuredClone(payments.get(id));
  }};
  function pay(index = posts.length-1) {
    const id = 'cks_'+index, pid = 'pay_'+index;
    const {metadata,amount,email} = posts[index];
    Object.assign(pending.get(id),{payment_id:pid,payment_status:'succeeded'});
    const p = {payment_id:pid,checkout_session_id:id,business_id:businessId,metadata,
      status:'succeeded',total_amount:amount+80,tax:80,currency:'USD',customer:{email},
      product_cart:[{product_id:product,quantity:1}],refunds:[],disputes:[]};
    payments.set(pid,p);
    return p;
  }
  function signed(data,type='payment.succeeded',time=now()) {
    const timestamp = Math.floor(now()/1000), id = 'msg_'+randomUUID();
    const body = JSON.stringify({business_id:businessId,timestamp:iso(time),type,data});
    const signature = createHmac('sha256',secret).update(id+'.'+timestamp+'.'+body).digest('base64');
    return verifier.verify(body,{'webhook-id':id,'webhook-timestamp':String(timestamp),
      'webhook-signature':'v1,'+signature},now());
  }
  const open = (overrides={}) => creditLots(s,{api,product,now,wake:at => wakes.push(at),
    available:(owner,cents) => {
      assert.equal(s.db.isTransaction,true);
      checks.push({owner,cents});
      return true;
    },...overrides});
  return {s,api,posts,pay,signed,open,service:open(),now,step:ms => clock+=ms,
    pending,payments,wakes,checks,reads,offer};
}

test('custom USD amount, tax excluded, immutable owner, 80% and independent twelve-month lots', async t => {
  const f = fixture(t), {service,s} = f;
  const input = amount(), first = await service.checkout(buyer,input);
  assert.deepEqual(await f.open().checkout(buyer,input),first);
  assert.deepEqual(f.checks,[{owner:'buyer',cents:1234}]);
  assert.equal(f.posts.length,1);
  assert.equal(f.posts[0].amount,1234);
  assert.equal(service.summary(buyer.id).pending,true);
  await assert.rejects(service.checkout(buyer,{...input,cents:1200}),/credit_conflict/);
  await assert.rejects(service.checkout(buyer,amount()),/credit_pending/);
  const paidAt = f.now(), p = f.pay();
  assert.equal((await service.reconcile(first.id)).paid,false);
  assert.equal(service.summary(buyer.id).available,0);
  f.step(2*24*hour);
  const event = f.signed(p,'payment.succeeded',paidAt);
  assert.equal(await service.hook(event),true);
  await f.open().hook(event);
  const result = await service.reconcile(first.id);
  assert.deepEqual(result,{paid:true,credits:9872000,expiresAt:Date.UTC(2029,1,28,12)});
  assert.equal(service.summary('someone-else').available,0);
  assert.equal(s.get('SELECT count(*) n FROM grants').n,0);
  assert.equal(s.get('SELECT count(*) n FROM orders').n,0);
  const second = await service.checkout(buyer,amount(1000));
  const p2 = f.pay();
  p2.paid_at = iso(f.now());
  f.step(hour);
  assert.equal((await service.reconcile(second.id)).credits,8000000);
  const combined = service.summary(buyer.id);
  assert.equal(combined.available,17872000);
  assert.deepEqual(combined.lots.map(l => l.id),[first.id,second.id]);
  assert.equal(combined.lots[0].start,paidAt);
  assert.equal(combined.lots[1].end,Date.UTC(2029,2,2,12));
  s.run('UPDATE credit_lots SET spent=7000 WHERE id=?',second.id);
  f.step(result.expiresAt-f.now());
  assert.equal(service.summary(buyer.id).available,7993000);
  f.step(2*24*hour);
  assert.equal(service.summary(buyer.id).available,0);
});

test('amount, consent, identity, live product and funding admission are enforced before dispatch', async t => {
  const f = fixture(t), {service,api} = f;
  for (const cents of [999,500,1000.5,Number.MAX_SAFE_INTEGER,'1000',null])
    await assert.rejects(service.checkout(buyer,amount(cents)),/credit_amount/);
  for (const change of [{email:'wrong@example.test'},{revision:'extra-v1'},{request:'not-a-uuid'},{agree:false}])
    await assert.rejects(service.checkout(buyer,{...amount(),...change}),/credit_identity/);
  await assert.rejects(service.checkout({...buyer,emailVerified:false},amount()),/credit_identity/);
  assert.throws(() => f.open({api:{...api,environment:'sandbox'}}),/credit_config/);
  assert.throws(() => f.open({api:{...api,businessId:'bus_other'}}),/credit_merchant/);
  const original = api.product;
  for (const change of [{currency:'EUR'},{price:500},{pay_what_you_want:false},{type:'recurring_price'},{tax_inclusive:true}]) {
    api.product = async () => ({...f.offer,price:{...f.offer.price,...change}});
    await assert.rejects(service.checkout(buyer,amount()),/credit_product/);
  }
  api.product = original;
  for (const available of [() => false,async () => true])
    await assert.rejects(f.open({available}).checkout(buyer,amount()),/credit_funding/);
  assert.equal(f.posts.length,0);
  assert.equal(service.summary(buyer.id).pending,false);
});

test('racing checkouts make one commitment and a lost response never causes another POST', async t => {
  const f = fixture(t);
  const commit = f.api.creditCheckout;
  f.api.creditCheckout = async input => { await commit(input); throw Error('lost_response'); };
  const input = amount();
  const results = await Promise.allSettled([f.service.checkout(buyer,input),f.service.checkout(buyer,amount())]);
  assert.equal(results.filter(r => r.reason.message === 'lost_response').length,1);
  assert.equal(results.filter(r => r.reason.message === 'credit_pending').length,1);
  const restarted = f.open();
  await assert.rejects(restarted.checkout(buyer,input),/credit_pending/);
  assert.equal(f.posts.length,1);
  assert.equal(restarted.summary(buyer.id).review,true);
  assert.equal(await restarted.hook(f.signed(f.pay())),true);
  assert.equal(restarted.summary(buyer.id).available,9872000);
});

test('mismatched invoice or checkout cannot fund the lot and a verified correction grants only once', async t => {
  const f = fixture(t), order = await f.service.checkout(buyer,amount());
  const p = f.pay();
  p.paid_at = iso(f.now());
  for (const change of [{business_id:'bus_other'},{checkout_session_id:'cks_other'},{payment_id:'pay_other'},
    {customer:{email:'other@example.test'}},{total_amount:p.total_amount+1},{currency:'EUR'},
    {metadata:{...p.metadata,order:'other'}},{subscription_id:'sub_1'},{tax:-1},
    {product_cart:[{product_id:product,quantity:2}]},{product_cart:[{product_id:'pdt_else',quantity:1}]}]) {
    f.payments.set(p.payment_id,{...p,...change});
    await assert.rejects(f.service.reconcile(order.id),/credit_receipt/);
    assert.equal(f.service.summary(buyer.id).available,0);
  }
  f.payments.set(p.payment_id,p);
  const a = f.open(), b = f.open();
  await Promise.all([a.reconcile(order.id),b.reconcile(order.id)]);
  assert.equal(f.s.get('SELECT count(*) n FROM credit_lots').n,1);
  assert.equal(a.summary(buyer.id).available,9872000);
});

test('a sparse refund notice before the success event survives restart and a stale provider read', async t => {
  const f = fixture(t), order = await f.service.checkout(buyer,amount());
  const p = f.pay(), delivery = f.signed(p);
  const payment = f.api.payment;
  f.api.payment = async () => { throw Error('not_yet_visible'); };
  await f.service.hook(f.signed({payment_id:p.payment_id},'refund.succeeded'));
  f.api.payment = payment;
  const restarted = f.open();
  await restarted.hook(delivery);
  assert.deepEqual(await restarted.reconcile(order.id),{paid:false,review:true});
  assert.equal(restarted.summary(buyer.id).available,0);
  assert.equal(f.s.get('SELECT count(*) n FROM credit_lots').n,0);
});

test('a late dispute freezes only its own lot, even when success is replayed', async t => {
  const f = fixture(t);
  const first = await f.service.checkout(buyer,amount(1000));
  const p = f.pay(), e = f.signed(p);
  await f.service.hook(e);
  f.step(hour);
  const second = await f.service.checkout(buyer,amount(2000));
  await f.service.hook(f.signed(f.pay()));
  const hold = f.signed({payment_id:p.payment_id},'dispute.opened');
  const restarted = f.open();
  assert.equal(await restarted.hook(hold),true);
  await restarted.hook(hold);
  await restarted.hook(e);
  assert.equal((await restarted.reconcile(first.id)).review,true);
  assert.deepEqual(restarted.summary(buyer.id).lots.map(l => l.id),[second.id]);
  assert.equal(restarted.summary(buyer.id).available,16000000);
});

test('lost payment events use verified settlement times, never checkout creation or readback time', async t => {
  const f = fixture(t), {id} = await f.service.checkout(buyer,amount());
  const p = f.pay();
  for (const value of [null,iso(f.now()+hour),iso(f.now()-hour),'invalid']) {
    p.paid_at = value;
    assert.equal((await f.service.reconcile(id)).paid,false);
  }
  p.paid_at = iso(f.now());
  f.step(367*24*hour);
  assert.equal((await f.service.reconcile(id)).expiresAt,Date.UTC(2029,1,28,12));
  assert.equal(f.service.summary(buyer.id).available,0);
});

test('429 on readback survives a restart and signed replays do not shorten the delay', async t => {
  const f = fixture(t);
  await f.service.checkout(buyer,amount());
  const event = f.signed(f.pay());
  const original = f.api.payment, until = f.now()+120000;
  f.api.payment = async () => { throw dodoRateLimit(until); };
  await f.service.hook(event);
  assert.equal(f.service.summary(buyer.id).available,0);
  assert.ok(f.wakes.includes(until));
  const before = f.reads.length;
  f.api.payment = original;
  f.step(90000);
  const restarted = f.open();
  await restarted.hook(event);
  assert.deepEqual(await restarted.checkout(buyer,amount()),{retryAfter:30});
  assert.equal(await restarted.tick(),until);
  assert.equal(f.reads.length,before);
  f.step(30000);
  assert.equal(await restarted.tick(),null);
  assert.equal(restarted.summary(buyer.id).available,9872000);
  assert.equal(f.posts.length,1);
});

test('429 on product lookup permits retry, ambiguous checkout POST holds capacity until verified',async t => {
  const f = fixture(t), input = amount();
  const productLookup = f.api.product;
  f.api.product = async () => { throw dodoRateLimit(f.now()+120000); };
  assert.deepEqual(await f.service.checkout(buyer,input),{retryAfter:120});
  assert.equal(f.service.summary(buyer.id).pending,false);
  f.step(120000);
  f.api.product = productLookup;
  const checkout = f.api.creditCheckout;
  f.api.creditCheckout = async request => { await checkout(request); throw dodoRateLimit(f.now()+150000); };
  assert.deepEqual(await f.service.checkout(buyer,input),{retryAfter:150});
  const p = f.pay();
  const restarted = f.open();
  await restarted.hook(f.signed(p));
  assert.equal(restarted.summary(buyer.id).pending,true);
  f.step(150000);
  await assert.rejects(restarted.checkout(buyer,input),/credit_pending/);
  await restarted.tick();
  assert.equal(restarted.summary(buyer.id).available,9872000);
  assert.equal(f.posts.length,1);
});

test('a signed payment pending readback prevents expiry even with a lagging checkout status',async t => {
  const f = fixture(t), {id} = await f.service.checkout(buyer,amount());
  const p = f.pay(), session = f.pending.get(p.checkout_session_id);
  session.payment_id = session.payment_status = null;
  await f.service.hook(f.signed({payment_id:p.payment_id}));
  f.step(26*hour);
  const restarted = f.open();
  assert.deepEqual(await restarted.reconcile(id),{paid:false});
  assert.equal(restarted.summary(buyer.id).pending,true);
  Object.assign(session,{payment_id:p.payment_id,payment_status:'succeeded'});
  assert.equal((await restarted.reconcile(id)).paid,true);
});

test('unused checkout expires only after 25 hours and a fresh provider check with no payment',async t => {
  const f = fixture(t), {id} = await f.service.checkout(buyer,amount());
  f.step(25*hour-1);
  assert.deepEqual(await f.service.reconcile(id),{paid:false});
  f.step(1);
  assert.deepEqual(await f.service.reconcile(id),{paid:false,expired:true});
  assert.equal(f.service.summary(buyer.id).pending,false);
  await f.service.checkout(buyer,amount());
  assert.equal(f.posts.length,2);
});

test('a short checkout deadline blocks resuming, without releasing the order early',async t => {
  const f=fixture(t), input=amount(), {id}=await f.service.checkout(buyer,input);
  const session=f.pending.get('cks_0');
  session.expires_at=iso(f.now()+hour);
  f.step(hour);
  await assert.rejects(f.service.checkout(buyer,input),/credit_pending/);
  delete session.expires_at;
  const restarted=f.open();
  assert.deepEqual(await restarted.reconcile(id),{paid:false});
  assert.equal(restarted.resume(buyer),undefined);
  await assert.rejects(restarted.checkout(buyer,amount()),/credit_pending/);
  f.step(24*hour);
  assert.deepEqual(await restarted.reconcile(id),{paid:false,expired:true});
  assert.equal(f.posts.length,1);
});

test('a longer provider deadline survives stale reads and the automatic retry limit',async t => {
  const f=fixture(t), {id}=await f.service.checkout(buyer,amount());
  const session=f.pending.get('cks_0'), end=f.now()+40*hour;
  session.expires_at=iso(end);
  await f.service.reconcile(id);
  assert.equal(f.service.resume(buyer)?.id,id);
  session.expires_at=iso(f.now()+hour);
  await f.service.reconcile(id);
  delete session.expires_at;
  const restarted=f.open();
  for(let n=1;n<=39;n++){
    f.step(hour);
    await restarted.tick();
    if(n===1)assert.equal(restarted.resume(buyer),undefined);
    if(n===37)assert.equal(f.s.get('SELECT nextAt FROM credit_orders WHERE id=?',id).nextAt,end);
  }
  assert.equal(restarted.resume(buyer),undefined);
  assert.equal(restarted.summary(buyer.id).pending,true);
  assert.equal(restarted.summary(buyer.id).review,false);
  f.step(hour);
  await restarted.tick();
  assert.equal(f.s.get('SELECT state FROM credit_orders WHERE id=?',id).state,'expired');
  assert.equal(f.posts.length,1);
});

test('a processing payment followed by an empty checkout read cannot free the original commitment',async t => {
  const f = fixture(t), {id} = await f.service.checkout(buyer,amount());
  const session = f.pending.get('cks_0');
  session.payment_status='processing';
  session.payment_id='pay_waiting';
  assert.deepEqual(await f.service.reconcile(id),{paid:false});
  session.payment_status=session.payment_id=null;
  f.step(26*hour);
  const restarted = f.open();
  assert.deepEqual(await restarted.reconcile(id),{paid:false});
  await assert.rejects(restarted.checkout(buyer,amount()),/credit_pending/);
  assert.equal(f.posts.length,1);
});

test('a refund arriving during a stale successful payment GET wins before any grant',async t => {
  const f = fixture(t), {id} = await f.service.checkout(buyer,amount());
  const p = f.pay();
  p.paid_at = iso(f.now());
  const start = Promise.withResolvers(), release = Promise.withResolvers();
  f.api.payment = async () => {
    start.resolve();
    await release.promise;
    return p;
  };
  const read = f.service.reconcile(id);
  await start.promise;
  try {
    assert.equal(await f.service.hook(f.signed({payment_id:p.payment_id},'refund.pending')),true);
  } finally { release.resolve(); }
  assert.deepEqual(await read,{paid:false,review:true});
  assert.equal(f.service.summary(buyer.id).available,0);
  assert.equal(f.s.get('SELECT count(*) n FROM credit_lots').n,0);
});

test('the shared Dodo cooldown defers credit requests before any payment API call',async t => {
  const f = fixture(t);
  f.s.db.exec('CREATE TABLE monthly_dodo_wait(id INTEGER PRIMARY KEY, untilMs INTEGER NOT NULL)');
  f.s.run('INSERT INTO monthly_dodo_wait VALUES(1,?)',f.now()+90000);
  const service = f.open();
  const original = f.api.product;
  f.api.product = () => assert.fail('product request during cooldown');
  assert.deepEqual(await service.checkout(buyer,amount()),{retryAfter:90});
  f.api.product = original;
  f.step(90000);
  await service.checkout(buyer,amount());
  assert.equal(f.posts.length,1);
});

test('a signed success after a provider-confirmed empty checkout retains the obligation for review', async t => {
  const f = fixture(t), {id} = await f.service.checkout(buyer,amount());
  const paidAt = f.now();
  f.step(26*hour);
  assert.equal((await f.service.reconcile(id)).expired,true);
  const p = f.pay();
  await f.service.hook(f.signed(p,'payment.succeeded',paidAt));
  const active = f.open().summary(buyer.id);
  assert.equal(active.review,true);
  assert.equal(active.available,0);
  assert.equal(f.s.get('SELECT state FROM credit_orders WHERE id=?',id).state,'review');
});

test('an out-of-order hold by payment ID survives a cold start before attribution',async t => {
  const f = fixture(t);
  assert.equal(await f.service.hook(f.signed({payment_id:'pay_0'},'dispute.opened')),false);
  f.step(1500);
  const service = f.open();
  await service.checkout(buyer,amount());
  await service.hook(f.signed(f.pay()));
  assert.equal(service.summary(buyer.id).review,true);
  assert.equal(service.summary(buyer.id).available,0);
});

test('unrelated signed subscription and legacy payments are not consumed as top-ups',async t => {
  const f = fixture(t);
  await f.service.checkout(buyer,amount());
  const subscription = {payment_id:'pay_legacy',subscription_id:'sub_abc',charge_type:'renewal'};
  const legacy = {payment_id:'pay_pass',metadata:{kind:'pass50'}};
  for (const data of [subscription,legacy]) assert.equal(await f.service.hook(f.signed(data)),false);
  assert.equal(f.s.get('SELECT count(*) n FROM credit_notices').n,0);
  assert.equal(f.reads.length,0);
});

test('reported credit follows paid orders, signed holds and the actual spent amount', async t => {
  const f = fixture(t), {id} = await f.service.checkout(buyer,amount(1000));
  const p = f.pay();
  await f.service.hook(f.signed(p));
  const left = () => f.service.summary(buyer.id).available;
  assert.equal(left(),8000000);
  f.s.run('UPDATE credit_lots SET spent=4000 WHERE id=?',id);
  assert.equal(left(),7996000);
  f.s.run("UPDATE credit_orders SET state='review' WHERE id=?",id);
  assert.equal(left(),0);
  f.s.run("UPDATE credit_orders SET state='paid' WHERE id=?",id);
  f.s.run("UPDATE credit_notices SET held=1 WHERE payment=?",p.payment_id);
  assert.equal(left(),0);
});

test('credit failure needs matching, final evidence for the only attempt after the session closes',async t => {
  for (const change of ['processing','different','wrongOrder','timestamp','hold','retry','empty','longer','notice']) {
    const f = fixture(t), {id} = await f.service.checkout(buyer,amount());
    const p = f.pay(), session = f.pending.get('cks_0');
    p.status = session.payment_status = 'failed';
    if (change === 'different') {
      Object.assign(session,{payment_status:'processing',payment_id:'pay_other'});
      await f.service.reconcile(id);
      Object.assign(session,{payment_status:'failed',payment_id:p.payment_id});
    }
    if (change === 'processing') p.status = 'processing';
    if (change === 'wrongOrder') p.metadata.order = 'another';
    if (change === 'timestamp') p.paid_at = iso(f.now());
    if (change === 'hold') p.disputes.push({id:'before_read'});
    if (change === 'retry') f.api.payment = async () => { throw Object.assign(Error('busy'),{status:429}); };
    if (change === 'empty') {
      await f.service.reconcile(id);
      session.payment_id = session.payment_status = null;
    }
    if (change === 'longer') session.expires_at = iso(f.now()+40*hour);
    f.step(26*hour);
    const restarted = f.open();
    if (change === 'notice') {
      const entered = Promise.withResolvers(), release = Promise.withResolvers();
      f.api.payment = async () => { entered.resolve(); await release.promise; return p; };
      const checking = restarted.reconcile(id);
      await entered.promise;
      try {
        const event = f.signed({payment_id:p.payment_id,checkout_session_id:session.id});
        const delivered = restarted.hook(event);
        release.resolve();
        await Promise.all([checking,delivered]);
      } finally { release.resolve(); }
    } else if (['processing','wrongOrder'].includes(change)) {
      await assert.rejects(restarted.reconcile(id),/credit_receipt/);
    } else await restarted.reconcile(id);
    assert.equal(restarted.summary(buyer.id).pending,true,change);
    assert.equal(f.s.get('SELECT count(*) n FROM credit_lots').n,0);
    assert.equal(f.posts.length,1);
  }
});
