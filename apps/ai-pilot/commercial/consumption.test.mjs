import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { startMobileFixture } from "../../../scripts/testing/mobile-chat-fixture.mjs";
import { consumption, bindIssuer } from "./consumption.mjs";
import { inferenceFixture } from "./inference-fixture.mjs";

test("companion and web consume one paid allowance without changing personal or pilot funding", async (t) => {
  const f = await startMobileFixture();
  const { s, ai, calls } = inferenceFixture();
  t.after(async () => {
    await f.close();
    s.db.close();
  });
  bindIssuer(s, f.settings.accountOrigin);
  assert.throws(() => bindIssuer(s, "https://other.example.org"), /issuer_changed/);
  f.settings.commercial = consumption(s, ai, ["a", "b", "c"]);
  const cookie = await f.login("a");
  const web = async () => (await f.call("/account-usage", cookie, { account: "a" })).json();
  const email = "a@example.test";
  await f.call("/code", null, { email });
  const { token } = await (await f.call("/login", null, { email, otp: "12345678", client: "companion" })).json();
  const native = (body) =>
    fetch(f.url + (body ? "/api/commercial-draft" : "/api/account-usage"), {
      method: body ? "POST" : "GET",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const before = await web();
  assert.deepEqual((await (await native()).json()).commercial, before.commercial);
  assert.equal(before.commercial.noticeAt, undefined);
  s.publishNotices("admin", 1, [1, 30, 90]);
  assert.equal((await web()).commercial.noticeAt, 0);
  assert.equal((await (await native()).json()).commercial.noticeAt, 0);
  const { period, models } = before.commercial;
  const body = { period, model: models[0], id: randomUUID(), text: "Help with reply", account: "a" };
  assert.equal((await native({ ...body, account: "b" })).status, 409);
  assert.equal((await native({ ...body, period: "expired" })).status, 409);
  assert.equal(calls.length, 0);
  for (const extra of [
    { tools: [] }, { stream: true }, { provider: "other" }, { messages: [] },
    { usage: 0 }, { execution: "schedule" }, { model: [models[0]] },
  ]) assert.equal((await native({ ...body, ...extra })).status, 400);
  assert.equal(calls.length, 0);
  assert.equal(s.active("a").pending, 0);
  const response = await native(body);
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  assert.equal(result.account, "a");
  assert.ok(result.commercial.used > 0);
  const detail = await (await fetch(f.url+"/api/account-usage", {
    headers: {authorization:"Bearer "+token,"x-startupbot-usage":"models-v1"},
  })).json();
  const dashboard = await (await f.call("/account-usage",cookie,{account:"a",details:"models-v1"})).json();
  assert.deepEqual(detail.breakdown,dashboard.breakdown);
  assert.equal(detail.breakdown.length,1);
  assert.equal(detail.breakdown[0].source,"plan");
  assert.equal(detail.breakdown[0].cost,result.commercial.used);
  assert.equal(detail.breakdown[0].models[0].model,models[0]);
  assert.equal((await web()).commercial.used, result.commercial.used);
  assert.equal((await web()).available, before.available);
  assert.equal(s.active("b").spent, 0);
  assert.notEqual((await f.call("/commercial-draft", cookie, body)).status, 200);
  assert.equal(calls.length, 1);
  const browser = { ...body, id: randomUUID(), historyGeneration: 0 };
  const send = extra => f.call("/commercial-draft", cookie, { ...browser, ...extra });
  assert.equal((await native(browser)).status, 400);
  assert.equal((await send({ tools: [] })).status, 400);
  assert.equal((await send({ historyGeneration: "0" })).status, 409);
  assert.equal((await send({ historyGeneration: 1 })).status, 409);
  assert.equal(calls.length, 1);
  assert.equal(s.active("a").pending, 0);
  const reply = await send({});
  assert.equal(reply.status, 200);
  const browserResult = await reply.json();
  assert.equal(browserResult.commercial.used, (await (await native()).json()).commercial.used);
  assert.equal(calls.length, 2);
  const work = (payload) =>
    fetch(f.url + "/api/commercial-work", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
  const job = { ...body, kind: "chat", task: randomUUID(), step: 0, budget: 50000, operation: "step" };
  assert.equal((await work({ ...job, account: "b" })).status, 409);
  const response2 = await work(job);
  const result2 = await response2.json();
  assert.equal(response2.status, 200, JSON.stringify(result2));
  assert.equal(result2.commercial.used, browserResult.commercial.used + result2.cost);
  assert.equal((await web()).commercial.used, result2.commercial.used);
  assert.equal((await work(job)).status, 409);
  f.tokens.clear();
  assert.equal((await native({ ...body, id: randomUUID() })).status, 401);
  assert.equal((await work({ ...job, operation: "status" })).status, 401);
  assert.equal(calls.length, 3);
});

test("erasing browser history invalidates stale paid work before any dispatch or reservation", async (t) => {
  const f = await startMobileFixture();
  const { s, ai, calls } = inferenceFixture();
  t.after(async () => {
    await f.close();
    s.db.close();
  });
  bindIssuer(s, f.settings.accountOrigin);
  const commercial = consumption(s, ai, ["a", "b", "c"]);
  let dispatched = 0;
  f.settings.commercial = { ...commercial, work(...args) {
    dispatched++;
    return commercial.work(...args);
  } };
  const cookie = await f.login("a");
  const { period, models } = commercial.usage("a");
  const job = { account: "a", period, model: models[0], id: randomUUID(), text: "Help with reply",
    kind: "chat", task: randomUUID(), step: 0, budget: 50000, operation: "step" };
  const erase = await f.call("/history/erase", cookie, {
    account: "a", historyGeneration: 0, confirm: "erase-standalone-history",
  });
  assert.equal(erase.status, 200);
  const { historyGeneration } = await erase.json();
  assert.equal(historyGeneration, 1);
  const send = extra => f.call("/commercial-work", cookie, { ...job, ...extra });
  for (const operation of ["step", "recent", "restore", "forget", "stop", "status"]) {
    const stale = await send({ historyGeneration: 0, operation });
    assert.equal(stale.status, 409, operation);
    assert.equal((await stale.json()).error.code, "history_changed");
  }
  assert.equal((await send({})).status, 409);
  assert.equal((await send({ historyGeneration: "1" })).status, 409);
  const draft = { account: job.account, id: randomUUID(), period, text: job.text, model: job.model };
  assert.equal((await f.call("/commercial-draft", cookie, draft)).status, 409);
  assert.equal((await f.call("/commercial-draft", cookie, { ...draft, historyGeneration: 0 })).status, 409);
  assert.equal(dispatched, 0);
  assert.equal(calls.length, 0);
  assert.equal(s.active("a").pending, 0);
  assert.equal((await send({ historyGeneration })).status, 200);
  assert.equal(dispatched, 1);
  assert.equal(calls.length, 1);
});

test("a companion cannot spend a draft or continue a conversation after another session erases history", async (t) => {
  const f = await startMobileFixture();
  const { s, ai, calls } = inferenceFixture();
  t.after(async () => {
    await f.close();
    s.db.close();
  });
  bindIssuer(s, f.settings.accountOrigin);
  f.settings.commercial = consumption(s, ai, ["a"]);
  const cookie = await f.login("a");
  const email = "a@example.test";
  await f.call("/code", null, { email });
  const { token } = await (await f.call("/login", null, { email, otp: "12345678", client: "companion" })).json();
  const send = (route, body, generation) => fetch(f.url + "/api/commercial-" + route, {
    method: "POST",
    headers: {
      authorization: "Bearer " + token, "content-type": "application/json",
      ...(generation !== undefined && { "x-startupbot-history-generation": String(generation) }),
    },
    body: JSON.stringify(body),
  });
  const { period, models } = f.settings.commercial.usage("a");
  const plan = { account: "a", period, model: models[0] };
  const chat = { ...plan, kind: "chat", operation: "step", budget: 50000, task: randomUUID(), text: "First", step: 0 };
  const first = await send("work", chat, 0);
  assert.equal(first.status, 200);
  const { continuation } = await first.json();
  assert.ok(continuation);
  const erase = await f.call("/history/erase", cookie, {
    account: "a", historyGeneration: 0, confirm: "erase-standalone-history",
  });
  assert.equal(erase.status, 200);
  const { historyGeneration } = await erase.json();
  assert.equal(historyGeneration, 1);
  const next = { ...chat, step: 1, text: "Continue", continuation };
  const draft = { ...plan, id: randomUUID(), text: "Old draft" };
  for (const generation of [undefined, 0, "01", "invalid"]) {
    for (const [route, body] of [["work", next], ["draft", draft]]) {
      const result = await send(route, body, generation);
      assert.equal(result.status, 409);
      assert.equal(typeof (await result.json()).error, "string");
    }
  }
  assert.equal((await send("work", { ...next, historyGeneration: 0 }, 1)).status, 409);
  assert.equal(calls.length, 1);
  assert.equal(s.active("a").pending, 0);
  assert.equal((await send("draft", { ...draft, id: randomUUID(), text: "Fresh" }, 1)).status, 200);
  assert.equal((await send("work", { ...chat, task: randomUUID() }, 1)).status, 200);
  assert.equal(calls.length, 3);
});

test("displayed spending headroom includes the staging key, customer ceiling, holds, windows and suspensions", async () => {
  const { s, ai } = inferenceFixture();
  const snapshot = () => consumption(s, ai, ["a"]).usage("a");
  const g = s.active("a");
  assert.equal(snapshot().spendable, 200000);
  assert.equal(snapshot().remaining, 15000000);
  s.run("UPDATE ai_periods SET ceiling=500 WHERE grantId=?", g.id);
  assert.equal(snapshot().spendable, 500);
  const { plans } = s.catalog.read();
  plans[0].daily = 300;
  plans[0].weekly = 400;
  const rev = s.catalog.publish("admin", 1, plans);
  s.run("UPDATE ai_contracts SET revision=? WHERE owner='a'", rev);
  s.reserve("a", g.id, randomUUID(), plans[0].models[0], 80, 500);
  assert.equal(snapshot().spendable, 220);
  s.run("INSERT INTO ai_controls VALUES('owner:a',1)");
  assert.equal(snapshot().spendable, 0);
  assert.equal(snapshot().remaining, 14999920);
  s.db.close();
});

test("paused models cannot be selected as the default by a companion", () => {
  const { s, ai } = inferenceFixture();
  const snapshot = () => consumption(s, ai, ["a"]).usage("a");
  const [first, second] = snapshot().models;
  s.run("INSERT INTO ai_controls VALUES(?,1)", "model:" + first);
  assert.deepEqual(snapshot().models, [second]);
  s.run("INSERT INTO ai_controls VALUES(?,1)", "model:" + second);
  assert.equal(snapshot().spendable, 0);
  assert.equal(snapshot().active, false);
  assert.equal(snapshot().canRestore, true);
  s.run("INSERT INTO ai_controls VALUES('owner:a',1)");
  assert.equal(snapshot().canRestore, false);
  s.db.close();
});

test("notice thresholds use total reserves without changing price, personal limits or entitlement", () => {
  const { s, ai } = inferenceFixture();
  try {
    const plan = consumption(s, ai, ["a"]);
    const original = plan.usage("a");
    const catalog = s.catalog.read();
    s.publishNotices("admin", 1, [1, 70, 93]);
    for (const [spent, expected] of [[149999, 0], [150000, 1], [10499999, 1], [10500000, 70],
      [13949999, 70], [13950000, 93], [14999999, 93], [15000000, 100]]) {
      assert.equal(s.noticeAt({ spent, credits: original.allowance }), expected);
    }
    const grant = s.current("a");
    s.reserve("a", grant.id, "held", original.models[0], 150000, 200000);
    const held = plan.usage("a");
    assert.equal(held.used, 0);
    assert.equal(held.pending, 150000);
    assert.equal(held.noticeAt, 1);
    s.publishNotices("admin", 2, [2, 70, 93]);
    assert.deepEqual(plan.usage("a"), { ...held, noticeAt: 0 });
    s.publishNotices("admin", 3, [50, 80, 95]);
    assert.deepEqual(plan.usage("a"), { ...held, noticeAt: undefined });
    assert.deepEqual(s.catalog.read(), catalog);
  } finally { s.db.close(); }
});
