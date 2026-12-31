// Local workerd only. No provider credentials, filesystem-backed ledgers or
// production network calls. All requests terminate at synthetic service bindings.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,createHash,randomBytes,randomUUID} from 'node:crypto';
import {realpathSync} from 'node:fs';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
import {commercialPlans} from '../../apps/ai-pilot/commercial/catalog.mjs';
import {dodoEvents} from '../../apps/ai-pilot/commercial/billing-provider.mjs';
import {managedTermsRevision} from '../../apps/ai-pilot/commercial/managed-terms.mjs';
import {inferenceFixture} from '../../apps/ai-pilot/commercial/inference-fixture.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const caller = id => ({id,email:id+'@example.test',emailVerified:true});
const periods = [
  {plan:'plus',kind:'pass50',name:'acceptance-pass-v1',user:caller('legacy'),product:'pdt_fixture_plus',tax:0},
  {plan:'pro',kind:'pro50',name:'acceptance-pro-v1',user:caller('newbuyer'),product:'pdt_fixture_pro',tax:5},
];
const [plus,pro] = periods;
const terms = p => ({agree:true,revision:managedTermsRevision,kind:p.kind,cents:50});
const price = {currency:'USD',payment_frequency_interval:'Month',payment_frequency_count:1,
  subscription_period_interval:'Year',subscription_period_count:20,tax_inclusive:false};
const origin = 'https://billing.startupbot.ai';
const wrapper = `
  import production, {Acceptance as Real} from './production.mjs';
  export class Acceptance extends Real {
    // This read-only query exists in the in-memory test bundle only.
    inspectFixture() {
      const {s}=this.init();
      return {
        grants:s.get('SELECT count(*) AS n FROM grants').n,
        keys:s.get('SELECT count(*) AS n FROM ai_keys').n,
        orders:s.get('SELECT count(*) AS n FROM orders').n,
        grant:s.get(\`SELECT g.credits,g.spent,g.end-g.start AS duration,o.sku,o.amount,p.tax,p.frozen,
          p.plan,c.renew,c.subscription,k.cap,k.state FROM grants g JOIN orders o ON o.id=g.orderId
          JOIN ai_periods p ON p.grantId=g.id JOIN ai_contracts c ON c.orderId=g.orderId
          LEFT JOIN ai_keys k ON k.grantId=g.id LIMIT 1\`) ?? null,
      };
    }
  }
  export default {async fetch(request,env,ctx) {
    if(new URL(request.url).hostname!=='fixture.invalid') return production.fetch(request,env,ctx);
    const {name,method,args}=await request.json();
    try {
      const stub=env.ACCEPT.getByName(name);
      const result=await stub[method](...args);
      return Response.json({ok:true,result});
    } catch(error) {
      return Response.json({ok:false,error:error.message});
    }
  }};
`;

