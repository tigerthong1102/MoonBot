import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { Ledger } from "../../apps/ai-pilot/ledger.mjs";
import { periods } from "../../apps/ai-pilot/commercial/periods.mjs";
import { acceptTerms, managedTermsRevision } from "../../apps/ai-pilot/commercial/managed-terms.mjs";
import { openRouter, inference } from "../../apps/ai-pilot/commercial/inference.mjs";
import { inferenceFixture } from "../../apps/ai-pilot/commercial/inference-fixture.mjs";
import { settleInference } from "../../apps/ai-pilot/commercial/credit-usage.mjs";
import { sendCreditLimit } from "../../apps/ai-pilot/commercial/provider-credit-limit.mjs";
import { expiresAt } from "./credit-policy.mjs";
import { creditLots } from "./credit-lots.mjs";
import { installCreditCap } from "./credit-cap.mjs";

const owner = "buyer", model = "openai/gpt-4.1-mini", day = 86400000;
async function fixture(t) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2028-02-28T01:00:00Z") });
  const s = periods(new Ledger(":memory:"), "live", { followWorkspace: true, commercial: true });
  const or = inferenceFixture(undefined, undefined, true);
  t.after(() => { s.db.close(); or.s.db.close(); });
  const router = { ...or.config, environment: "live", liveFunding: {
    workspace: or.config.workspace, ceilingMicros: 500000000, reserveMicros: 1000000 } };
  const flags = { enabled: true, total: 500 }, writes = [];
  const transport = openRouter(async (url, init) => {
    const path = url.slice("https://openrouter.ai/api/v1/".length);
    const body = init.body ? JSON.parse(init.body) : undefined;
    if (path === "credits") return Response.json({ data: { total_credits: flags.total, total_usage: 0 } });
    if (path.endsWith("budgets/lifetime"))
      return Response.json({ data: { workspace_id: router.workspace, limit_usd: 500, reset_interval: null } });
    if (init.method === "PATCH") {
      writes.push({ path, body });
      if (flags.noEffect) throw Error("unavailable");
      flags.onWrite?.();
      if (flags.response) return flags.response();
    }
    const result = await or.api(path, init.headers.Authorization.slice(7), body, init.method);
    if (init.method === "PATCH" && flags.lost) throw Error("response_lost");
    if (path.startsWith("keys/") && init.method === "GET" && flags.beforeRead) await flags.beforeRead();
    if (path.startsWith("keys/") && init.method === "GET" && flags.readFail && writes.length) throw Error("read_failed");
    return Response.json(result);
  });
  const ai = inference(s, router, transport);
  s.monthlyChat = true;
  s.availableModels = () => [model];
  or.options.policyModels = [model + "-v2"];
  or.options.providers = ["openai"];
  s.run("UPDATE ai_controls SET paused=0");
  s.ledger.issue(owner);
  acceptTerms(s, owner, { agree: true, revision: managedTermsRevision, language: "en" });
  await ai.funding();
  s.order(owner, "starter");
  s.run("UPDATE ai_customers SET customer='dodo:cus_test'");
  s.run("UPDATE orders SET session='dodo:pay_test'");
  async function grant(start, payment) {
    await ai.funding();
    s.grant(s.contract(owner), { payment, subscription: "dodo:sub_test", plan: "starter",
      start, end: start + 28 * day, fee: null, tax: 0, invoice: null });
    s.run("UPDATE ai_contracts SET state='active'");
    const g = s.active(owner);
    await ai.activate(g.id);
    assert.equal(s.get("SELECT state FROM ai_keys WHERE grantId=?", g.id)?.state, "ready");
    return g;
  }
  const g = await grant(Date.now(), "dodo:pay_test");
  const lots = creditLots(s, { api: { environment: "live", businessId: "merchant" }, product: "pdt_test" });
  const api = (path, body, method) => transport(path, "fixture", body, method);
  const install = () => installCreditCap(s, { enabled: () => flags.enabled, api, router, lots });
  const caps = install();
  function lot(id = "one", buyer = owner, at = Date.now()) {
    s.run(`INSERT INTO credit_orders(id,owner,mail,cents,credits,product,revision,created,payment,state)
      VALUES(?,?,'mail',1000,8000000,'pdt_test','extra-v2',?,?,'paid')`, id, buyer, at, "pay_" + id);
    s.run("INSERT INTO credit_lots(id,owner,payment,start,end,credits) VALUES(?,?,?,?,?,8000000)",
      id, buyer, "pay_" + id, at, expiresAt(at));
  }
  const key = () => s.get("SELECT * FROM ai_keys WHERE grantId=?", s.active(owner).id);
  const use = (amount, cost) => {
    const k = key(), id = randomUUID();
    s.reserve(owner, k.grantId, id, model, amount, k.cap, undefined, s.funding, k);
    s.ledger.tx(() => settleInference(s, owner, id, "gen-" + id, cost, {}));
  };
  return { caps, s, or, lot, g, key, writes, flags, install, api, use, grant };
}

