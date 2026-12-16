import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { inferenceFixture } from "./inference-fixture.mjs";
import { inference } from "./inference.mjs";
import { fixture } from "./paddle-fixture.mjs";
import { plans } from "./catalog.mjs";
import { lookupAccounts } from "./account-lookup.mjs";

function setup(t) {
  const f = inferenceFixture();
  f.s.funding = f.ai.fundingGuard;
  t.after(() => f.s.db.close());
  return f;
}

for (const plan of plans)
  test(plan.id + " provisions its own provider limit only after activation", async (t) => {
    const { s, checkout, b, t: payment } = fixture(plan, "live");
    t.after(() => s.db.close());
    const provider = inferenceFixture();
    t.after(() => provider.s.db.close());
    const { config, keys, calls } = provider;
    const ai = inference(
      s,
      {
        ...config,
        environment: "live",
        liveFunding: { workspace: config.workspace, ceilingMicros: 500000000, reserveMicros: 1000000 },
      },
      async (path, ...args) => {
        if (path === "credits") return { data: { total_credits: 500, total_usage: 0 } };
        if (path.endsWith("budgets/lifetime"))
          return { data: { workspace_id: config.workspace, limit_usd: 500, reset_interval: null } };
        return provider.api(path, ...args);
      },
    );
    await ai.funding();
    await checkout();
    await ai.activate();
    assert.equal(keys.length, 0);
    await b.reconcile(payment.id);
    await b.reconcile(payment.id);
    await Promise.all([ai.activate(), ai.activate()]);
    await ai.activate();
    assert.equal(keys.length, 1);
    assert.equal(calls.length, 0);
    const [key] = keys;
    assert.equal(key.limit, plan.allowance / 1e6);
    assert.equal(key.limit_reset, null);
    assert.equal(key.policy, config.guardrail);
    assert.equal(Date.parse(key.expires_at), s.active("buyer").end);
    assert.equal(key.workspace_id, config.workspace);
    assert.doesNotMatch(key.name, /buyer|@/);
    const { rows } = lookupAccounts(s, { field: "providerName", value: key.name });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].owner, "buyer");
    assert.equal(rows[0].providerLimit, plan.allowance);
    assert.equal(rows[0].provisioning, "ready");
    assert.equal((await ai.providerUsage(key.name)).matches, true);
    key.limit = 1000;
    assert.equal((await ai.providerUsage(key.name)).matches, false);
  });

test("first requests racing activation reuse the same isolated period keys", async (t) => {
  const { ai, s, draft, keys, calls } = setup(t);
  await Promise.all([ai.activate(), draft("a"), draft("b"), draft("c")]);
  assert.equal(keys.length, 3);
  assert.equal(new Set(calls.map((c) => c.key)).size, 3);
  assert.equal(new Set(calls.map((c) => c.body.user)).size, 3);
  assert.ok(keys.every((k) => k.limit === 0.2));
  s.run("UPDATE ai_periods SET ceiling=? WHERE grantId=?", s.active("a").spent, s.active("a").id);
  await assert.rejects(draft("a"), /allowance_exhausted/);
  await draft("b");
  assert.equal(calls.length, 4);
  assert.equal(s.active("a").spent, 4);
  assert.equal(s.active("b").spent, 8);
  assert.equal(s.active("c").spent, 4);
  await assert.rejects(ai.providerUsage(randomUUID()), /invalid_lookup/);
});

test("paused, frozen and expired accounts never block an eligible neighbor", async (t) => {
  const { s, ai, keys } = setup(t);
  s.run("INSERT INTO ai_controls(scope,paused) VALUES('owner:a',1)");
  s.freeze("b", "fixture");
  s.run("UPDATE ai_controls SET paused=1 WHERE scope='provision'");
  await ai.activate();
  assert.equal(keys.length, 0);
  s.run("UPDATE ai_controls SET paused=0 WHERE scope='provision'");
  await ai.activate();
  assert.equal(keys.length, 1);
  assert.equal(s.get("SELECT grantId FROM ai_keys").grantId, s.current("c").id);
  s.run("UPDATE grants SET end=? WHERE owner='a'", Date.now() - 1);
  s.run("UPDATE ai_controls SET paused=0 WHERE scope='owner:a'");
  await ai.activate();
  assert.equal(keys.length, 1);
});

test("missing funds and an uncertain provider response do not create duplicate keys", async (t) => {
  const { s, ai, keys, options } = setup(t);
  s.run("UPDATE ai_contracts SET state='paused' WHERE owner!='a'");
  options.credits.total_credits = 0;
  await assert.rejects(ai.activate(), /funding_low/);
  assert.equal(keys.length, 0);
  options.credits.total_credits = 1;
  options.lost = true;
  await assert.rejects(ai.activate(), /lost/);
  await ai.activate();
  assert.equal(keys.length, 1);
  assert.equal(s.get("SELECT state FROM ai_keys").state, "creating");
});

