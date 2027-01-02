import {Acceptance as Real,requireOK} from './adapter.mjs';
import {createHmac,createHash} from 'node:crypto';
import {commercialPlans} from '../../apps/ai-pilot/commercial/catalog.mjs';
import {dodoEvents} from '../../apps/ai-pilot/commercial/billing-provider.mjs';
import {managedTermsRevision} from '../../apps/ai-pilot/commercial/managed-terms.mjs';
const workspace='10000000-0000-4000-a000-000000000001',guardrail='10000000-0000-4000-a000-000000000002';
const model="openai/gpt-4.1-mini",pin="openai/gpt-4.1-mini-2025-04-14";
const sha=x=>createHash("sha256").update(x).digest("hex");
const user={email:'buyer@example.org',id:'buyer',emailVerified:true};
const offer={plan:'plus',amount:100,price:'pdt_accept',allowance:800000};
const merchant={environment:"live",billingProvider:"dodo",origin:"https://billing.startupbot.ai",dodo:{businessId:'bus_fixture',products:Object.fromEntries(commercialPlans.map(p=>[p.id,'pdt_'+p.id])),webhookId:'whk_fake'}};
const fixture={PASS_PRODUCT:"pdt_pass",PRIVATE_CONFIG:JSON.stringify({merchant,router:{workspace,guardrail,managedModels:[model]},trial:offer,invite:sha(user.email)}),OR_READ:'read',OR_MANAGER:'write',ENROLL:'invited',DODO_RUNTIME:'dodo_live_qa',DODO_SIGNING:btoa('z'.repeat(32)),SEAL:btoa('A'.repeat(32))};
const session="cks_qa",now=()=>Date.now(),pay="pay_qa";
const customer={customer_id:"cus_qa"};
const monthly={currency:"USD",payment_frequency_interval:"Month",payment_frequency_count:1,subscription_period_count:20,subscription_period_interval:"Year",tax_inclusive:false};
export class Acceptance extends Real{
 constructor(ctx){
  super(ctx,fixture);
  let key,assigned=false,order,paid=false;this.pay=()=>paid=true;
  let calls=0,reads=0;
  this.stats=()=>({calls,reads});
  const starts_at=new Date(now()-2000).toISOString();
  this.http=async (u,i)=>{
    const path=new URL(u).pathname,body=i.body&&JSON.parse(i.body),send=d=>Response.json(d);
    if(path==='/webhooks/whk_fake')return send({id:'whk_fake',url:merchant.origin+'/webhooks/dodo',disabled:false,filter_types:dodoEvents});
    if(path.endsWith('/secret'))return send({secret:fixture.DODO_SIGNING});
    if(path.startsWith('/products/')){
      if(path==='/products/pdt_pass')return send({business_id:'bus_fixture',product_id:'pdt_pass',is_recurring:false,price:{type:'one_time_price',currency:'USD',price:50,tax_inclusive:true}});
      const id=path.split('/')[2],p=commercialPlans.find(p=>merchant.dodo.products[p.id]===id);
      return send({business_id:"bus_fixture",product_id:id,is_recurring:true,price:{...monthly,price:id==='pdt_accept'?100:p.amount,type:"recurring_price"}})
    }
    if(path==='/checkouts/preview')return send({total_price:50,total_tax:0,currency:"USD",billing_country:"VN"});
    if(path==='/checkouts'){
      requireOK(!order&&body.product_cart[0].product_id==='pdt_pass'&&body.metadata.kind==='pass50'&&body.return_url==='https://startupbot.ai/billing/return'&&body.feature_flags.allow_tax_id===true&&body.feature_flags.require_tax_id===false,'cart');
      order=body.metadata.order;
      return send({session_id:session,checkout_url:'https://checkout.dodopayments.com/session/'+session});
    }
    if(path==='/payments/'+pay)return send({business_id:'bus_fixture',customer:{...customer,email:user.email},payment_id:pay,metadata:{order,kind:'pass50'},status:'succeeded',currency:'USD',total_amount:50,tax:0,checkout_session_id:session,product_cart:[{product_id:'pdt_pass',quantity:1}],refunds:[],disputes:[]});
    if(path==='/checkouts/'+session)return send({id:session,created_at:starts_at,payment_id:paid?pay:null,payment_status:paid?'succeeded':null});
    const data=v=>send({data:v}),pricing={prompt:"0.0000004",completion:"0.0000016"};
    if(path.endsWith('/chat/completions')){
      requireOK(body.model===model&&body.user===sha(user.id),'model');
      calls++;
      return send({id:'gen-test-'+calls,model,usage:{is_byok:false,cost:0.0000436},choices:[{message:{content:'fixture reply'},finish_reason:'stop'}]});
    }
    if(path.endsWith('/generation')){
      reads++;
      if(reads===1)return Response.json({error:{code:404}},{status:404});
      return data({id:new URL(u).searchParams.get('id'),external_user:sha(user.id),model,is_byok:false,provider_name:'OpenAI',total_cost:0.0000436,native_tokens_prompt:101,native_tokens_completion:2});
    }
    if(path.endsWith('/credits')){requireOK(i.headers.Authorization==='Bearer read','keyscope');return data({total_credits:10,total_usage:8.81})}
    if(path.endsWith('/budgets/lifetime'))return data({workspace_id:workspace,limit_usd:2,reset_interval:null});
    if(path.endsWith('/models'))return data([{id:model,canonical_slug:pin,context_length:32000,pricing}]);
    if(path.endsWith('/endpoints'))return data({id:model,endpoints:[{provider_name:"OpenAI",tag:"openai",model_id:model,status:0,context_length:32000,supported_parameters:["max_tokens"],pricing}]});
    if(path.includes('/model-availability/'))return data({id:guardrail,policy_type:"model_availability",config:{allowed_models:[pin],allowed_providers:["openai"]}});
    if(path.endsWith('/keys')){
      if(!body)return data(key?[key]:[]);
      requireOK(!key&&paid&&body.limit===.4,'paid-first');key={...body,hash:sha('fake'),disabled:false,usage:0};
      return send({key:"dummy-for-QA-fixture",data:key});
    }
    if(path.includes('/assignments/')){if(body)assigned=true;return data({policy_ids:assigned?[guardrail]:[],workspace_default_policy_ids:[],opted_out:false})}
    if(path.includes('/keys/')){if(body?.disabled)key.disabled=true;return data(key)}
    throw Error('not mocked '+path);
  }
 }
 async run(scenario){
  if(['legacy','occupied','other','policy'].includes(scenario)){
    const {Ledger}=await import('../../apps/ai-pilot/ledger.mjs');
    const {periods}=await import('../../apps/ai-pilot/commercial/periods.mjs');
    class TestLedger extends Ledger {tx(fn){return this.db.tx(fn)}}
    const x=periods(new TestLedger(this.ctx.storage),'live',{commercial:true});
    const previous=sha(JSON.stringify([merchant.dodo.businessId,workspace,offer.price,scenario==='other'?'someone':sha(user.email)]));
    x.ledger.tx(()=>{
      x.db.exec("CREATE TABLE sb_acceptance(id INTEGER PRIMARY KEY,binding TEXT NOT NULL,owner TEXT UNIQUE,created INTEGER NOT NULL)");
      x.catalog.recordRate('operator',1,{plan:'plus',price:offer.price,amount:100},'dodo');
      x.run('INSERT INTO sb_acceptance VALUES(1,?,?,?)',previous,scenario==='occupied'?'buyer':null,Date.now());
      x.run("UPDATE ai_controls SET paused=0 WHERE scope IN ('checkout','inference','provision')");
    });
    if(scenario==='policy'){
      const conf=JSON.parse(this.env.PRIVATE_CONFIG);
      conf.router.managedModels.push('openai/gpt-6-luna');
      this.env.PRIVATE_CONFIG=JSON.stringify(conf);
      const {view}=this.init();
      requireOK(view.revision===4&&view.plans.find(p=>p.id==='plus').models.includes('openai/gpt-6-luna'),'policy');
      this.store=null;
      requireOK(this.init().view.revision===4,'duplicate revision');
      return {ok:true,unchanged:true,verified:2};
    }
    if(scenario!=='legacy'){
      let refused=false;
      try{this.init()}catch(e){refused=e.message==='binding'}
      requireOK(refused&&x.catalog.read().revision===2&&x.get('SELECT binding FROM sb_acceptance').binding===previous,'must preserve prior ledger');
      return {ok:true,scenario,unchanged:true};
    }
    requireOK(this.init().view.revision>=3,'migrate');
    this.store=null;
  }
  const test=(f,m)=>requireOK(f,m);
  const body={cents:50,kind:'pass50',agree:true,revision:managedTermsRevision};
  test(await this.request("purchase",{...user,email:'no@example.org'},body).then(()=>false,()=>true),'wrong user');
  test(await this.request("purchase",user,{...body,cents:20}).then(()=>false,()=>true),'wrong amount');
  const url=await this.request('purchase',user,body);
  const {s}=this.init();
  test(!s.get('SELECT 1 FROM grants')&&!s.get('SELECT 1 FROM ai_keys'),'early');
  await this.tick();
  test((await this.request('purchase',user,body)).url===url.url,'duplicate_session');
  test(!s.get('SELECT 1 FROM grants'),'grant before payment');
  this.pay();
  const raw=JSON.stringify({type:'payment.succeeded',business_id:'bus_fixture',timestamp:new Date().toISOString(),data:{payment_id:pay}});
  const stamp=Math.floor(Date.now()/1000)+'',id="msg_qa";
  const mac=createHmac('sha256','z'.repeat(32)).update(id+'.'+stamp+'.'+raw).digest('base64');
  const h={'webhook-id':id,'webhook-timestamp':stamp,'webhook-signature':'v1,'+mac};
  test(await this.hook(Buffer.from(raw+' '),h)===401,'modified');
  for(let n=0;n<2;n++)test(await this.hook(Buffer.from(raw),h)===202,'signed');
  await this.tick();await this.tick();
  const state=await this.request('status',user,{});
  test(state.ready&&state.renew===false&&state.remaining===100,'activation');
  test(s.get('SELECT count(*) n FROM grants').n===1&&s.get("SELECT count(*) n FROM ai_keys").n===1,'duplicated');
  test(await this.request('status',{...user,id:'other'},{}).then(()=>false,()=>true),'crossed identity');
  const grant=s.get('SELECT start,end FROM grants');
  test(grant.end-grant.start===30*86400000&&!s.contract(user.id).subscription,'duration');
  test(s.get('SELECT cap FROM ai_keys').cap===400000,'exact cap');
  if(scenario==='delayed'){
    const draft=()=>this.request('draft',user,{id:crypto.randomUUID(),model,text:'synthetic'});
    const first=await draft();
    test(first.settling&&first.reply==='fixture reply','late evidence');
    test((await this.request('status',user,{})).settling,'pending status');
    test((await draft()).settling&&this.stats().calls===1,'no duplicate');
    await new Promise(done=>setTimeout(done,8500));
    this.store=null;await this.alarm();
    const settled=await this.request('status',user,{});
    test(!settled.settling&&settled.remaining===99.95&&s.current(user.id).spent===44,'settle');
    test((await draft()).reply==='fixture reply'&&this.stats().calls===2&&s.current(user.id).spent===88,'second request');
    await this.alarm();
    test(s.current(user.id).spent===88&&this.stats().calls===2,'replay');
    return {ok:true,delayed:true,...this.stats(),micros:88,remaining:settled.remaining};
  }
  const revoked=raw.replace('payment.succeeded','refund.succeeded');
  const auth=createHmac('sha256','z'.repeat(32)).update(id+'.'+stamp+'.'+revoked).digest('base64');
  test(await this.hook(Buffer.from(revoked),{...h,'webhook-signature':'v1,'+auth})===202,'refund');
  await this.tick();await this.hook(Buffer.from(raw),h);await this.tick();
  test(!(await this.request('status',user,{})).ready&&s.get('SELECT state FROM ai_keys').state==='disabled','freeze');
  return {ok:true,price:50,quota:400000,grants:1,keys:1,renew:false,replay:true,revoked:true}
 }
}
export default {async fetch(req,env){try{return Response.json(await env.ACCEPT.getByName('local-'+crypto.randomUUID()).run(new URL(req.url).pathname.slice(1)))}catch(e){console.error(e.message,e.stack);return new Response('test failure',{status:500})}}};
