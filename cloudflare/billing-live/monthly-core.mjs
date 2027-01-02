// Exactly one ledger owns the monthly workspace and all outstanding commitments.
import { chatBinding,periodTag } from './chat-binding.mjs';
import { planManager,verifyPlanWrite } from './monthly-management.mjs';
import { digest, Fault } from '../../apps/ai-pilot/ledger.mjs';
import { periods, requireState as check } from '../../apps/ai-pilot/commercial/periods.mjs';
import { upgradePrice } from '../../apps/ai-pilot/commercial/upgrade-pricing.mjs';
import { commercialPlans } from '../../apps/ai-pilot/commercial/catalog.mjs';
import { recordDodoAdjustment } from '../../apps/ai-pilot/commercial/dodo.mjs';
import { dodoConnection } from '../../apps/ai-pilot/commercial/billing-provider.mjs';
import { createDodoApi, dodoRateLimit, dodoRetryAt } from '../../apps/ai-pilot/commercial/dodo-api.mjs';
import { prepareLiveAccount } from '../../apps/ai-pilot/commercial/live-account.mjs';
import { bindIssuer } from '../../apps/ai-pilot/commercial/consumption.mjs';
import { inference, openRouter, routeSnapshot } from '../../apps/ai-pilot/commercial/inference.mjs';
import { enabledModels, windowsFor } from '../../apps/ai-pilot/commercial/allowance.mjs';
import { acceptTerms, acceptTermsInTransaction, acceptedTerms, managedTermsRevision, recordDodoTerms } from '../../apps/ai-pilot/commercial/managed-terms.mjs';
import { defaultRouter } from './default-router.mjs';
import { manualCeiling, routeInventory } from './pass-routes.mjs';
import { checkHistory, smartAuto, paidDefault, replyInfo } from '../../apps/ai-pilot/commercial/pass-chat.mjs';
import { checkoutReview, monthlyJobs } from './monthly-jobs.mjs';
import { verifyPassOffer } from './pass.mjs';
import { closedCredit, monthlyCredits } from './credit-service.mjs';

const origin = 'https://billing.startupbot.ai';
const dodo = 'https://live.dodopayments.com';
const checkoutURL = /^https:\/\/checkout\.dodopayments\.com\/session\/cks_[\w-]+$/;
const plans = new Map(commercialPlans.map(p => [p.id, p]));
const emailId = value => typeof value === 'string' && digest(value.trim().toLowerCase());

function verified(user) {
  check(user?.emailVerified === true && typeof user.id === 'string' && /^[\w-]{1,128}$/.test(user.id) &&
    typeof user.email === 'string' && user.email.length <= 320 && /^[^\s@]+@[^\s@]+$/.test(user.email), 'identity');
  return user.id;
}

function initialize(ledger, env, merchant, router) {
  check(merchant?.environment === 'live' && merchant.billingProvider === 'dodo' && merchant.origin === origin &&
    merchant.dodo?.businessId && merchant.dodo.businessId === env.MONTHLY_BUSINESS_ID &&
    merchant.accounts !== origin && ['verified','listed'].includes(merchant.liveAccess) &&
    router?.workspace && router.workspace !== (env.PRIVATE_CONFIG && JSON.parse(env.PRIVATE_CONFIG).router?.workspace) &&
    !Object.values(merchant.dodo.products).includes(env.PASS_PRODUCT), 'monthly_configuration');
  const fingerprint = digest(JSON.stringify(['monthly-v1',merchant.accounts,merchant.dodo.businessId,router.workspace,
    ...commercialPlans.map(p => merchant.dodo.products[p.id])]));
  check(!ledger.db.prepare("SELECT 1 FROM sqlite_master WHERE name IN ('sb_acceptance','private_pass','bundle_authority')").get(),
    'separate_ledger_required');
  const s = periods(ledger, 'live', {commercial:true, followWorkspace:true});
  bindIssuer(s, merchant.accounts);
  ledger.tx(() => {
    s.db.exec(`CREATE TABLE IF NOT EXISTS monthly_identity(id INTEGER PRIMARY KEY CHECK(id=1),binding TEXT NOT NULL,keyId TEXT);
      CREATE TABLE IF NOT EXISTS monthly_dodo_wait(id INTEGER PRIMARY KEY CHECK(id=1),untilMs INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS monthly_pending(orderId TEXT PRIMARY KEY REFERENCES orders(id),
        nextAt INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, review INTEGER NOT NULL DEFAULT ${checkoutReview.automatic});
      CREATE TABLE IF NOT EXISTS monthly_hosted_terms(orderId TEXT PRIMARY KEY REFERENCES orders(id),
        revision TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS monthly_buyers(orderId TEXT PRIMARY KEY REFERENCES orders(id),
        emailHash TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS monthly_pending_due ON monthly_pending(review,nextAt);
      CREATE TABLE IF NOT EXISTS monthly_retry(grantId TEXT PRIMARY KEY REFERENCES grants(id),
        nextAt INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0);`);
    if (!s.get('SELECT 1 FROM monthly_identity')) {
      check(!s.get('SELECT 1 FROM orders') && !s.get('SELECT 1 FROM users'), 'used_ledger');
      s.run('INSERT INTO monthly_identity(id,binding) VALUES(1,?)',fingerprint);
      // Enrollment remains a separate, default-closed switch. Never reset an operational pause.
      s.run("UPDATE ai_controls SET paused=0 WHERE scope IN ('checkout','provision','inference')");
    }
    check(s.get('SELECT 1 FROM monthly_identity WHERE binding=?',fingerprint), 'monthly_binding');
    const catalog = s.catalog.read();
    check(catalog.revision === 1 && catalog.plans.length === 6 && catalog.plans.every(p =>
      p.version === 'ai-v2' && p.amount === plans.get(p.id)?.amount && p.allowance === plans.get(p.id)?.allowance &&
      !p.price && p.weekReset === 'period'), 'monthly_catalog');
  });
  return s;
}

