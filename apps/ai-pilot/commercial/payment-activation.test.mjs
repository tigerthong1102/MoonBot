import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { inferenceFixture } from "./inference-fixture.mjs";
import { inference } from "./inference.mjs";
import { fixture } from "./paddle-fixture.mjs";
import { startWorkers } from "./runtime.mjs";

async function setup(t) {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { s, b, t: payment, sub, event, checkout } = fixture(undefined, "live");
  const { config, api, keys, calls, options, s: other } = inferenceFixture();
  other.db.close();
  options.limit = options.credits.total_credits = 500;
  const ai = inference(
    s,
    {
      ...config,
      environment: "live",
      liveFunding: { workspace: config.workspace, ceilingMicros: 500000000, reserveMicros: 1000000 },
    },
    async (path, ...args) => {
      if (path === "credits" && options.outage) await options.outage;
      return api(path, ...args);
    },
  );
  const attempts = [];
  let stop;
  function start() {
    stop = startWorkers(ai, b, () => {}, (grantId) => {
      attempts.push(grantId);
      return ai.activate(grantId);
    });
    return stop;
  }
  t.after(async () => {
    await stop?.();
    s.db.close();
  });
  await ai.funding();
  await checkout();
  return { s, b, payment, sub, event, start, attempts, options, keys, calls };
}

test("Live signed events wake reconciliation and target only the paid period before any timer", async (t) => {
  const { s, b, payment, event, start, attempts, keys, calls } = await setup(t);
  start();
  assert.throws(() => b.accept(event()[0], "invalid"), /invalid_signature/);
  assert.deepEqual(attempts, []);
  const notice = event();
  b.accept(...notice);
  b.accept(...notice);
  b.accept(...event("transaction.updated", 2));
  await flush();
  const grant = s.active("buyer");
  assert.equal(grant.payment, payment.id);
  assert.equal(s.get("SELECT count(*) n FROM ai_events WHERE state='processed'").n, 2);
  assert.deepEqual(attempts, [grant.id]);
  assert.equal(s.get("SELECT state FROM ai_keys WHERE grantId=?", grant.id).state, "ready");
  assert.equal(keys.length, 1);
  assert.equal(keys[0].limit, grant.credits / 1e6);
  assert.equal(calls.length, 0);
});

test("Live activation waits for both completed payment and active subscription readback", async (t) => {
  const { s, b, payment, sub, event, start, attempts, keys } = await setup(t);
  start();
  payment.status = "paid";
  b.accept(...event());
  await flush();
  assert.equal(s.get("SELECT count(*) n FROM grants").n, 0);
  payment.status = "completed";
  sub.status = "paused";
  await b.reconcile(payment.id);
  await flush();
  assert.deepEqual(attempts, []);
  assert.equal(keys.length, 0);
  sub.status = "active";
  await b.refresh(s.contract("buyer"));
  await flush();
  assert.deepEqual(attempts, [s.active("buyer").id]);
  assert.equal(keys.length, 1);
});

test("shutdown waits for activation discovered during drain, outages never fail payment and restart scans recover", async (t) => {
  const { s, b, event, start, attempts, options, keys } = await setup(t);
  const outage = Promise.withResolvers();
  const log = t.mock.method(console, "error", () => {});
  options.outage = outage.promise;
  const stop = start();
  b.accept(...event());
  let stopped = false;
  const closing = stop().then(() => { stopped = true; });
  await flush();
  assert.equal(s.get("SELECT state FROM ai_events").state, "processed");
  assert.equal(s.get("SELECT state FROM orders").state, "paid");
  assert.deepEqual(attempts, [s.active("buyer").id]);
  assert.equal(stopped, false);
  outage.reject(new Error("offline"));
  await closing;
  assert.equal(keys.length, 0);
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["period_key_pending_review"]]);
  options.outage = undefined;
  start();
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(keys.length, 1);
  assert.equal(s.get("SELECT state FROM ai_keys").state, "ready");
});

test("a targeted request never falls through to another eligible customer", async (t) => {
  const { ai, s, keys } = inferenceFixture();
  t.after(() => s.db.close());
  s.funding = ai.fundingGuard;
  const blocked = s.active("a").id;
  const selected = s.active("c").id;
  s.freeze("a", "fixture");
  await ai.activate(blocked);
  await ai.activate("absent");
  assert.equal(keys.length, 0);
  await ai.activate(selected);
  await ai.activate(selected);
  assert.equal(keys.length, 1);
  assert.equal(s.get("SELECT grantId FROM ai_keys").grantId, selected);
});