test("sandbox can lower each provider cap independently without changing the signed offers", async (t) => {
  const { s, config, api, keys } = setup(t);
  const limits = { plus: 19000, super: 99000, ultra: 190000 };
  assert.throws(
    () => inference(s, { ...config, sandboxKeyLimits: { ...limits, plus: 200001 } }, api),
    /staging_limit/,
  );
  const ai = inference(s, { ...config, sandboxKeyLimits: limits }, api);
  s.funding = ai.fundingGuard;
  for (const [i, owner] of config.owners.entries()) {
    const g = s.active(owner);
    s.run("UPDATE ai_periods SET plan=? WHERE grantId=?", plans[i].id, g.id);
    s.run("UPDATE grants SET credits=? WHERE id=?", plans[i].allowance, g.id);
  }
  for (let i = 0; i < 3; i++) await ai.activate();
  assert.deepEqual(
    keys.map((k) => k.limit).sort((a, b) => a - b),
    [0.019, 0.099, 0.19],
  );
  assert.deepEqual(
    config.owners.map((owner) => s.active(owner).credits),
    plans.map((p) => p.allowance),
  );
});

test("a renewal gets a distinct key and keeps the previous period available for reconciliation", async (t) => {
  const { s, ai, keys } = setup(t);
  s.run("UPDATE ai_contracts SET state='paused' WHERE owner!='a'");
  await ai.activate();
  const old = s.active("a");
  const renewal = {
    payment: "renew",
    subscription: "a",
    plan: "plus",
    start: old.end,
    end: old.end + 30 * 86400000,
    fee: null,
    tax: 0,
    invoice: null,
  };
  s.grant(s.contract("a"), renewal);
  await ai.activate();
  assert.equal(keys.length, 1);
  t.mock.timers.enable({ apis: ["Date"], now: old.end });
  await ai.activate();
  assert.equal(keys.length, 2);
  assert.notEqual(keys[0].hash, keys[1].hash);
  const row = (name) => lookupAccounts(s, { field: "providerName", value: name }).rows[0];
  assert.equal(row(keys[0].name).current, false);
  assert.equal(row(keys[1].name).payment, "renew");
  assert.equal(row(keys[1].name).current, true);
  assert.equal(Date.parse(keys[1].expires_at), renewal.end);
});

test("the subscription worker serializes activation and drains before shutdown", async (t) => {
  const { startWorkers } = await import("./runtime.mjs");
  t.mock.timers.enable({ apis: ["setInterval"] });
  const pending = Promise.withResolvers();
  let attempts = 0,
    stopped = false;
  const noop = async () => {};
  const stop = startWorkers(
    { work: {}, drain: noop, recurring: { tick: noop } },
    { drain: noop },
    noop,
    async () => {
      attempts++;
      await pending.promise;
    },
  );
  t.mock.timers.tick(15000);
  assert.equal(attempts, 1);
  const closing = stop().then(() => {
    stopped = true;
  });
  await Promise.resolve();
  assert.equal(stopped, false);
  pending.resolve();
  await closing;
  t.mock.timers.tick(15000);
  assert.equal(attempts, 1);
});

test("a provider limit mismatch is disabled before an automatic grant is marked ready", async (t) => {
  const { s, config, api, keys, calls } = setup(t);
  s.run("UPDATE ai_contracts SET state='paused' WHERE owner!='a'");
  const ai = inference(s, config, async (path, ...args) => {
    const reply = await api(path, ...args);
    if (path === "keys") reply.data.limit = 1;
    return reply;
  });
  await assert.rejects(ai.activate(), /key_review/);
  assert.equal(keys[0].disabled, true);
  assert.equal(s.get("SELECT state FROM ai_keys").state, "disabled");
  assert.equal(calls.length, 0);
  await ai.activate();
  assert.equal(keys.length, 1);
});

test("a budget reduced during activation can be raised without replacing the verified key", async (t) => {
  const { s, config, api, keys, calls, draft } = setup(t);
  s.run("UPDATE ai_contracts SET state='paused' WHERE owner!='a'");
  const grant = s.active("a").id;
  const setCeiling = (amount) => s.run("UPDATE ai_periods SET ceiling=? WHERE grantId=?", amount, grant);
  const ai = inference(s, config, async (path, ...args) => {
    const reply = await api(path, ...args);
    if (path === "keys") setCeiling(0);
    return reply;
  });
  await ai.activate();
  assert.equal(keys.length, 1);
  assert.equal(keys[0].disabled, false);
  await assert.rejects(draft("a"), /allowance_exhausted/);
  assert.equal(calls.length, 0);
  setCeiling(null);
  await draft("a");
  assert.equal(keys.length, 1);
  assert.equal(calls.length, 1);
  assert.equal(s.active("a").spent, 4);
});
