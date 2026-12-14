import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { plans } from "./catalog.mjs";
import { models } from "./inference.mjs";
import { fixture, config, id as paddleId } from "./paddle-fixture.mjs";
import { inferenceFixture } from "./inference-fixture.mjs";
import { accountServer } from "./account.mjs";

for (const plan of plans)
  test(plan.name + " HTTP journey with synthetic upstreams", async (t) => {
    const { s, b, event, t: transaction } = fixture(plan);
    const { ai, keys, calls } = inferenceFixture(s);
    const draftCalls = t.mock.method(ai, "draft");
    const client = {
      verifyOTP: async (email) => ({ accountToken: email }),
      me: async (token) => ({ id: token.split("@")[0], email: token }),
    };
    const server = accountServer(
      s,
      { origin: config.origin, owners: ["buyer", "other", "third"], admin: "admin" },
      b,
      ai,
      client,
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => {
      server.close();
      s.db.close();
    });
    const origin = "http://127.0.0.1:" + server.address().port;
    const views = new Map();
    const post = (path, cookie, data = {}) =>
      fetch(origin + path, {
        method: "POST",
        headers: { "Content-Type": "application/json", origin: config.origin, cookie },
        body: JSON.stringify({ view: views.get(cookie), ...data }),
      });
    const login = async (who) => {
      const cookie = (await post("/login", "", { email: who + "@example.org" })).headers
        .get("set-cookie")
        .split(";")[0];
      const initial = await (await post("/account", cookie)).json();
      views.set(cookie, initial.view);
      return cookie;
    };
    const buyer = await login("buyer"),
      other = await login("other");
    const profile = async (who) => (await post("/account", who)).json();
    const draft = () =>
      post("/draft", buyer, { model: models[0], id: randomUUID(), text: "Please draft a reply" });
    const checkout = await post("/checkout", buyer, { plan: plan.id });
    assert.equal(checkout.status, 200);
    const waiting = await profile(buyer);
    assert.deepEqual(waiting.paddlePending, { plan: plan.id, canResume: true });
    assert.equal(waiting.period, undefined);
    assert.equal((await profile(other)).paddlePending, undefined);
    assert.ok(waiting.checkoutView);
    const retry = await post("/checkout", buyer, { plan: plan.id });
    assert.equal((await retry.json()).url, (await checkout.clone().json()).url);
    assert.equal((await post("/checkout", buyer, { plan: plan.id, checkoutView: "other" })).status, 409);
    assert.equal((await post("/checkout", buyer, { plan: plan.id, checkoutView: waiting.checkoutView })).status, 200);
    assert.equal(s.get("SELECT count(*) n FROM orders").n, 1);
    assert.equal((await draft()).status, 409);
    assert.equal(keys.length, 0);
    const price = transaction.items[0].price;
    const old = structuredClone(price);
    const rate = { plan: plan.id, amount: plan.amount + 100, allowance: plan.allowance, price: paddleId("pri", 90) };
    price.id = rate.price;
    price.unit_price.amount = String(rate.amount);
    await b.reprice("admin", 1, rate, async () => {});
    Object.assign(price, old);
    const updated = await profile(buyer);
    assert.equal(updated.revision, 2);
    assert.equal(updated.contractRevision, 1);
    assert.equal(updated.paddlePending.canResume, true);
    assert.equal(updated.plans.find((p) => p.id === plan.id).amount, plan.amount);
    assert.equal((await post("/checkout", buyer, { plan: plan.id, revision: updated.revision })).status, 409);
    const resumed = await post("/checkout", buyer, { plan: plan.id, revision: updated.revision, checkoutView: updated.checkoutView });
    assert.equal(resumed.status, 200);
    assert.equal((await resumed.json()).url, (await checkout.json()).url);
    assert.equal(s.get("SELECT count(*) n FROM orders").n, 1);
    const webhook = async (...args) => {
      const [body, signature] = event(...args);
      const res = await fetch(origin + "/webhooks/paddle", {
        method: "POST",
        headers: { "Paddle-Signature": signature },
        body,
      });
      assert.equal(res.status, 200);
    };
    await webhook();
    const confirming = await profile(buyer);
    assert.equal(confirming.period, undefined);
    assert.equal(confirming.paddlePending.canResume, false);
    assert.equal(confirming.checkoutView, undefined);
    assert.equal((await post("/checkout", buyer, { plan: plan.id })).status, 409);
    assert.equal((await post("/checkout", buyer, { plan: plan.id, checkoutView: updated.checkoutView })).status, 409);
    assert.equal((await post("/cancel-checkout", buyer, { checkoutView: updated.checkoutView })).status, 409);
    if (plan === plans[0]) {
      const admin = await login("admin");
      const subject = paddleId("evt");
      const retry = { action: "retryPayment", subject, attempts: 16, confirm: "retryPayment:" + subject };
      const request = (user, patch) => post("/admin", user, { ...retry, ...patch });
      assert.equal((await request(admin)).status, 409);
      transaction.status = "paid";
      for (let i = 0; i < 16; i++) {
        s.run("UPDATE ai_events SET nextAt=0");
        await b.drain();
      }
      const review = (await (await post("/admin", admin)).json()).events[0];
      assert.equal(review.id, subject);
      assert.equal(review.retryable, 1);
      assert.equal(review.state, "review");
      assert.equal((await request(buyer)).status, 403);
      assert.equal((await request(admin, { confirm: "" })).status, 409);
      assert.equal((await request(admin, { attempts: 15 })).status, 409);
      assert.equal((await request(admin)).status, 200);
      assert.equal((await request(admin)).status, 409);
      await b.drain();
      assert.equal(s.get("SELECT state FROM ai_events").state, "review");
      assert.equal((await request(admin)).status, 409);
      transaction.status = "completed";
      assert.equal((await request(admin, { attempts: 17 })).status, 200);
      assert.equal(s.get("SELECT count(*) n FROM ai_history WHERE action='retryPayment' AND subject=?", subject).n, 2);
      assert.equal((await profile(buyer)).period, undefined);
    }
    await b.drain();
    await webhook();
    await b.drain();
    assert.equal(s.get("SELECT count(*) n FROM grants").n, 1);
    const g = (await profile(buyer)).period;
    assert.equal(g.allowance, plan.allowance);
    assert.equal((await profile(buyer)).paddlePending, undefined);
    assert.equal((await post("/budget", buyer, { period: g.id, micros: 0 })).status, 200);
    assert.equal((await draft()).status, 409);
    assert.equal(calls.length, 0);
    await post("/budget", buyer, { period: g.id, micros: plan.allowance });
    const beforeDraft = draftCalls.mock.callCount();
    const wrongView = await post("/draft", buyer, { view: views.get(other), model: models[0], id: randomUUID(), text: "Reply" });
    assert.equal(wrongView.status, 409);
    assert.equal(draftCalls.mock.callCount(), beforeDraft);
    const result = await (await draft()).json();
    assert.deepEqual(Object.keys(draftCalls.mock.calls.at(-1).arguments[1]).sort(), ["id", "model", "text"]);
    assert.equal(result.reply, "Draft");
    const revision = { id: randomUUID(), text: "Shorten it", model: models[0], previous: result.reply, task: "summary" };
    const count = draftCalls.mock.callCount();
    for (const extra of [{ tools: [] }, { model: [models[0]] }, { provider: "other" }, { stream: true },
      { task: "schedule" }, { previous: [] }, { previous: "語".repeat(4000) }]) {
      assert.equal((await post("/draft", buyer, { ...revision, ...extra })).status, 400);
    }
    assert.equal(draftCalls.mock.callCount(), count);
    assert.equal(calls.length, 1);
    const revised = await post("/draft", buyer, revision);
    assert.equal(revised.status, 200);
    assert.equal(calls.length, 2);
    assert.equal(calls.at(-1).body.model, revision.model);
    assert.match(calls.at(-1).body.messages[0].content, /Summarize/);
    assert.deepEqual(JSON.parse(calls.at(-1).body.messages[1].content),
      { previousOutput: result.reply, instruction: revision.text });
    const after = await profile(buyer);
    assert.equal(after.period.remaining, plan.allowance - 8);
    assert.equal(after.period.pending, 0);
    assert.equal(after.usage[0].cost, 4);
    assert.equal((await profile(other)).period, undefined);
    assert.doesNotMatch(JSON.stringify(after), /fixture-secret|management|sealed/);
    await webhook("adjustment.created", 2);
    assert.equal((await draft()).status, 409);
    assert.equal(calls.length, 2);
    await post("/logout", buyer);
    assert.equal((await draft()).status, 401);
  });

