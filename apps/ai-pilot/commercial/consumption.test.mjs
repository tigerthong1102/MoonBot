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
  assert.equal((await reply.json()).commercial.used, (await (await native()).json()).commercial.used);
  assert.equal(calls.length, 2);
  f.tokens.clear();
  assert.equal((await native({ ...body, id: randomUUID() })).status, 401);
  assert.equal(calls.length, 2);
});
