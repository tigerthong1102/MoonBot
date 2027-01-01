import test from 'node:test';
import {strict as assert} from 'node:assert';
import {randomUUID,createHmac} from 'node:crypto';
import {creditLedger} from './credit-ledger.mjs';
import {creditPolicy,expiresAt,quote} from './credit-policy.mjs';
import {Ledger} from '../../apps/ai-pilot/ledger.mjs';
import {createDodoApi} from '../../apps/ai-pilot/commercial/dodo-api.mjs';
const user={id:'tester',email:'tester@example.org',emailVerified:true};
const opts={request:'qa-credit-00000001',amount:500,revision:'extra-v1',user,consent:true};
const hour=3600000;
function fixture(t){
 const db=new Ledger(':memory:');t.after(()=>db.db.close());
 const epoch=Date.now()-48*hour;let clock=epoch;
 const receipts=[],products={500:'pdt_small',1000:'pdt_medium',2000:'pdt_large'};
 const key=Buffer.alloc(32,55);
 const api=createDodoApi({environment:'sandbox',apiKey:'dodo_test_fixture',businessId:'bus_fixture',webhookSecret:key.toString('base64'),fetchImpl:async(u,init)=>{
   const path=new URL(u).pathname;
   if(path.startsWith('/products/')){
     const product_id=path.slice(10),price=Number(Object.keys(products).find(n=>products[n]===product_id));
     return Response.json({business_id:'bus_fixture',product_id,is_recurring:false,metadata:{kind:'extra',version:'extra-v1'},price:{currency:'USD',type:'one_time_price',price,tax_inclusive:false}});
   }
   if(path==='/checkouts'){
     const data=JSON.parse(init.body);assert.equal(data.return_url,'https://startupbot.ai/billing/credits/test-return');
     const session_id='cks_'+receipts.length;
     const {metadata,product_cart,customer}=data;
     const amount=Number(Object.keys(products).find(n=>products[n]===product_cart[0].product_id));
     receipts.push({status:'succeeded',business_id:'bus_fixture',payment_id:'pay_'+receipts.length,checkout_session_id:session_id,metadata,product_cart,customer,total_amount:amount+50,tax:50,currency:'USD',refunds:[],disputes:[]});
     return Response.json({session_id,checkout_url:'https://test.checkout.dodopayments.com/session/'+session_id});
   }
   const entry=receipts[+path.split('_').pop()];
   if(path.startsWith('/checkouts/'))return Response.json({id:entry.checkout_session_id,created_at:entry.created_at??new Date(epoch).toISOString(),payment_status:entry.lag ? null : entry.status,payment_id:entry.lag ? null : entry.payment_id});
   if(path.startsWith('/payments/'))return Response.json(entry);
   throw Error('unknown');
 }});
 const ledger=creditLedger(db,{api,products,now:()=>clock});
 const signed=(type='payment.succeeded',data={payment_id:'pay_0'})=>{
   const timestamp=Math.floor(Date.now()/1000),id='msg_test';
   const raw=JSON.stringify({business_id:'bus_fixture',timestamp:new Date().toISOString(),type,data});
   const signature=createHmac('sha256',key).update(id+'.'+timestamp+'.'+raw).digest('base64');
   return [raw,{'webhook-id':id,'webhook-timestamp':String(timestamp),'webhook-signature':'v1,'+signature}];
 };
 return {ledger,receipts,signed,step:(ms=hour)=>clock+=ms,db,api,products,now:()=>clock};
}
test('12 calendar months, leap years, different AI shares and monthly rounding',()=>{
 assert.equal(new Date(expiresAt(Date.parse('2028-02-29T12:00:00Z'))).toISOString(),'2029-02-28T12:00:00.000Z');
 assert.equal(new Date(expiresAt(Date.parse('2026-03-01T12:00:00Z'))).toISOString(),'2027-03-01T12:00:00.000Z');
 assert.deepEqual(creditPolicy.amounts.map(n=>quote(n,Date.now()).credits),[4000000,8000000,16000000]);
 assert.equal(quote(500,Date.now(),{...creditPolicy,aiShareBps:7500}).credits,3750000);
 assert.throws(()=>quote(1,Date.now()));
});
test('A lost checkout response cannot dispatch a second top-up after restart',async t=>{
 const f=fixture(t);
 const api={...f.api,checkout:async input=>{
   await f.api.checkout(input);
   throw Error('lost_response');
 }};
 const open=()=>creditLedger(f.db,{api,products:f.products});
 await assert.rejects(open().checkout(opts),/lost_response/);
 const restarted=open();
 await assert.rejects(restarted.checkout(opts),/pending/);
 await assert.rejects(restarted.checkout({...opts,request:'qa-credit-00000002'}),/pending/);
 assert.equal(f.receipts.length,1);
 assert.equal(restarted.balance(user.id).available,0);
});
test('Extra reservations skip expired lots and stop at the last expiry on the ledger clock',async t=>{
 t.mock.method(Date,'now',()=>Date.UTC(2026,0,3));
 const {ledger,db,step}=fixture(t);
 const first=await ledger.reconcile((await ledger.checkout(opts)).id);
 const secondStart=step();
 const next=await ledger.reconcile((await ledger.checkout({...opts,request:'qa-credit-00000002'})).id);
 step(first.expiresAt-secondStart);
 assert.equal(ledger.balance(user.id).available,next.credits);
 const reserve=()=>ledger.reserve({owner:user.id,id:randomUUID(),model:'demo',fingerprint:'fixture',
   hold:1000,usage:()=>({active:true,remaining:0,extras:true})});
 assert.equal(reserve(),'extra');
 assert.equal(db.db.prepare('SELECT spent FROM grants WHERE end=?').get(first.expiresAt).spent,0);
 assert.equal(ledger.balance(user.id).available,next.credits-1000);
 step(next.expiresAt-first.expiresAt);
 assert.equal(ledger.balance(user.id).available,0);
 assert.throws(reserve,/personal_credit_exhausted/);
});
test('Only confirmed unused expired sessions unblock a distinct purchase',async t=>{
 const {ledger,receipts,step,db}=fixture(t);
 const first=await ledger.checkout(opts),next={...opts,request:'qa-credit-00000002'};
 const row=receipts[0];
 row.status=null;row.payment_id=null;
 for(let i=0;i<24;i++)step();
 assert.deepEqual(await ledger.reconcile(first.id),{paid:false});
 await assert.rejects(ledger.checkout(next),/pending/);
 step();
 row.created_at=new Date().toISOString();
 await assert.rejects(ledger.checkout(next),/pending/);
 delete row.created_at;
 row.payment_id='pay_0';
 for(const status of ['processing','failed']){
  row.status=status;
  await assert.rejects(ledger.checkout(next),/pending/);
 }
 assert.equal(receipts.length,1);
 row.status=null;row.payment_id=null;
 const second=await ledger.checkout(next);
 assert.notEqual(first.id,second.id);
 assert.equal(db.db.prepare("SELECT state FROM orders WHERE id=?").get(first.id).state,'expired');
 await assert.rejects(ledger.checkout(opts),/order_conflict/);
 assert.equal(receipts.length,2);
 assert.equal(ledger.balance(user.id).available,0);
 assert.equal((await ledger.reconcile(second.id)).paid,true);
 assert.equal(ledger.balance(user.id).available,4000000);
});
test('Reconciliation retires an unused checkout but a delayed paid receipt stays bound to the original order',async t=>{
 const {ledger,receipts,step}=fixture(t);
 const first=await ledger.checkout(opts);
 Object.assign(receipts[0],{status:null,payment_id:null});
 for(let i=0;i<26;i++)step();
 assert.deepEqual(await ledger.reconcile(first.id),{paid:false,expired:true});
 const second=await ledger.checkout({...opts,request:'qa-credit-00000002',amount:1000});
 Object.assign(receipts[0],{status:'succeeded',payment_id:'pay_0'});
 await ledger.reconcile(first.id);
 await ledger.reconcile(first.id);
 assert.equal(ledger.balance(user.id).available,4000000);
 assert.equal((await ledger.reconcile(second.id)).paid,true);
 assert.equal(ledger.balance(user.id).available,12000000);
});
test('A successful webhook prevents expiring a stale empty checkout across restart',async t=>{
 const {ledger,receipts,signed,step,api,db,products}=fixture(t);
 const first=await ledger.checkout(opts);
 receipts[0].lag=true;
 assert.deepEqual(await ledger.accept(...signed()),{paid:false});
 await assert.rejects(ledger.checkout(opts),/pending/);
 for(let i=0;i<26;i++)step();
 const restarted=creditLedger(db,{api,products});
 assert.deepEqual(await restarted.reconcile(first.id),{paid:false});
 await assert.rejects(restarted.checkout({...opts,request:'qa-credit-00000002'}),/pending/);
 assert.equal(receipts.length,1);
 assert.equal(restarted.balance(user.id).available,0);
 receipts[0].lag=false;
 assert.equal((await restarted.reconcile(first.id)).paid,true);
 await restarted.reconcile(first.id);
 assert.equal(restarted.balance(user.id).available,4000000);
});
function throttled(f){
 const api={...f.api,payment:async()=>{throw Error('429')}};
 return creditLedger(f.db,{api,products:f.products});
}
for(const name of ['dispute.opened','refund.pending'])test(name+' suspends confirmed credit before a payment read can fail',async t=>{
 const f=fixture(t);
 const o=await f.ledger.checkout(opts);
 await f.ledger.reconcile(o.id);
 const blocked=throttled(f);
 const result=blocked.accept(...f.signed(name));
 assert.equal(f.ledger.balance(user.id).available,0);
 assert.deepEqual(await result,{paid:false,review:true});
 assert.throws(()=>blocked.reserve({owner:user.id,id:randomUUID(),fingerprint:'held',model:'demo',hold:1,
   usage:()=>({active:true,remaining:0,extras:true})}),/personal_credit_exhausted/);
 await assert.rejects(f.ledger.accept(...f.signed()),/suspended/);
});
for(const hold of [false,true])test('signed credit notice survives 429, restart and an empty checkout, hold='+hold,async t=>{
 const f=fixture(t);
 const o=await f.ledger.checkout(opts);
 f.receipts[0].lag=true;
 await assert.rejects(throttled(f).accept(...f.signed(hold?'dispute.opened':'payment.succeeded')),/429/);
 const recovered=creditLedger(f.db,{api:f.api,products:f.products});
 assert.deepEqual(await recovered.reconcile(o.id),{paid:false});
 await assert.rejects(recovered.checkout({...opts,request:'qa-credit-00000002'}),/pending/);
 assert.equal(f.receipts.length,1);
 assert.equal(recovered.balance(user.id).available,0);
 f.receipts[0].lag=false;
 if(hold){
   await assert.rejects(recovered.reconcile(o.id),/suspended/);
   await assert.rejects(recovered.accept(...f.signed()),/suspended/);
 }else{
   assert.equal((await recovered.reconcile(o.id)).paid,true);
   assert.equal((await recovered.accept(...f.signed())).paid,true);
 }
 assert.equal(recovered.balance(user.id).available,hold?0:4000000);
});
test('An incomplete payment read after a dispute cannot clear a hold on replay',async t=>{
 const f=fixture(t),o=await f.ledger.checkout(opts);
 await assert.rejects(throttled(f).accept(...f.signed('dispute.opened')),/429/);
 const full=f.receipts[0];
 f.receipts[0]={payment_id:'pay_0',business_id:'bus_fixture',status:'succeeded'};
 await f.ledger.accept(...f.signed());
 f.receipts[0]=full;
 const restarted=creditLedger(f.db,{api:f.api,products:f.products});
 await assert.rejects(restarted.reconcile(o.id),/suspended/);
 assert.equal(restarted.balance(user.id).available,0);
});
test('A legacy unscoped notice survives migration and still suspends its matching payment',async t=>{
 const f=fixture(t),o=await f.ledger.checkout(opts);
 f.db.db.exec('ALTER TABLE prepaid_notices DROP COLUMN orderRef');
 f.db.db.prepare('INSERT INTO prepaid_notices VALUES(?,?,1)').run('pay_0',f.now());
 const restored=creditLedger(f.db,{api:f.api,products:f.products,now:f.now});
 await assert.rejects(restored.checkout(opts),/pending/);
 await assert.rejects(restored.reconcile(o.id),/suspended/);
 assert.equal(restored.balance(user.id).available,0);
});
for(const match of [true,false])test('Only a matching signed order and session narrow a pending notice, match='+match,async t=>{
 const f=fixture(t),a=await f.ledger.checkout(opts);
 const second={...opts,user:{...user,id:'other',email:'other@example.org'}};
 const b=await f.ledger.checkout(second);
 const notice={...f.receipts[0],checkout_session_id:f.receipts[match?0:1].checkout_session_id};
 await assert.rejects(throttled(f).accept(...f.signed('payment.succeeded',notice)),/429/);
 await assert.rejects(throttled(f).accept(...f.signed()),/429/);
 const restored=creditLedger(f.db,{api:f.api,products:f.products,now:f.now});
 await assert.rejects(restored.checkout(opts),/pending/);
 if(match)assert.deepEqual(await restored.checkout(second),b);
 else await assert.rejects(restored.checkout(second),/pending/);
 f.receipts[0].lag=f.receipts[1].lag=true;
 f.step(28*hour);
 assert.deepEqual(await restored.reconcile(a.id),{paid:false});
 assert.deepEqual(await restored.reconcile(b.id),match?{paid:false,expired:true}:{paid:false});
 assert.equal(f.receipts.length,2);
});
test('An identified subscription renewal cannot hold an unrelated checkout after restart',async t=>{
 const f=fixture(t);
 const a=await f.ledger.checkout(opts),other={...opts,user:{...user,id:'other',email:'other@example.org'}};
 const b=await f.ledger.checkout(other);
 f.receipts[0].lag=f.receipts[1].lag=true;
 const notice=f.signed('payment.succeeded',{payment_id:'pay_2'});
 const renewal={payment_id:'pay_2',business_id:'bus_fixture',status:'succeeded',subscription_id:'sub_other'};
 f.receipts[2]=renewal;
 await f.ledger.accept(...notice);
 await assert.rejects(f.ledger.checkout(opts),/pending/);
 f.receipts[2]={...renewal,charge_type:'renewal'};
 assert.deepEqual(await f.ledger.accept(...notice),{paid:false});
 const restarted=creditLedger(f.db,{api:f.api,products:f.products,now:f.now});
 assert.deepEqual(await restarted.checkout(opts),a);
 assert.deepEqual(await restarted.checkout(other),b);
 f.step(28*hour);
 for(const o of [a,b])assert.deepEqual(await restarted.reconcile(o.id),{paid:false,expired:true});
 assert.equal(restarted.balance(user.id).available,0);
});
test('No credit on pending, failed or unsigned notification. Concurrent valid deliveries create one lot',async t=>{
 const {ledger,receipts,signed,step}=fixture(t);
 const o=await ledger.checkout(opts);
 assert.equal((await ledger.checkout(opts)).url,o.url);assert.equal(receipts.length,1);
 for(const status of ['processing','failed']){
  receipts[0].status=status;assert.equal((await ledger.reconcile(o.id)).paid,false);
 }
 receipts[0].status='succeeded';const [raw,h]=signed();
 await assert.rejects(ledger.accept(raw+' ',h));assert.equal(ledger.balance(user.id).available,0);
 const proof=await Promise.all([ledger.accept(raw,h),ledger.accept(raw,h),ledger.reconcile(o.id)]);
 step();assert.equal((await ledger.accept(raw,h)).expiresAt,proof[0].expiresAt);
 assert.equal(ledger.balance(user.id).available,4000000);assert.equal(ledger.balance('somebody').available,0);
});
test('a weekly reset does not move an outstanding or settled credit request to the plan',async t=>{
 const {ledger}=fixture(t);
 await ledger.reconcile((await ledger.checkout(opts)).id);
 const entry={owner:user.id,id:randomUUID(),fingerprint:'draft',model:'demo',hold:100000};
 const extra=()=>({active:true,remaining:0,extras:true});
 const restored=()=>({active:true,remaining:100,extras:true});
 assert.equal(ledger.reserve({...entry,usage:extra}),'extra');
 assert.throws(()=>ledger.reserve({...entry,usage:restored}),/request_held/);
 ledger.settle(user.id,entry.id,'credit-usage',75000);
 const balance=ledger.balance(user.id).available;
 assert.throws(()=>ledger.reserve({...entry,usage:restored}),/request_settled/);
 assert.throws(()=>ledger.reserve({...entry,usage:restored,fingerprint:'other'}),/request_conflict/);
 const retry={...entry,id:randomUUID()};
 assert.equal(ledger.reserve({...retry,usage:extra}),'extra');
 ledger.settle(user.id,retry.id,'not-sent',0,{},true);
 assert.throws(()=>ledger.reserve({...retry,usage:restored,fingerprint:'other'}),/request_conflict/);
 assert.equal(ledger.reserve({...retry,usage:restored}),'plan');
 assert.equal(ledger.balance(user.id).available,balance);
});
test('Usage consumes the plan first and then the earliest expiring lot. No extension on repeat purchase',async t=>{
 const {ledger,step}=fixture(t);
 const a=await ledger.reconcile((await ledger.checkout(opts)).id);step();
 const b=await ledger.reconcile((await ledger.checkout({...opts,amount:1000,request:'qa-credit-00000002'})).id);
 assert.equal(b.expiresAt-a.expiresAt,hour);
 const hold={owner:user.id,id:randomUUID(),fingerprint:'fixture',model:'demo',hold:4400000};
 const usage=(remaining,extras=true)=>()=>({active:true,remaining,extras});
 assert.equal(ledger.reserve({...hold,usage:usage(1)}),'plan');
 assert.throws(()=>ledger.reserve({...hold,usage:usage(0,false)}),/opt_in/);
 assert.equal(ledger.reserve({...hold,usage:usage(0)}),'extra');
 assert.throws(()=>ledger.reserve({...hold,usage:usage(0)}));
 assert.equal(ledger.balance(user.id).available,7600000);
 ledger.settle(user.id,hold.id,'generation-demo',3000000);
 assert.deepEqual(ledger.balance(user.id).lots.map(l=>l.available),[1000000,8000000]);
 assert.equal(ledger.balance(user.id,a.expiresAt-1).available,9000000);
 assert.equal(ledger.balance(user.id,a.expiresAt).available,8000000);
 assert.equal(ledger.balance(user.id,b.expiresAt).available,0);
});
for(const type of ['refund.pending','refund.succeeded','dispute.opened','dispute.lost'])test(type+' blocks use immediately and a late paid delivery cannot restore it',async t=>{
 const {ledger,signed}=fixture(t);await ledger.checkout(opts);await ledger.accept(...signed());
 await ledger.accept(...signed(type));
 assert.equal(ledger.balance(user.id).available,0);
 await assert.rejects(ledger.accept(...signed()),/suspended/);
});
test('Closed for Live, invalid price, customer mismatch and unexpected subscription',async t=>{
 const {ledger,receipts,db,api,products}=fixture(t);
 assert.throws(()=>creditLedger(db,{api:{...api,environment:'live'},products}),/test_only/);
 await assert.rejects(ledger.checkout({...opts,amount:9}));
 await assert.rejects(ledger.checkout({...opts,consent:false}));
 const o=await ledger.checkout(opts);
 for(const patch of [{customer:{email:'different@example.org'}},{total_amount:549},{currency:'VND'},{subscription_id:'sub_wrong'},{product_cart:[]}]){
   const original=receipts[0];receipts[0]={...original,...patch};
   await assert.rejects(ledger.reconcile(o.id),/receipt_mismatch/);receipts[0]=original;
 }
 assert.equal(ledger.balance(user.id).available,0);
});
