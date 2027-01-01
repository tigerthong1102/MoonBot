import { digest } from '../../apps/ai-pilot/ledger.mjs';
import { requireState as check } from '../../apps/ai-pilot/commercial/periods.mjs';
import { commercialPlans } from '../../apps/ai-pilot/commercial/catalog.mjs';
import { acceptedTerms, managedTermsRevision } from '../../apps/ai-pilot/commercial/managed-terms.mjs';

const prices = new Map(commercialPlans.map(plan => [plan.id,plan.amount]));

export function verifyPlanWrite(env,merchant,path,init) {
  check(env.MONTHLY_PLAN_CHANGES === 'enabled','monthly_closed');
  const method = init.method;
  const body = init.body ? JSON.parse(init.body) : {};
  const sub = /^\/subscriptions\/sub_[\w-]+(.*)$/.exec(path);
  const key = init.headers['Idempotency-Key'];
  if (method === 'PATCH' && sub?.[1] === '')
    return check(key && body.cancel_at_next_billing_date === true && Object.keys(body).length === 1,'monthly_cancel');
  if (method === 'DELETE')
    return check(key && sub?.[1] === '/change-plan/scheduled' && !init.body,'monthly_keep');
  check(method === 'POST','monthly_closed');
  const products = Object.values(merchant.dodo.products);
  if (sub && ['/change-plan','/change-plan/preview'].includes(sub[1])) {
    const immediate = body.effective_at === 'immediately';
    return check((key || sub[1] === '/change-plan/preview') && body.quantity === 1 &&
      products.includes(body.product_id) && body.proration_billing_mode === 'full_immediately' &&
      body.on_payment_failure === 'prevent_change' && (immediate ?
        env.MONTHLY_ENROLL === 'open' && body.metadata?.upgrade && body.metadata.order :
        body.effective_at === 'next_billing_date' && !body.discount_codes),'monthly_change');
  }
  check(env.MONTHLY_ENROLL === 'open' && key,'monthly_closed');
  if (path === '/discounts') {
    return check(body.type === 'flat' && body.amount > 0 && body.usage_limit === 1 &&
      body.customer_eligibility === 'specific' && body.per_customer_usage_limit === 1 &&
      body.subscription_cycles === 1 && body.metadata?.upgrade && body.restricted_to?.length === 1 &&
      products.includes(body.restricted_to[0]),'monthly_credit');
  }
  check(/^\/discounts\/[\w-]+\/customers$/.test(path) && body.customer_ids?.length === 1 &&
    /^cus_[\w-]+$/.test(body.customer_ids[0]),'monthly_closed');
}