test("stream authorization is refreshed with the issuer before any text is relayed", async (t) => {
  const { s, ai } = inferenceFixture();
  let revoked = false;
  const client = {
    verifyOTP: async () => ({ accountToken: "qa" }),
    me: async () => {
      if (revoked) throw Object.assign(Error(), { status: 401 });
      return { id: "a", email: "a@example.org" };
    },
  };
  const server = accountServer(
    s,
    { origin: config.origin, owners: ["a", "b", "c"], admin: "admin" },
    {},
    ai,
    client,
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    s.db.close();
  });
  let cookie = "",
    view;
  const post = (path, body = {}) =>
    fetch("http://127.0.0.1:" + server.address().port + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", origin: config.origin, cookie },
      body: JSON.stringify({ ...body, view }),
    });
  cookie = (await post("/login", { email: "a@example.org" })).headers.get("set-cookie").split(";")[0];
  view = (await (await post("/account")).json()).view;
  ai.work = async (owner, body, authorize, emit) => {
    await authorize();
    revoked = true;
    await emit("private");
    await authorize();
  };
  const response = await post("/work", {
    stream: true,
    kind: "chat",
    operation: "step",
    period: s.active("a").id,
  });
  assert.equal(response.status, 401);
  assert.doesNotMatch(await response.text(), /private/);
});
