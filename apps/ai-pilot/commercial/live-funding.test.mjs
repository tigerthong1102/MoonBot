import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Ledger } from "../ledger.mjs";
import { periods } from "./periods.mjs";
import { liveFunding } from "./live-funding.mjs";
import { billing } from "./paddle.mjs";
import { fixture, id, config as paddle } from "./paddle-fixture.mjs";
import { plans } from "./catalog.mjs";
import { inference } from "./inference.mjs";
import { applyPaidUpgrade, upgradeCarryUsed } from "./upgrade-allowance.mjs";

const workspace = "11111111-1111-1111-1111-111111111111";
const policy = { workspace, ceilingMicros: 350000000, reserveMicros: 1000000 };
function setup(t, plan = plans[0]) {
  const f = fixture(plan, "live");
  const { s } = f;
  t.after(() => s.db.close());
  const data = { total_credits: 31, total_usage: 0 };
  const budget = { workspace_id: workspace, reset_interval: null, limit_usd: 350 };
  const calls = [];
  const api = async (path) => {
    calls.push(path);
    if (path === "workspaces/" + workspace + "/budgets/lifetime") return { data: budget };
    assert.equal(path, "credits");
    if (data.offline) throw Error("router_403");
    return { data };
  };
  const config = {
    environment: "live", workspace, guardrail: workspace, management: "fixture", master: Buffer.alloc(32),
  };
  const bind = () => inference(s, { ...config, liveFunding: policy }, api).fundingGuard;
  return { ...f, data, budget, calls, bind, api, config };
}

test("live requires a separate bound policy and never falls back to a sandbox declaration", async (t) => {
  const { s, config, api, bind, checkout, data } = setup(t);
  assert.throws(() => inference(s, { ...config, sandboxPrepaid: policy }, api), /funding_policy/);
  assert.throws(() => liveFunding(s, api, "fixture", "other", policy), /funding_policy/);
  await assert.rejects(checkout(), /funding_unknown/);
  const funds = bind();
  assert.throws(() => s.order("buyer", "plus"), /funding_unknown/);
  const { at } = await funds.refresh();
  assert.equal(funds.snapshot(at + 30001).status, "unknown");
  assert.equal(funds.snapshot(at - 1).status, "unknown");
  data.offline = true;
  await assert.rejects(checkout(), /router_403/);
  assert.equal(funds.snapshot().status, "unknown");
  assert.equal(s.contract("buyer"), undefined);
});

for (const plan of plans) test(plan.id + " requires both the initial and forecast allowance plus reserve before a live order", async (t) => {
  const { s, checkout, data, bind, b, t: paid } = setup(t, plan);
  const funds = bind();
  data.total_credits = plan.allowance / 1e6 + 1;
  data.total_usage = 1e-9;
  await assert.rejects(checkout(), /funding_low/);
  assert.equal(s.get("SELECT count(*) n FROM orders").n, 0);
  data.total_credits += 0.000001;
  await assert.rejects(checkout(), /renewal_shortfall/);
  assert.equal(s.contract("buyer"), undefined);
  data.total_credits = (2 * plan.allowance + 1000001) / 1e6;
  const link = await checkout();
  assert.equal(await checkout(), link);
  assert.equal(funds.snapshot().pending, plan.allowance);
  assert.equal(funds.snapshot().renewals, plan.allowance);
  data.offline = true;
  await assert.rejects(funds.refresh(), /router_403/);
  await b.reconcile(paid.id);
  await b.reconcile(paid.id);
  const snapshot = funds.snapshot();
  assert.equal(snapshot.pending, 0);
  assert.equal(snapshot.paid, plan.allowance);
  assert.equal(snapshot.committed, plan.allowance);
  assert.equal(snapshot.status, "unknown");
  assert.equal(s.active("buyer").credits, plan.allowance);
});

test("simultaneous orders cannot both claim one allowance, even if the catalog changes", async (t) => {
  const { s, calls, bind } = setup(t);
  const funds = bind();
  s.ledger.issue("other");
  const start = async (owner) => {
    await funds.refresh();
    return s.order(owner, "plus");
  };
  const attempts = await Promise.allSettled([start("buyer"), start("other")]);
  assert.deepEqual(attempts.map(a => a.status), ["fulfilled", "rejected"]);
  assert.match(attempts[1].reason.message, /renewal_shortfall/);
  assert.equal(calls.length, 2);
  s.catalog.recordRate("founder", 1, { plan: "plus", price: id("pri", 77), amount: 2200, allowance: 17000000 });
  assert.equal(funds.snapshot().pending, 15000000);
  assert.throws(() => s.order("other", "plus", 2), /funding_low/);
  assert.equal(s.contract("other"), undefined);
});

