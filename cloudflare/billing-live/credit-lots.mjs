import {digest} from '../../apps/ai-pilot/ledger-digest.mjs';
import {dodoHoldEvent} from '../../apps/ai-pilot/commercial/dodo.mjs';
import {expiresAt} from './credit-policy.mjs';

const revision = 'extra-v2';
export function creditOrderId(owner,request){
  return 'extra_'+digest(JSON.stringify([owner,request.toLowerCase()]));
}
const hour = 3600000;
const awaitingNotice = 2;
const unboundNotice = 'EXISTS (SELECT 1 FROM credit_notices WHERE orderId IS NULL AND observed>=credit_orders.created)';
const scheduled = `FROM credit_orders WHERE state='pending' AND (manual<>${awaitingNotice} OR NOT ${unboundNotice})`;
const destination = 'https://checkout.dodopayments.com/session/';
const mail = email => typeof email === 'string' && digest(email.trim().toLowerCase());
const validPayment = id => typeof id === 'string' && /^pay_[\w-]{1,124}$/.test(id);
const validSession = id => typeof id === 'string' && /^cks_[\w-]{1,124}$/.test(id);
function check(ok, reason = 'credit_review') { if (!ok) throw Error(reason); }

function instant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return null;
  const time = Date.parse(value), day = value.slice(0,10);
  return Number.isSafeInteger(time) && time > 0 && new Date(day).toISOString().startsWith(day) ? time : null;
}

export function productMatches(p, product, business) {
  const price = p.price;
  check(p.product_id === product && p.business_id === business && !p.is_archived && p.is_recurring === false &&
    p.metadata?.kind === 'extra' && p.metadata.version === revision && price?.type === 'one_time_price' &&
    price.price === 1000 && price.currency === 'USD' && price.pay_what_you_want === true &&
    !price.tax_inclusive && !price.purchasing_power_parity && !price.discount, 'credit_product');
}

function receipt(o, p, business, payment, expected = 'succeeded') {
  const item = p.product_cart?.[0], tax = p.tax ?? 0;
  check(p.business_id === business && p.payment_id === payment && p.status === expected &&
    validSession(p.checkout_session_id) && (!o.session || p.checkout_session_id === o.session) &&
    p.metadata?.kind === 'extra' && p.metadata.order === o.id && p.metadata.version === o.revision &&
    mail(p.customer?.email) === o.mail && p.currency === 'USD' && Number.isSafeInteger(tax) && tax >= 0 &&
    Number.isSafeInteger(p.total_amount) && p.total_amount - tax === o.cents &&
    p.charge_type == null && !p.subscription_id && !p.is_multi_subscription && !p.subscription_ids?.length &&
    !p.includes_usage && !p.is_update_payment_method && !p.service_periods?.length &&
    Array.isArray(p.product_cart) && p.product_cart.length === 1 && item?.product_id === o.product &&
    item.quantity === 1 && !item.addons?.length && Array.isArray(p.refunds) && Array.isArray(p.disputes), 'credit_receipt');
  return tax;
}

const adjusted = p => !!(p.refund_status || p.refunds.length || p.disputes.length);

