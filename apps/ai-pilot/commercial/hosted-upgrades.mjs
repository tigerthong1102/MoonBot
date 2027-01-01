import { randomUUID } from "node:crypto";
import { digest } from "../ledger.mjs";
import { requireState as check } from "./periods.mjs";
import { applyPaidUpgrade } from "./upgrade-allowance.mjs";
import { upgradeContribution, upgradePrice, usageFractions } from "./upgrade-pricing.mjs";

function samePromo(q, promo) {
  return q.promoCode === promo.promoCode && q.promoAmount === promo.promoAmount &&
    !!q.funded === promo.funded && !!q.allowReferral === promo.allowReferral;
}

function publicPromo(q, list) {
  if (!q.promoAmount) return {};
  return {
    promoCode: q.promoCode, promoAmount: q.promoAmount,
    allowancePercent: q.funded ? 100 : Math.floor((list - q.promoAmount) * 10000 / list) / 100,
  };
}

export function hostedUpgrades(s, adapter, operations) {
  const { tx, ref, busy, currentContract, terms, latest, matchesPeriod, pendingChange, pendingCancellation,
    reconcile, applyState, readStatus, holdReadback, notify } = operations;
  const { run, get } = s;
  const bare = value => value.slice(adapter.provider.length + 1);
  s.db.exec(`
    CREATE TABLE IF NOT EXISTS hosted_upgrades(
      request TEXT PRIMARY KEY,orderId TEXT NOT NULL REFERENCES hosted_orders(orderId),
      grantId TEXT NOT NULL REFERENCES grants(id),plan TEXT NOT NULL,product TEXT NOT NULL,
      amount INTEGER NOT NULL,tax INTEGER NOT NULL,spent INTEGER NOT NULL,credit INTEGER NOT NULL,
      quotedAt INTEGER NOT NULL,expiresAt INTEGER NOT NULL,discountId TEXT,discountCode TEXT,
      updated INTEGER NOT NULL,revision INTEGER NOT NULL,nextAt INTEGER NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('offered','pending','rejected','paid')),payment TEXT UNIQUE);
    CREATE UNIQUE INDEX IF NOT EXISTS hosted_pending_upgrade ON hosted_upgrades(orderId) WHERE state='pending';
    CREATE INDEX IF NOT EXISTS hosted_quotes ON hosted_upgrades(orderId,quotedAt);
    CREATE TABLE IF NOT EXISTS hosted_upgrade_attempts(
      request TEXT NOT NULL REFERENCES hosted_upgrades(request), payment TEXT NOT NULL,
      paid INTEGER NOT NULL, processing INTEGER NOT NULL, PRIMARY KEY(request,payment));
    CREATE TABLE IF NOT EXISTS hosted_renewal_holds(
      payment TEXT PRIMARY KEY, request TEXT NOT NULL REFERENCES hosted_upgrades(request),
      amount INTEGER NOT NULL, tax INTEGER NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS hosted_renewal_request ON hosted_renewal_holds(request);
    CREATE TABLE IF NOT EXISTS hosted_quote_attempts(
      request TEXT PRIMARY KEY, orderId TEXT NOT NULL REFERENCES hosted_orders(orderId), at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS hosted_attempts_time ON hosted_quote_attempts(at);
  `);
  tx(() => {
    const columns = new Set(s.all("PRAGMA table_info(hosted_upgrades)").map(col => col.name));
    const defaults = { promoCode: "TEXT NOT NULL DEFAULT ''", promoAmount: "INTEGER NOT NULL DEFAULT 0",
      funded: "INTEGER NOT NULL DEFAULT 0", allowReferral: "INTEGER NOT NULL DEFAULT 1",
      linkPayment: "TEXT", linkRecoverAt: "INTEGER", linkProcessing: "INTEGER NOT NULL DEFAULT 0",
      linkHoldVersion: "INTEGER NOT NULL DEFAULT 0", linkNotice: "INTEGER NOT NULL DEFAULT 0",
      linkExpires: "INTEGER", linkUrl: "TEXT" };
    for (const [name, spec] of Object.entries(defaults))
      if (!columns.has(name)) s.db.exec(`ALTER TABLE hosted_upgrades ADD COLUMN ${name} ${spec}`);
  });
  const pending = c => get("SELECT * FROM hosted_upgrades WHERE orderId=? AND state='pending'", c.orderId);
  const read = key => get("SELECT * FROM hosted_upgrades WHERE request=?", key);

  function validate(c, g, plan, revision) {
    check(c?.subscription?.startsWith(ref("")) && c.customer?.startsWith(ref("")) && g, "subscription_changed");
    const now = currentContract(c.owner);
    const paid = s.current(c.owner);
    check(now?.orderId === c.orderId && now.subscription === c.subscription && now.updated === c.updated &&
      now.customer === c.customer && now.product === c.product && now.revision === c.revision &&
      now.state === "active" && now.renew === 1 && now.nextAt === g.end && !now.nextPlan && !now.scheduledAction &&
      paid?.id === g.id && !paid.frozen && paid.orderId === c.orderId && g.plan === paid.plan &&
      latest(c)?.id === g.id && paid.end === g.end && g.start < Date.now() && g.end > Date.now() + 60000,
    "subscription_changed");
    check(!pending(c) && !pendingChange(c) && !pendingCancellation(c), "checkout_in_review");
    check(!paid.pending && paid.spent === g.spent, "upgrade_quote_changed");
    s.enabled("checkout", c.owner);
    s.catalog.sale(plan, revision);
    const target = terms(c, plan);
    check(target.available && target.amount > terms(c, g.plan).amount &&
      (adapter.canSchedule?.(target) ?? true), "sale_paused");
    return target;
  }

  async function locked(owner, work) {
    check(!busy.has(owner), "checkout_in_review");
    busy.add(owner);
    try {
      return await work(currentContract(owner), s.current(owner));
    } finally {
      busy.delete(owner);
    }
  }
  async function verify(c, g, target) {
    const product = await adapter.offer(target);
    const sub = await adapter.subscription(bare(c.subscription));
    matchesPeriod(c, g, sub);
    check(product !== c.product && sub.state === "active" && sub.renews && !sub.scheduled, "subscription_changed");
    return product;
  }

  function validatePrice(q, owner, g, from, target) {
    const now = Date.now();
    const amounts = upgradePrice(g, from, target, now);
    const promo = s.promotions.quote(owner, "upgrade", target.id, amounts.amount, q.promoCode);
    check(now < q.expiresAt && amounts.credit === q.credit && amounts.amount === q.amount + q.promoAmount &&
      samePromo(q, promo), "upgrade_quote_changed");
  }

  const publicQuote = (q, amounts) => ({
    ...amounts, ...publicPromo(q, amounts.list), amount: q.amount,
    request: q.request, tax: q.tax, total: q.amount + q.tax, nextAt: q.nextAt, expiresAt: q.expiresAt,
  });
  function quote(owner, plan, authorize, revision, promo) {
    return locked(owner, async (c, g) => {
      const target = validate(c, g, plan, revision);
      const from = terms(c, g.plan);
      const quotedAt = Date.now();
      const amounts = upgradePrice(g, from, target, quotedAt);
      const discount = s.promotions.quote(owner, "upgrade", plan, amounts.amount, promo);
      const previous = get(`SELECT * FROM hosted_upgrades WHERE orderId=? AND grantId=? AND plan=? AND state='offered'
        AND promoCode=? AND promoAmount=? AND funded=? AND allowReferral=?
        AND revision=? AND updated=? AND spent=? AND credit=? AND expiresAt>? ORDER BY quotedAt DESC LIMIT 1`,
      c.orderId, g.id, plan, discount.promoCode, discount.promoAmount, Number(discount.funded),
      Number(discount.allowReferral), revision, c.updated, g.spent, amounts.credit, quotedAt + 15000);
      if (previous) {
        await authorize();
        validate(c, g, plan, revision);
        check(read(previous.request)?.state === "offered", "upgrade_quote_changed");
        validatePrice(previous, owner, g, from, target);
        return publicQuote(previous, upgradePrice(g, from, target, previous.quotedAt));
      }
      const request = randomUUID();
      tx(() => {
        run("DELETE FROM hosted_quote_attempts WHERE at<=?", quotedAt - 60000);
        check(get("SELECT count(*) n FROM hosted_quote_attempts WHERE orderId=?", c.orderId).n < 10,
          "checkout_in_review");
        run("INSERT INTO hosted_quote_attempts VALUES(?,?,?)", request, c.orderId, quotedAt);
      });
      const product = await verify(c, g, target);
      const expiresAt = Math.min(quotedAt + 120000, g.end - 60000);
      const q = { ...amounts, ...discount, amount: amounts.amount - discount.promoAmount,
        product, request, orderId: c.orderId, customer: bare(c.customer), expiresAt };
      Object.assign(q, await adapter.discount({ ...q, credit: q.credit + q.promoAmount }, q.customer));
      Object.assign(q, await adapter.previewUpgrade(bare(c.subscription), q));
      await authorize();
      return tx(() => {
        validate(c, g, plan, revision);
        validatePrice(q, owner, g, from, target);
        run("DELETE FROM hosted_upgrades WHERE state='offered' AND expiresAt<=?", Date.now());
        run(`INSERT INTO hosted_upgrades(request,orderId,grantId,plan,product,amount,tax,spent,credit,
          quotedAt,expiresAt,discountId,discountCode,updated,revision,nextAt,promoCode,promoAmount,funded,allowReferral,state)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'offered')`,
        q.request, c.orderId, g.id, plan, product, q.amount, q.tax, g.spent, q.credit, quotedAt,
        expiresAt, q.discountId, q.discountCode, c.updated, revision, q.nextAt,
        q.promoCode, q.promoAmount, Number(q.funded), Number(q.allowReferral));
        return publicQuote(q, amounts);
      });
    });
  }

  function complete(q, state, payment = null) {
    check(run(`UPDATE hosted_upgrades SET state=?,payment=?,discountCode=NULL,linkUrl=NULL
      WHERE request=? AND state='pending'`, state, payment, q.request).changes, "upgrade_review");
    run("UPDATE hosted_events SET state='processed' WHERE id=?", "upgrade:" + q.request);
    run("UPDATE ai_contracts SET updated=max(updated+1,?) WHERE orderId=?", Date.now(), q.orderId);
    // A verified old-tier charge can arrive during the provider's payment
    // challenge. Preserve the exact receipt and both amounts for settlement.
    if (state === "paid") {
      for (const row of s.all("SELECT * FROM hosted_renewal_holds WHERE request=?", q.request)) {
        run("DELETE FROM hosted_payment_notices WHERE payment=? AND orderId IS NULL", bare(row.payment));
        s.audit("paid_renewal_overlap_review", q.orderId, { ...row, upgradePayment: payment });
        run("UPDATE hosted_events SET state='review' WHERE kind='payment' AND resource=? AND state IN ('queued','waiting_upgrade')", bare(row.payment));
      }
    } else {
      run(`UPDATE hosted_events SET state='queued',nextAt=0 WHERE kind='payment' AND state='waiting_upgrade'
        AND EXISTS (SELECT 1 FROM hosted_renewal_holds h WHERE h.request=? AND h.payment=?||hosted_events.resource)`,
        q.request, adapter.provider + ":");
      run("DELETE FROM hosted_renewal_holds WHERE request=?", q.request);
    }
    s.audit("upgrade_" + state, q.orderId, { request: q.request, amount: q.amount, credit: q.credit });
  }

  function reject(q) {
    complete(q, "rejected");
    if (q.promoAmount) check(s.promotions.release(q.request), "upgrade_review");
  }

  const adjusted = id => !!id && (adapter.adjustmentSeen?.(id) ||
    !!get("SELECT 1 FROM ai_adjustment_holds WHERE payment=?", ref(id)));

  function payableSource(c, q) {
    const active = currentContract(c.owner), g = s.current(c.owner);
    return active?.orderId === q.orderId && active.subscription === c.subscription &&
      active.state === "active" && active.renew === 1 && !active.nextPlan && !active.scheduledAction &&
      g?.id === q.grantId && g.spent === q.spent && !g.frozen && !g.pending &&
      active.nextAt === g.end && !pendingChange(active) && !pendingCancellation(active);
  }

  function confirm(owner, plan, authorize, revision, selection) {
    return locked(owner, async (c, g) => {
      const target = validate(c, g, plan, revision);
      const q = typeof selection?.quote === "string" && read(selection.quote);
      function validateQuote() {
        validate(c, g, plan, revision);
        check(q?.state === "offered" && q.orderId === c.orderId && q.grantId === g.id && q.updated === c.updated &&
          q.revision === revision && q.plan === plan && q.spent === g.spent && q.amount + q.tax === selection.total,
        "upgrade_quote_changed");
        validatePrice(q, owner, g, terms(c, g.plan), target);
      }
      validateQuote();
      const funds = s.funding;
      check(funds, "funding_unknown");
      await funds.refresh();
      const product = await verify(c, g, target);
      check(q.product === product, "upgrade_quote_changed");
      const id = bare(c.subscription);
      const preview = await adapter.previewUpgrade(id, { ...q, list: target.amount, customer: bare(c.customer) });
      if (preview.tax !== q.tax || Math.abs(preview.nextAt - q.nextAt) > 180000) {
        run("DELETE FROM hosted_upgrades WHERE request=? AND state='offered'", q.request);
        check(false, "upgrade_quote_changed");
      }
      await authorize();
      tx(() => {
        validateQuote();
        // Leave the ten-minute authorization window plus a minute of headroom.
        if (selection.paymentLink) check(g.end > Date.now() + 660000, "upgrade_quote_changed");
        // NULL is legacy direct billing. An empty id means the link request is
        // awaiting acknowledgement. Allow read-only recovery after the POST's 12s timeout.
        check(run("UPDATE hosted_upgrades SET state='pending',linkPayment=?,linkRecoverAt=? WHERE request=? AND state='offered'",
          selection.paymentLink ? "" : null, selection.paymentLink ? Date.now() + 60000 : null, q.request).changes,
          "upgrade_quote_changed");
        if (q.promoAmount) {
          const reserved = s.promotions.reserve(owner, "upgrade", plan, q.amount + q.promoAmount,
            q.promoCode, q.promoAmount, q.request);
          check(samePromo(q, reserved), "upgrade_quote_changed");
        }
        check(funds === s.funding, "funding_unknown");
        funds.requireCoverage("upgrade");
        run("UPDATE ai_contracts SET updated=max(updated+1,?) WHERE orderId=?", Date.now(), c.orderId);
        const event = "upgrade:" + q.request;
        run(`INSERT INTO hosted_events(id,kind,resource,hash,state,nextAt)
          VALUES(?,'upgrade',?,?,'queued',?)`, event, q.request, digest(event), Date.now() + 5000);
        s.audit("upgrade_requested", c.orderId, { request: q.request, from: g.plan, plan, amount: q.amount, tax: q.tax });
      });
      try {
        const link = await adapter.upgrade(id, selection.paymentLink ? { ...q, paymentLink: true } : q);
        if (link && selection.paymentLink && pending(c)?.request === q.request) {
          // A signed success can arrive while the provider POST is in flight.
          // Bind only its exact payment ID. A different attempt is not proof.
          // Never offer an authorization window spanning auto-renewal.
          // Retain the ID so already-initiated payments can still settle.
          const payable = link.expires > Date.now() && link.expires < g.end &&
            payableSource(c, q) && !adjusted(link.paymentId);
          const received = get("SELECT 1 FROM hosted_events WHERE kind='payment' AND resource=? LIMIT 1", link.paymentId);
          check(run(`UPDATE hosted_upgrades SET linkPayment=?,linkExpires=?,linkUrl=?,linkNotice=?
            WHERE request=? AND state='pending' AND linkPayment=''`, link.paymentId, link.expires,
            received || !payable ? null : link.url, received ? 1 : 0, q.request).changes, "upgrade_review");
          if (received) run("UPDATE hosted_payment_notices SET orderId=? WHERE payment=? AND orderId IS NULL",
            q.orderId, link.paymentId);
          notify();
          return payable && !received && !pending(c)?.linkProcessing && link.url ? link : undefined;
        }
      } catch (error) {
        // A timeout may already have charged the card. Workers only read back.
        if (error.message === "change_rejected" && pending(c)?.request === q.request) {
          tx(() => reject(q));
          throw error;
        }
      }
      notify();
    });
  }

  const failed = state => state === "failed" || state === "cancelled";

  // A missing POST response leaves no pinned ID. Remember every attempt
  // identified by the subscription and quote, even across pages or restarts.
  // Evidence here can veto release, never authorize a grant.
  function rememberAttempt(q, payment, state, adjustment) {
    const paid = state === "succeeded" || adjustment;
    const processing = !!state && !paid && state !== "requires_payment_method" && !failed(state);
    tx(() => {
      const saved = run(`INSERT INTO hosted_upgrade_attempts VALUES(?,?,?,?) ON CONFLICT(request,payment)
        DO UPDATE SET paid=max(paid,excluded.paid),processing=max(processing,excluded.processing)
        WHERE excluded.paid>paid OR excluded.processing>processing`, q.request, payment, paid ? 1 : 0, processing ? 1 : 0);
      if (saved.changes && (processing || paid))
        run(`UPDATE hosted_upgrades SET linkNotice=max(linkNotice,?),linkHoldVersion=linkHoldVersion+1
          WHERE request=? AND state='pending' AND linkPayment=''`, paid ? 1 : 0, q.request);
    });
  }

  // An acknowledged payment is pinned. After a lost response verify every
  // matching attempt, including failed retries, on the same order and buyer.
  async function attemptsFor(q, customer, id, onHold) {
    const recovering = q.linkPayment === "";
    const processing = new Set();
    const listed = q.linkPayment ? [q.linkPayment] : await adapter.upgradePayments(id, q.request,
      recovering ? (payment, state, adjustment) => {
        rememberAttempt(q, payment, state, adjustment);
        if (state && state !== "succeeded" && state !== "requires_payment_method" && !failed(state))
          processing.add(payment);
      } : undefined);
    const ids = recovering ? [...new Set([...listed, ...s.all(
      "SELECT payment FROM hosted_upgrade_attempts WHERE request=?", q.request).map(r => r.payment)])].sort() : listed;
    const rows = [];
    for (const payment of ids) {
      const bound = q.linkPayment === payment;
      let state, observed;
      try {
        state = await adapter.upgradeStatus(payment, q, customer, id, status => { observed = status; });
      } finally {
        // A partial GET can signal an in-flight charge even when the
        // remaining fields are not yet consistent enough to settle it.
        if (recovering) rememberAttempt(q, payment, observed ?? state, adjusted(payment));
        // A recovered attempt can disappear from later lists. A hold on a
        // pinned or verified matching attempt must still veto unpaid release.
        if (observed === "succeeded" || (q.linkPayment !== null && (state === "succeeded" || adjusted(payment))))
          run(`UPDATE hosted_upgrades SET linkNotice=1
            WHERE request=? AND state='pending' AND linkPayment IN ('',?)`, q.request, payment);
        // Never reset the version when releasing a hold. A slow response
        // must not clear another hold after a held → open → held cycle.
        if (bound && state !== "requires_payment_method") {
          const hold = run(`UPDATE hosted_upgrades SET linkProcessing=1,linkHoldVersion=linkHoldVersion+1
            WHERE request=? AND state='pending' AND linkPayment=?`, q.request, payment);
          if (hold.changes) onHold?.();
        } else if (bound && q.linkProcessing)
          run(`UPDATE hosted_upgrades SET linkProcessing=0
            WHERE request=? AND state='pending' AND linkPayment=? AND linkNotice=0 AND linkHoldVersion=?`,
            q.request, payment, q.linkHoldVersion);
      }
      if (recovering) {
        const seen = get("SELECT * FROM hosted_upgrade_attempts WHERE request=? AND payment=?", q.request, payment);
        // An old negative projection cannot disprove a success or an
        // in-flight authorization. Only a current full GET can settle.
        if (state === "succeeded" ? !listed.includes(payment) :
            seen.paid || processing.has(payment) || (seen.processing && !failed(state))) state = "processing";
      }
      rows.push({ payment, state });
    }
    return rows;
  }

  async function settle(p) {
    const q = typeof p.upgrade === "string" && read(p.upgrade);
    // The payment webhook can resolve before the lost POST recovery window.
    // Preserve this identity even if the list later omits it. It is evidence
    // against a conflicting grant, never a substitute for the checks below.
    if (q?.state === "pending" && q.linkPayment === "" && p.planChange && p.renewal &&
        p.order === q.orderId && get(`SELECT 1 FROM ai_contracts c JOIN ai_customers u ON u.owner=c.owner
          WHERE c.orderId=? AND c.subscription=? AND u.customer=? AND c.retired=0`,
          q.orderId, ref(p.subscription), ref(p.customer))) rememberAttempt(q, p.id, "succeeded");
    // Recover an unacknowledged link only from a successful full receipt,
    // a unique matching list result and the verified new subscription.
    const recover = q?.linkPayment === "" && q.state === "pending" &&
      Date.now() >= (q.linkRecoverAt ?? q.expiresAt);
    check(q && p.planChange && p.renewal && p.order === q.orderId && p.amount === q.amount && p.tax === q.tax &&
      p.discountId === q.discountId && p.discounts.length <= 1 && p.discounts.every(id => id === q.discountId) &&
      p.start >= q.quotedAt - 5000 &&
      (q.linkPayment !== null
        ? (recover || (!!q.linkPayment && p.id === q.linkPayment)) && p.start <= Date.now() &&
          // The provider returned the exact payment ID when creating the
          // link. A verified payment may finish long after authorization.
          (q.linkExpires === null || q.quotedAt <= q.linkExpires) &&
          p.end - p.start >= 28 * 86400000 && p.end - p.start <= 31 * 86400000
        : Math.abs(p.end - q.nextAt) <= 180000 && p.start <= q.expiresAt + 300000), "upgrade_review");
    const sub = await adapter.subscription(p.subscription);
    let checked;
    if (recover) {
      checked = await attemptsFor(q, p.customer, p.subscription);
      const live = checked.filter(a => !failed(a.state));
      check(live.length === 1 && live[0].payment === p.id && live[0].state === "succeeded", "upgrade_review");
    }
    return tx(() => {
      if (get("SELECT 1 FROM grants WHERE payment=?", ref(p.id))) return;
      const g = get("SELECT * FROM grants WHERE id=?", q.grantId);
      const c = currentContract(g.owner);
      const active = c && pending(c);
      check(c?.orderId === q.orderId && active?.request === q.request && active.linkPayment === q.linkPayment &&
        latest(c)?.id === g.id &&
        c.subscription === ref(p.subscription) && c.customer === ref(p.customer) && g.spent === q.spent &&
        !pendingChange(c) && !pendingCancellation(c) && c.state === "active" &&
        sub.customer === p.customer && sub.id === p.subscription && sub.order === q.orderId &&
        sub.product === q.product && sub.amount === terms(c, q.plan).amount && sub.state === "active" &&
        !sub.scheduled && sub.previousAt === p.start && sub.nextAt === p.end, "upgrade_review");
      check(q.credit + q.amount + q.promoAmount === sub.amount, "upgrade_review");
      if (q.promoAmount) check(samePromo(q, s.promotions.redeem(q.request, ref(p.id))), "upgrade_review");
      if (p.heldPeriod || p.heldRenewal || adapter.adjustmentSeen?.(p.id)) holdReadback(ref(p.id));
      if (recover) {
        // An additional readback may have landed during the last GET.
        const seen = s.all("SELECT payment,paid FROM hosted_upgrade_attempts WHERE request=?", q.request);
        check(seen.every(row => (row.payment === p.id || !row.paid) &&
          checked.some(a => a.payment === row.payment)), "upgrade_review");
        check(!busy.has(g.owner) && run(`UPDATE hosted_upgrades SET linkPayment=?
          WHERE request=? AND state='pending' AND linkPayment=''`, p.id, q.request).changes, "upgrade_review");
      }
      complete(q, "paid", ref(p.id));
      const grant = applyPaidUpgrade(s, { grantId: g.id, payment: ref(p.id), subscription: c.subscription,
        amount: p.amount, tax: p.tax, start: p.start, end: p.end, plan: q.plan, carryUsed: 0 });
      run("UPDATE hosted_orders SET product=? WHERE orderId=?", q.product, q.orderId);
      const referral = get("SELECT amount FROM ai_commissions WHERE payment=?", ref(p.id))?.amount ?? 0;
      s.audit("upgrade_cost_estimate", grant, {
        referral, contribution: upgradeContribution(q.amount, q.tax, referral,
          { aiBps: terms(c, q.plan).aiBps, fundedDiscount: q.funded ? q.promoAmount : 0 }),
      });
      applyState(currentContract(g.owner), sub);
      return grant;
    });
  }

  function poll(key) {
    return readStatus("upgrade:" + key, () => readUpgradeStatus(key));
  }

  async function readUpgradeStatus(key) {
    const q = read(key);
    if (q?.state !== "pending") return false;
    const g = get("SELECT * FROM grants WHERE id=?", q.grantId);
    const c = currentContract(g.owner);
    check(c?.orderId === q.orderId, "upgrade_review");
    const id = bare(c.subscription);
    const recovering = q.linkPayment === "";
    if (recovering && (busy.has(g.owner) || Date.now() < (q.linkRecoverAt ?? q.expiresAt))) return true;
    // A success with no known owner vetoes release, never positive settlement.
    // Keep a durable wake-up even when no more webhooks are delivered.
    function deferForNotice() {
      if (!recovering || !get(`SELECT 1 FROM hosted_payment_notices
        WHERE (orderId IS NULL OR orderId=?) AND observed>=?`, q.orderId, q.quotedAt)) return false;
      run("UPDATE hosted_events SET state='waiting_notice',nextAt=? WHERE id=? AND state='queued'",
        Date.now() + 300000, "upgrade:" + key);
      return true;
    }
    let expectedVersion = q.linkHoldVersion;
    const readAttempts = () => attemptsFor(q, bare(c.customer), id, () => { expectedVersion++; });
    const attempts = await readAttempts();
    const live = attempts.filter(a => !failed(a.state));
    const paid = live.find(a => a.state === "succeeded");
    if (paid) {
      if (live.length === 1) await reconcile(paid.payment);
      return pending(c)?.request === key;
    }
    if (live.some(a => a.state !== "requires_payment_method")) return true;
    if (adjusted(q.linkPayment) || attempts.some(a => adjusted(a.payment))) return true;
    // An individual decline is not evidence that a hosted link was released.
    const sub = await adapter.subscription(id);
    if (q.linkPayment !== null || !attempts.length || live.length) {
      // Losing the response also loses the link deadline. Anchor the
      // ten-minute allowance plus grace to submission, not quote creation.
      const releaseAt = q.linkExpires != null ? q.linkExpires + 60000 :
        (q.linkRecoverAt ?? q.expiresAt) + 600000;
      if (q.linkPayment === null || Date.now() < releaseAt) return true;
      if (!q.linkNotice && deferForNotice()) return true;
      // Dodo blocks even the side-effect-free preview until the old link is
      // released. Expiry or an empty payment list alone is never proof.
      const list = terms(c, q.plan).amount;
      if (sub.state !== "canceled") await adapter.previewUpgrade(id, { ...q, credit: 0, promoAmount: 0, discountId: null,
        discountCode: null, list, amount: list, customer: bare(c.customer) });
    }
    // The subscription GET may have been in flight when payment completed.
    // Recheck after it, then compare with any signed success in the same tx.
    if (q.linkPayment !== null && JSON.stringify(await readAttempts()) !== JSON.stringify(attempts)) return true;
    tx(() => {
      const active = pending(c);
      const expected = q.linkPayment;
      if (active?.request !== key || active.linkPayment !== expected) return;
      if (expected && get("SELECT 1 FROM hosted_events WHERE kind='payment' AND resource=? AND state<>'processed' LIMIT 1",
        expected)) return;
      // Discount only this poll's own writes. A concurrent subscription
      // or processing hold invalidates even two identical terminal reads.
      if (active.linkHoldVersion !== expectedVersion || active.linkNotice || adjusted(expected) ||
          attempts.some(a => adjusted(a.payment))) return;
      if (recovering && s.all("SELECT payment FROM hosted_upgrade_attempts WHERE request=?", key)
          .some(row => !attempts.some(a => a.payment === row.payment))) return;
      if (deferForNotice()) return;
      check(latest(c)?.id === g.id, "upgrade_review");
      // A hosted link can stay at requires_payment_method after expiry.
      // Only a matching terminal contract and two unchanged payment reads
      // after the grace period release it. Processing and success veto above.
      if (expected !== null && sub.state === "canceled" && !sub.scheduled) {
        matchesPeriod(c, latest(c), sub);
        reject(q);
        applyState(currentContract(g.owner), sub);
        return;
      }
      check(sub.state === "active" && !sub.scheduled, "upgrade_review");
      if (expected !== null && sub.previousAt === g.end && g.end <= Date.now() && sub.nextAt > g.end) {
        // An old-tier renewal raced this unpaid link. Only the verified
        // renewal receipt can advance the period or grant access.
        check(c.subscription === ref(sub.id) && c.customer === ref(sub.customer) &&
          c.orderId === sub.order && c.product === sub.product &&
          terms(c, latest(c).plan).amount === sub.amount, "upgrade_review");
        reject(q);
        return;
      }
      matchesPeriod(c, latest(c), sub);
      reject(q);
      applyState(currentContract(g.owner), sub);
    });
    return pending(c)?.request === key;
  }

  // Only a fresh, fully bound provider result can authorize returning a link.
  // Concurrent readers share the GET. An alarm still owns settlement.
  async function resumable(owner) {
    const c = currentContract(owner);
    const q = c?.subscription && pending(c);
    if (!q?.linkPayment || !q.linkUrl || q.linkNotice || !(q.linkExpires > Date.now()) ||
        adjusted(q.linkPayment) || !payableSource(c, q)) return;
    // While an upgrade is pending the subscription event cannot advance
    // the contract. Verify the live source as well as the payment on resume.
    // A webhook can impose a hold and a concurrent alarm can clear it
    // while the GET is in flight. Never share or accept that older proof.
    const version = q.linkHoldVersion;
    const sub = await readStatus("resume:" + q.request + ":" + version, async () => {
      const attempts = await attemptsFor(q, bare(c.customer), bare(c.subscription));
      if (attempts.length !== 1 || attempts[0].state !== "requires_payment_method" ||
          adjusted(q.linkPayment) || !payableSource(c, q)) return;
      const live = await adapter.subscription(bare(c.subscription));
      matchesPeriod(c, latest(c), live);
      return live;
    });
    function current() {
      const active = pending(c);
      return active?.request === q.request && active.linkHoldVersion === version &&
        active.linkPayment === q.linkPayment && !active.linkNotice && !active.linkProcessing &&
        !adjusted(q.linkPayment) && payableSource(c, q) ? active : undefined;
    }
    if (!sub || !current()) return;
    if (!["active", "canceled"].includes(sub.state) || sub.scheduled) return;
    // Another tab can begin paying during the subscription GET. Only callers
    // sharing that same read may share this final payment check. A newer
    // subscription read gets a distinct object and thus its own Map key.
    const verified = await readStatus(sub, () => attemptsFor(q, bare(c.customer), bare(c.subscription)));
    const active = current();
    if (!active || verified.length !== 1 || verified[0].state !== "requires_payment_method") return;
    if (!sub.renews) return { stoppedGrant: q.grantId, version };
    if (active.linkExpires > Date.now()) return { request: q.request, version };
  }

  async function status(owner, authorize) {
    const c = currentContract(owner);
    const q = c && pending(c);
    await authorize();
    return q ? poll(q.request) : false;
  }
  function breakdown(grantId) {
    const row = get(`SELECT q.credit,q.amount,q.promoCode,q.promoAmount,q.funded,q.spent,q.quotedAt,
      g.start,g.credits,u.previousEnd,p.plan,c.revision
      FROM ai_paid_upgrades u JOIN hosted_upgrades q ON q.payment=u.payment AND q.state='paid'
      JOIN grants g ON g.id=u.previousGrantId JOIN ai_periods p ON p.grantId=g.id
      JOIN ai_contracts c ON c.orderId=g.orderId WHERE u.grantId=?`, grantId);
    if (!row) return;
    const list = row.amount + row.credit + row.promoAmount;
    return {
      from: terms(row, row.plan).name, credit: row.credit, list, ...publicPromo(row, list),
      ...usageFractions(row, row.quotedAt, row.previousEnd),
    };
  }
  // Dodo may retain old metadata on a later scheduled plan change.
  function historical(p) {
    if (typeof p.upgrade !== "string" || p.discountId || p.discounts?.length) return false;
    const q = read(p.upgrade);
    return q?.state === "paid" && q.orderId === p.order && q.payment !== ref(p.id);
  }
  // A payment readback can identify an overlapping old-tier charge even
  // when the subscription projection has already moved on to the new plan.
  // This is only a reconciliation hold. Never grant from a historical match.
  function renewalHold(p) {
    if (!p.renewal || p.planChange || p.discountId || p.discounts?.length || !(p.end > p.start)) return;
    const row = get(`SELECT q.request,q.state,q.payment,q.orderId,c.revision,t.plan
      FROM hosted_upgrades q JOIN ai_contracts c ON c.orderId=q.orderId
      JOIN hosted_orders o ON o.orderId=c.orderId JOIN ai_customers b ON b.owner=c.owner
      JOIN grants g ON g.id=q.grantId JOIN ai_periods t ON t.grantId=g.id
      LEFT JOIN ai_paid_upgrades u ON u.payment=q.payment LEFT JOIN grants n ON n.id=u.grantId
      WHERE c.subscription=? AND b.customer=? AND (? IS NULL OR q.orderId=?) AND (? IS NULL OR o.session=?)
        AND q.linkPayment IS NOT NULL AND ((q.state='pending' AND g.end=?) OR
        (q.state='paid' AND u.previousEnd=? AND n.end>? AND n.start<?))`,
      ref(p.subscription),ref(p.customer),p.order??null,p.order??null,p.session??null,p.session??null,
      p.start,p.start,p.start,p.end);
    if (!row || terms(row,row.plan).amount!==p.amount) return;
    const added=run(`INSERT OR IGNORE INTO hosted_renewal_holds(payment,request,amount,tax,start,end)
      VALUES(?,?,?,?,?,?)`,ref(p.id),row.request,p.amount,p.tax,p.start,p.end);
    if (added.changes && row.state==="paid") s.audit("paid_renewal_overlap_review",row.orderId,{
      payment:ref(p.id),request:row.request,amount:p.amount,tax:p.tax,start:p.start,end:p.end,upgradePayment:row.payment,
    });
    return row.state;
  }

  function supersede(c, prior, p, sub) {
    const q = pending(c);
    if (!q) return;
    // A renewal alone cannot invalidate a still-payable hosted link.
    // The polling path checks provider release before unblocking renewal.
    check(p.renewal && !p.planChange && q.grantId === prior?.id && prior.end === p.start &&
      c.product === sub.product && !pendingChange(c) && c.customer === ref(p.customer), "upgrade_pending");
    if (q.linkPayment !== null) {
      check(terms(c, prior.plan).amount === p.amount, "renewal_review");
      run(`INSERT OR IGNORE INTO hosted_renewal_holds(payment,request,amount,tax,start,end)
        VALUES(?,?,?,?,?,?)`, ref(p.id), q.request, p.amount, p.tax, p.start, p.end);
      return true;
    }
    reject(q);
    s.audit("upgrade_superseded_by_renewal", c.orderId, { request: q.request, payment: ref(p.id) });
  }
  return { quote, pending, confirm, settle, status, resumable, poll, breakdown, historical, supersede, renewalHold };
}