test("one staged limit write, independent read-back, fresh proof after eviction and no unfunded usage", async t => {
  const { caps, lot, s, g, key, or, writes, install, api } = await fixture(t);
  assert.equal(caps.ready(owner), true);
  lot("other", "other");
  assert.equal(await caps.sync(owner), true);
  assert.equal(writes.length, 0);
  lot();
  assert.equal(caps.ready(owner), false);
  assert.deepEqual(await Promise.all([caps.sync(owner), caps.sync(owner)]), [true, true]);
  assert.deepEqual(writes, [{ path: "keys/" + key().hash, body: { limit: 16 } }]);
  assert.equal(s.creditSpend.available(g), 8000000);
  await assert.rejects(api(writes[0].path, writes[0].body, "PATCH"), /unmetered_operation/);
  await assert.rejects(api(writes[0].path, { disabled: true, limit: 90 }, "PATCH"), /unmetered_operation/);
  const restart = install();
  assert.equal(restart.ready(owner), false);
  assert.equal(await restart.sync(owner), true);
  t.mock.timers.tick(30001);
  assert.equal(restart.ready(owner), false);
  assert.equal(await restart.sync(owner), true);
  or.keys[0].usage = 1;
  assert.equal(await restart.sync(owner), false);
  assert.equal(restart.ready(owner), false);
  assert.equal(writes.length, 1);
});

test("settled extras stay on the old key and only unspent credit follows renewal", async t => {
  const { caps, lot, s, g, key, or, writes, use, grant } = await fixture(t);
  lot();
  assert.equal(await caps.sync(owner), true);
  use(2000000, 2000000);
  use(10000, 3000);
  or.keys[0].usage = 2.003;
  assert.equal(caps.ready(owner), true);
  assert.equal(await caps.sync(owner), true);
  assert.equal(writes.length, 1);
  t.mock.timers.tick(28 * day);
  assert.equal(caps.ready(owner), false);
  const next = await grant(g.end, "dodo:pay_next");
  assert.notEqual(next.id, g.id);
  assert.equal(await caps.sync(owner), true);
  assert.equal(key().cap, 15997000);
  assert.equal(s.creditSpend.available(next), 7997000);
  assert.equal(or.keys[1].limit, 15.997);
  assert.equal(or.keys[0].limit, 16);
  assert.equal(writes.length, 2);
});

test("a freeze clears unused credit, preserving actual costs, even with future spending off", async t => {
  const { s, caps, lot, flags, key, use, or, writes } = await fixture(t);
  lot();
  assert.equal(await caps.sync(owner), true);
  use(2000000, 2000000);
  use(500000, 300001);
  or.keys[0].usage = 2.300001;
  flags.enabled = false;
  s.run("UPDATE credit_lots SET frozen=1");
  s.run("UPDATE credit_orders SET state='review'");
  assert.equal(caps.ready(owner), false);
  assert.equal(await caps.sync(owner), true);
  assert.equal(key().cap, 8300001);
  assert.equal(writes[1].body.limit, 8.300001);
  assert.equal(s.creditSpend.available(s.active(owner)), 0);
  assert.equal(await caps.sync(owner), true);
  assert.equal(writes.length, 2);
});