export function creditLots(s, {api, product, now = Date.now, wake, available, changed}) {
  check(api.environment === 'live' && typeof api.businessId === 'string' && !!api.businessId &&
    typeof product === 'string' && /^pdt_[\w-]{1,124}$/.test(product), 'credit_config');
  const {get, run, all} = s;
  const tx = fn => s.tx ? s.tx(fn) : s.ledger.tx(fn);
  tx(() => {
    s.db.exec(`
      CREATE TABLE IF NOT EXISTS credit_config(id INTEGER PRIMARY KEY CHECK(id=1),business TEXT NOT NULL,untilMs INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS credit_orders(
        id TEXT PRIMARY KEY,owner TEXT NOT NULL,mail TEXT NOT NULL,cents INTEGER NOT NULL,credits INTEGER NOT NULL,
        product TEXT NOT NULL,revision TEXT NOT NULL,created INTEGER NOT NULL,session TEXT UNIQUE,url TEXT,
        payment TEXT UNIQUE,tax INTEGER,state TEXT NOT NULL DEFAULT 'pending',
        nextAt INTEGER,attempts INTEGER NOT NULL DEFAULT 0,manual INTEGER NOT NULL DEFAULT 0,
        sawPayment INTEGER NOT NULL DEFAULT 0,dispatched INTEGER);
      CREATE UNIQUE INDEX IF NOT EXISTS credit_pending ON credit_orders(owner) WHERE state='pending';
      CREATE INDEX IF NOT EXISTS credit_due ON credit_orders(nextAt) WHERE state='pending';
      CREATE TABLE IF NOT EXISTS credit_attempts(
        orderId TEXT PRIMARY KEY REFERENCES credit_orders(id),payment TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS credit_checkout_deadlines(
        orderId TEXT PRIMARY KEY REFERENCES credit_orders(id),earliest INTEGER NOT NULL,latest INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS credit_lots(
        id TEXT PRIMARY KEY REFERENCES credit_orders(id),owner TEXT NOT NULL,payment TEXT UNIQUE NOT NULL,
        start INTEGER NOT NULL,end INTEGER NOT NULL,credits INTEGER NOT NULL,
        spent INTEGER NOT NULL DEFAULT 0,frozen INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS credit_expiry ON credit_lots(owner,end,start,id);
      CREATE TABLE IF NOT EXISTS credit_notices(
        payment TEXT PRIMARY KEY,orderId TEXT,observed INTEGER NOT NULL,successAt INTEGER,held INTEGER NOT NULL,
        nextAt INTEGER,attempts INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS credit_notices_order ON credit_notices(orderId);
    `);
    run('INSERT OR IGNORE INTO credit_config VALUES(1,?,0)',api.businessId);
    check(get('SELECT business FROM credit_config WHERE id=1').business === api.businessId,'credit_merchant');
  });
  const order = id => get('SELECT * FROM credit_orders WHERE id=?',id);
  const notice = pid => get('SELECT * FROM credit_notices WHERE payment=?',pid);
  const openUntil = id => get('SELECT latest FROM credit_checkout_deadlines WHERE orderId=? AND latest>?',id,now())?.latest;
  const sharedCooldown = !!get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='monthly_dodo_wait'");
  const until = () => Math.max(get('SELECT untilMs FROM credit_config WHERE id=1').untilMs,
    sharedCooldown ? get('SELECT untilMs FROM monthly_dodo_wait WHERE id=1')?.untilMs ?? 0 : 0);
  const retry = () => Math.max(0,Math.ceil((until()-now())/1000));
  const wait = error => {
    if (error?.status !== 429) return false;
    const at = Number.isSafeInteger(error.retryAt) && error.retryAt > now() ? error.retryAt : now()+60000;
    run('UPDATE credit_config SET untilMs=max(untilMs,?) WHERE id=1',at);
    return true;
  };
  const next = () => {
    const at = get(`SELECT min(nextAt) AS at FROM (
      SELECT nextAt ${scheduled}
      UNION ALL SELECT nextAt FROM credit_notices WHERE orderId IS NULL)`).at;
    return at == null ? null : Math.max(until(),at);
  };
  async function schedule() {
    const at = next();
    if (at !== null) await wake?.(at);
  }
  function freeze(id,pid) {
    run("UPDATE credit_orders SET state='review',url=NULL,nextAt=NULL WHERE id=? AND payment=?",id,pid);
    if (run('UPDATE credit_lots SET frozen=1 WHERE id=? AND payment=? AND frozen=0',id,pid).changes)
      changed?.(order(id).owner);
  }

  function resume(user,cents) {
    if (user?.emailVerified !== true || typeof user.id !== 'string' || !mail(user.email) || retry()) return;
    const o = get("SELECT * FROM credit_orders WHERE owner=? AND state='pending'",user.id);
    if (!o || o.mail !== mail(user.email) || o.product !== product || o.revision !== revision ||
        (cents !== undefined && cents !== o.cents) || !Number.isSafeInteger(o.cents) || o.cents < 1000 ||
        !Number.isSafeInteger(o.credits) || o.credits !== o.cents * 8000 ||
        o.manual || o.sawPayment || o.payment || !validSession(o.session) || o.url !== destination+o.session ||
        o.created > now() || now()-o.created >= 23*hour ||
        get('SELECT 1 FROM credit_checkout_deadlines WHERE orderId=? AND earliest<=?',o.id,now()) ||
        get('SELECT 1 FROM credit_notices WHERE orderId=? OR (orderId IS NULL AND observed>=?)',o.id,o.created)) return;
    return {id:o.id,url:o.url,cents:o.cents};
  }

  async function checkout(user, input, current = () => true, refreshProof) {
    const {email, cents, request} = input ?? {};
    check(user?.emailVerified === true && typeof user.id === 'string' && /^[\w-]{1,128}$/.test(user.id) &&
      email === user.email && typeof email === 'string' && email.length <= 320 && /^[^\s@]+@[^\s@]+$/.test(email) &&
      input.agree === true && input.revision === revision && typeof request === 'string' &&
      /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(request),'credit_identity');
    check(Number.isSafeInteger(cents) && cents >= 1000 && Number.isSafeInteger(cents * 8000),'credit_amount');
    check(typeof available === 'function' && ['product','creditCheckout','checkoutStatus','payment']
      .every(name => typeof api[name] === 'function'),'credit_config');
    const credits = cents * 8000;
    const owner = user.id, id = creditOrderId(owner,request);
    function prior() {
      const o = order(id);
      if (!o) return;
      check(o.owner === owner && o.mail === mail(email) && o.cents === cents && o.product === product &&
        o.revision === revision && o.credits === credits,'credit_conflict');
      check(resume(user,cents)?.id === id,'credit_pending');
      return {id,url:o.url};
    }
    if (retry()) return {retryAfter:retry()};
    // A retried request is also a resume. The webhook may not have arrived
    // yet, so read back the hosted session before returning its URL.
    async function recheck(existing) {
      const result = await reconcile(existing.id);
      if (result.retryAfter) return {retryAfter:result.retryAfter};
      check(resume(user,cents)?.id === existing.id,'credit_pending');
      return existing;
    }
    const existing = prior();
    if (existing) return recheck(existing);
    check(!get("SELECT 1 FROM credit_orders WHERE owner=? AND state='pending'",owner),'credit_pending');
    try {
      productMatches(await api.product(product),product,api.businessId);
    } catch (error) {
      if (wait(error)) return {retryAfter:retry()};
      throw error;
    }
    if (refreshProof) await refreshProof();
    const resumed = tx(() => {
      if (retry()) return {retryAfter:retry()};
      const same = prior();
      if (same) return same;
      check(!get("SELECT 1 FROM credit_orders WHERE owner=? AND state='pending'",owner),'credit_pending');
      check(current(),'credit_pending');
      check(available(owner,cents) === true,'credit_funding');
      run(`INSERT INTO credit_orders(id,owner,mail,cents,credits,product,revision,created,nextAt)
        VALUES(?,?,?,?,?,?,?,?,?)`,id,owner,mail(email),cents,credits,product,revision,now(),now()+60000);
    });
    if (resumed) return recheck(resumed);
    // A committed intent may have reached Dodo even if no HTTP response reached the Worker.
    try {
      const session = await api.creditCheckout({productId:product,amount:cents,email,
        metadata:{order:id,kind:'extra',version:revision},idempotencyKey:id,returnUrl:'https://app.startupbot.ai/billing/return'});
      check(validSession(session.id) && session.url === destination+session.id,'credit_destination');
      check(run(`UPDATE credit_orders SET session=?,url=?,nextAt=? WHERE id=? AND state='pending'
        AND session IS NULL AND payment IS NULL`,session.id,session.url,now()+15000,id).changes === 1,'credit_pending');
      return {id,url:session.url};
    } catch (error) {
      run("UPDATE credit_orders SET manual=1,nextAt=NULL WHERE id=? AND state='pending' AND session IS NULL AND payment IS NULL",id);
      if (wait(error)) return {retryAfter:retry()};
      throw error;
    } finally { await schedule(); }
  }

  function result(o) {
    const lot = get('SELECT * FROM credit_lots WHERE id=?',o.id);
    if (o.state === 'paid' && lot && !lot.frozen)
      return {paid:true,credits:lot.credits,expiresAt:lot.end};
    return {paid:false,...(o.state === 'expired' && {expired:true}),
      ...((o.state === 'review' || o.manual) && {review:true})};
  }
  function apply(id,p,pid) {
    return tx(() => {
      const o = order(id), n = notice(pid);
      const tax = receipt(o,p,api.businessId,pid);
      check((!o.payment || o.payment === pid) && (!n?.orderId || n.orderId === id),'credit_conflict');
      const held = n?.held || adjusted(p);
      if (o.state !== 'pending') {
        if (o.state === 'paid' && held) freeze(id,pid);
        return result(order(id));
      }
      run('UPDATE credit_orders SET payment=?,session=?,url=NULL,tax=? WHERE id=?',pid,p.checkout_session_id,tax,id);
      if (n) run('UPDATE credit_notices SET orderId=?,nextAt=NULL WHERE payment=?',id,pid);
      if (held) {
        freeze(id,pid);
        return {paid:false,review:true};
      }
      // A checkout creation time and the local reconciliation time are not the payment time.
      const stamp = p.paid_at ?? p.succeeded_at ?? p.settled_at;
      const start = stamp == null ? n?.successAt : instant(stamp);
      if (!start || start < o.created - 60000 || start > now()) return {paid:false};
      const end = expiresAt(start,12);
      run('INSERT INTO credit_lots(id,owner,payment,start,end,credits) VALUES(?,?,?,?,?,?)',id,o.owner,pid,start,end,o.credits);
      run("UPDATE credit_orders SET state='paid',nextAt=NULL,manual=0 WHERE id=?",id);
      changed?.(o.owner);
      return {paid:true,credits:o.credits,expiresAt:end};
    });
  }

  function retainContradiction(id,pid,p) {
    return tx(() => {
      const o = order(id), n = notice(pid);
      check((!o.payment || o.payment === pid) && (!n?.orderId || n.orderId === id),'credit_conflict');
      // A contradictory receipt prevents expiry but cannot supply a verified settlement time.
      recordNotice(pid,id,null,adjusted(p),null);
      if (o.state === 'pending') run('UPDATE credit_orders SET manual=1,url=NULL WHERE id=?',id);
      else bindNotice(id,pid);
      return result(order(id));
    });
  }

  async function inspect(o) {
    const linked = get('SELECT payment FROM credit_notices WHERE orderId=? AND successAt IS NOT NULL',o.id);
    let p, session = o.session;
    if (!session) {
      if (!linked) {
        if (now()-o.created >= 60000)
          run("UPDATE credit_orders SET manual=1,nextAt=NULL WHERE id=? AND session IS NULL AND state='pending'",o.id);
        return result(order(o.id));
      }
      p = await api.payment(linked.payment);
      receipt(o,p,api.businessId,linked.payment);
      session = p.checkout_session_id;
    }
    const status = await api.checkoutStatus(session);
    check(status.id === session,'credit_session');
    const pid = status.payment_id;
    // A stale empty projection cannot erase earlier payment evidence. If
    // distinct attempts exist, a single failed payment cannot clear them all.
    if (pid != null || status.payment_status != null) tx(() => {
      const current = order(o.id);
      if (current.state !== 'pending') return;
      const first = get('SELECT payment FROM credit_attempts WHERE orderId=?',o.id);
      const conflicting = first ? first.payment !== pid : current.sawPayment;
      run('INSERT OR REPLACE INTO credit_attempts VALUES(?,?)',o.id,
        !conflicting && validPayment(pid) ? pid : '');
      run('UPDATE credit_orders SET sawPayment=1 WHERE id=?',o.id);
    });
    if (status.payment_status !== 'succeeded') {
      const created = instant(status.created_at);
      if (status.expires_at != null) {
        const end = instant(status.expires_at);
        check(created && end && end > created,'credit_session');
        // A stale read may omit or change a deadline. Stop linking at the
        // earliest known end, but reserve the order through the latest.
        run(`INSERT INTO credit_checkout_deadlines VALUES(?,?,?) ON CONFLICT(orderId) DO UPDATE SET
          earliest=min(earliest,excluded.earliest),latest=max(latest,excluded.latest)`,o.id,end,end);
      }
      const empty = pid === null && status.payment_status === null;
      const failed = validPayment(pid) && ['failed','cancelled'].includes(status.payment_status);
      if (created && now()-Math.max(created,o.created) >= 25*hour &&
          (empty || failed) && !o.payment && !linked && !openUntil(o.id)) {
        if (failed) {
          const payment = await api.payment(pid);
          const succeeded = payment.status === 'succeeded';
          receipt(o,payment,api.businessId,pid,succeeded ? 'succeeded' : status.payment_status);
          if (succeeded || payment.paid_at != null || payment.succeeded_at != null ||
              payment.settled_at != null || adjusted(payment)) return retainContradiction(o.id,pid,payment);
          if (openUntil(o.id)) return result(order(o.id));
        }
        const unpaid = `WHERE id=? AND state='pending'
          AND payment IS NULL AND session=? AND attempts=? AND (sawPayment=0 OR EXISTS
            (SELECT 1 FROM credit_attempts WHERE orderId=credit_orders.id AND payment=?))
          AND NOT EXISTS (SELECT 1 FROM credit_notices WHERE orderId=credit_orders.id)`;
        const args = [o.id,session,o.attempts+1,pid];
        const expired = run(`UPDATE credit_orders SET state='expired',url=NULL,nextAt=NULL,manual=0
          ${unpaid} AND NOT ${unboundNotice}`,...args);
        if (!expired.changes && o.attempts>=36)
          run(`UPDATE credit_orders SET manual=?,nextAt=? ${unpaid} AND ${unboundNotice}`,awaitingNotice,now(),...args);
      }
      return result(order(o.id));
    }
    check(validPayment(pid) && (!linked || linked.payment === pid) && (!o.payment || o.payment === pid),'credit_session');
    run(`UPDATE credit_orders SET payment=?,url=NULL WHERE id=? AND state='pending'
      AND session=? AND payment IS NULL`,pid,o.id,session);
    p ??= await api.payment(pid);
    return apply(o.id,p,pid);
  }

  async function reconcile(id) {
    const o = order(id);
    check(o,'credit_order');
    if (o.state !== 'pending') return result(o);
    if (retry()) return {paid:false,retryAfter:retry()};
    const delay = Math.min(hour,30000 * 2 ** Math.min(o.attempts,7));
    run('UPDATE credit_orders SET nextAt=?,attempts=attempts+1,manual=CASE WHEN manual=? THEN 0 ELSE manual END WHERE id=?',
      now()+delay,awaitingNotice,id);
    try {
      return await inspect(o);
    } catch (error) {
      if (wait(error)) return {paid:false,retryAfter:retry()};
      throw error;
    } finally {
      if (!retry() && o.attempts >= 36 && now()-o.created >= 25*hour) {
        const end = openUntil(id);
        if (end) run("UPDATE credit_orders SET nextAt=? WHERE id=? AND state='pending' AND attempts=?",end,id,o.attempts+1);
        else run("UPDATE credit_orders SET manual=1,nextAt=NULL WHERE id=? AND state='pending' AND attempts=? AND manual<>?",
          id,o.attempts+1,awaitingNotice);
      }
      await schedule();
    }
  }

  function match(pid,data) {
    const o = get('SELECT * FROM credit_orders WHERE payment=?',pid);
    if (o) return o;
    const bySession = validSession(data.checkout_session_id) && get('SELECT * FROM credit_orders WHERE session=?',data.checkout_session_id);
    const ref = data.metadata?.order;
    return bySession || (typeof ref === 'string' && order(ref));
  }
  function recordNotice(pid,id,successAt,held,nextAt) {
    run(`INSERT INTO credit_notices(payment,orderId,observed,successAt,held,nextAt) VALUES(?,?,?,?,?,?)
      ON CONFLICT(payment) DO UPDATE SET held=max(held,excluded.held),
        successAt=coalesce(successAt,excluded.successAt),orderId=coalesce(orderId,excluded.orderId)`,
      pid,id,now(),successAt,Number(held),nextAt);
  }
  function bindNotice(id,pid) {
    if (order(id).payment === pid && notice(pid)?.held) freeze(id,pid);
    // A delayed signed payment contradicts an apparently unused checkout.
    // Preserve the obligation even when the order was identified by readback.
    run("UPDATE credit_orders SET state='review',manual=1 WHERE id=? AND state='expired'",id);
    run("UPDATE credit_orders SET nextAt=?,attempts=0,manual=CASE WHEN manual=? THEN 0 ELSE manual END WHERE id=? AND state='pending'",
      now(),awaitingNotice,id);
  }
  async function resolveNotice(pid) {
    const n = notice(pid);
    if (!n || n.orderId || retry()) return false;
    const delay = Math.min(hour,30000 * 2 ** Math.min(n.attempts,7));
    run('UPDATE credit_notices SET attempts=attempts+1,nextAt=? WHERE payment=?',now()+delay,pid);
    let p;
    try { p = await api.payment(pid); }
    catch (error) { wait(error); return false; }
    if (p?.payment_id !== pid || p.business_id !== api.businessId) return false;
    const o = match(pid,p);
    if (!o) {
      if ((p.subscription_id && p.charge_type) ||
        (p.metadata?.kind && p.metadata.kind !== 'extra' && p.checkout_session_id && p.metadata.order))
        run('DELETE FROM credit_notices WHERE payment=? AND orderId IS NULL',pid);
      return false;
    }
    tx(() => {
      run('UPDATE credit_notices SET orderId=?,nextAt=NULL WHERE payment=? AND orderId IS NULL',o.id,pid);
      if (notice(pid)?.orderId === o.id) bindNotice(o.id,pid);
    });
    return true;
  }

  // Only pass events returned by the merchant's signed-webhook verifier.
  async function hook(event) {
    const held = dodoHoldEvent(event.type);
    if (!held && event.type !== 'payment.succeeded') return false;
    const data = event.data, pid = data?.payment_id;
    check(event.business_id === api.businessId && validPayment(pid),'credit_event');
    const successAt = held ? null : instant(event.timestamp);
    check(held || successAt,'credit_event');
    const known = notice(pid)?.orderId;
    const o = known ? order(known) : match(pid,data);
    if (!o && !held && (data.subscription_id || ['pass50','pro50'].includes(data.metadata?.kind))) return false;
    const unbound = !o && !get("SELECT 1 FROM credit_orders WHERE state IN ('pending','expired') LIMIT 1");
    if (unbound && !held) return false;
    tx(() => {
      recordNotice(pid,o?.id ?? null,successAt,held,o || unbound ? null : now());
      if (o) bindNotice(o.id,pid);
    });
    if (unbound) return false;
    try {
      const matched = !!o || await resolveNotice(pid);
      const id = notice(pid)?.orderId;
      if (matched && id && !retry() && order(id).state === 'pending') await reconcile(id);
      return matched;
    } finally { await schedule(); }
  }

  function summary(owner) {
    const at = now();
    const lots = all(`SELECT l.id,l.start,l.end,l.credits,l.spent,l.credits-l.spent AS available
      FROM credit_lots l JOIN credit_orders o ON o.id=l.id AND o.owner=l.owner AND o.payment=l.payment
        AND o.state='paid' AND o.revision=? AND o.credits=l.credits AND o.cents>=1000 AND o.cents*8000=l.credits
      WHERE l.owner=? AND l.frozen=0 AND l.start<=? AND l.end>? AND l.credits>l.spent AND l.spent>=0
        AND NOT EXISTS(SELECT 1 FROM credit_notices n WHERE n.payment=l.payment AND n.held<>0)
      ORDER BY l.end,l.start,l.id`,revision,owner,at,at);
    const sum = lots.reduce((a,l) => a+l.available,0);
    check(Number.isSafeInteger(sum),'credit_balance');
    const pending = get("SELECT manual FROM credit_orders WHERE owner=? AND state='pending'",owner);
    const review = !!pending?.manual || !!get("SELECT 1 FROM credit_orders WHERE owner=? AND state='review'",owner);
    return {available:sum,lots,pending:!!pending,review};
  }
  async function tick() {
    if (retry()) return next();
    for (const {payment} of all('SELECT payment FROM credit_notices WHERE orderId IS NULL AND nextAt<=? ORDER BY nextAt LIMIT 4',now())) {
      if (retry()) break;
      await resolveNotice(payment);
    }
    for (const {id} of all(`SELECT id ${scheduled} AND nextAt<=? ORDER BY nextAt LIMIT 4`,now())) {
      if (retry()) break;
      try { await reconcile(id); }
      catch { /* The paid receipt must still pass every check before granting. */ }
    }
    return next();
  }
  function verifiedPayment(p) {
    const id = p.metadata?.order;
    const row = typeof id === 'string' && order(id);
    if (!row?.session || !validPayment(p.payment_id) || (row.payment && row.payment !== p.payment_id)) return false;
    try { receipt(row,p,api.businessId,p.payment_id); return true; }
    catch { return false; }
  }
  function ownsPayment(data) {
    const pid = data.payment_id;
    return validPayment(pid) && !!(notice(pid)?.orderId || match(pid,data));
  }
  return {checkout,resume,hook,reconcile,summary,tick,ownsPayment,verifiedPayment};
}