test("a falling balance blocks Paddle dispatch after customer setup, leaving a resumable order", async (t) => {
  const { s, b, bind, data, t: paid, checkout } = setup(t);
  bind();
  await assert.rejects(b.checkout("buyer", "buyer@example.org", "plus", async () => {
    data.total_credits = 9;
  }), /funding_low/);
  assert.equal(paid.custom_data, undefined);
  assert.equal(s.contract("buyer").phase, "pending");
  data.total_credits = 31;
  await checkout();
  assert.equal(s.get("SELECT count(*) n FROM orders").n, 1);
});

test("expired holds remain covered and actual settlements debit the cached balance once", async (t) => {
  const { s, checkout, b, t: paid, bind, data } = setup(t);
  const funds = bind();
  await checkout();
  await b.reconcile(paid.id);
  const g = s.active("buyer");
  const request = (id) => s.reserve("buyer", g.id, id, "openai/gpt-4.1-nano", 100, g.credits);
  request("one");
  assert.equal(funds.snapshot().committed, g.credits);
  assert.equal(funds.snapshot(g.end).held, 100);
  assert.equal(funds.snapshot(g.end).committed, 100);
  data.total_credits = 10;
  await funds.refresh();
  assert.throws(() => request("two"), /pending_reconciliation/);
  assert.throws(() => funds.requireCoverage("provision"), /funding_low/);
  s.ledger.settle("buyer", "one", "gen", 42);
  assert.throws(() => request("two"), /funding_low/);
  assert.equal(funds.snapshot().capacity, 8999958);
  assert.equal(funds.snapshot().committed, 14999958);
  data.total_credits = 16;
  data.total_usage = 0.000042;
  await funds.refresh();
  assert.equal(funds.snapshot().capacity, 14999958);
  request("three");
});

test("provider lifetime limits, malformed values and workspace identity fail closed", async (t) => {
  const { bind, data, budget } = setup(t);
  const funds = bind();
  budget.limit_usd = 9;
  assert.equal((await funds.refresh()).live.capacity, 8000000);
  budget.limit_usd = 351;
  await assert.rejects(funds.refresh(), /workspace_budget/);
  assert.equal(funds.snapshot().status, "unknown");
  budget.limit_usd = 350;
  data.total_usage = null;
  await assert.rejects(funds.refresh(), /funding_unknown/);
  budget.workspace_id = "wrong";
  await assert.rejects(funds.refresh(), /workspace_budget/);
});

test("lagging provider usage cannot restore spent credit on refresh or guard restart", async (t) => {
  const { s, b, checkout, t: payment, bind, data, api } = setup(t);
  data.total_credits = 32;
  data.total_usage = 1;
  const funds = bind();
  await checkout();
  await b.reconcile(payment.id);
  const g = s.active("buyer");
  s.reserve("buyer", g.id, "work", "openai/gpt-4.1-nano", 100, g.credits);
  s.ledger.settle("buyer", "work", "generation", 42);
  assert.equal(funds.snapshot().headroom, 0);
  await funds.refresh();
  assert.equal(funds.snapshot().capacity, 29999958);
  const temp = mkdtempSync(join(tmpdir(), "live-coverage-"));
  const file = join(temp, "ledger.sqlite");
  s.db.prepare("VACUUM INTO ?").run(file);
  const reopened = periods(new Ledger(file), "live");
  t.after(() => {
    reopened.db.close();
    rmSync(temp, { recursive: true, force: true });
  });
  const next = liveFunding(reopened, api, "fixture", workspace, policy);
  assert.throws(() => next.requireCoverage(), /funding_unknown/);
  assert.equal((await next.refresh()).live.headroom, 0);
  assert.equal(next.snapshot().capacity, 29999958);
  data.total_usage = 1.000042;
  assert.equal((await next.refresh()).live.capacity, 29999958);
});

