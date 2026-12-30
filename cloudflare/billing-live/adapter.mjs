import {createHash as quotaHash} from 'node:crypto';
import {defaultRouter} from './default-router.mjs';
import {createDodoApi} from '../../apps/ai-pilot/commercial/dodo-api.mjs';
import {oneTime} from './pass.mjs';
import {Ledger,digest} from '../../apps/ai-pilot/ledger.mjs';
import {periods} from '../../apps/ai-pilot/commercial/periods.mjs';
import {dodoConnection} from '../../apps/ai-pilot/commercial/billing-provider.mjs';
import {inference,openRouter} from '../../apps/ai-pilot/commercial/inference.mjs';
import {acceptTerms,managedTermsRevision} from '../../apps/ai-pilot/commercial/managed-terms.mjs';
import {enabledModels,windowsFor} from '../../apps/ai-pilot/commercial/allowance.mjs';
import {paidDefault,replyInfo,smartAuto,streamFailure} from '../../apps/ai-pilot/commercial/pass-chat.mjs';
import {usdMicros} from '../../apps/ai-pilot/commercial/funding.mjs';
import {routeInventory,directory,manualCeiling} from './pass-routes.mjs';
import {DurableObject} from 'cloudflare:workers';

class DurableLedger extends Ledger {tx(fn){return this.db.tx(fn)}}
export const requireOK=(b,m='unavailable')=>{if(!b)throw Error(m)};
const limit=400000, price=50, margin=100000;
const budget=2000000;
const issuer="https://live.dodopayments.com";
const parse=v=>JSON.parse(v);
const net=v=>usdMicros(v);
const policy=async (cfg,env,api,workspaceKeys,path,k,...args)=>{
 if(path!=='credits')return api(path,k,...args);
 // Credit balance is organization-wide. A new workspace does not inherit historical expenses.
 // Read the org with a separate read-only credential. Apply workspace and org ceilings independently.
 const [org,scoped]=await Promise.all([api('credits',env.OR_READ),workspaceKeys()]);
 const rows=scoped.data;
 // Historical disabled keys count toward spend and must match the operator's
 // private inventory. The public build ships no production key identifiers.
 const inventory=cfg.archivedKeys??[];
 const known=new Map(inventory.map(x=>[x.digest,x]));
 requireOK(Array.isArray(inventory)&&known.size===inventory.length,'workspace_inventory');
 let active=0;
 const seen=new Set();
 for(const key of rows){
   requireOK(key.workspace_id===cfg.workspace,'workspace_scope');
   if(key.name?.startsWith('startupbot-live-')){
     active++;
     if(env.PRO_PRODUCT)requireOK(key.limit===0.4&&key.limit_reset===null&&key.include_byok_in_limit===true,'workspace_limit');
     continue;
   }
   const id=typeof key.hash==='string'&&quotaHash('sha256').update(key.hash).digest('hex');
   const approved=known.get(id);
   requireOK(approved && key.disabled===true && key.name===approved.name && !seen.has(id),'workspace_unrecognized');
   requireOK(key.limit===approved.limit && key.limit_reset===null && key.include_byok_in_limit===true &&
     Date.parse(key.expires_at)<=Date.parse(approved.expires),'workspace_limit');
   seen.add(id);
 }
 requireOK(active<=(env.PRO_PRODUCT?2:1),'workspace_count');
 const used=rows.reduce((n,x)=>n+usdMicros(x.usage,true)+usdMicros(x.byok_usage??0,true),0);
 const remaining=Math.max(0,net(org.data.total_credits)-usdMicros(org.data.total_usage,true));
 requireOK(Number.isSafeInteger(used+remaining),'balances');
 return {data:{total_credits:(remaining+used)/1e6,total_usage:used/1e6}};
};
// An expired grant can still be under review. current() only sees active grants.
function passOnHold(s,owner){
  return !!s.get(`SELECT 1 FROM private_pass v JOIN orders o ON o.id=v.orderId
    JOIN grants g ON g.orderId=o.id AND g.owner=o.owner AND g.payment='dodo:'||v.payment
    JOIN ai_periods p ON p.grantId=g.id
    WHERE o.owner=? AND (p.frozen=1 OR EXISTS(SELECT 1 FROM pass_holds h WHERE h.payment=v.payment))`,owner);
}
function usageState(s){
  const row=s.get(`SELECT count(*) AS requests,
    coalesce(sum(CASE WHEN r.state='held' THEN 1 ELSE 0 END),0) AS held,
    coalesce(sum(CASE WHEN r.state='held' AND (e.generation IS NULL OR coalesce(q.attempts,0)>=8) THEN 1 ELSE 0 END),0) AS reviewCount,
    coalesce(sum(CASE WHEN r.state='settled' THEN r.cost ELSE 0 END),0) AS settledMicros,
    min(CASE WHEN r.state='held' AND e.generation IS NOT NULL AND coalesce(q.attempts,0)<8
      THEN max(r.created+8000,coalesce(q.nextAt,0)) END) AS due,
    max(CASE WHEN r.state='held' THEN coalesce(q.attempts,0) ELSE 0 END) AS attempts
    FROM requests r LEFT JOIN ai_evidence e ON e.owner=r.owner AND e.request=r.id
    LEFT JOIN ai_retries q ON q.owner=r.owner AND q.request=r.id`);
  const grant=s.get('SELECT spent FROM grants LIMIT 1');
  return {...row,review:row.reviewCount>0,spentMicros:grant?.spent??0};
}
export class Acceptance extends DurableObject {
  init(){
    if(this.store)return this.store;
    const env=this.env;
    const {merchant,router,invite:original,trial:monthly}=parse(env.PRIVATE_CONFIG);
    const pro=this.ctx.id?.equals?.(env.ACCEPT?.idFromName('acceptance-pro-v1'))===true;
    const invite=pro?env.PRO_INVITE:original, sku=pro?'pro':'plus';
    if(pro)requireOK(env.PRO_INVITE!==original&&env.PRO_PRODUCT!==env.PASS_PRODUCT,'configuration');
    const trial={plan:sku,mode:'pass',price:pro?env.PRO_PRODUCT:env.PASS_PRODUCT,allowance:limit,amount:price};
    requireOK(trial.price!==monthly.price&&/^pdt_[a-zA-Z0-9_-]+$/.test(trial.price),'configuration');
    requireOK(merchant.environment==='live'&&merchant.origin==='https://billing.startupbot.ai'&&merchant.billingProvider==='dodo'&&
      trial.plan===sku&&trial.amount===price&&trial.allowance===limit&&!Object.values(merchant.dodo.products).includes(trial.price)&&
      /^[a-f0-9]{64}$/.test(invite),'configuration');
    const s=periods(new DurableLedger(this.ctx.storage),'live',{commercial:true,followWorkspace:true});
    const binding=digest(JSON.stringify([merchant.dodo.businessId,router.workspace,trial.price,invite]));
    s.ledger.tx(()=>{
      s.db.exec("CREATE TABLE IF NOT EXISTS sb_acceptance(id INTEGER PRIMARY KEY CHECK(id=1),binding TEXT NOT NULL,owner TEXT UNIQUE,created INTEGER NOT NULL)");
      if(!s.get("SELECT id FROM sb_acceptance")){
        requireOK(s.catalog.read().revision===1&&!s.get("SELECT id FROM orders"),'used_ledger');
        s.catalog.recordRate('operator',1,{plan:sku,price:trial.price,amount:price},'dodo');
        s.run('INSERT INTO sb_acceptance(id,binding,created) VALUES(1,?,?)',binding,Date.now());
        s.run("UPDATE ai_controls SET paused=0 WHERE scope IN ('checkout','inference','provision')");
      }
      const previous=s.get('SELECT binding,owner FROM sb_acceptance');
      const empty=()=>!previous.owner&&!s.get("SELECT id FROM orders")&&!s.get("SELECT id FROM grants")&&(!s.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ai_keys'")||!s.get("SELECT 1 FROM ai_keys"));
      // The retiring subscription worker can initialize this object during the first deployment.
      // Retain its price record. Only the exact unused monthly offer can transition to the prepaid pass.
      if(previous.binding!==binding){
        requireOK(!pro,"binding");
        const old=digest(JSON.stringify([merchant.dodo.businessId,router.workspace,monthly.price,invite]));
        const v=s.catalog.read(),prior=v.plans.find(p=>p.id==='plus');
        requireOK(empty()&&previous.binding===old&&v.revision===2&&prior?.price===monthly.price&&
          prior.amount===100&&prior.allowance===800000&&monthly.plan==='plus'&&monthly.amount===100&&monthly.allowance===800000,'binding');
        s.catalog.recordRate('operator',v.revision,{plan:sku,price:trial.price,amount:price},'dodo');
        requireOK(s.run('UPDATE sb_acceptance SET binding=? WHERE id=1 AND owner IS NULL AND binding=?',binding,old).changes===1,'binding');
      }
      const v=s.catalog.read(),plus=v.plans.find(p=>p.id===sku);
      requireOK([2,3,4].includes(v.revision)&&plus?.amount===price&&plus.price===trial.price&&plus.allowance===limit,'trial');
      if(plus.models[0]!=='*'&&!router.managedModels.every(m=>plus.models.includes(m))){
        requireOK(empty()&&v.revision<=3,'policy_review');
        plus.models=[...router.managedModels];
        s.catalog.publish('operator',v.revision,v.plans);
      }
    });
    const view=s.catalog.read();
    const transport=this.http|| (async(url,options)=>{
      const u=new URL(url);
      requireOK(["https://live.dodopayments.com","https://openrouter.ai"].includes(u.origin),"provider");
      const headers=new Headers(options.headers);
      headers.set('user-agent','StartupBot-Billing/1.0 (+https://startupbot.ai/billing)');
      try{
        // A membership proof is invalid after 12 seconds. Bound metadata
        // reads only. A completion, receipt or mutation keeps its own timeout.
        const proofRead=u.origin==="https://openrouter.ai" && options.method==="GET" &&
          /^\/api\/v1\/(?:guardrails|workspaces|keys|credits|models)(?:\/|$)/.test(u.pathname);
        const signal=proofRead?AbortSignal.timeout(10500):options.signal;
        const r=await fetch(url,{...options,headers,signal,redirect:'manual'});
        if(r.status>=300&&r.status<400)throw Error('unexpected_redirect');
        if(!r.ok)this.lastProviderStatus=r.status;
        return r;
      }catch(error){this.lastProviderStatus=error.name==='TimeoutError'?504:502;throw error}
    });
    const providerHTTP=(url,options)=>{
      if(String(url)===issuer+'/checkouts'&&options.method==='POST'){
        const data=JSON.parse(options.body);
        requireOK(data.product_cart?.length===1&&data.product_cart[0].quantity===1&&data.product_cart[0].product_id===trial.price&&
          data.billing_currency==='USD'&&data.feature_flags?.allow_customer_editing_email===false&&
          !data.discount_codes&&data.customer?.email&&digest(data.customer.email.toLowerCase().trim())===invite,'cart');
        requireOK(data.feature_flags.allow_tax_id===true&&data.feature_flags.require_tax_id===false,'tax_id');
        data.return_url='https://startupbot.ai/billing/return';
        return transport(url,{...options,body:JSON.stringify(data)});
      }
      return transport(url,options);
    };
    this.providerHTTP=providerHTTP;
    const live=dodoConnection(merchant,{AI_BILLING_ENVIRONMENT:'live',DODO_LIVE_API_KEY:env.DODO_RUNTIME,DODO_LIVE_WEBHOOK_SECRET:env.DODO_SIGNING,STARTUPBOT_DODO_LIVE_BUSINESS:merchant.dodo.businessId},providerHTTP);
    const billing=oneTime(s,createDodoApi({environment:'live',businessId:merchant.dodo.businessId,apiKey:env.DODO_RUNTIME,webhookSecret:env.DODO_SIGNING,fetchImpl:providerHTTP}),trial,invite);
    s.prepaidPass=true;s.passSku=sku;
    s.deferReceipt=task=>this.ctx.waitUntil(task);
    // Share only a completion signal, never a response body, reservation or
    // authority. A status read rechecks the live ledger after the bounded wait.
    s.observeReceipt=(owner,receipt)=>{
      const started=Date.now();
      const record=outcome=>{this.lastReceipt={outcome,ms:Math.max(0,Date.now()-started)}};
      const entry={owner,done:receipt.then(()=>record("confirmed"),error=>record(
        /^router_[45][0-9]{2}$/.test(error?.message)?error.message:"unverified"))};
      this.finalizing=entry;
      entry.done.then(()=>{if(this.finalizing===entry)this.finalizing=null});
    };
    s.db.exec("CREATE TABLE IF NOT EXISTS sb_stages(owner TEXT, request TEXT, stage TEXT, PRIMARY KEY(owner,request),FOREIGN KEY(owner,request) REFERENCES requests(owner,id) ON DELETE CASCADE)");
    s.db.exec("CREATE TABLE IF NOT EXISTS sb_read_times(owner TEXT,request TEXT,durations TEXT,PRIMARY KEY(owner,request),FOREIGN KEY(owner,request) REFERENCES requests(owner,id) ON DELETE CASCADE)");
    // Private diagnostic spans, keyed to ledger entries. No text, prompts, IPs, or key material.
    s.db.exec(`CREATE TABLE IF NOT EXISTS sb_timing(owner TEXT,request TEXT,prep INTEGER,route INTEGER,
      checks INTEGER,headers INTEGER,first INTEGER,finish INTEGER,PRIMARY KEY(owner,request),
      FOREIGN KEY(owner,request) REFERENCES requests(owner,id) ON DELETE CASCADE)`);
    const api=openRouter(providerHTTP);
    const inventory=env.PASS_CATALOG==='verified-v1'?routeInventory(router,ids=>enabledModels(s,ids,ids)):null;
    if(inventory){
      s.manualCeiling=manualCeiling;
      s.autoCandidates=inventory.authorizedAuto;
      s.defaultRouter=defaultRouter;
      s.currentAutoPolicy=inventory.currentPolicy;
    }
    const source=inventory?inventory.limitAPI(api):api;
    // Workspace balance and pass metadata request the same signed-in workspace list.
    // Coalesce only synchronous readers. Drop the slot before any I/O completes.
    let sameTurn;
    const workspaceKeys=()=>{
      if(!sameTurn){
        sameTurn=source('keys?workspace_id='+router.workspace+'&include_disabled=true&include_expired=true&offset=0',env.OR_MANAGER);
        queueMicrotask(()=>{sameTurn=undefined});
      }
      return sameTurn;
    };
    if(inventory)s.passMetadata=async hash=>{
      const {data}=await workspaceKeys();
      const matches=data.filter(row=>row.hash===hash&&row.workspace_id===router.workspace);
      requireOK(matches.length===1,'key_identity');
      return matches[0];
    };
    const config=inventory?{...router,managedModels:undefined}:router;
    const ai=inference(s,{...config,environment:'live',management:env.OR_MANAGER,master:Buffer.from(env.SEAL,'base64'),liveFunding:{workspace:router.workspace,ceilingMicros:budget,reserveMicros:margin+(pro?limit:0)}},(path,k,...a)=>policy(router,env,source,workspaceKeys,path,k,...a));
    // Only a cold instance knows a persisted assignment has no live owner.
    // Keep unknown creations for review. Never provision a replacement key.
    s.run("UPDATE ai_keys SET state='disabling' WHERE state='assigning' AND hash IS NOT NULL");
    if(s.get("SELECT 1 FROM ai_keys WHERE state='disabling'"))
      this.ctx.waitUntil(this.earlier(Date.now()+60000));
    s.funding=ai.fundingGuard;
    s.availableModels=()=>inventory?inventory.available():router.managedModels;
    // An additive entitlement on the paid pass. Preserve the signed price and weekly limits.
    if(inventory)s.passEntitled=(g,plan)=>g.plan===sku&&plan?.price===trial.price&&
      plan.amount===price&&plan.allowance===limit&&
      !!s.get("SELECT 1 FROM private_pass p JOIN sb_acceptance a ON a.owner=? WHERE p.orderId=? AND p.paidAt=? AND 'dodo:'||p.payment=?",g.owner,g.orderId,g.start,g.payment);
    if(inventory)s.ledger.passModel=(g,plan,model)=>s.passEntitled(g,plan)&&s.availableModels().includes(model);
    if(inventory){
      // Only a completed response with a known generation and quoted cost frees a concurrency slot.
      // The full allocation remains held until the provider confirms the final charge.
      s.db.exec(`CREATE TABLE IF NOT EXISTS sb_returned(owner TEXT, request TEXT, PRIMARY KEY(owner,request),
        FOREIGN KEY(owner,request) REFERENCES requests(owner,id) ON DELETE CASCADE)`);
      s.ledger.inFlight=owner=>s.get(`SELECT CASE WHEN count(*)>=6 THEN 1 ELSE coalesce(sum(
        CASE WHEN b.request IS NOT NULL AND e.generation IS NOT NULL AND e.reported BETWEEN 0 AND a.held
        AND coalesce(q.attempts,0)<8 THEN 0 ELSE 1 END),0) END AS n
        FROM requests r LEFT JOIN sb_returned b ON b.owner=r.owner AND b.request=r.id
        LEFT JOIN ai_evidence e ON e.owner=r.owner AND e.request=r.id
        LEFT JOIN ai_retries q ON q.owner=r.owner AND q.request=r.id
        LEFT JOIN allocations a ON a.owner=r.owner AND a.request=r.id
        WHERE r.owner=? AND r.state='held'`,owner).n;
    }
    const choices=async()=>inventory?inventory.list(ai):router.managedModels;
    this.store={s,billing,live,ai,view,trial,invite,router,choices,imageModels:inventory?.imageModels};return this.store;
  }
  // Persist a wake-up before a completion. If OpenRouter posts cost later, retry the receipt only.
  async earlier(when){
    const storage=this.ctx.storage;
    const planned=await storage.getAlarm();
    if(planned===null||planned>when)await storage.setAlarm(when);
  }
  async readiness(){
    try{
      const {s}=this.init();
      const owner=s.get('SELECT owner FROM sb_acceptance').owner;
      const contract=owner&&s.contract(owner);
      const usage=usageState(s);
      if(usage.due!==null)await this.earlier(Math.max(Date.now()+200,usage.due));
      const grant=owner&&s.current(owner);
      const window=grant&&windowsFor(s,grant).find(row=>row.fixed);
      const interval=window?{start:grant.start,end:grant.end,hours:window.hours,cap:window.limit,left:window.remaining,next:window.nextAt}:null;
      const key=grant&&s.get("SELECT name,cap FROM ai_keys WHERE grantId=? AND state='ready'",grant.id);
      const receipt=grant&&s.get("SELECT payment FROM private_pass WHERE orderId=? AND paidAt=? AND 'dodo:'||payment=?",grant.orderId,grant.start,grant.payment);
      const match=receipt&&key?digest(JSON.stringify([receipt.payment,key.name,key.cap])):null;
      const recent=owner?s.ledger.db.prepare(`SELECT r.created,coalesce(m.model,d.model) model,d.model requestedModel,d.input,d.output,r.cost,r.state,e.provider,t.prep,t.route,t.checks,t.headers,t.first,t.finish,w.stage,z.durations,
          (SELECT attempts FROM ai_retries q WHERE q.owner=r.owner AND q.request=r.id) receiptRetries
        FROM requests r JOIN usage_details d ON d.owner=r.owner AND d.requestId=r.id
        LEFT JOIN ai_auto_routes m ON m.owner=r.owner AND m.request=r.id
        LEFT JOIN ai_evidence e ON e.owner=r.owner AND e.request=r.id
        LEFT JOIN sb_read_times z ON z.owner=r.owner AND z.request=r.id
        LEFT JOIN sb_stages w ON w.owner=r.owner AND w.request=r.id
        LEFT JOIN sb_timing t ON t.owner=r.owner AND t.request=r.id
        WHERE r.owner=? ORDER BY r.created DESC LIMIT 12`).all(owner):[];
      const parts={diagnostic:21,routing:29,failedPhase:this.failedPhase,lastReceipt:this.lastReceipt,interval,usage,match,recent,invited:this.env.ENROLL==='invited',order:!!owner,
        grants:s.get('SELECT count(*) n FROM grants').n,
        keys:s.get("SELECT count(*) n FROM ai_keys WHERE state='ready'").n,
        renewal:contract?.renew===1};
      this.lastProviderStatus=null;
      try{return {...parts,...await this.preflight()}}catch(e){
        return {...parts,error:['workspace_scope','workspace_qa_active','workspace_qa_identity','workspace_unrecognized','workspace_count','workspace_limit','workspace_expiry','dodo_webhook_config','dodo_config','dodo_response','dodo_unavailable','price_review','funding','workspace','model_unavailable','routes','amount','configuration','binding','workspace_budget','router_403','router_401','router_404','router_429','funding_unknown','merchant_unapproved','policy_review'].includes(e.message)?e.message:'unavailable',upstream:this.lastProviderStatus};
      }
    }catch(e){return {diagnostic:21,error:['binding','configuration','trial','used_ledger','policy_review','invalid_catalog'].includes(e.message)?e.message:'unavailable'}}
  }
  async preflight(){
    const {s,live,ai,trial}=this.init();
    const check=await live.verify();
    await this.store.billing.verify();
    requireOK(check.prices===6,'products');
    const routes=await ai.refreshRoutes();await this.store.choices();
    requireOK(routes.length>0,'routes');
    const result=await ai.funding();
    requireOK(result.status==='funded'&&result.live.capacity>=limit,'funding');
    const r=await this.providerHTTP(issuer+'/checkouts/preview',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+this.env.DODO_RUNTIME},redirect:'error',signal:AbortSignal.timeout(15000),body:JSON.stringify({product_cart:[{product_id:trial.price,quantity:1}],billing_currency:'USD',billing_address:{country:'VN'}})});
    const quote=await r.json();
    requireOK(r.ok&&quote.currency==='USD'&&quote.billing_country==='VN'&&quote.total_price===price+(trial.plan==='pro'?quote.total_tax:0)&&Number.isSafeInteger(quote.total_tax)&&quote.total_tax>=0&&quote.total_tax<price,'amount');
    return {ok:true,oneTime:true,reserve:true,products:check.prices,routes:routes.length,activeModels:s.availableModels(),cents:price,cap:limit};
  }
  async hook(bytes,headers){
    const {billing}=this.init();
    try{billing.accept(Buffer.from(bytes),new Headers(headers))}catch(e){return e.status===401?401:400}
    await this.earlier(Date.now()+1500);
    return 202;
  }
  async tick(){
    const {s,billing,ai}=this.init();
    const owner=s.get('SELECT owner FROM sb_acceptance').owner;
    if(!owner)return;
    await billing.reconcile(owner);
    const g=s.get('SELECT g.*,p.frozen,p.plan FROM grants g JOIN ai_periods p ON g.id=p.grantId WHERE g.owner=?',owner);
    if(!g)return;
    const k=s.get('SELECT state FROM ai_keys WHERE grantId=?',g.id);
    if(k?.state==='disabling'||g.frozen||g.end<=Date.now()){
      if(k&&['ready','disabling','assigning'].includes(k.state))await ai.disable(g.id);
      return;
    }
    requireOK(s.contract(owner).renew===0&&g.credits===limit&&g.plan===s.passSku&&s.get("SELECT count(*) n FROM grants").n===1,'entitlement');
    if(!k){
      await ai.funding();await ai.refreshRoutes();
      try{await ai.activate(g.id)}catch(error){
        // The first cleanup GET can fail before disable() records its intent.
        s.run("UPDATE ai_keys SET state='disabling' WHERE grantId=? AND state='assigning' AND hash IS NOT NULL",g.id);
        throw error;
      }
    }
  }
  async alarm(){
    const {s}=this.init();
    const now=Date.now(),guard=now+60000;
    await this.ctx.storage.setAlarm(guard);
    let again=now+30000;
    try{
      await this.tick();
      await this.store.ai.drain();
      const order=s.get("SELECT created,state FROM orders");
      const grant=s.get('SELECT g.end,p.frozen,k.state FROM grants g JOIN ai_periods p ON p.grantId=g.id LEFT JOIN ai_keys k ON k.grantId=g.id');
      if(!order)again=null;
      else if(grant)again=grant.frozen||grant.end<=now||grant.state==='disabled'?null:(grant.state==='ready'?grant.end+1000:now+300000);
      else if(order.state==='pending')again=now-order.created<1800000?now+15000:now-order.created<26*3600000?now+300000:null;
    }catch{again=Date.now()+60000}
    const {due}=usageState(s);
    if(due!==null)again=Math.min(again??Infinity,Math.max(Date.now()+1000,due));
    const scheduled=await this.ctx.storage.getAlarm();
    if(scheduled!==guard&&scheduled!=null&&scheduled<guard)return;
    if(again===null)await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(again);
  }
  streamReply(user,body){
    const {readable,writable}=new TransformStream();
    const writer=writable.getWriter(),encoder=new TextEncoder();
    let closed=false;
    const frame=value=>{
      if(closed)return;
      writer.write(encoder.encode(JSON.stringify(value)+'\n')).catch(()=>{closed=true});
    };
    // Preserve provider evidence even if the tab closes. Never retry generation.
    const work=this.request('draft',user,body,text=>frame({text})).then(result=>{
      if(result.reply||result.truncated)frame({done:true,...replyInfo(result)});
      else frame({error:'pending'});
    }).catch(error=>frame(streamFailure(error))).finally(async()=>{
      if(!closed)await writer.close().catch(()=>{});
    });
    this.ctx.waitUntil(work);
    return new Response(readable,{headers:{'Content-Type':'application/x-ndjson; charset=utf-8',
      'Cache-Control':'private, no-store, no-transform','X-Content-Type-Options':'nosniff'}});
  }
  async invoiceGate(scope,token,release=false,seconds=0){
    if(!/^[a-f0-9]{64}$/.test(scope)||!/^[a-f0-9-]{36}$/.test(token))throw Error('scope');
    const key='invoice:'+scope,now=Date.now();
    return this.ctx.storage.transactionSync(()=>{
      const sql=this.ctx.storage.sql;
      sql.exec('CREATE TABLE IF NOT EXISTS invoice_wait (scope TEXT PRIMARY KEY, token TEXT, untilMs INTEGER)');
      const prior=sql.exec('SELECT token,untilMs FROM invoice_wait WHERE scope=?',key).toArray()[0];
      if(release){
        if(prior?.token===token){
          if(seconds>0)sql.exec('UPDATE invoice_wait SET untilMs=? WHERE scope=?',now+seconds*1000,key);
          else sql.exec('DELETE FROM invoice_wait WHERE scope=?',key);
        }
        return 0;
      }
      if(prior?.untilMs>now)return Math.ceil((prior.untilMs-now)/1000);
      sql.exec('DELETE FROM invoice_wait WHERE untilMs<=?',now);
      sql.exec('INSERT INTO invoice_wait VALUES(?,?,?)',key,token,now+65000);
      return 0;
    });
  }
  async receipt(user){
    const {s,invite,trial}=this.init();
    if(user?.emailVerified!==true||!user.id||digest(user.email.trim().toLowerCase())!==invite)return null;
    const r=s.get(`SELECT v.payment paymentId,v.orderId,v.product,v.session,v.tax,o.amount,
       a.customer FROM private_pass v JOIN orders o ON v.orderId=o.id
       JOIN sb_acceptance x ON x.owner=o.owner JOIN ai_customers a ON a.owner=o.owner
       WHERE o.owner=? AND o.sku=? AND v.product=? AND v.payment IS NOT NULL AND o.session='dodo:'||v.payment
       AND o.state='paid' AND o.currency='USD' AND o.amount=50`,user.id,trial.plan,trial.price);
    if(!r?.customer?.startsWith('dodo:')||passOnHold(s,user.id))return null;
    return {...r,customerId:r.customer.slice(5),plan:trial.plan,kind:s.passSku==='pro'?'pro50':'pass50'};
  }
  async request(action,user,body,onDelta){
    const clock=onDelta?{start:Date.now()}:null;
    const {s,ai,billing,view,invite}=this.init();
    const {id,email}=user;
    requireOK(user.emailVerified===true&&/^[\w-]{1,128}$/.test(id)&&digest(email.trim().toLowerCase())===invite,'identity');
    const pinned=()=>s.get("SELECT owner FROM sb_acceptance").owner;
    requireOK(!pinned()||pinned()===id,'identity');
    const authorize=async()=>requireOK(pinned()===id,'identity');
    if(action==='purchase'){
      requireOK(this.env.ENROLL==='invited'&&body.agree===true&&body.revision===managedTermsRevision&&body.cents===price&&body.kind===(s.passSku==='pro'?'pro50':'pass50'),'confirmation');
      requireOK(!s.contract(id)?.subscription&&!s.get('SELECT id FROM grants'),'existing');
      if(this.buying)throw Error('busy');
      this.buying=true;
      try{
        await this.preflight();
        s.ledger.tx(()=>{
          if(!pinned())s.run("UPDATE sb_acceptance SET owner=? WHERE id=1 AND owner IS NULL",id);
          requireOK(pinned()===id,'identity');
          if(!s.get("SELECT id FROM users WHERE id=?",id))s.ledger.issue(id);
          acceptTerms(s,id,{agree:true,revision:body.revision,language:"vi"});
        });
        await this.ctx.storage.setAlarm(Date.now()+12000);
        const url=await billing.checkout(id,email,s.passSku,authorize,view.revision);
        requireOK(/^https:\/\/checkout\.dodopayments\.com\/session\/cks_[A-Za-z0-9_-]+$/.test(url),'destination');
        return {url};
      }finally{this.buying=false}
    }
    // The web app asks for status as soon as the last token arrives. If
    // settlement is about to land, avoid locking Send until the next poll.
    // Never delay delivery, block on warm-up, or infer success from a timer.
    if(action==="status" && this.finalizing?.owner===id && s.current(id)?.pending>0){
      let timer;
      try {
        await Promise.race([this.finalizing.done,new Promise(resolve=>{timer=setTimeout(resolve,4800)})]);
      } finally { clearTimeout(timer); }
      await authorize();
    }
    const c=s.contract(id);
    const g=s.current(id);
    const k=g&&s.get("SELECT state,cap FROM ai_keys WHERE grantId=?",g.id);
    const ready=!!(pinned()===id&&g&&!g.frozen&&c?.state==='active'&&c.renew===0&&k?.state==='ready'&&k.cap===limit);
    if(action==='prepare'){
      requireOK(ready&&s.ledger.inFlight&&s.ledger.inFlight(id)===0&&
        typeof body.model==='string'&&(await this.store.choices()).includes(body.model),'inactive');
      // One short-lived read per intent. No text, no generation, no debit or key provisioning.
      const task=ai.preparePass(id,body.model);
      if(task)this.ctx.waitUntil(task);
      return {prepared:!!task};
    }
    if(action==='draft'){
      requireOK(ready&&typeof body.text==='string'&&body.text.length<=1000&&(await this.store.choices()).includes(body.model),'inactive');
      if(g.pending>0&&(s.ledger.inFlight?.(id)??1)>0){
        await ai.drain();
        if(s.current(id)?.pending>0&&(s.ledger.inFlight?.(id)??1)>0)return {settling:true};
      }
      // generate() rechecks the active policy, route caps, key and funding before reserving.
      // Legacy fixed routes have no live inventory to prime.
      if(!s.ledger.inFlight){await ai.funding();await ai.refreshRoutes()}
      await this.earlier(Date.now()+60000);
      try{
        const result=await ai.draft(id,{id:body.id,text:body.text,model:body.model,task:'ask',history:body.history,attachments:body.attachments},authorize,
          onDelta?text=>{clock.first??=Date.now();return onDelta(text)}:undefined,clock);
        if(result.pending&&result.reply&&s.ledger.inFlight&&body.model!==smartAuto)
          s.run("INSERT OR IGNORE INTO sb_returned VALUES(?,?)",id,body.id);
        if(clock?.first&&clock.finished)try{
          const {start,startRoute,routed,dispatch,headers,first,finished}=clock;
          if(clock.reads)s.run('INSERT OR IGNORE INTO sb_read_times VALUES(?,?,?)',id,body.id,JSON.stringify(clock.reads));
          s.run('INSERT OR IGNORE INTO sb_stages VALUES(?,?,?)',id,body.id,clock.hit??'normal');
          s.run('INSERT OR IGNORE INTO sb_timing VALUES(?,?,?,?,?,?,?,?)',id,body.id,startRoute-start,
             routed-startRoute,dispatch-routed,headers-dispatch,first-start,finished-start);
        }catch{/* Metrics cannot alter the result of a paid request. */}
        return {reply:result.reply,settling:!!result.pending,...replyInfo(result)};
      }catch(error){
        // Private bounded diagnostics for pre-reservation failures, which
        // intentionally have no usage row. Never store exception text.
        if(clock && body.model===smartAuto)this.failedPhase={
          phase:clock.first?"stream":clock.dispatch?"provider":clock.routed?"checks":clock.startRoute?"prepare":"start",
          elapsed:Math.max(0,Date.now()-clock.start),stage:clock.hit??"none",
          reason:error?.name==="TimeoutError"?"timeout":/^router_[45][0-9]{2}$/.test(error?.message)?error.message:"unavailable"
        };
        throw error;
      }finally{
        const {due}=usageState(s);
        if(due!==null)await this.earlier(Math.max(Date.now()+250,due));
      }
    }
    const win=g&&windowsFor(s,g).find(x=>x.fixed);
    const usage=usageState(s);
    if(usage.due!==null)await this.earlier(Math.max(Date.now()+200,usage.due));
    const models=ready?await this.store.choices():[];
    return {email,plan:s.passSku,cents:price,kind:s.passSku==='pro'?'pro50':'pass50',enroll:this.env.ENROLL==='invited',ready,renew:c?.renew===1,paid:!!g,review:!!g?.frozen||(!g&&passOnHold(s,id)),pending:c?.state==='pending',status:c?.state??'new',ends:g?.end,next:win?.nextAt,reconciling:!!g?.pending,settling:!!g?.pending&&(s.ledger.inFlight?.(id)??1)>0,receiptReview:!!g?.pending&&usage.review,exhausted:ready&&!g.pending&&!g.frozen&&win.limit>0&&win.remaining===0,remaining:ready?100*win.remaining/win.limit:null,directory:ready?directory:[],models,attachments:ready&&!!this.store.imageModels,imageModels:this.store.imageModels?.(models)??[],defaultModel:paidDefault(models),revision:managedTermsRevision};
  }
}