export function planManager(s,env,payments,account,wake,verified,credits) {
  const creditReady=credits?.ready;
  function selection(owner,target,forSubmit=false) {
    if (env.MONTHLY_PLAN_CHANGES !== 'enabled' || !prices.has(target)) return;
    const c=s.contract(owner), g=s.current(owner);
    if (!c?.subscription || !g || c.orderId!==g.orderId || c.state!=='active' ||
        !c.renew || c.nextAt!==g.end || !prices.has(g.plan)) return;
    // A payment hold blocks new plan changes, but not stopping renewal.
    // An existing scheduled switch must first be removed with separate consent.
    if (g.frozen && target!==g.plan) return;
    if (payments.upgradePending(c)) return {waiting:true};
    let recovery;
    if (payments.changePending(c)) {
      recovery=s.get(`SELECT x.request,x.changeId,x.plan,x.product,e.nextAt FROM hosted_plan_changes x
        JOIN hosted_events e ON e.id='change:'||x.request AND e.kind='subscription'
        WHERE x.orderId=? AND x.grantId=? AND e.state='review' AND 'dodo:'||e.resource=?`,
        c.orderId,g.id,c.subscription);
      if (!recovery || (recovery.changeId ?
          target!==g.plan || c.nextPlan!==recovery.plan :
          c.nextPlan || target!==(g.frozen?g.plan:recovery.plan) || prices.get(recovery.plan)>=prices.get(g.plan))) return {waiting:true};
    }
    if (payments.cancellationPending(c)) {
      // The original intent remains locked to this grant. Only a fresh cancel
      // confirmation can ask the provider again, under the original key.
      if (target!==g.plan || c.nextPlan || !s.get(`SELECT 1 FROM hosted_cancellations x
        JOIN hosted_events e ON e.id='cancel:'||x.request
        WHERE x.orderId=? AND x.grantId=? AND e.state='review'`,c.orderId,g.id)) return {waiting:true};
    }
    const action=c.nextPlan ? 'keep' : target===g.plan ? 'cancel' :
      prices.get(target)>prices.get(g.plan) ? 'upgrade' : 'change';
    if (action==='keep' && target!==g.plan) return;
    if (action==='upgrade') {
      if (env.MONTHLY_ENROLL!=='open' || !account?.config.owners.canCheckout(owner) ||
          g.pending || !acceptedTerms(s,owner) || g.start>=Date.now() || g.end<=Date.now()+60000 ||
          !(creditReady ? creditReady(owner) :
            s.get("SELECT 1 FROM ai_keys WHERE grantId=? AND state='ready' AND cap=?",g.id,g.credits))) return;
      try {
        for (const scope of ['checkout','provision','inference']) s.enabled(scope,owner);
      } catch { return; }
    }
    // Each review follows another readback cycle. Neither the initial confirmation
    // nor a previously submitted recovery can authorize the next attempt.
    const context=[owner,c.orderId,c.updated,g.id,g.end,g.plan,c.nextPlan,target,action];
    if (g.frozen) context.push('frozen');
    if (recovery) context.push(recovery.request,recovery.changeId,recovery.product,recovery.nextAt);
    const scope=digest(JSON.stringify(context));
    return {action,scope,from:g.plan,target,ends:g.end,cents:prices.get(target),scheduled:c.nextPlan??null,
      ...(forSubmit && g.frozen && {confirmedFrozenGrant:g.id}),
      ...(forSubmit && recovery && {confirmedChange:recovery.request})};
  }

  async function manage(user,input) {
    const owner=verified(user);
    s.ledger.requireOpen(owner);
    // A quote can outlive the proof for a key carrying additional credit.
    // Pin before the first await. Never renew a proof for a different grant,
    // or make servicing a cancellation depend on the AI provider.
    let recheck;
    if (credits && (input.action==='quote' || input.action==='upgrade') &&
        input.email===user.email && input.revision===managedTermsRevision &&
        input.cents===prices.get(input.plan) && prices.get(input.plan)>prices.get(s.current(owner)?.plan)) {
      recheck=credits.pin(owner);
      await recheck();
      s.ledger.requireOpen(owner);
    }
    const current=selection(owner,input.plan,true);
    check(current?.scope && input.scope===current.scope && input.cents===current.cents &&
      input.email===user.email && input.revision===managedTermsRevision,'subscription_changed');
    const authorize=async()=>{
      if (recheck) {
        await recheck();
        const renewal=input.action==='upgrade' && s.funding.refreshExpired();
        if (renewal) {
          await renewal;
          await recheck();
        }
      }
      s.ledger.requireOpen(owner);
      check(selection(owner,input.plan)?.scope===current.scope,'subscription_changed');
      return {...user,confirmedChange:current.confirmedChange,confirmedFrozenGrant:current.confirmedFrozenGrant};
    };
    const action=current.action;
    if (input.action==='quote' && action==='upgrade') {
      const q=await payments.upgradeQuote(owner,input.plan,authorize,1);
      await authorize();
      return {quote:q.request,amount:q.amount,credit:q.credit,tax:q.tax,total:q.total,
        expiresAt:q.expiresAt,nextAt:q.nextAt};
    }
    check(input.action===action && input.agree===true,'confirmation');
    if (action==='upgrade') check(typeof input.quote==='string' && Number.isSafeInteger(input.total) &&
      input.total>0,'upgrade_quote_changed');
    await wake(Date.now()+30000);
    try {
      await payments.manage(owner,action,input.plan,authorize,1,{quote:input.quote,total:input.total});
    } finally { await wake(Date.now()+1000); }
    return {submitted:true};
  }
  // Derive the single permitted recovery from the same decision as the
  // confirmation page. A scheduled change, pending write and review can
  // require different targets even on the same active subscription.
  function restrictions(owner,c) {
    if (!c?.subscription || !(c.nextPlan || payments.changePending(c) ||
        payments.cancellationPending(c) || payments.upgradePending(c))) return;
    const targets=[...prices.keys()].filter(id=>selection(owner,id)?.action);
    return {allowedTiers:targets.length===1?targets:[]};
  }
  return {selection,manage,restrictions};
}