async function renewing(t, plan = plans[0]) {
  const f = setup(t, plan);
  const { s, b, data, t: paid, checkout, sub } = f;
  const funds = f.bind();
  data.total_credits = 1 + 2 * plan.allowance / 1e6;
  await checkout();
  await b.reconcile(paid.id);
  const patches = [];
  const adapter = billing(s, { ...paddle, environment: "live" }, async (path, body, method) => {
    if (path.startsWith("/prices/")) {
      const p = plans.find((item) => path.endsWith(paddle[item.id].price));
      return {
        ...paid.items[0].price, id: paddle[p.id].price, product_id: paddle[p.id].product,
        unit_price: { amount: String(p.amount), currency_code: "USD" },
      };
    }
    if (path.endsWith("/cancel")) sub.scheduled_change = { action: "cancel" };
    if (method === "PATCH") patches.push(body);
    return sub;
  });
  const change = (plan, revision = 1) => adapter.manage("buyer", "change", plan, async () => {}, revision);
  return { ...f, funds, adapter, patches, change };
}

test("renewal shortfall stops new sales without taking away paid access or blocking cancellation", async (t) => {
  const { s, data, funds, adapter } = await renewing(t);
  const g = s.active("buyer");
  data.total_credits = 16;
  const { live } = await funds.refresh();
  assert.equal(live.status, "funded");
  assert.equal(live.shortfall, g.credits);
  assert.equal(s.get("SELECT count(*) n FROM ai_history WHERE subject='renewal_shortfall'").n, 1);
  funds.requireCoverage("provision");
  s.reserve("buyer", g.id, "work", "openai/gpt-4.1-nano", 100, g.credits);
  s.ledger.settle("buyer", "work", "gen", 42);
  data.total_credits = 46;
  await funds.refresh();
  s.ledger.issue("other");
  assert.throws(() => s.order("other", "plus"), /renewal_shortfall/);
  assert.equal(s.contract("other"), undefined);
  data.offline = true;
  await adapter.manage("buyer", "cancel", null, async () => {});
  assert.equal(funds.snapshot().renewals, 0);
  assert.equal(s.active("buyer").spent, 42);
  data.offline = false;
  await funds.refresh();
  assert.ok(s.order("other", "plus").orderId);
});

test("only a fully covered upgrade reaches Paddle, using the contract price revision", async (t) => {
  const { s, data, funds, patches, change } = await renewing(t);
  s.catalog.recordRate("founder", 1, { plan: "super", price: id("pri", 88), amount: 10900, allowance: 80000000 });
  data.total_credits = 85.999999;
  await assert.rejects(change("super", 2), /renewal_shortfall/);
  assert.deepEqual(patches, []);
  assert.equal(s.contract("buyer").nextPlan, null);
  assert.equal(funds.snapshot().renewals, 15000000);
  data.total_credits = 86;
  await change("super", 2);
  assert.equal(patches.length, 1);
  assert.equal(patches[0].items[0].price_id, paddle.super.price);
  assert.equal(patches[0].proration_billing_mode, "do_not_bill");
  assert.equal(funds.snapshot().renewals, 70000000);
  assert.equal(funds.snapshot().headroom, 0);
  assert.equal(s.active("buyer").credits, 15000000);
  assert.equal(s.get("SELECT count(*) n FROM grants").n, 1);
});

async function immediateUpgrade(t, aiBps) {
  const { s: old, data, api, config } = setup(t);
  const s = periods(old.ledger, "live", { commercial: true });
  const funds = inference(s, { ...config, liveFunding: policy }, api).fundingGuard;
  data.total_credits = 41;
  await funds.refresh();
  const catalog = s.catalog.read();
  const revision = aiBps === undefined ? catalog.revision : s.catalog.publish("admin", catalog.revision, catalog.plans, aiBps);
  const { orderId } = s.order("buyer", "starter", revision);
  s.run("UPDATE ai_customers SET customer='dodo:cus_buy'");
  s.run("UPDATE orders SET session='dodo:pay_original'");
  const start = Date.now() - 86400000;
  const subscription = "dodo:sub_buy";
  const grantId = s.grant(s.contract("buyer"), {
    subscription, payment: "dodo:pay_original", plan: "starter", tax: 100, fee: null, invoice: null,
    start, end: start + 30 * 86400000,
  });
  s.run("UPDATE ai_contracts SET state='active',renew=1");
  s.db.exec(`CREATE TABLE hosted_plan_changes(orderId TEXT PRIMARY KEY,grantId TEXT,plan TEXT);
    CREATE TABLE hosted_upgrades(request TEXT PRIMARY KEY,orderId TEXT,grantId TEXT,plan TEXT,
      amount INTEGER,tax INTEGER,credit INTEGER,expiresAt INTEGER,state TEXT)`);
  const pending = (amount = 1033) => s.run(
    "INSERT INTO hosted_upgrades VALUES('request',?,?,'plus',?,103,967,1,'pending')", orderId, grantId, amount,
  );
  return { s, funds, data, pending, grantId, subscription, revision };
}