test("ambiguous applied write reconciles with a GET after restart and never repeats", async t => {
  const { caps, lot, flags, key, writes, install } = await fixture(t);
  lot();
  flags.lost = flags.readFail = true;
  assert.equal(await caps.sync(owner), false);
  assert.equal(caps.ready(owner), false);
  assert.equal(key().cap, 8000000);
  flags.readFail = false;
  assert.equal(await install().sync(owner), true);
  assert.equal(key().cap, 16000000);
  assert.equal(writes.length, 1);
});

test("lost write with no proof does not get reissued even when upgrading the old schema", async t => {
  const { caps, lot, flags, writes, install, s, api, key, g } = await fixture(t);
  lot();
  flags.noEffect = true;
  assert.equal(await caps.sync(owner), false);
  flags.noEffect = false;
  for (const name of ["generation", "rejections", "retryAt"])
    s.db.exec("ALTER TABLE credit_caps DROP COLUMN " + name);
  assert.equal(await install().sync(owner), false);
  await assert.rejects(sendCreditLimit(s, api, g.id, key().hash, 16000000), /credit_cap_review/);
  assert.equal(writes.length, 1);
});

test("a 429 rejection waits across restart, then rechecks policy, funding and the live key before retrying", async t => {
  const { caps, lot, flags, key, writes, install, or, s } = await fixture(t);
  lot();
  flags.response = () => Response.json({}, { status: 429, headers: { "Retry-After": "120" } });
  assert.equal(await caps.sync(owner), false);
  assert.equal(key().cap, 8000000);
  assert.equal(caps.ready(owner), false);
  delete flags.response;
  t.mock.timers.tick(119999);
  const next = install();
  assert.equal(await next.sync(owner), false);
  t.mock.timers.tick(1);
  const policy = or.keys[0].policy;
  or.keys[0].policy = randomUUID();
  assert.equal(await next.sync(owner), false);
  or.keys[0].policy = policy;
  flags.total = 1;
  assert.equal(await next.sync(owner), false);
  flags.total = 500;
  assert.equal(writes.length, 1);
  assert.deepEqual(await Promise.all([next.sync(owner), next.sync(owner)]), [true, true]);
  assert.deepEqual(writes, Array(2).fill({ path: "keys/" + key().hash, body: { limit: 16 } }));
  assert.equal(next.ready(owner), true);
  assert.equal(key().cap, 16000000);
  assert.equal(s.get("SELECT requested FROM credit_caps").requested, null);
});

test("configuration rejections respect an HTTP date, back off and stop after bounded attempts", async t => {
  const { caps, lot, flags, writes, install } = await fixture(t);
  lot();
  const retry = new Date(Date.now() + 180000).toUTCString();
  flags.response = () => new Response(null, { status: 403, headers: { "Retry-After": retry } });
  assert.equal(await caps.sync(owner), false);
  t.mock.timers.tick(179999);
  assert.equal(await install().sync(owner), false);
  assert.equal(writes.length, 1);
  t.mock.timers.tick(1);
  assert.equal(await install().sync(owner), false);
  assert.equal(await install().sync(owner), false);
  assert.equal(writes.length, 2);
  for (let i = 0; i < 12; i++) {
    t.mock.timers.tick(3600000);
    assert.equal(await install().sync(owner), false);
  }
  assert.equal(writes.length, 8);
});

for (const status of [408, 409, 500, 503, "timeout", "router_429"]) {
  test("an uncertain PATCH never retries after restart: " + status, async t => {
    const { caps, lot, flags, writes, install, s } = await fixture(t);
    lot();
    flags.response = () => {
      if (status === "timeout") throw new DOMException("timeout", "TimeoutError");
      if (status === "router_429") throw Error("router_429");
      return Response.json({}, { status });
    };
    assert.equal(await caps.sync(owner), false);
    delete flags.response;
    t.mock.timers.tick(3600000);
    assert.equal(await install().sync(owner), false);
    assert.equal(s.get("SELECT requested FROM credit_caps").requested, 16000000);
    assert.equal(writes.length, 1);
  });
}