function connectAI(s, env, router, http) {
  const master = Buffer.from(env.MONTHLY_SEAL ?? '', 'base64');
  const manager = env.MONTHLY_OR_MANAGER, read = env.MONTHLY_OR_READ;
  if (!manager || !read || manager === read || master.length !== 32 ||
      master.toString('base64') !== env.MONTHLY_SEAL || env.SEAL === env.MONTHLY_SEAL ||
      env.OR_MANAGER === manager || !router.liveFunding) return null;
  const keyId = digest(master);
  const prior = s.get('SELECT keyId FROM monthly_identity').keyId;
  if (prior && keyId !== prior) return null;
  const transport = openRouter(http);
  const api = (path, key, ...args) => transport(path, path === 'credits' ? read : key, ...args);
  const config = {
    environment:'live', workspace:router.workspace, guardrail:router.guardrail,
    liveFunding:{...router.liveFunding,sellerManaged:env.MONTHLY_FUNDING_MODE==='seller-managed'},
    managedModels:router.managedModels,
    management:manager, master, readCapacity:() => 1,
  };
  const enabled = ids => enabledModels(s,ids,ids);
  let inventory = router.managedModels === undefined ? routeInventory(router,enabled) : null;
  let source = inventory ? inventory.limitAPI(api) : api;
  // Cover a first short text turn including framing. Use the same pool and
  // completion cap as dispatch, independent of manual endpoint probe order.
  function openingCash({input,output,maxOutput=768,excluded=[]}) {
    const extra = excluded.length ? Buffer.byteLength(JSON.stringify(excluded)) : 0;
    return Math.max(1,Math.ceil((2048+extra)*input + maxOutput*output));
  }
  s.openingCashMicros = Number.MAX_SAFE_INTEGER; // No verified route yet.
  const ai = inference(s,config,(...args) => source(...args));
  if (!prior) s.run('UPDATE monthly_identity SET keyId=? WHERE id=1 AND keyId IS NULL',keyId);
  if (inventory) {
    s.monthlyChat = true;
    s.availableModels = () => inventory.available();
    s.autoCandidates = () => inventory.authorizedAuto();
    s.defaultRouter = defaultRouter;
    s.currentAutoPolicy = () => inventory.currentPolicy();
    s.manualCeiling = manualCeiling;
    s.imageModels = ids => inventory.imageModels(ids);
    let loading, generation = 0, published = 0;
    ai.refreshRoutes = async () => {
      const revision = ++generation;
      const candidate = routeInventory(router,enabled);
      const read = candidate.limitAPI(api);
      const allowed = ids => candidate.autoCandidates(enabled(ids));
      try {
        const snapshot = await routeSnapshot(read,config,manager,allowed);
        const routes = candidate.publish(allowed(snapshot.routes));
        check(routes.length,'model_unavailable');
        if (revision > published) {
          const first = paidDefault(routes)
            ? defaultRouter(routes,snapshot.rates,candidate.currentPolicy(),()=>({input:2048}),Number.MAX_SAFE_INTEGER)
            : snapshot.verifiedRate;
          const required = openingCash(first);
          ai.installRoutes(snapshot);
          s.openingCashMicros = required;
          inventory = candidate;
          source = read;
          published = revision;
        } else check(inventory.fresh(),'model_unavailable');
        return routes;
      } catch (error) {
        if (revision > published) {
          inventory.publish([]);
          s.openingCashMicros = Number.MAX_SAFE_INTEGER;
          published = revision;
        }
        throw error;
      }
    };
    ai.listRoutes = () => inventory.fresh() ? inventory.available() :
      loading ??= ai.refreshRoutes().finally(() => { loading = undefined; });
    return ai;
  }
  let routes = [], until = 0, refreshing;
  s.availableModels = () => Date.now() < until ? routes : [];
  ai.refreshRoutes = () => refreshing ??= routeSnapshot(api,config,manager,
    ids => enabledModels(s, ids, ids).filter(id => id !== smartAuto))
    .then(snapshot => {
      routes = ai.installRoutes(snapshot).filter(id => id !== smartAuto);
      s.openingCashMicros = routes.length ? openingCash(snapshot.verifiedRate) : Number.MAX_SAFE_INTEGER;
      until = Date.now()+60000;
      return routes;
    }).catch(error => {
      routes = [];
      s.openingCashMicros = Number.MAX_SAFE_INTEGER;
      throw error;
    }).finally(() => { refreshing = undefined; });
  return ai;
}