test("an uncertain immediate charge reserves both full Plus periods without counting any expected customer funds", async t => {
  const { s, funds, data, pending, revision } = await immediateUpgrade(t);
  const before = funds.snapshot();
  s.catalog.recordRate("admin", revision, { plan: "plus", price: "pdt_new_plus", amount: 3000 }, "dodo");
  pending();
  const during = funds.snapshot();
  assert.equal(during.capacity, before.capacity);
  assert.equal(during.paid, 8000000);
  assert.equal(during.pending, 16000000);
  assert.equal(during.committed, 24000000);
  assert.equal(during.renewals, 16000000);
  assert.equal(during.headroom, 0);
  funds.requireCoverage("upgrade");
  s.ledger.issue("second");
  assert.throws(() => s.order("second", "starter", revision + 1), /funding_low|renewal_shortfall/);
  assert.equal(s.contract("second"), undefined);
  data.total_credits = 40.999999;
  await funds.refresh();
  assert.equal(funds.snapshot().shortfall, 1);
  assert.throws(() => funds.requireCoverage("upgrade"), /renewal_shortfall/);
  data.total_credits = 24.999999;
  await funds.refresh();
  assert.throws(() => funds.requireCoverage("upgrade"), /funding_low/);
  s.run("UPDATE hosted_upgrades SET state='failed'");
  assert.equal(funds.snapshot().pending, 0);
  assert.equal(funds.snapshot().renewals, before.renewals);
  assert.equal(funds.snapshot().paid, before.paid);
});

test("discounted upgrades reserve the full pinned renewal even after a budget change", async t => {
  const aiBps = 7459, payment = "dodo:pay_extra";
  const { s, funds, pending, grantId, subscription, revision } = await immediateUpgrade(t, aiBps);
  s.catalog.publish("admin", revision, s.catalog.read().plans, 9501);
  const start = Date.now(), end = start + 30 * 86400000;
  s.promotions.publish("admin", 1, [{ code: "PLUS-E12CD7A48B95F032BDA0", active: true, start, end,
    plans: ["plus"], actions: ["upgrade"], cents: 100, maxUses: 10, perBuyer: 1,
    allowReferral: false, funded: false }]);
  s.promotions.reserve("buyer", "upgrade", "plus", 1033, "PLUS-E12CD7A48B95F032BDA0", 100, "request");
  pending(933);
  assert.equal(funds.snapshot().paid, 1000 * aiBps);
  assert.equal(funds.snapshot().pending, 2000 * aiBps);
  assert.equal(funds.snapshot().renewals, 2000 * aiBps);
  s.ledger.tx(() => {
    s.promotions.redeem("request", payment);
    applyPaidUpgrade(s, { grantId, subscription, plan: "plus", payment, amount: 933, tax: 103, start, end });
    s.run("UPDATE hosted_upgrades SET state='paid'");
  });
  const { paid, renewals } = funds.snapshot();
  assert.equal(paid, 1900 * aiBps);
  assert.equal(renewals, 2000 * aiBps);
});

test("a pending immediate upgrade cannot use an unknown plan or release its reserve on a timeout", async t => {
  const { s, data, funds, pending } = await immediateUpgrade(t);
  pending();
  data.offline = true;
  await assert.rejects(funds.refresh(), /router_403/);
  assert.equal(funds.snapshot().pending, 16000000);
  assert.equal(funds.snapshot().renewals, 16000000);
  assert.throws(() => funds.requireCoverage("upgrade"), /funding_unknown/);
  s.run("UPDATE hosted_upgrades SET plan='missing'");
  assert.throws(() => funds.snapshot(), /funding_unknown/);
});

for (const spent of [0, 900000])
  test("settled immediate upgrade releases the old balance and protects a full renewal after " + spent + " micros used", async t => {
    const { s, funds, pending, grantId, subscription } = await immediateUpgrade(t);
    if (spent) {
      s.reserve("buyer", grantId, "work", "openai/gpt-4.1-nano", spent, 8000000);
      s.ledger.settle("buyer", "work", "gen-upgrade", spent);
    }
    pending();
    const before = funds.snapshot();
    const target = s.catalog.read().plans.find(p => p.id === "plus");
    const carryUsed = upgradeCarryUsed(s.active("buyer"), target, 1033);
    const start = Date.now();
    s.ledger.tx(() => {
      applyPaidUpgrade(s, { grantId, subscription, plan: "plus", payment: "dodo:pay_extra", amount: 1033,
        tax: 103, start, end: start + 30 * 86400000, carryUsed });
      s.run("UPDATE hosted_upgrades SET state='paid'");
    });
    const after = funds.snapshot();
    assert.equal(after.capacity, before.capacity);
    assert.equal(after.pending, 0);
    assert.equal(after.paid, 16000000 - carryUsed);
    assert.equal(after.committed, after.paid);
    assert.equal(after.renewals, 16000000);
    assert.equal(after.headroom, after.capacity - after.paid - after.renewals);
  });