async function setup(t) {
  const wrangler = createRequire(import.meta.url).resolve('wrangler/package.json');
  const require = createRequire(realpathSync(wrangler));
  const {Miniflare,Response:LocalResponse,convertV4MiniflareOptions = x => x} = require('miniflare');
  const {outputFiles} = await build({stdin:{contents:wrapper,resolveDir:import.meta.dirname,loader:'js'},
    platform:'node',format:'esm',external:['cloudflare:workers'],bundle:true,write:false,
    alias:{'node:sqlite':import.meta.dirname+'/sql.mjs'},banner:{js:"import {Buffer} from 'node:buffer';"}});
  const merchant = {origin,environment:'live',billingProvider:'dodo',
    dodo:{businessId:'bus_fixture',webhookId:'whk_fixture',
      products:Object.fromEntries(commercialPlans.map(p=>[p.id,'pdt_monthly_'+p.id]))}};
  const or = inferenceFixture();
  or.s.db.close();
  const {workspace,guardrail,managedModels} = or.config;
  or.options.limit=2;
  or.options.credits.total_credits=4;
  const signing=randomBytes(32);
  const env={
    PRIVATE_CONFIG:JSON.stringify({merchant,router:{workspace,guardrail,managedModels},
      trial:{plan:'plus',price:'pdt_old_monthly_test',amount:100,allowance:800000},invite:hash(plus.user.email)}),
    PASS_PRODUCT:plus.product,PRO_PRODUCT:pro.product,PRO_INVITE:hash(pro.user.email),
    OR_READ:'fixture-read',OR_MANAGER:'fixture-write',ENROLL:'invited',
    DODO_RUNTIME:'dodo_live_fixture',DODO_SIGNING:signing.toString('base64'),SEAL:randomBytes(32).toString('base64'),
  };
  const sessions = new Map(), orders = new Map(), flags = {pdfReads:0}, failures = [];
  const json = (data,status=200) => new LocalResponse(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
  const byProduct = id => periods.find(p => p.product===id);
  async function outbound(req) {
    const u = new URL(req.url), path = u.pathname;
    const body = req.method === 'GET' ? undefined : await req.json();
    const token = req.headers.get('authorization')?.slice(7);
    if (u.origin === 'https://openrouter.ai') {
      if(path.endsWith('/credits')) assert.equal(token,env.OR_READ);
      if(path.endsWith('/keys') && body) {
        assert.ok([...orders.values()].some(order=>order.paid));
        assert.equal(body.limit,0.4);
        assert.equal(body.limit_reset,null);
        assert.equal(body.include_byok_in_limit,true);
        assert.equal(body.workspace_id,workspace);
      }
      const result = await or.api(path.slice('/api/v1/'.length)+u.search,token,body,req.method);
      return json(result);
    }
    assert.equal(u.origin,'https://live.dodopayments.com');
    assert.equal(token,env.DODO_RUNTIME);
    if(path==='/webhooks/whk_fixture') return json({id:'whk_fixture',disabled:false,
      url:origin+'/webhooks/dodo',filter_types:dodoEvents});
    if(path==='/webhooks/whk_fixture/secret') return json({secret:env.DODO_SIGNING});
    if(path.startsWith('/products/')) {
      const product_id=path.slice(10), offer=byProduct(product_id);
      const common={product_id,business_id:merchant.dodo.businessId,is_archived:false};
      if(offer) return json({...common,is_recurring:false,price:{type:'one_time_price',price:50,currency:'USD',
        tax_inclusive:offer===plus || !!flags.wrongTaxRule}});
      const row=commercialPlans.find(p=>merchant.dodo.products[p.id]===product_id);
      assert.ok(row);
      return json({...common,is_recurring:true,price:{...price,price:row.amount,type:'recurring_price'}});
    }
    if(path==='/checkouts/preview') {
      const p=byProduct(body.product_cart[0].product_id);
      assert.ok(p);
      return json({total_price:50+p.tax+(flags.previewDrift??0),total_tax:p.tax,currency:'USD',billing_country:'VN'});
    }
    if(path==='/checkouts'){
      const p=byProduct(body.product_cart[0].product_id);
      assert.ok(p);
      assert.equal(body.metadata.kind,p.kind);
      assert.equal(body.customer.email,p.user.email);
      assert.equal(req.headers.get('idempotency-key'),body.metadata.order);
      assert.equal(body.feature_flags.allow_customer_editing_email,false);
      assert.equal(body.feature_flags.allow_tax_id,true);
      assert.equal(body.feature_flags.require_tax_id,false);
      assert.equal(body.tax_id,undefined);
      assert.equal(body.customer.tax_id,undefined);
      assert.equal(body.billing_currency,'USD');
      assert.equal(body.return_url,'https://startupbot.ai/billing/return');
      assert.deepEqual(body.product_cart,[{product_id:p.product,quantity:1}]);
      assert.equal(orders.has(p.kind),false,'duplicate checkout');
      const id='cks_'+p.kind;
      const row={id,p,paid:false,data:body,payment_id:'pay_'+p.kind,created_at:new Date().toISOString()};
      sessions.set(id,row);
      orders.set(p.kind,row);
      return json({session_id:id,checkout_url:'https://checkout.dodopayments.com/session/'+id});
    }
    if(path.startsWith('/checkouts/')){
      const row=sessions.get(path.split('/')[2]);
      assert.ok(row);
      return json({id:row.id,created_at:row.created_at,payment_status:row.paid?'succeeded':row.processing?'processing':null,
        payment_id:row.paid||row.processing?row.payment_id:null});
    }
    if(path.startsWith('/invoices/payments/')){
      flags.pdfReads++;
      assert.equal(req.method,'GET');
      assert.equal(req.headers.get('accept'),'application/pdf');
      if(flags.pausePDF) return new LocalResponse('slow down',{status:429,headers:{'Retry-After':'120'}});
      if(flags.switchAfterPDF) flags.identityChanged=true;
      return new LocalResponse('%PDF-1.7\n'+path.split('/').at(-1)+'\n%%EOF',{
        headers:{'Content-Type':'application/pdf'}});
    }
    if(path.startsWith('/payments/')){
      const row=[...orders.values()].find(r=>r.payment_id===path.split('/')[2]);
      assert.ok(row?.paid);
      const {p}=row;
      return json({payment_id:row.payment_id,business_id:merchant.dodo.businessId,checkout_session_id:row.id,
        customer:{email:p.user.email,customer_id:'cus_'+p.kind},status:'succeeded',currency:'USD',
        total_amount:50+p.tax,tax:p.tax,product_cart:row.data.product_cart,metadata:row.data.metadata,
        refunds:[],disputes:[],...row.override});
    }
    throw Error('unmapped fixture route '+path);
  }
  const mf = new Miniflare(convertV4MiniflareOptions({
    compatibilityDate:'2026-08-11',compatibilityFlags:['nodejs_compat'],script:outputFiles[0].text,
    modules:true,cf:false,bindings:env,durableObjects:{ACCEPT:{className:'Acceptance',useSQLite:true}},
    outboundService:async req => {
      try {return await outbound(req);} catch(error) {failures.push(error);return json({},503);}
    },
    serviceBindings:{ACCOUNTS:async req=>{
      if(new URL(req.url).pathname==='/api/auth/sign-in/email'){
        const {email}=await req.json();
        const p=periods.find(p=>p.user.email===email);
        if(!p)return json({},403);
        return new LocalResponse('{}',{headers:{'Content-Type':'application/json','set-auth-token':'fixture-'+p.kind}});
      }
      const token=req.headers.get('authorization');
      const p=periods.find(p=>token==='Bearer fixture-'+p.kind);
      if(!p || new URL(req.url).pathname!=='/v1/me') return json({},401);
      return json({user:flags.identityChanged?plus.user:p.user});
    }},
  }));
  t.after(()=>mf.dispose());
  async function call(p,method,...args){
    const r=await mf.dispatchFetch('https://fixture.invalid/',{method:'POST',body:JSON.stringify({name:p.name,method,args})});
    if(failures.length) throw failures[0];
    const value=await r.json();
    if(!value.ok) throw Error(value.error);
    return value.result;
  }
  const status=p=>call(p,'request','status',p.user,{});
  const buy=(p,values=terms(p),user=p.user)=>call(p,'request','purchase',user,values);
  const inspect=p=>call(p,'inspectFixture');
  const native=async p=>{
    const r=await mf.dispatchFetch(origin+'/v1/plan/status',{method:'POST',
      headers:{'content-type':'application/json',authorization:'Bearer fixture-'+p.kind},body:JSON.stringify({id:'ignored'})});
    assert.equal(r.status,200);
    return r.json();
  };
  const notify=async (p,type='payment.succeeded',tampered=false)=>{
    const order=orders.get(p.kind);
    const id='msg_'+randomUUID(),ts=String(Math.floor(Date.now()/1000));
    const raw=JSON.stringify({business_id:merchant.dodo.businessId,type,timestamp:new Date().toISOString(),
      data:{payment_id:order.payment_id,...(type==='payment.succeeded' && {metadata:order.data.metadata})}});
    const sig=createHmac('sha256',signing).update(id+'.'+ts+'.'+raw).digest('base64');
    const r=await mf.dispatchFetch(origin+'/webhooks/dodo',{method:'POST',headers:{
      'webhook-id':id,'webhook-timestamp':ts,'webhook-signature':'v1,'+sig},body:tampered?raw+' ':raw});
    return r.status;
  };
  const post=(path,body,cookie='',origin='https://startupbot.ai') => mf.dispatchFetch('https://startupbot.ai/billing/'+path,{
    method:'POST',headers:{'content-type':'application/json','sec-fetch-site':'same-origin',origin,cookie},
    body:JSON.stringify(body)});
  const login=async p=>{
    const response=await post('acceptance/login',{email:p.user.email,password:'local-only'});
    assert.equal(response.status,200);
    const cookie=response.headers.get('set-cookie');
    assert.match(cookie,/HttpOnly/);
    assert.match(cookie,/SameSite=Strict/);
    assert.match(cookie,/Secure/);
    return cookie.split(';')[0];
  };
  return {buy,call,status,inspect,orders,flags,or,native,notify,failures,post,login};
}

test('workerd isolates prepaid Pro (USD 0.50 plus tax) and legacy Plus (USD 0.50 inclusive)',async t=>{
  const f=await setup(t);
  const {buy,call,status,inspect,orders,or,flags,post,login}=f;
  const cookie=await login(pro);
  const proOrder={plan:'pro',email:pro.user.email,monthly:false,language:'vi',cents:50,agree:true,revision:managedTermsRevision};
  assert.equal((await post('customer/session',{plan:'pro'})).status,401);
  assert.equal((await post('customer/session',{plan:'pro'},cookie,'https://other.example.test')).status,403);
  const offer=await (await post('customer/session',{plan:'pro'},cookie)).json();
  assert.equal(offer.canPay,false);
  assert.equal((await post('customer/checkout',proOrder,cookie)).status,409);
  assert.equal(offer.email,pro.user.email);
  assert.equal(offer.cents,null);
  assert.equal(offer.monthly,false);
  assert.doesNotMatch(JSON.stringify(offer),/pdt_|pay_|cus_|cks_|private_pass|fixture-secret/);
  for (const change of [{email:plus.user.email},{monthly:true},{cents:5000},{agree:false},{revision:'old'},{plan:'plus'}]){
    const r=await post('customer/checkout',{...proOrder,...change},cookie);
    assert.equal(r.status,409);
  }
  assert.equal((await post('customer/invoice',{},cookie)).status,404);
  for(const p of periods) {
    const other=p===pro?plus:pro;
    const initial=await status(p);
    assert.equal(initial.kind,p.kind);
    assert.equal(initial.plan,p.plan);
    assert.equal(initial.ready,false);
    assert.equal(initial.cents,50);
    await assert.rejects(buy(p,terms(p),other.user),/identity/);
    await assert.rejects(buy(p,terms(p),{...p.user,emailVerified:false}),/identity/);
    await assert.rejects(buy(p,terms(other)),/confirmation/);
    await assert.rejects(buy(p,{...terms(p),agree:false}),/confirmation/);
    await assert.rejects(buy(p,{...terms(p),cents:51}),/confirmation/);
    if(p===pro){
      or.options.credits.total_credits=0.49;
      await assert.rejects(buy(p),/funding/);
      or.options.credits.total_credits=4;
      flags.wrongTaxRule=true;
      await assert.rejects(buy(p),/price_review/);
      flags.wrongTaxRule=false;
      flags.previewDrift=-1;
      await assert.rejects(buy(p),/amount/);
      flags.previewDrift=0;
    }
    assert.equal((await inspect(p)).orders,0);
    const {url}=await buy(p);
    assert.equal(url,'https://checkout.dodopayments.com/session/cks_'+p.kind);
    assert.equal((await buy(p)).url,url);
    assert.deepEqual(await inspect(p),{grants:0,keys:0,orders:1,grant:null});
    assert.equal((await status(p)).pending,true);
    assert.equal(await call(p,'receipt',p.user),null);
    await assert.rejects(call(p,'request','status',{...p.user,id:'other-id'},{}),/identity/);
    await assert.rejects(call(p,'request','draft',p.user,{id:randomUUID(),text:'before payment',model:or.config.managedModels[0]}),/inactive/);
    const row=orders.get(p.kind);
    if (p===pro) {
      row.processing=true;
      const pending=await post('customer/checkout',proOrder,cookie);
      assert.ok([409,503].includes(pending.status));
      assert.doesNotMatch(await pending.text(),/checkout_url|cks_|customer_id|pay_/);
      assert.equal((await inspect(p)).orders,1);
      assert.equal((await inspect(p)).grants,0);
      assert.equal((await (await post('customer/session',{plan:'pro'},cookie)).json()).pending,true);
      row.processing=false;
    }
    // A webhook cannot grant a pass ahead of the provider's session and payment GETs.
    assert.equal(await f.notify(p,'payment.succeeded',true),401);
    assert.equal(await f.notify(p),202);
    await call(p,'tick');
    assert.equal((await inspect(p)).grants,0);
    row.paid=true;
    if(p===pro){
      const snapshots=[
        {total_amount:50}, // excludes the USD 0.05 tax in the receipt
        {total_amount:56},
        {tax:-1,total_amount:49},
        {metadata:{...row.data.metadata,kind:'pass50'}},
        {metadata:{...row.data.metadata,order:orders.get(plus.kind).data.metadata.order}},
        {customer:{email:plus.user.email,customer_id:'cus_other'}},
        {subscription_id:'sub_unexpected'},
        {product_cart:[{product_id:plus.product,quantity:1}]},
        {checkout_session_id:orders.get(plus.kind).id},
      ];
      for(const values of snapshots){
        row.override=values;
        await assert.rejects(call(p,'tick'),/payment_review/);
        assert.equal((await inspect(p)).grants,0);
      }
      delete row.override;
    }
    assert.equal(await f.notify(p),202);
    await call(p,'tick');
    await call(p,'tick');
    assert.deepEqual(await inspect(p),{orders:1,grants:1,keys:1,grant:{
      credits:400000,spent:0,duration:30*86400000,sku:p.plan,amount:50,tax:p.tax,
      frozen:0,plan:p.plan,renew:0,subscription:null,cap:400000,state:'ready'}});
    const after=await status(p);
    assert.ok(after.ready && after.paid);
    assert.equal(after.kind,p.kind);
    assert.equal(after.plan,p.plan);
    assert.equal(after.renew,false);
    assert.equal(after.remaining,100);
    assert.ok(after.ends>Date.now()+29*86400000);
    assert.equal((await call(p,'receipt',p.user)).paymentId,row.payment_id);
    assert.equal((await call(p,'receipt',p.user)).tax,p.tax);
    assert.equal(await call(p,'receipt',other.user),null);
    assert.equal(await call(p,'receipt',{...p.user,id:'other-id'}),null);
    await assert.rejects(buy(p),/existing/);
    const reply=await call(p,'request','draft',p.user,{model:after.models[0],id:randomUUID(),text:'hello'});
    assert.equal(reply.reply,'Draft');
    assert.equal((await inspect(p)).grant.spent,4);
    assert.ok((await status(p)).remaining<100);
    assert.equal(orders.size,p===plus?1:2);
  }
  assert.equal(or.keys.length,2);
  assert.notEqual(or.keys[0].hash,or.keys[1].hash);
  assert.equal(or.calls.length,2);
  assert.notEqual(or.calls[0].key,or.calls[1].key);
  for (const p of periods) await t.test(p.plan+' routed by verified native account',async()=>{
    const result=await f.native(p);
    assert.equal(result.plan,p.plan);
    assert.equal(result.ready,true);
    assert.doesNotMatch(JSON.stringify(result),/fixture-secret|pdt_|pay_|cus_|cks_|orderId|private_pass/);
  });
  await t.test('server resolves the invoice owner, validates the amount and rechecks identity after download',async()=>{
    const completed=await (await post('customer/session',{plan:'pro'},cookie)).json();
    assert.equal(completed.canPay,false);
    assert.equal(completed.paid,true);
    assert.equal(completed.ready,true);
    assert.equal((await post('customer/checkout',proOrder,cookie)).status,409);
    assert.equal(completed.pass,'pro50');
    assert.equal(completed.invoicePlan,'pro');
    assert.deepEqual(completed.invoiceAmounts,{currency:'USD',subtotal:50,tax:5,total:55});
    const {invoiceScope}=completed;
    assert.match(invoiceScope,/^[a-f0-9]{64}$/);
    assert.equal((await post('customer/invoice',{invoiceScope:'stale'},cookie)).status,409);
    const r=await post('customer/invoice',{invoiceScope,paymentId:orders.get(plus.kind).payment_id},cookie);
    assert.equal(r.status,200);
    assert.equal(r.headers.get('content-type'),'application/pdf');
    assert.match(r.headers.get('cache-control'),/no-store/);
    assert.match(r.headers.get('content-disposition'),/attachment/);
    assert.equal(await r.text(),'%PDF-1.7\npay_pro50\n%%EOF');
    const prior=flags.pdfReads;
    const row=orders.get(pro.kind);
    for(const override of [{customer:{customer_id:'cus_pro50',email:plus.user.email}},{tax:1},{total_amount:50}]){
      row.override=override;
      assert.equal((await post('customer/invoice',{invoiceScope},cookie)).status,404);
    }
    delete row.override;
    assert.equal(flags.pdfReads,prior);
    flags.switchAfterPDF=true;
    const switched=await post('customer/invoice',{invoiceScope},cookie);
    flags.switchAfterPDF=flags.identityChanged=false;
    assert.equal(switched.status,401);
    assert.doesNotMatch(await switched.text(),/%PDF/);
  });
  await t.test('upstream 429 is respected without repeating invoice fetch in the same isolate',async()=>{
    const {invoiceScope}=await (await post('customer/session',{plan:'pro'},cookie)).json();
    const before=flags.pdfReads;
    flags.pausePDF=true;
    for(let n=0;n<2;n++){
      const r=await post('customer/invoice',{invoiceScope},cookie);
      assert.equal(r.status,429);
      const retry=Number(r.headers.get('retry-after'));
      assert.ok(retry>0&&retry<=120);
      assert.doesNotMatch(await r.text(),/%PDF|pay_|cus_/);
    }
    flags.pausePDF=false;
    assert.equal(flags.pdfReads,before+1);
  });
  await t.test('refund through the public webhook halts only the Pro key', async()=>{
    assert.equal(await f.notify(pro,'refund.succeeded'),202);
    assert.equal((await inspect(pro)).grant.frozen,1);
    await call(pro,'tick');
    assert.equal((await status(pro)).ready,false);
    await assert.rejects(call(pro,'request','draft',pro.user,{model:or.config.managedModels[0],
      id:randomUUID(),text:'after refund'}),/inactive/);
    assert.equal(or.keys[1].disabled,true);
    assert.equal((await status(plus)).ready,true);
    assert.equal(or.keys[0].disabled,false);
    assert.equal(or.calls.length,2);
  });
  await t.test('a later dispute update protects Plus even without the opening event',async()=>{
    assert.equal(await f.notify(plus,'dispute.lost',true),401);
    assert.equal((await status(plus)).ready,true);
    assert.equal(await f.notify(plus,'dispute.lost'),202);
    assert.equal((await inspect(plus)).grant.frozen,1);
    assert.equal(await f.notify(plus,'payment.succeeded'),202);
    await call(plus,'tick');
    assert.equal((await status(plus)).ready,false);
    assert.equal(or.keys[0].disabled,true);
  });
  assert.equal(f.failures.length,0);
});