test("a read started before a rejected write must not authorize its retry", async t => {
  const { caps, lot, flags, writes, install } = await fixture(t);
  lot();
  const read = Promise.withResolvers(), resume = Promise.withResolvers();
  flags.beforeRead = () => { read.resolve(); return resume.promise; };
  const stale = caps.sync(owner);
  await read.promise;
  delete flags.beforeRead;
  flags.response = () => new Response(null, { status: 429 });
  assert.equal(await install().sync(owner), false);
  delete flags.response;
  t.mock.timers.tick(60000);
  resume.resolve();
  assert.equal(await stale, false);
  assert.equal(writes.length, 1);
  assert.equal(await install().sync(owner), true);
  assert.equal(writes.length, 2);
});

test("a stale rejection cannot release a later ambiguous write of the same limit", async t => {
  const { caps, lot, flags, writes, install, s, or } = await fixture(t);
  lot();
  const sent = Promise.withResolvers(), reply = Promise.withResolvers();
  flags.response = () => { sent.resolve(); return reply.promise; };
  const first = caps.sync(owner);
  await sent.promise;
  delete flags.response;
  or.keys[0].limit = 16;
  const next = install();
  assert.equal(await next.sync(owner), true);
  s.run("UPDATE credit_lots SET frozen=1");
  s.run("UPDATE credit_orders SET state='review'");
  assert.equal(await next.sync(owner), true);
  lot("two");
  flags.noEffect = true;
  assert.equal(await next.sync(owner), false);
  reply.resolve(new Response(null, { status: 429 }));
  assert.equal(await first, false);
  flags.noEffect = false;
  t.mock.timers.tick(3600000);
  assert.equal(await install().sync(owner), false);
  assert.equal(s.get("SELECT requested FROM credit_caps").requested, 16000000);
  assert.deepEqual(writes.map(w => w.body.limit), [16, 8, 16]);
});

test("a refund during the write removes the increase before any new turn is admitted", async t => {
  const { caps, lot, flags, writes, s, key, g } = await fixture(t);
  lot();
  flags.onWrite = () => {
    if (writes.length > 1) return;
    s.run("UPDATE credit_lots SET frozen=1");
    s.run("UPDATE credit_orders SET state='review'");
    assert.equal(caps.ready(owner), false);
  };
  assert.equal(await caps.sync(owner), true);
  assert.deepEqual(writes.map(row => row.body.limit), [16, 8]);
  assert.equal(key().cap, g.credits);
  assert.equal(s.creditSpend.available(g), 0);
});

test("no cap mutation on a low budget, drift, reassignment, unconfirmed receipt or expired lot", async t => {
  const { caps, lot, s, or, flags, writes, g } = await fixture(t);
  lot("expired", owner, Date.now() - 366 * day);
  assert.equal(await caps.sync(owner), true);
  lot();
  flags.total = 1;
  assert.equal(await caps.sync(owner), false);
  flags.total = 500;
  const key = or.keys[0];
  const original = { ...key };
  for (const changes of [{limit: 7}, {limit: 16}, {limit: 8.0000001}, {policy: randomUUID()}, {disabled:true},
    {workspace_id:randomUUID()}, {name:"wrong"}, {limit_reset:"monthly"}, {include_byok_in_limit:false},
    {expires_at:new Date(g.end+1000).toISOString()}]) {
    Object.assign(key, changes);
    assert.equal(await caps.sync(owner), false);
    Object.assign(key, original);
  }
  s.run("UPDATE credit_lots SET frozen=1");
  assert.equal(await caps.sync(owner), true);
  assert.equal(writes.length, 0);
});