test("downgrades remain available during an outage and retain the original reserve until payment", async (t) => {
  const { s, data, funds, change, patches } = await renewing(t, plans[2]);
  data.offline = true;
  await change("plus");
  assert.equal(patches.length, 1);
  assert.equal(funds.snapshot().renewals, 150000000);
  const c = s.contract("buyer");
  const start = s.active("buyer").end;
  s.grant(c, {
    payment: id("txn", 23), subscription: c.subscription, start, end: start + 30 * 86400000,
    plan: "plus", tax: 0, fee: 145, invoice: null,
  });
  assert.equal(s.active("buyer").credits, 150000000);
  assert.equal(s.current("buyer", start).credits, 15000000);
  assert.equal(funds.snapshot().renewals, 15000000);
  assert.equal(funds.snapshot().paid, 165000000);
});

test("an existing payment link remains resumable if only projected renewals are short", async (t) => {
  const { s, bind, data, checkout } = setup(t);
  const funds = bind();
  data.total_credits = 61;
  const link = await checkout();
  s.ledger.issue("other");
  s.order("other", "plus");
  assert.equal(funds.snapshot().headroom, 0);
  data.total_credits = 31;
  assert.equal(await checkout(), link);
  assert.equal(funds.snapshot().shortfall, 30000000);
  data.total_credits = 30;
  await assert.rejects(checkout(), /funding_low/);
});

test("one-time orders use the full paid allowance without a recurring reserve", async (t) => {
  const { s, bind, data } = setup(t);
  const funds = bind();
  data.total_credits = 16;
  await funds.refresh();
  assert.equal(s.order("buyer", "plus", 1, null, 500000).currency, "VND");
  assert.equal(funds.snapshot().headroom, 0);
  assert.equal(funds.snapshot().renewals, 0);
});

test("an outstanding hold is not proof that it explains historical usage on first sample", async (t) => {
  const { s, data, bind, checkout, b, t: payment, api } = setup(t);
  bind();
  await checkout();
  await b.reconcile(payment.id);
  const g = s.active("buyer");
  s.reserve("buyer", g.id, "open", "openai/gpt-4.1-nano", 250000, g.credits);
  s.db.exec("DROP TABLE ai_funding_history");
  data.total_credits = 22;
  data.total_usage = 1;
  const guard = liveFunding(s, api, "fixture", workspace, policy);
  assert.equal((await guard.refresh()).live.capacity, 20000000);
  s.ledger.settle("buyer", "open", "generation", 250000);
  assert.equal(guard.snapshot().capacity, 19750000);
  assert.equal((await guard.refresh()).live.capacity, 19750000);
  const reopened = liveFunding(s, api, "fixture", workspace, policy);
  assert.equal((await reopened.refresh()).live.capacity, 19750000);
  data.total_usage = 1.25;
  assert.equal((await reopened.refresh()).live.capacity, 19750000);
});

test("a resumable pause does not free Ultra capital for a second Super subscription", async (t) => {
  const { s, sub, b, funds, t: payment } = await renewing(t, plans[2]);
  const contract = s.contract("buyer");
  const now = Date.parse(sub.updated_at);
  const resume = new Date(now + 60 * 86400000).toISOString();
  s.ledger.issue("other");
  for (const [status, scheduled_change] of [
    ["active", { action: "pause", effective_at: payment.billing_period.ends_at, resume_at: resume }],
    ["paused", { action: "resume", effective_at: resume }],
    ["paused", null],
    ["active", {}],
    ["past_due", { action: "cancel" }],
    ["active", null],
  ]) {
    Object.assign(sub, { status, scheduled_change });
    await b.refresh(contract);
    assert.equal(funds.snapshot().renewals, 150000000);
    assert.throws(() => s.order("other", "super"), /renewal_shortfall/);
    assert.equal(s.contract("other"), undefined);
  }
  assert.equal(s.active("buyer").credits, 150000000);
  sub.scheduled_change = { action: "cancel" };
  await b.refresh(contract);
  assert.equal(funds.snapshot().renewals, 0);
  assert.equal(funds.snapshot().committed, 150000000);
  sub.scheduled_change = null;
  sub.updated_at = new Date(now + 1000).toISOString();
  await b.refresh(contract);
  sub.scheduled_change = { action: "cancel" };
  sub.updated_at = new Date(now).toISOString();
  await b.refresh(contract);
  assert.equal(funds.snapshot().renewals, 150000000);
  sub.status = "canceled";
  sub.updated_at = new Date(now + 2000).toISOString();
  await b.refresh(contract);
  assert.equal(funds.snapshot().renewals, 0);
});

