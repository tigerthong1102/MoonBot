import { requireState as check } from '../../apps/ai-pilot/commercial/periods.mjs';
import { acceptedTerms } from '../../apps/ai-pilot/commercial/managed-terms.mjs';
import { openRouter } from '../../apps/ai-pilot/commercial/inference.mjs';
import { digest } from '../../apps/ai-pilot/ledger-digest.mjs';
import { installCreditCap } from './credit-cap.mjs';
import { creditDodo } from './credit-dodo.mjs';
import { creditLots,creditOrderId,productMatches } from './credit-lots.mjs';

export const closedCredit = () => ({revision:'extra-v2',offer:false,active:false,available:false,pending:false});

export function monthlyCredits(s, {env,merchant,router,extraProduct,account,payments,verifier,verified,
  http,dispatch,wake,retryAfter,status}) {
  const saved = s.get("SELECT 1 FROM sqlite_master WHERE name='credit_orders'") &&
    s.get('SELECT product FROM credit_orders ORDER BY created DESC LIMIT 1')?.product;
  const valid = id => typeof id === 'string' && /^pdt_[\w-]{1,124}$/.test(id) &&
    ![env.PASS_PRODUCT,env.PRO_PRODUCT,...Object.values(merchant.dodo.products)].includes(id);
  const product = valid(extraProduct) ? extraProduct : saved;
  if (!valid(product)) return;
  const enabled = () => env.MONTHLY_CREDITS === 'open' && product === extraProduct && !!account && !!s.monthlyChat;
  s.db.exec(`CREATE TABLE IF NOT EXISTS credit_cap_jobs(
    owner TEXT PRIMARY KEY, nextAt INTEGER NOT NULL, attempts INTEGER NOT NULL, revision INTEGER NOT NULL)`);
  function changed(owner) {
    s.run(`INSERT INTO credit_cap_jobs VALUES(?,?,0,1) ON CONFLICT(owner) DO UPDATE
      SET nextAt=excluded.nextAt,attempts=0,revision=revision+1`,owner,Date.now());
  }
  const api = creditDodo(s,{verifier,product,env,dispatch,authorize});
  const lots = creditLots(s,{api,product,wake,available,changed});
  const routerRequest = openRouter(http);
  // Keep receipt and hold processing available even if AI cannot start.
  const cap = account ? installCreditCap(s,{enabled,router,lots,
    api:(path,body,method) => routerRequest(path,env.MONTHLY_OR_MANAGER,body,method)})
    : {ready:() => false, sync:async () => false};
  function active(owner) {
    const g = s.current(owner), c = s.contract(owner);
    return !!(g && c?.subscription && g.orderId === c.orderId && c.state === 'active' && !c.retired &&
      c.phase === 'paid' && c.currency === 'USD' && !g.frozen && g.payment && g.state === 'active' &&
      g.start <= Date.now() && Date.now() < g.end && acceptedTerms(s,owner) &&
      account?.config.owners.includes(owner) && owner !== merchant.admin);
  }
  function authorize(owner) {
    check(enabled() && active(owner) && account.config.owners.canCheckout(owner) &&
      !retryAfter() && cap.ready(owner),'credit_unavailable');
    s.ledger.requireOpen(owner);
    check(!s.get("SELECT 1 FROM credit_orders WHERE owner=? AND state='review'",owner),'credit_unavailable');
    const g = s.active(owner);
    check(!g.pending && !g.ceiling && !payments.upgradePending(s.contract(owner)), 'credit_unavailable');
    for (const key of ['checkout','inference','provision']) s.enabled(key,owner);
  }
  function checkoutGuard(owner) {
    const current = cap.pin(owner);
    return async () => {
      await current();
      const renewal = s.funding.refreshExpired();
      if (renewal) {
        await renewal;
        await current();
      }
    };
  }
  function available(owner,cents) {
    authorize(owner);
    const funds = s.funding.snapshot();
    return Number.isSafeInteger(cents) && cents >= 1000 && Number.isSafeInteger(cents*8000) &&
      !s.funding.pending() && funds.status === 'funded' && funds.shortfall === 0 &&
      Number.isSafeInteger(funds.headroom) && funds.headroom >= cents*8000;
  }
  async function sync(owner) {
    if (!active(owner)) return false;
    return cap.ready(owner) || await cap.sync(owner);
  }
  async function flush(owner) {
    const job = s.get('SELECT * FROM credit_cap_jobs WHERE owner=? AND nextAt<=?',owner,Date.now());
    if (!job) return;
    const ok = await sync(owner);
    const expires = s.get('SELECT min(end) at FROM credit_lots WHERE owner=? AND end>? AND spent<credits AND frozen=0',
      owner,Date.now()).at;
    // The cap records rejected dispatches itself. Waiting for its deadline must
    // not consume the job's failure budget or postpone a lot or grant expiry.
    const grant = !ok && account && s.current(owner);
    const cooldown = grant && s.get(`SELECT retryAt FROM credit_caps WHERE grantId=? AND owner=?
      AND requested IS NULL AND dispatched=0 AND retryAt>?`,grant.id,owner,Date.now());
    if (cooldown) {
      s.run('UPDATE credit_cap_jobs SET nextAt=? WHERE owner=? AND revision=?',
        Math.min(cooldown.retryAt,grant.end,expires ?? grant.end),owner,job.revision);
    } else if (!ok && job.attempts < 8) {
      const delay = Math.min(3600000,15000 * 2 ** job.attempts);
      s.run('UPDATE credit_cap_jobs SET nextAt=?,attempts=attempts+1 WHERE owner=? AND revision=?',
        Date.now()+delay,owner,job.revision);
    } else if (expires != null) {
      s.run('UPDATE credit_cap_jobs SET nextAt=?,attempts=0 WHERE owner=? AND revision=?',expires,owner,job.revision);
    } else s.run('DELETE FROM credit_cap_jobs WHERE owner=? AND revision=?',owner,job.revision);
  }
  function spendable(owner) {
    return enabled() && active(owner) && cap.ready(owner) && s.creditSpend.available(s.active(owner)) > 0;
  }
  const latest = owner => s.get('SELECT id FROM credit_orders WHERE owner=? ORDER BY rowid DESC LIMIT 1',owner)?.id;
  const quoteScope = (owner,cents,id,resume) => digest(JSON.stringify(['extra-v2',owner,cents,id,!!resume]));
  async function creditStatus(user,cents = 1000) {
    const owner = verified(user);
    s.ledger.requireOpen(owner);
    const out = closedCredit();
    if (active(owner)) {
      const view = await status(user);
      out.active = active(owner);
      if (view.ready && !view.reconciling && !view.receiptReview && !view.review) {
        out.available = spendable(owner);
        if (enabled() && !retryAfter()) {
          try {
            const recheck = checkoutGuard(owner);
            await payments.refreshOffers();
            await recheck();
            if (lots.summary(owner).pending) {
              authorize(owner);
              s.funding.requireCoverage('checkout');
              const resume = lots.resume(user);
              if (resume) Object.assign(out,{resume:true,resumeCents:resume.cents,
                creditScope:quoteScope(owner,resume.cents,resume.id,true)});
            } else if (available(owner,cents)) {
              const before = latest(owner);
              productMatches(await api.product(product),product,api.businessId);
              await recheck();
              out.offer = before === latest(owner) && available(owner,cents);
              if (out.offer) out.creditScope = quoteScope(owner,cents,before,false);
            }
          } catch { out.offer=false; }
        }
      }
    }
    const value = lots.summary(owner);
    out.pending = value.pending;
    if (value.review) out.review = true;
    if (value.lots.length) out.lots = value.lots.map(l => {
      const points = Math.floor(10000*l.available/l.credits);
      return {end:l.end,percent:points/100,...(points===0 && l.available>0 && {belowBasisPoint:true})};
    });
    if (retryAfter()) out.retryAfter = retryAfter();
    return out;
  }
  async function creditCheckout(user,input) {
    const owner = verified(user);
    check(input?.email === user.email && (input.resume === true ||
      ((input.resume === undefined || input.resume === false) && input.agree === true && input.revision === 'extra-v2')) &&
      Number.isSafeInteger(input.cents) && input.cents >= 1000 && Number.isSafeInteger(input.cents*8000),'credit_confirmation');
    check(enabled() && active(owner),'credit_unavailable');
    if (retryAfter()) return {retryAfter:retryAfter()};
    // Bind the decision before the first await. A pending order may settle
    // while checking the account, but must never turn a retry into a sale.
    const pending = s.get("SELECT id FROM credit_orders WHERE owner=? AND state='pending'",owner);
    const startOrder = latest(owner);
    const unchanged = () => startOrder === latest(owner);
    // A fresh offer expires after another purchase. A resume must still refer
    // to the exact order shown, even if the next order has the same amount.
    if (input.resume || !pending) {
      const id = input.resume ? pending?.id : startOrder;
      check((!input.resume || id) && input.creditScope === quoteScope(owner,input.cents,id,input.resume),'credit_unavailable');
    }
    if (pending && input.resume !== true &&
        (typeof input.request !== 'string' || pending.id !== creditOrderId(owner,input.request))) return {pending:true};
    try {
      check((await status(user)).ready,'credit_unavailable');
      authorize(owner);
      const recheck = checkoutGuard(owner);
      if (input.resume === true || pending) {
        const prior = lots.resume(user,input.cents);
        if (!prior && input.resume !== true) return {pending:true};
        check(prior && prior.id === pending?.id,'credit_unavailable');
        await payments.refreshOffers();
        const result = await lots.reconcile(prior.id);
        if (result.retryAfter) return {retryAfter:result.retryAfter};
        if (lots.resume(user,input.cents)?.id !== prior.id) return {pending:true};
        await recheck();
        if (lots.resume(user,input.cents)?.id !== prior.id) return {pending:true};
        authorize(owner);
        s.funding.requireCoverage('checkout');
        return {url:prior.url};
      }
      if (!unchanged()) return {pending:true};
      await payments.preflight(undefined,owner,'checkout');
      await recheck();
      check(available(owner,input.cents),'credit_funding');
      await wake(Date.now()+30000);
      await recheck();
      authorize(owner);
      if (!unchanged()) return {pending:true};
      const result = await lots.checkout(user,input,unchanged,recheck);
      if (result.retryAfter) return {retryAfter:result.retryAfter};
      if (lots.resume(user,input.cents)?.id !== result.id) return {pending:true};
      await recheck();
      if (lots.resume(user,input.cents)?.id !== result.id) return {pending:true};
      authorize(owner);
      s.funding.requireCoverage('checkout');
      return {url:result.url};
    } catch (error) {
      if (retryAfter()) return {retryAfter:retryAfter()};
      if (error.message === 'credit_pending' || lots.summary(owner).review && lots.summary(owner).pending)
        return {pending:true};
      throw error;
    }
  }
  async function hook(event) {
    if (!await lots.hook(event)) return false;
    await wake(Date.now()+500);
    const row = s.get('SELECT owner FROM credit_orders WHERE payment=?',event.data.payment_id);
    if (row) await flush(row.owner);
    return true;
  }
  async function tick() {
    const at = await lots.tick();
    const jobs = s.all('SELECT owner FROM credit_cap_jobs WHERE nextAt<=? ORDER BY nextAt LIMIT 4',Date.now());
    for (const row of jobs) await flush(row.owner);
    const next = s.get('SELECT min(nextAt) at FROM credit_cap_jobs').at;
    return next == null ? at : at == null ? next : Math.min(next,at);
  }
  return {creditStatus,creditCheckout,hook,tick,sync,ready:cap.ready,pin:cap.pin,spendable,ownsPayment:lots.ownsPayment,verifiedPayment:lots.verifiedPayment};
}