export async function monthlyService(ledger, env, wake, transport = (url,init) => fetch(url,init), deferReceipt) {
  check(typeof wake === 'function', 'monthly_alarm');
  const {merchant,router,extraProduct} = JSON.parse(env.MONTHLY_CONFIG);
  const settings = {
    AI_BILLING_ENVIRONMENT:'live', STARTUPBOT_DODO_LIVE_BUSINESS:env.MONTHLY_BUSINESS_ID,
    STARTUPBOT_LIVE_ORIGIN:origin, DODO_LIVE_API_KEY:env.DODO_RUNTIME, DODO_LIVE_WEBHOOK_SECRET:env.DODO_SIGNING,
  };
  const s = initialize(ledger,env,merchant,router);
  if (deferReceipt) s.deferReceipt = deferReceipt;
  const resumeAt = () => s.get('SELECT untilMs FROM monthly_dodo_wait WHERE id=1')?.untilMs ?? 0;
  const retryAfter = () => Math.max(0, Math.ceil((resumeAt()-Date.now())/1000));
  const inReview = order => !!s.get('SELECT 1 FROM monthly_pending WHERE orderId=? AND review<>?',order,checkoutReview.automatic);
  const creditWrite = Symbol();
  // A checkout intent is not acceptance. Persist the required policy before the
  // wire call and verify the provider receipt even after a restart or rollback.
  const hosted = new Set();
  s.hostedTermsRequired = owner => hosted.has(owner);
  s.confirmHostedTerms = (contract, payment) => {
    // A second webhook or checkout readback must respect the same window
    // as the original event, including after a deployment rollback.
    check(!receiptReview(contract),'hosted_receipt_review');
    const row = s.get('SELECT revision FROM monthly_hosted_terms WHERE orderId=?',contract.orderId);
    if (row) recordDodoTerms(s,contract,payment,row.revision,merchant.dodo.businessId);
  };
  const http = async (url, init, channel) => {
    const u = new URL(url);
    check(!u.username && !u.password && [dodo,'https://openrouter.ai'].includes(u.origin), 'provider');
    const resume = u.origin === dodo ? resumeAt() : 0;
    if (u.pathname !== '/checkouts' && resume > Date.now()) {
      // The hosted ledger stages plan changes before the wire call. A local
      // refusal is definitive. A response after dispatch may be ambiguous.
      if (init.method !== 'GET' && u.pathname.startsWith('/subscriptions/') && init.headers['Idempotency-Key'])
        throw Object.assign(new Fault(409,'change_rejected'),{retryAt:resume});
      throw dodoRateLimit(resume);
    }
    if (channel === creditWrite) {
      check(url === dodo+'/checkouts' && init.method === 'POST' && env.MONTHLY_CREDITS === 'open','credit_closed');
    } else if (u.origin === dodo && init.method !== 'GET' && u.pathname !== '/checkouts') {
      check(!u.search,'monthly_closed');
      verifyPlanWrite(env,merchant,u.pathname,init,s);
    } else if (u.origin === dodo && init.method !== 'GET') {
      check(u.pathname === '/checkouts' && init.method === 'POST' && env.MONTHLY_ENROLL === 'open','monthly_closed');
      const body = JSON.parse(init.body);
      const id = body.metadata?.order;
      const order = s.get('SELECT * FROM orders WHERE id=?',id);
      check(order?.state === 'pending' && order.version === 'ai-v2' && order.session === null &&
        order.amount === plans.get(order.sku)?.amount && order.credits === plans.get(order.sku)?.allowance &&
        init.headers['Idempotency-Key'] === id && body.product_cart?.length === 1 &&
        body.product_cart[0].product_id === merchant.dodo.products[order.sku] && body.product_cart[0].quantity === 1 &&
        body.billing_currency === 'USD' && body.feature_flags?.allow_customer_editing_email === false &&
        body.return_url === origin+'/?checkout=returned' && !body.discount_codes, 'monthly_cart');
      const cooldown = resume > Date.now();
      try {
        if (cooldown) throw dodoRateLimit(resume);
        s.enabled('checkout',order.owner);
        s.funding.requireCoverage('checkout');
      } catch (error) {
        // A missing URL alone cannot establish that checkout was never sent.
        s.ledger.tx(() => {
          check(s.run(`UPDATE ai_contracts SET state='canceled',retired=1
            WHERE orderId=? AND owner=? AND state='pending' AND retired=0 AND subscription IS NULL
              AND EXISTS(SELECT 1 FROM hosted_orders h WHERE h.orderId=ai_contracts.orderId AND h.session IS NULL)
              AND NOT EXISTS(SELECT 1 FROM hosted_payment_notices n WHERE n.orderId=ai_contracts.orderId)
              AND NOT EXISTS(SELECT 1 FROM monthly_pending p WHERE p.orderId=ai_contracts.orderId)`,
            id,order.owner).changes,'checkout_in_review');
          check(s.run(`UPDATE orders SET state='expired' WHERE id=? AND state='pending'
            AND session IS NULL AND url IS NULL`,id).changes,'checkout_in_review');
          s.audit('checkout_expired',id,{reason:cooldown?'cooldown_before_dispatch':'eligibility_before_dispatch'});
        });
        throw error;
      }
      // Store the intent before the only outbound POST. An ambiguous response must
      // be investigated, including after eviction. Alarms perform reads only.
      s.ledger.tx(() => {
        check(s.run('INSERT OR IGNORE INTO monthly_pending(orderId,nextAt) VALUES(?,?)',id,Date.now()+15000).changes,
          'checkout_in_review');
        if (hosted.has(order.owner)) {
          check(env.MONTHLY_HOSTED_TERMS==='enabled','monthly_confirmation');
          s.run('INSERT INTO monthly_hosted_terms VALUES(?,?)',id,managedTermsRevision);
          body.feature_flags.require_terms_acceptance = true;
          init = {...init,body:JSON.stringify(body)};
        }
        if (body.customer?.email) {
          s.run('INSERT INTO monthly_buyers VALUES(?,?)',id,emailId(body.customer.email));
        } else {
          check(s.get('SELECT 1 FROM ai_customers WHERE owner=? AND customer=?',order.owner,
            'dodo:'+body.customer?.customer_id),'identity');
        }
      });
    }
    // workerd accepts manual/follow only. Never let a credential follow a redirect.
    const response = await transport(url,{...init,redirect:'manual'});
    check(!response.redirected && !(response.status >= 300 && response.status < 400),'provider_redirect');
    if (u.origin === dodo && response.status === 429) {
      const until = dodoRetryAt(response);
      s.ledger.tx(() => {
        s.run(`INSERT INTO monthly_dodo_wait VALUES(1,?) ON CONFLICT(id)
          DO UPDATE SET untilMs=max(untilMs,excluded.untilMs)`,until);
        if (u.pathname === '/checkouts' && init.method === 'POST' && channel !== creditWrite) {
          const id = init.headers['Idempotency-Key'];
          s.run('UPDATE monthly_pending SET review=? WHERE orderId=?',checkoutReview.manual,id);
          s.audit('checkout_review',id,{reason:'rate_limited'});
        }
      });
    }
    if (response.ok && u.origin === dodo && u.pathname.startsWith('/payments/')) {
      const paid = await response.clone().json();
      const id=paid.payment_id;
      // The first GET can be partial, even when it already shows a refund.
      // Block reopening the matching checkout before reading optional fields.
      // Only the settlement path below can verify the customer or grant access.
      if (init.method==='GET' && typeof id==='string' && /^pay_[A-Za-z0-9_-]{1,124}$/.test(id) &&
          u.pathname==='/payments/'+id && paid.business_id===merchant.dodo.businessId &&
          paid.status==='succeeded' && (paid.charge_type==='new' || paid.charge_type==null)) {
        s.ledger.tx(()=>{
          const order=typeof paid.metadata?.order==='string'?paid.metadata.order:null;
          const session=typeof paid.checkout_session_id==='string'?paid.checkout_session_id:null;
          const match=s.get(`SELECT h.orderId FROM hosted_orders h JOIN ai_contracts c ON h.orderId=c.orderId
            WHERE c.state='pending' AND c.retired=0 AND
              ((h.session=? AND (? IS NULL OR h.orderId=?)) OR (? IS NULL AND h.orderId=?))`,
            session,order,order,session,order);
          if (match) s.run(`INSERT INTO hosted_payment_notices VALUES(?,?,?) ON CONFLICT(payment)
            DO UPDATE SET orderId=excluded.orderId WHERE hosted_payment_notices.orderId IS NULL`,id,match.orderId,Date.now());
          if (paid.refund_status || paid.refunds?.length || paid.disputes?.length)
            recordDodoAdjustment(s,merchant.dodo.businessId,id);
          if ((match||paid.charge_type==='new') && s.get(
              'SELECT 1 FROM dodo_adjustments_seen WHERE merchant=? AND payment=?',merchant.dodo.businessId,id))
            s.run('INSERT OR IGNORE INTO ai_adjustment_holds(payment,event) VALUES(?,?)','dodo:'+id,'readback:dodo:'+id);
        });
      }
      if (paid.charge_type === 'new') {
        const row = s.get(`SELECT b.emailHash,c.customer FROM hosted_orders h JOIN orders o ON o.id=h.orderId
          LEFT JOIN monthly_buyers b ON b.orderId=o.id JOIN ai_customers c ON c.owner=o.owner
          WHERE h.orderId=? AND h.session=?`,paid.metadata?.order ?? null,paid.checkout_session_id ?? null);
        check(row && (row.emailHash ? row.emailHash === emailId(paid.customer?.email)
          : row.customer === 'dodo:'+paid.customer?.customer_id),'payment_review');
      }
    }
    return response;
  };
  const connection = dodoConnection(merchant,settings,http);
  const verifier = createDodoApi({environment:'live',businessId:merchant.dodo.businessId,
    apiKey:env.DODO_RUNTIME,webhookSecret:env.DODO_SIGNING,fetchImpl:http});
  // An ID-only notice may belong to either one-time pass. Neither a signed
  // hint nor an unrecognized payment is enough to lift the monthly hold.
  s.verifyLegacyPass = async p => {
    if (p.metadata?.kind === 'extra') return credits?.verifiedPayment(p) ?? false;
    const kind = p.metadata?.kind, pro = kind === 'pro50';
    const product = pro ? env.PRO_PRODUCT : env.PASS_PRODUCT, tax = p.tax ?? 0;
    const cart = p.product_cart?.[0];
    const empty = values => Array.isArray(values) && values.length === 0;
    if ((!pro && kind !== 'pass50') || !product || Object.values(merchant.dodo.products).includes(product) ||
        !s.get('SELECT 1 FROM hosted_payment_notices WHERE payment=? AND orderId IS NULL',p.payment_id) ||
        typeof p.metadata.order !== 'string' || !p.metadata.order.trim() ||
        typeof p.checkout_session_id !== 'string' || !/^cks_[\w-]{1,124}$/.test(p.checkout_session_id) ||
        typeof p.customer?.email !== 'string' || !p.customer.email.trim() || !p.customer.customer_id ||
        p.status !== 'succeeded' || p.currency !== 'USD' || !Number.isSafeInteger(tax) || tax < 0 || tax >= 50 ||
        p.total_amount !== 50 + (pro ? tax : 0) || p.charge_type != null || p.is_multi_subscription ||
        !empty(p.subscription_ids ?? []) || !empty(p.service_periods ?? []) || p.includes_usage || p.is_update_payment_method ||
        p.refund_status || !empty(p.refunds) || !empty(p.disputes) ||
        !Array.isArray(p.product_cart) || p.product_cart.length !== 1 ||
        cart?.product_id !== product || cart.quantity !== 1 || !empty(cart.addons ?? [])) return false;
    await verifyPassOffer(verifier,product,pro);
    return true;
  };
  // Losing AI credentials must not discard a paid webhook or a refund.
  let ai;
  try { ai = connectAI(s,env,router,http); } catch { ai = null; }
  // Only at cold start can we know no assignment is still in flight.
  const interrupted = "state='assigning' AND hash IS NOT NULL";
  if (ai && s.get('SELECT 1 FROM ai_keys WHERE '+interrupted+' LIMIT 1')) {
    await wake(Date.now()+500);
    s.run("UPDATE ai_keys SET state='disabling' WHERE "+interrupted);
  }
  const account = ai ? await prepareLiveAccount(s,merchant,settings,ai,http) : null;
  const payments = account?.payments ?? connection.billing(s);
  // A rollback can restore the very terms accepted at checkout. In that
  // case wake the normal receipt verifier, without charging or accepting
  // on the buyer's behalf. Held and expired receipts stay in review.
  const restored = `kind='payment' AND state='waiting_terms' AND EXISTS (
    SELECT 1 FROM hosted_terms_windows w JOIN monthly_hosted_terms t ON t.orderId=w.orderId
    JOIN hosted_payment_notices n ON n.orderId=t.orderId AND n.payment=hosted_events.resource
    WHERE w.payment='dodo:'||n.payment AND t.revision=? AND w.ends>?
      AND NOT EXISTS (SELECT 1 FROM ai_adjustment_holds h WHERE h.payment=w.payment))`;
  if (s.get('SELECT 1 FROM hosted_events WHERE '+restored+' LIMIT 1',managedTermsRevision,Date.now())) {
    await wake(Date.now()+500);
    s.run("UPDATE hosted_events SET state='queued',attempts=0,nextAt=0 WHERE "+restored,managedTermsRevision,Date.now());
  }
  const credits = monthlyCredits(s,{env,merchant,router,extraProduct,account,payments,verifier,verified,
    http,dispatch:(url,init)=>http(url,init,creditWrite),wake,retryAfter,status});
  const manager = planManager(s,env,payments,account,wake,verified,credits);
  const jobs = monthlyJobs(s,payments,ai,resumeAt);
  const busy = new Set();

  async function manage(user,input) {
    try { return await manager.manage(user,input); }
    catch (error) {
      // Custom error properties do not reliably cross the Durable Object RPC.
      if ((error?.retryAt || error?.message==='cancellation_pending') && retryAfter()) return {retryAfter:retryAfter()};
      throw error;
    }
  }

  // The ledger can still serve existing orders while AI is offline.
  const mayStartOrder = owner => account?.config.owners.canStartOrder(owner) === true;
  function replacementScope(owner,c,target) {
    return mayStartOrder(owner) ? replacementIdentity(owner,c,target) : undefined;
  }
  // Correlate an existing form during an outage without granting permission
  // to replace its order. Checkout always requires replacementScope above.
  function replacementIdentity(owner,c,target) {
    if (!target || !plans.has(target) || !c?.url || c.state!=='pending' || c.sku===target ||
        !plans.has(c.sku) || inReview(c.orderId) || c.subscription) return;
    return digest(JSON.stringify(['replace',owner,c.orderId,c.session,c.sku,target]));
  }

  // Only a verified initial receipt can enter waiting_terms. This action
  // acknowledges the pinned order and never requests another payment.
  function receiptReview(c) {
    return !!s.get(`SELECT 1 FROM hosted_terms_windows w WHERE w.orderId=? AND
      (w.ends<=? OR EXISTS(SELECT 1 FROM ai_adjustment_holds h WHERE h.payment=w.payment))`,c.orderId,Date.now());
  }

  function paidTerms(owner,c) {
    if (!c?.session || c.owner!==owner || c.state!=='pending' || c.subscription || receiptReview(c)) return;
    const pinned=s.get(`SELECT t.revision,n.payment FROM monthly_hosted_terms t
      JOIN hosted_payment_notices n ON n.orderId=t.orderId
      JOIN hosted_events e ON e.resource=n.payment AND e.kind='payment' AND e.state='waiting_terms'
      WHERE t.orderId=? AND t.revision<>? ORDER BY n.observed,n.payment LIMIT 1`,c.orderId,managedTermsRevision);
    if (pinned) return digest(JSON.stringify(['terms',owner,c.orderId,c.session,c.sku,pinned.payment,
      pinned.revision,managedTermsRevision]));
  }

  function renewTerms(c,previous) {
    check(s.run('UPDATE monthly_hosted_terms SET revision=? WHERE orderId=? AND revision=?',
      managedTermsRevision,c.orderId,previous).changes,'monthly_confirmation');
    s.audit('hosted_terms_renewed',c.orderId,{previous,revision:managedTermsRevision});
  }

  async function checkout(user, planId, terms = user?.terms) {
    const owner = verified(user);
    const plan = plans.get(planId);
    const confirming=terms?.termsScope!==undefined;
    check(account && account.config.owners.canCheckout(owner) &&
      (confirming || env.MONTHLY_ENROLL === 'open'),'monthly_closed');
    const atDodo = env.MONTHLY_HOSTED_TERMS==='enabled' && terms?.atDodo===true && terms.agree===undefined;
    check(plan && (atDodo || terms?.agree === true) && terms.revision === managedTermsRevision &&
      ['vi','en'].includes(terms.language) && terms.cents === plan.amount,'monthly_confirmation');
    check(!busy.has(owner),'checkout_in_review');
    busy.add(owner);
    try {
      const prior = s.contract(owner);
      if (confirming) {
        check(!atDodo && terms.agree===true && terms.replaceScope===undefined && prior?.sku===planId &&
          typeof terms.termsScope==='string' && terms.termsScope===paidTerms(owner,prior),'monthly_confirmation');
        s.ledger.requireOpen(owner);
        await wake(Date.now()+500);
        s.ledger.tx(()=>{
          const current=s.contract(owner);
          check(verified(user)===owner && current?.orderId===prior.orderId &&
            terms.termsScope===paidTerms(owner,current),'monthly_confirmation');
          const pinned=s.get('SELECT revision FROM monthly_hosted_terms WHERE orderId=?',current.orderId);
          acceptTermsInTransaction(s,owner,terms);
          renewTerms(current,pinned.revision);
          check(s.run(`UPDATE hosted_events SET state='queued',attempts=0,nextAt=?
            WHERE kind='payment' AND state='waiting_terms' AND resource IN
            (SELECT payment FROM hosted_payment_notices WHERE orderId=?)`,Date.now(),current.orderId).changes,
            'monthly_confirmation');
        });
        return {accepted:true};
      }
      const replace=terms.replaceScope!==undefined;
      if (replace) check(!atDodo && terms.agree===true && typeof terms.replaceScope==='string' &&
        terms.replaceScope===replacementScope(owner,prior,planId),'checkout_in_review');
      check(replace || !prior || s.restartable(prior) ||
        (prior.state === 'pending' && prior.sku === planId && prior.url && !inReview(prior.orderId)),
        'checkout_in_review');
      if (!s.get('SELECT id FROM users WHERE id=?',owner)) s.ledger.issue(owner);
      s.ledger.requireOpen(owner);
      if (atDodo) {
        check(!prior || s.restartable(prior),'checkout_in_review');
        hosted.add(owner);
      } else acceptTerms(s,owner,terms);
      await wake(Date.now()+30000);
      const authorize = async () => {
        check(verified(user) === owner && env.MONTHLY_ENROLL === 'open' &&
          account.config.owners.canCheckout(owner) && (hosted.has(owner) || acceptedTerms(s,owner)), 'identity');
        s.enabled('checkout',owner);
        return user;
      };
      if (replace) {
        // Validate the live product, webhook and coverage before retiring
        // the buyer's original order. Checkout validates again on creation.
        await payments.refreshReplacement();
        const availability=await offerStatus(owner,planId,prior,true);
        if (availability.offerUnavailable) {
          const delay=retryAfter();
          return delay ? {retryAfter:delay} : {offerUnavailable:true};
        }
        check(availability.eligible, 'checkout_in_review');
        // Reconcile promptly even if Dodo closes the old session but the response never arrives.
        s.run('UPDATE monthly_pending SET nextAt=min(nextAt,?) WHERE orderId=?',Date.now()+30000,prior.orderId);
        await payments.closeUnused(prior,async () => {
          await authorize();
          check(terms.replaceScope===replacementScope(owner,s.contract(owner),planId),'checkout_in_review');
        });
      }
      const url = await payments.checkout(owner,user.email,planId,authorize,1);
      const c = s.contract(owner);
      check(c?.state === 'pending' && c.sku === planId && c.url === url && checkoutURL.test(url),
        'checkout_in_review');
      // A hosted session may outlive a terms revision. Rebind only this
      // buyer's verified, still-pending order after explicit acceptance.
      const pinned = s.get('SELECT revision FROM monthly_hosted_terms WHERE orderId=?',c.orderId);
      if (pinned && pinned.revision!==managedTermsRevision) {
        check(!atDodo && terms.agree===true && acceptedTerms(s,owner) && prior?.orderId===c.orderId &&
          prior.session===c.session && c.owner===owner,'monthly_confirmation');
        s.ledger.tx(()=>renewTerms(c,pinned.revision));
      }
      return {url};
    } catch (error) {
      if (error?.status === 429 && error.retryAt && retryAfter()) return {retryAfter:retryAfter()};
      throw error;
    } finally {
      hosted.delete(owner);
      busy.delete(owner);
      await wake(Date.now()+15000);
    }
  }

  async function hook(raw, headers) {
    const bytes = Buffer.from(raw);
    if (bytes.length > 256*1024) return 413;
    const h = new Headers(headers);
    try {
      const event = verifier.verify(bytes,h);
      const pid = event.data.payment_id;
      const recorded = typeof pid === 'string' && s.get('SELECT 1 FROM grants WHERE payment=?','dodo:'+pid);
      const pass = event.type === 'payment.succeeded' && ['pass50','pro50'].includes(event.data.metadata?.kind);
      const oneTime = !recorded && event.type === 'payment.succeeded' && (pass || credits?.ownsPayment(event.data)) &&
        !s.get('SELECT 1 FROM hosted_payment_notices WHERE payment=? AND orderId IS NULL',pid ?? null);
      if (!oneTime) payments.accept(bytes,h);
      if (credits && !recorded && !pass) await credits.hook(event);
      if (oneTime) return 202;
      // A renewal notice can precede payment.succeeded. Only enqueue a GET
      // when it provides an actual payment ID. The full receipt checks still run.
      if (event.type === 'subscription.renewed' && /^pay_[\w-]{1,124}$/.test(event.data.payment_id)) {
        const id = 'readback:'+event.data.payment_id;
        s.run("INSERT OR IGNORE INTO hosted_events(id,kind,resource,hash,state) VALUES(?,'payment',?,?,'queued')",
          id,event.data.payment_id,digest(id));
      }
    } catch (err) {
      if (err.status === 401) return 401;
      if (err.status === 400 || err.message === 'invalid_dodo_webhook') return 400;
      if (err.message === 'event_conflict') return 409;
      return 503;
    }
    await wake(Date.now()+500);
    return 202;
  }

  function receipt(user) {
    const owner = verified(user);
    s.ledger.requireOpen(owner);
    const r = s.get(`SELECT g.payment,g.orderId,c.subscription,u.customer,p.plan,p.frozen,g.start,g.end,p.tax,
        c.revision,a.amount AS upgradeAmount,m.amount AS promoAmount
      FROM grants g JOIN ai_periods p ON p.grantId=g.id JOIN ai_contracts c ON c.orderId=g.orderId AND c.owner=g.owner
      JOIN orders o ON o.id=g.orderId AND o.owner=g.owner JOIN ai_customers u ON u.owner=g.owner
      JOIN hosted_orders h ON h.orderId=o.id
      LEFT JOIN ai_paid_upgrades a ON a.grantId=g.id AND a.payment=g.payment
      LEFT JOIN ai_promo_uses m ON m.payment=g.payment
      WHERE g.owner=? AND o.state='paid' ORDER BY g.start DESC LIMIT 1`,owner);
    if (!r || r.frozen) return null;
    check(/^dodo:pay_[\w-]+$/.test(r.payment) && /^dodo:sub_[\w-]+$/.test(r.subscription) &&
      /^dodo:cus_[\w-]+$/.test(r.customer) && plans.has(r.plan),'invoice_unavailable');
    const offer = s.catalog.read(r.revision).plans.find(p => p.id === r.plan);
    const cents = r.upgradeAmount ?? (offer?.amount - (r.promoAmount ?? 0));
    check(Number.isSafeInteger(cents) && cents > 0 && cents <= offer?.amount,'invoice_unavailable');
    return {paymentId:r.payment.slice(5),subscriptionId:r.subscription.slice(5),customerId:r.customer.slice(5),
      orderId:r.orderId,plan:r.plan,start:r.start,end:r.end,cents,tax:r.tax};
  }

  async function refreshRoutes() {
    if (!ai) return [];
    if (s.monthlyChat) await ai.listRoutes();
    else if (!s.availableModels().length) await ai.refreshRoutes();
    return s.availableModels();
  }

  async function offerStatus(owner,planId,prior,allowSwitch=false) {
    if (env.MONTHLY_ENROLL !== 'open' || retryAfter()) return {eligible:false};
    const unavailable = {eligible:false,offerUnavailable:true};
    if (!account) return unavailable;
    if (!account.config.owners.canCheckout(owner)) return {eligible:false};
    try {
      const enabled = () => {
        for (const flag of ['checkout','provision','inference']) s.enabled(flag,owner);
      };
      enabled();
      if (planId === undefined && prior?.state==='pending' && prior.url) planId=prior.sku;
      if (planId === undefined) return {eligible:true};
      const resuming = prior?.state === 'pending' && prior.url && prior.sku === planId;
      const switching = allowSwitch && replacementScope(owner,prior,planId);
      if (prior && !s.restartable(prior) && !resuming && !switching) return {eligible:false};
      const offer = s.catalog.read().plans.find(p=>p.id===planId && p.available);
      if (!offer) return {eligible:false};
      // A service outage or an empty verified model set cannot invalidate
      // a buyer's session. Recheck eligibility before any provider write.
      let routes;
      try {
        await payments.refreshOffers();
        routes = await refreshRoutes();
      } catch { return unavailable; }
      enabled();
      if (retryAfter()) return {eligible:false};
      if (!enabledModels(s,offer.models,routes).length) return unavailable;
      if (resuming) {
        try { s.funding.requireCoverage('resumeCheckout'); }
        catch (error) {
          if (['funding_low','funding_unknown'].includes(error?.message)) return unavailable;
          throw error;
        }
      } else if (offer.allowance > payments.newOrderLimit(switching ? {owner,orderId:prior.orderId} : undefined)) {
        return unavailable;
      }
      return {eligible:true};
    } catch { return {eligible:false}; }
  }
  async function status(user,planId,allowSwitch=false,withReceipt=false) {
    const owner = verified(user);
    s.ledger.requireOpen(owner);
    const availability = await offerStatus(owner,planId,s.contract(owner),allowSwitch);
    const prior = s.contract(owner);
    if (!prior) return {...(s.get('SELECT 1 FROM grants WHERE owner=? LIMIT 1',owner)&&{hadPaidPeriod:true}),...availability,kind:'subscription',ready:false,paid:false,pending:false,autoRenew:false,retryAfter:retryAfter()};
    if (prior.state === 'pending') {
      await jobs.checkOrder(prior.orderId);
      await wake(Date.now()+500);
    }
    if (s.current(owner)) await refreshRoutes().catch(() => []);
    if (credits && ai && s.current(owner) && !credits.ready(owner)) await credits.sync(owner);
    const pendingKey=s.current(owner);
    if (ai && pendingKey && !pendingKey.frozen && pendingKey.state==='active' &&
        !s.get('SELECT 1 FROM ai_keys WHERE grantId=?',pendingKey.id)) await wake(Date.now()+500);
    const liveUpgrade=prior?.subscription && env.MONTHLY_UPGRADE_CHECKOUT==='hosted' &&
      env.MONTHLY_PLAN_CHANGES==='enabled' && env.MONTHLY_ENROLL==='open' && !retryAfter() &&
      payments.upgradePending(prior) ? await payments.resumableUpgrade(owner).catch(()=>undefined) : undefined;
    const c = s.contract(owner);
    const g = s.current(owner);
    const upgrading=g&&s.get("SELECT request,linkHoldVersion FROM hosted_upgrades WHERE orderId=? AND grantId=? AND state='pending'",
      g.orderId,g.id);
    const currentProof=upgrading && liveUpgrade?.version===upgrading.linkHoldVersion ? liveUpgrade : undefined;
    const verifiedRequest=currentProof?.request===upgrading?.request ? currentProof : undefined;
    // Pending upgrades suspend normal subscription reconciliation. A stale
    // local flag must not assert renewal after a timeout, decline or restart.
    const renew=upgrading && !verifiedRequest ? (currentProof?.stoppedGrant===g.id ? false : undefined) : c?.renew===1;
    const canResume = !c || s.restartable(c) || (c.state==='pending' && checkoutURL.test(c.url) &&
      !c.subscription && c.phase!=='paid' && !!s.get(`SELECT 1 FROM hosted_orders h
        WHERE h.orderId=? AND 'dodo:'||h.session=? AND NOT EXISTS (
            SELECT 1 FROM hosted_open_attempts a WHERE a.orderId=h.orderId)
          AND NOT EXISTS (SELECT 1 FROM hosted_checkout_windows w WHERE w.orderId=h.orderId AND w.resumeUntil<=?)
          AND NOT EXISTS (SELECT 1 FROM hosted_payment_notices n WHERE n.orderId=h.orderId)`,c.orderId,c.session,Date.now()));
    const state = {...availability,eligible:availability.eligible && canResume,kind:'subscription',email:user.email,ready:false,paid:!!g,pending:c?.state === 'pending',
      review:c?.state === 'pending' && inReview(c.orderId),retryAfter:retryAfter(),
      ...(g&&{periodTag:periodTag(g.id)}),plan:g?.plan ?? c?.sku,status:c?.state ?? 'new',renew,autoRenew:renew,ends:g?.end};
    if (!g) {
      if (s.get('SELECT 1 FROM grants WHERE owner=? LIMIT 1',owner)) state.hadPaidPeriod=true;
      // A paid event can exhaust verification before a terms window exists.
      // Only surface it for the order to which that payment was attributed.
      if (state.pending && (receiptReview(c) || s.get(`SELECT 1 FROM hosted_payment_notices n
          WHERE n.orderId=? AND (EXISTS(SELECT 1 FROM ai_adjustment_holds h WHERE h.payment='dodo:'||n.payment)
            OR EXISTS(SELECT 1 FROM hosted_events e WHERE e.kind='payment' AND e.resource=n.payment
              AND e.state='review' AND e.attempts>=16))`,c.orderId)))
        return {...state,eligible:false,review:true,renewalReview:true,orderReview:true};
      const termsScope=state.pending && paidTerms(owner,c);
      if (termsScope) return {...state,eligible:false,termsScope};
      if (state.pending && state.eligible && !state.review && !state.retryAfter && plans.has(c.sku) &&
          !s.get(`SELECT 1 FROM hosted_payment_notices n JOIN hosted_events e ON e.resource=n.payment
            WHERE n.orderId IS NULL AND n.observed>=(SELECT created FROM orders WHERE id=?)
            AND e.kind='payment' AND e.state='queued' AND e.attempts=0 LIMIT 1`, c.orderId))
        state.resumePlan=c.sku;
      if (allowSwitch && (state.resumePlan || state.offerUnavailable) && canResume && state.pending && !state.review && !state.retryAfter &&
          !s.get('SELECT 1 FROM hosted_payment_notices WHERE orderId IS NULL AND observed>=(SELECT created FROM orders WHERE id=?)',c.orderId)) {
        if (state.resumePlan && mayStartOrder(owner)) {
          const scope=replacementScope(owner,c,planId);
          state.canReplace=true;
          if (scope) state.replaceScope=scope;
        } else if (state.offerUnavailable) {
          const scope=replacementIdentity(owner,c,planId);
          if (scope) state.unavailableReplaceScope=scope;
        }
      }
      if (c?.subscription && c.phase==='paid' && c.state==='active' && c.renew===1) {
        const last=s.get(`SELECT p.plan,g.end FROM grants g JOIN ai_periods p ON p.grantId=g.id
          WHERE g.owner=? AND g.orderId=? ORDER BY g.start DESC LIMIT 1`,owner,c.orderId);
        if (last && last.end<=Date.now())
          return {...state,plan:last.plan,eligible:false,review:true,renewalReview:true};
      }
      return state;
    }
    const k = s.get('SELECT state,cap FROM ai_keys WHERE grantId=?',g.id);
    // Keep the paid session and its invoice in one synchronous ledger snapshot.
    // A second RPC after returning a resumable link could race a settlement.
    if (withReceipt===true) state.invoiceReceipt=receipt(user);
    const review = !!g.frozen || !!(k && k.state !== 'ready') ||
      !!s.get('SELECT 1 FROM monthly_retry WHERE grantId=? AND attempts>=8',g.id);
    const offer = s.catalog.read(g.revision).plans.find(p => p.id === g.plan);
    const models = ai ? enabledModels(s,offer.models,s.availableModels()) : [];
    const imageModels = s.monthlyChat ? s.imageModels(models) : [];
    let allowed = false;
    try { allowed = s.active(owner).id === g.id; } catch {}
    const ready = !!(allowed && c?.subscription && !review && k?.state === 'ready' &&
      (credits ? credits.ready(owner) : k.cap === g.credits) &&
      acceptedTerms(s,owner) && models.length && account?.config.owners.includes(owner));
    const win = windowsFor(s,g).find(w => w.fixed);
    const upgradePending = !!upgrading;
    const reconciling = !!g.pending || upgradePending;
    const creditAvailable = !!(ready && !reconciling && credits?.spendable(owner));
    const cancellationPending = !!c?.subscription && payments.cancellationPending(c);
    const target = plans.get(planId);
    if (target && target.amount>offer.amount && ready && !review && !reconciling &&
        !c.nextPlan && !c.scheduledAction && !cancellationPending && c.state==='active' &&
        c.subscription && c.renew===1 && c.orderId===g.orderId && c.nextAt===g.end) {
      try {
        const {credit,amount,list}=upgradePrice(g,offer,target,Date.now());
        state.estimate={from:g.plan,target:planId,amount,credit,list};
      } catch {}
    }
    const unavailable=upgradePending&&(!ready||review||state.retryAfter>0||cancellationPending||!!g.pending);
    const restrictions=unavailable?{allowedTiers:[]}:manager.restrictions(owner,c,verifiedRequest);
    const resumeUpgrade=upgradePending && !g.pending && ready && !review && !state.retryAfter &&
      !cancellationPending && restrictions?.allowedTiers.length===1 && restrictions.allowedTiers[0];
    return {...state,management:unavailable?{waiting:true}:manager.selection(owner,planId,false,verifiedRequest),ready,review,upgradePending,cancellationPending,
      ...restrictions,...(resumeUpgrade && {resumeUpgrade}),
      reconciling,settling:reconciling,receiptReview:!!g.pending && jobs.receiptReview(g),
      attachments:ready && !!s.monthlyChat,images:ready && !!imageModels.length,imageModels:ready ? imageModels : [],
      models:ready ? models : [], defaultModel:ready ? (paidDefault(models) ?? models[0]) : undefined,
      next:win?.nextAt, remaining:ready ? 100*win.remaining/win.limit : null,
      ...(creditAvailable && {creditAvailable:true}),
      exhausted:!!(ready && !reconciling && !creditAvailable && win.remaining === 0)};
  }

  async function draft(user,input,onDelta) {
    const owner = verified(user);
    check(ai && typeof input?.text === 'string' && input.text.trim() && input.text.length <= 1000 &&
      typeof input.id === 'string' && typeof input.model === 'string' && (s.monthlyChat || (input.model !== smartAuto && input.attachments === undefined)),'invalid_draft');
    const history = input.history ?? [];
    checkHistory(history);
    const current = await status(user);
    check(current.ready && current.models.includes(input.model),'inactive');
    check(!current.upgradePending,'upgrade_pending');
    const grant = s.active(owner);
    // The displayed grant may have changed on another device between the
    // status read, model preparation and dispatch. Never spend its replacement.
    check(input.chatScope && current.periodTag === periodTag(grant.id) &&
      input.chatScope === chatBinding(input.chatVia,owner,current.periodTag),'period_changed');
    const recheck = s.monthlyChat && credits?.pin?.(owner);
    const authorize = async () => {
      if (recheck) await recheck();
      check(verified(user) === owner && s.active(owner).id === grant.id && acceptedTerms(s,owner) &&
        s.get("SELECT 1 FROM ai_keys WHERE grantId=? AND state='ready'",grant.id),'period_changed');
    };
    if (s.monthlyChat) {
      await wake(Date.now()+60000);
      try {
        const result = await ai.draft(owner,{id:input.id,model:input.model,text:input.text,
          task:'ask',history,attachments:input.attachments},authorize,onDelta);
        return {reply:result.reply,settling:!!result.pending,...replyInfo(result)};
      } finally { await wake(Date.now()+8000); }
    }
    // Work chat uses a server-generated request ID. Pin the task to the caller's
    // per-turn UUID so retrying the same message cannot incur another generation.
    const context = [];
    let text = input.text;
    for (let i=history.length-1;i>=0 && context.length<8;i--) {
      const {question,answer} = history[i];
      const next = JSON.stringify({previous:[{question,answer},...context],question:input.text});
      if (Buffer.byteLength(next) > 6000) break;
      context.unshift({question,answer});
      text = next;
    }
    await wake(Date.now()+60000);
    try {
      const result = await ai.work(owner,{kind:'chat',operation:'step',period:grant.id,
        task:input.id,step:0,model:input.model,text},authorize,onDelta,{
          reserve() {
            check(!s.get("SELECT 1 FROM requests WHERE owner=? AND id=? COLLATE NOCASE",owner,input.id),'duplicate_request');
          },
        });
      return {reply:result.reply,settling:!!result.pending,...replyInfo(result),historyTruncated:context.length < history.length};
    } finally { await wake(Date.now()+8000); }
  }
  async function tick() {
    const monthlyAt = await jobs.tick();
    if (!credits) return monthlyAt;
    const creditAt = await credits.tick();
    const first = Math.min(...[monthlyAt,creditAt].filter(Number.isSafeInteger));
    return Number.isFinite(first) ? Math.max(Date.now()+500,first) : null;
  }
  return {checkout,status,manage,draft,hook,receipt,tick,
    creditStatus:credits?.creditStatus ?? (async user => { verified(user);return closedCredit(); }),
    creditCheckout:credits?.creditCheckout ?? (async () => { throw Error('credit_closed'); })};
}
