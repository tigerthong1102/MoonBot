import { randomInt } from "node:crypto";
import { requireState as check } from "./periods.mjs";
import { enabledModels } from "./allowance.mjs";
import { plans } from "./catalog.mjs";
const ids = plans.map((p) => p.id);
function endOfMonthPeriod(start) {
  const local = new Date(start + 7 * 3600000);
  const day = local.getUTCDate();
  local.setUTCDate(1);
  local.setUTCMonth(local.getUTCMonth() + 1);
  const last = new Date(local);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  local.setUTCDate(Math.min(day, last.getUTCDate()));
  return local.getTime() - 7 * 3600000;
}
export function payosBilling(s, { api, origin, allowedOwners = [], beforeSale } = {}) {
  s.db
    .exec(`CREATE TABLE IF NOT EXISTS vn_rates(version INTEGER PRIMARY KEY, revision INTEGER NOT NULL, prices TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS vn_payments(code INTEGER PRIMARY KEY, orderId TEXT UNIQUE NOT NULL REFERENCES orders(id),
 version INTEGER NOT NULL REFERENCES vn_rates(version),amount INTEGER NOT NULL,link TEXT UNIQUE, status TEXT NOT NULL,
 created INTEGER NOT NULL, expires INTEGER NOT NULL, verified INTEGER, receipt TEXT UNIQUE);`);
  const rates = () => {
    const r = s.get("SELECT * FROM vn_rates ORDER BY version DESC LIMIT 1");
    return {
      version: r?.version ?? 0,
      catalogRevision: r?.revision ?? s.catalog.read().revision,
      prices: r ? JSON.parse(r.prices) : Object.fromEntries(ids.map((id) => [id, 0])),
    };
  };
  function publish(actor, expected, revision, prices) {
    return s.ledger.tx(() => {
      check(rates().version === expected && revision === s.catalog.read().revision, "stale_catalog");
      check(
        prices &&
          Object.keys(prices).length === ids.length &&
          ids.every(
            (id) =>
              Number.isSafeInteger(prices[id]) &&
              (prices[id] === 0 || (prices[id] >= 2000 && prices[id] <= 999999999)),
          ),
        "invalid_vnd",
      );
      s.run("INSERT INTO vn_rates VALUES(?,?,?)", expected + 1, revision, JSON.stringify(prices));
      s.audit("payos_rates", String(expected + 1), { actor, revision, prices });
      return rates();
    });
  }
  const payment = (code) =>
    s.get("SELECT v.*,o.owner,o.sku plan FROM vn_payments v JOIN orders o ON o.id=v.orderId WHERE v.code=?", code);
  const eligible = (owner) =>
    api && typeof beforeSale === "function" && Array.isArray(allowedOwners) && allowedOwners.includes(owner);
  function view(owner) {
    const c = s.contract(owner);
    if (c?.currency === "VND") {
      const row = s.get("SELECT * FROM vn_payments WHERE orderId=?", c.orderId);
      check(row, "payos_review");
      if (row.status === "paid") {
        if (s.current(owner)) return { prepaid: true, prices: {} };
        if (s.get("SELECT 1 FROM grants WHERE orderId=? AND end<=?", c.orderId, Date.now())) {
          s.run("UPDATE ai_contracts SET retired=1,state='canceled' WHERE orderId=? AND retired=0", c.orderId);
        } else return { prepaid: true, prices: {} };
      } else return { prices: {}, pending: { orderCode: row.code, plan: c.sku, amount: row.amount } };
    } else if (c) return undefined;
    const r = rates();
    if (eligible(owner) && r.catalogRevision === s.catalog.read().revision && ids.some((id) => r.prices[id]))
      return r;
  }
  function bind(row, id) {
    check(typeof id === "string" && /^[0-9a-f]{32}$/.test(id), "payos_review");
    check(
      s.run("UPDATE vn_payments SET link=? WHERE code=? AND (link IS NULL OR link=?)", id, row.code, id)
        .changes === 1,
      "payos_review",
    );
  }
  function apply(code, details, notice) {
    return s.ledger.tx(() => {
      const row = payment(code);
      check(
        row &&
          details.orderCode === code &&
          details.amount === row.amount &&
          (!details.currency || details.currency === "VND"),
        "payos_review",
      );
      if (notice) check(notice.paymentLinkId === details.id && notice.amount === row.amount, "payos_review");
      check(row.link && row.link === details.id, "payos_review");
      if (row.status === "paid") {
        check(!notice || row.receipt === notice.reference, "payos_review");
        return { paid: true };
      }
      check(row.status === "pending", "payos_review");
      const contract = s.contract(row.owner);
      check(contract?.orderId === row.orderId && contract.currency === "VND", "payos_review");
      if (details.status === "PAID") {
        check(
          !s.get("SELECT 1 FROM vn_payments WHERE receipt=?", details.transactions?.[0]?.reference ?? null),
          "payos_review",
        );
        check(details.amountPaid === row.amount && details.amountRemaining === 0, "payos_review");
        const tx = details.transactions;
        check(
          Array.isArray(tx) &&
            tx.length === 1 &&
            tx[0].amount === row.amount &&
            typeof tx[0].reference === "string" &&
            tx[0].reference.trim() &&
            (!notice || tx[0].reference === notice.reference),
          "payos_review",
        );
        const now = Date.now(),
          paymentId = "payos:" + details.id;
        s.run(
          "UPDATE vn_payments SET status='paid',verified=?,receipt=? WHERE code=?",
          now,
          tx[0].reference,
          code,
        );
        s.run("UPDATE orders SET session=? WHERE id=?", paymentId, row.orderId);
        s.grant(s.contract(row.owner), {
          payment: paymentId,
          subscription: paymentId,
          plan: row.plan,
          start: now,
          end: endOfMonthPeriod(now),
          tax: null,
          fee: null,
          invoice: null,
        });
        s.run("UPDATE ai_contracts SET state='active',renew=0 WHERE orderId=?", row.orderId);
        s.audit("payos_verified", row.orderId, { code, amount: row.amount });
        return { paid: true };
      }
      check(!notice, "payos_review");
      if (["CANCELLED", "EXPIRED"].includes(details.status) && details.amountPaid === 0) {
        s.run("UPDATE vn_payments SET status='closed' WHERE code=?", code);
        s.run("UPDATE ai_contracts SET retired=1,state='canceled' WHERE orderId=?", row.orderId);
        s.run("UPDATE orders SET state='canceled' WHERE id=?", row.orderId);
        s.audit("payos_closed", row.orderId, { code });
        return { closed: true };
      }
      check(details.status === "PENDING" && details.amountPaid === 0 && Date.now() < row.expires, "payos_review");
      return { url: "https://pay.payos.vn/web/" + details.id };
    });
  }
  async function reconcile(code, notice) {
    const row = payment(code);
    check(row?.link && api, "payos_review");
    if (row.status === "paid") {
      check(!notice || row.receipt === notice.reference, "payos_review");
      return { paid: true };
    }
    return apply(code, await api.get(code), notice);
  }
  async function checkout(owner, body, authorize) {
    check(eligible(owner), "payos_disabled");
    await authorize();
    if (body.orderCode !== undefined) {
      check(Number.isSafeInteger(body.orderCode) && payment(body.orderCode)?.owner === owner, "payos_review");
      const result = await reconcile(body.orderCode);
      await authorize();
      if (result.url) s.enabled("checkout", owner);
      return result;
    }
    const { plan, amount, version, revision } = body;
    check(ids.includes(plan) && Number.isSafeInteger(amount) && amount > 0, "invalid_vnd");
    s.enabled("checkout", owner);
    await beforeSale(plan, owner);
    await authorize();
    const row = s.ledger.tx(() => {
      const offer = view(owner);
      check(
        !s.contract(owner) &&
          offer &&
          offer.version === version &&
          offer.catalogRevision === revision &&
          offer.prices[plan] === amount,
        "stale_catalog",
      );
      const p = s.catalog.read().plans.find((p) => p.id === plan);
      check(enabledModels(s, p.models).length, "model_unavailable");
      const c = s.order(owner, plan, revision);
      const code = randomInt(100000000000, 100000000000000);
      const now = Date.now(),
        expires = now + 15 * 60000;
      s.run("UPDATE orders SET currency='VND',amount=?,state='dispatching' WHERE id=?", amount, c.orderId);
      s.run(
        "INSERT INTO vn_payments(code,orderId,version,amount,status,created,expires) VALUES(?,?,?,?,'pending',?,?)",
        code,
        c.orderId,
        version,
        amount,
        now,
        expires,
      );
      s.audit("payos_pending", c.orderId, { code, version, amount });
      return payment(code);
    });
    const d = await api.create({
      orderCode: row.code,
      amount,
      description: "SB" + String(row.code).slice(-7),
      returnUrl: origin + "/",
      cancelUrl: origin + "/",
      expiredAt: Math.floor(row.expires / 1000),
    });
    check(d.orderCode === row.code && d.amount === amount && d.currency === "VND", "payos_review");
    bind(row, d.paymentLinkId);
    await authorize();
    s.enabled("checkout", owner);
    if (payment(row.code).status === "paid") return { paid: true };
    check(payment(row.code).status === "pending" && Date.now() < row.expires, "payos_review");
    return { url: "https://pay.payos.vn/web/" + d.paymentLinkId };
  }
  async function webhook(payload) {
    check(api, "payos_disabled");
    const notice = api.verifyWebhook(payload);
    const row = payment(notice.orderCode);
    if (!row) return;
    check(notice.amount === row.amount && (!row.link || notice.paymentLinkId === row.link), "payos_review");
    await reconcile(row.code, notice);
  }
  const summary = () => s.all("SELECT status,count(*) orders,sum(amount) vnd FROM vn_payments GROUP BY status");
  return { view, checkout, webhook, rates, publish, summary };
}