test("old renew=0 is ambiguous until Paddle confirms cancellation, even after migration", async (t) => {
  const { s, funds, b, sub } = await renewing(t);
  s.run("UPDATE ai_contracts SET renew=0");
  if (s.all("PRAGMA table_info(ai_contracts)").some(c => c.name === "scheduledAction"))
    s.db.exec("ALTER TABLE ai_contracts DROP COLUMN scheduledAction");
  for (let i = 0; i < 2; i++) {
    periods(s.ledger, "live");
    assert.equal(funds.snapshot().renewals, 15000000);
  }
  sub.scheduled_change = { action: "cancel" };
  await b.refresh(s.contract("buyer"));
  periods(s.ledger, "live");
  assert.equal(funds.snapshot().renewals, 0);
});

test("restore preserves a legacy cost warning without charging the customer or reserving it twice", async (t) => {
  const { s, funds, api } = await renewing(t);
  const g = s.active("buyer");
  s.reserve("buyer", g.id, "late", "openai/gpt-4.1-nano", 100, g.credits);
  s.run("INSERT INTO ai_evidence VALUES('buyer','late','gen-late',NULL,NULL,25000)");
  s.db.exec("DROP TABLE ai_cost_excess");
  for (let i = 0; i < 2; i++) {
    const restored = periods(s.ledger, "live");
    const risk = liveFunding(restored, api, "fixture", workspace, policy);
    assert.equal(risk.snapshot(g.end).held, 25000);
    assert.equal(restored.get("SELECT paused FROM ai_controls WHERE scope='inference'").paused, 1);
  }
  assert.equal(funds.snapshot().shortfall, 24900);
  assert.equal(s.current("buyer").spent, 100);
  assert.equal(s.get("SELECT count(*) n FROM ai_history WHERE action='cost_overrun'").n, 1);
});

test("seller-managed admission preserves real cash, unsettled costs and the workspace ceiling", async t => {
  const {s, api, data, budget, checkout, b, t:paid, config} = setup(t);
  const funds = inference(s, {...config, liveFunding: {...policy, sellerManaged:true}}, api).fundingGuard;
  data.total_credits = 1.000150;
  await checkout();
  await b.reconcile(paid.id);
  const g = s.active("buyer");
  const request = (id, amount) => s.reserve("buyer",g.id,id,"openai/gpt-4.1-nano",amount,g.credits);
  const state = funds.snapshot();
  assert.equal(state.status, "low");
  assert.equal(state.capacity, 150);
  assert.equal(state.headroom, 0);
  assert.equal(state.shortfall, 2*g.credits-150);
  assert.equal(state.admission.headroom, 349000000-2*g.credits);
  assert.throws(()=>request("over",151), /funding_low/);
  assert.throws(()=>funds.requireCoverage("dispatch"), /funding_low/);
  request("one",100);
  assert.equal(funds.snapshot().admission.cash,50);
  funds.requireCoverage("dispatch",50);
  assert.throws(()=>funds.requireCoverage("dispatch",51), /funding_low/);
  s.ledger.settle("buyer","one","generation",42);
  assert.equal(funds.snapshot().admission.cash,108);
  assert.throws(()=>request("second",109), /funding_low/);
  data.total_usage = 0.000042;
  data.total_credits = 1.000042;
  await funds.refresh();
  for (const action of ["checkout","provision","upgrade","dispatch"]) {
    assert.throws(()=>funds.requireCoverage(action,1), /funding_low/);
  }
  data.total_credits = 2;
  budget.limit_usd = 16;
  await funds.refresh();
  assert.throws(()=>funds.requireCoverage("checkout"), /renewal_shortfall/);
  request("second",109);
  data.offline = true;
  await assert.rejects(funds.refresh(), /router_403/);
  assert.throws(()=>funds.requireCoverage("checkout"), /funding_unknown/);
});
