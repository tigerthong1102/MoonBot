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
    reconcile, applyState, notify } = operations;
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
    CREATE TABLE IF NOT EXISTS hosted_quote_attempts(
      request TEXT PRIMARY KEY, orderId TEXT NOT NULL REFERENCES hosted_orders(orderId), at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS hosted_attempts_time ON hosted_quote_attempts(at);
  `);
  tx(() => {
    const columns = new Set(s.all("PRAGMA table_info(hosted_upgrades)").map(col => col.name));
    const defaults = { promoCode: "TEXT NOT NULL DEFAULT ''", promoAmount: "INTEGER NOT NULL DEFAULT 0",
      funded: "INTEGER NOT NULL DEFAULT 0", allowReferral: "INTEGER NOT NULL DEFAULT 1" };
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
      // Network failures can still leave coupons at the provider. Account
      // for the attempt before creating one, even when preview later fails.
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
    check(run(`UPDATE hosted_upgrades SET state=?,payment=?,discountCode=NULL
      WHERE request=? AND state='pending'`, state, payment, q.request).changes, "upgrade_review");
    run("UPDATE hosted_events SET state='processed' WHERE id=?", "upgrade:" + q.request);
    run("UPDATE ai_contracts SET updated=max(updated+1,?) WHERE orderId=?", Date.now(), q.orderId);
    s.audit("upgrade_" + state, q.orderId, { request: q.request, amount: q.amount, credit: q.credit });
  }

  function reject(q) {
    complete(q, "rejected");
    if (q.promoAmount) check(s.promotions.release(q.request), "upgrade_review");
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
        check(run("UPDATE hosted_upgrades SET state='pending' WHERE request=? AND state='offered'", q.request).changes,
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
        await adapter.upgrade(id, q);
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

  async function settle(p) {
    const q = typeof p.upgrade === "string" && read(p.upgrade);
    check(q && p.planChange && p.renewal && p.order === q.orderId && p.amount === q.amount && p.tax === q.tax &&
      p.discountId === q.discountId && p.discounts.length <= 1 && p.discounts.every(id => id === q.discountId) &&
      Math.abs(p.end - q.nextAt) <= 180000 &&
      p.start >= q.quotedAt - 5000 && p.start <= q.expiresAt + 300000, "upgrade_review");
    const sub = await adapter.subscription(p.subscription);
    return tx(() => {
      if (get("SELECT 1 FROM grants WHERE payment=?", ref(p.id))) return;
      const g = get("SELECT * FROM grants WHERE id=?", q.grantId);
      const c = currentContract(g.owner);
      check(c?.orderId === q.orderId && pending(c)?.request === q.request && latest(c)?.id === g.id &&
        c.subscription === ref(p.subscription) && c.customer === ref(p.customer) && g.spent === q.spent &&
        !pendingChange(c) && !pendingCancellation(c) && c.state === "active" &&
        sub.customer === p.customer && sub.id === p.subscription && sub.order === q.orderId &&
        sub.product === q.product && sub.amount === terms(c, q.plan).amount && sub.state === "active" &&
        !sub.scheduled && sub.previousAt === p.start && sub.nextAt === p.end, "upgrade_review");
      check(q.credit + q.amount + q.promoAmount === sub.amount, "upgrade_review");
      if (q.promoAmount) check(samePromo(q, s.promotions.redeem(q.request, ref(p.id))), "upgrade_review");
      const grant = applyPaidUpgrade(s, { grantId: g.id, payment: ref(p.id), subscription: c.subscription,
        amount: p.amount, tax: p.tax, start: p.start, end: p.end, plan: q.plan, carryUsed: 0 });
      run("UPDATE hosted_orders SET product=? WHERE orderId=?", q.product, q.orderId);
      complete(q, "paid", ref(p.id));
      const referral = get("SELECT amount FROM ai_commissions WHERE payment=?", ref(p.id))?.amount ?? 0;
      s.audit("upgrade_cost_estimate", grant, {
        referral, contribution: upgradeContribution(q.amount, q.tax, referral,
          { aiBps: terms(c, q.plan).aiBps, fundedDiscount: q.funded ? q.promoAmount : 0 }),
      });
      applyState(currentContract(g.owner), sub);
      return grant;
    });
  }

  async function poll(key) {
    const q = read(key);
    if (q?.state !== "pending") return false;
    const g = get("SELECT * FROM grants WHERE id=?", q.grantId);
    const c = currentContract(g.owner);
    check(c?.orderId === q.orderId, "upgrade_review");
    const id = bare(c.subscription);
    const payment = await adapter.upgradePayment(id, key);
    if (!payment) return true;
    if (await adapter.failedUpgrade(payment, q, bare(c.customer), id)) {
      const sub = await adapter.subscription(id);
      tx(() => {
        if (pending(c)?.request !== key) return;
        matchesPeriod(c, latest(c), sub);
        check(sub.state === "active" && !sub.scheduled, "upgrade_review");
        reject(q);
        applyState(currentContract(g.owner), sub);
      });
    } else await reconcile(payment);
    return pending(c)?.request === key;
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
  // Only an already settled tag from this same order can be historical.
  function historical(p) {
    if (typeof p.upgrade !== "string" || p.discountId || p.discounts?.length) return false;
    const q = read(p.upgrade);
    return q?.state === "paid" && q.orderId === p.order && q.payment !== ref(p.id);
  }
  function supersede(c, prior, p, sub) {
    const q = pending(c);
    if (!q) return;
    check(p.renewal && !p.planChange && q.grantId === prior?.id && prior.end === p.start &&
      c.product === sub.product && !pendingChange(c) && c.customer === ref(p.customer), "upgrade_pending");
    // A later renewal alone does not prove the earlier charge failed. Keep its promo use reserved.
    complete(q, "rejected");
    s.audit("upgrade_superseded_by_renewal", c.orderId, { request: q.request, payment: ref(p.id) });
  }
  return { quote, pending, confirm, settle, status, poll, breakdown, historical, supersede };
}
