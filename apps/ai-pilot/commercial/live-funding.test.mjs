import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Ledger } from "../ledger.mjs";
import { periods } from "./periods.mjs";
import { liveFunding } from "./live-funding.mjs";
import { fixture, id } from "./paddle-fixture.mjs";
import { plans } from "./catalog.mjs";
import { inference } from "./inference.mjs";

const workspace = "11111111-1111-1111-1111-111111111111";
const policy = { workspace, ceilingMicros: 250000000, reserveMicros: 1000000 };
function setup(t, plan = plans[0]) {
  const f = fixture(plan, "live");
  const { s } = f;
  t.after(() => s.db.close());
  const data = { total_credits: 11, total_usage: 0 };
  const budget = { workspace_id: workspace, reset_interval: null, limit_usd: 250 };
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

for (const plan of plans) test(plan.id + " requires the full allowance plus reserve before a live order", async (t) => {
  const { s, checkout, data, bind, b, t: paid } = setup(t, plan);
  const funds = bind();
  data.total_credits = plan.allowance / 1e6 + 1;
  data.total_usage = 1e-9;
  await assert.rejects(checkout(), /funding_low/);
  assert.equal(s.get("SELECT count(*) n FROM orders").n, 0);
  data.total_credits += 0.000001;
  const link = await checkout();
  assert.equal(await checkout(), link);
  assert.equal(funds.snapshot().pending, plan.allowance);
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
  assert.match(attempts[1].reason.message, /funding_low/);
  assert.equal(calls.length, 2);
  s.catalog.recordRate("founder", 1, { plan: "plus", price: id("pri", 77), amount: 2200, allowance: 12000000 });
  assert.equal(funds.snapshot().pending, 10000000);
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
  data.total_credits = 11;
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
  assert.equal(funds.snapshot().committed, 9999958);
  data.total_credits = 11;
  data.total_usage = 0.000042;
  await funds.refresh();
  assert.equal(funds.snapshot().capacity, 9999958);
  request("three");
});

test("provider lifetime limits, malformed values and workspace identity fail closed", async (t) => {
  const { bind, data, budget } = setup(t);
  const funds = bind();
  budget.limit_usd = 9;
  assert.equal((await funds.refresh()).live.capacity, 8000000);
  budget.limit_usd = 251;
  await assert.rejects(funds.refresh(), /workspace_budget/);
  assert.equal(funds.snapshot().status, "unknown");
  budget.limit_usd = 250;
  data.total_usage = null;
  await assert.rejects(funds.refresh(), /funding_unknown/);
  budget.workspace_id = "wrong";
  await assert.rejects(funds.refresh(), /workspace_budget/);
});

test("lagging provider usage cannot restore spent credit on refresh or guard restart", async (t) => {
  const { s, b, checkout, t: payment, bind, data, api } = setup(t);
  data.total_credits = 12;
  data.total_usage = 1;
  const funds = bind();
  await checkout();
  await b.reconcile(payment.id);
  const g = s.active("buyer");
  s.reserve("buyer", g.id, "work", "openai/gpt-4.1-nano", 100, g.credits);
  s.ledger.settle("buyer", "work", "generation", 42);
  assert.equal(funds.snapshot().headroom, 0);
  await funds.refresh();
  assert.equal(funds.snapshot().capacity, 9999958);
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
  assert.equal(next.snapshot().capacity, 9999958);
  data.total_usage = 1.000042;
  assert.equal((await next.refresh()).live.capacity, 9999958);
});
