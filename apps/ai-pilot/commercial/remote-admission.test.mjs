import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { consumption } from "./consumption.mjs";
import { inferenceFixture } from "./inference-fixture.mjs";
import { models } from "./inference.mjs";

function devices(t) {
  const f = inferenceFixture();
  t.after(() => f.s.db.close());
  const phone = consumption(f.s, f.ai, ["a", "b"]);
  const period = f.s.current("a").id;
  const body = { account: "a", period, id: randomUUID(), model: models[0], text: "Reply" };
  const ceiling = (amount) => f.s.run("UPDATE ai_periods SET ceiling=? WHERE grantId=?", amount, period);
  return { ...f, phone, body, ceiling };
}

test("a personal spending stop prevents mobile and account drafts before key creation", async (t) => {
  const { phone, body, ceiling, draft, keys, calls } = devices(t);
  ceiling(0);
  assert.equal(phone.usage("a").active, false);
  assert.equal(phone.usage("b").active, true);
  await assert.rejects(phone.draft("a", { ...body, remaining: 999999 }, async () => {}), /allowance_exhausted/);
  await assert.rejects(draft("a"), /allowance_exhausted/);
  assert.equal(keys.length, 0);
  assert.equal(calls.length, 0);
});

test("the final reservation rechecks a spending stop during authorization", async (t) => {
  const { phone, body, ceiling, calls, s } = devices(t);
  let checks = 0;
  await assert.rejects(phone.draft("a", body, async () => {
    if (++checks === 2) ceiling(0);
  }), /allowance_exhausted/);
  assert.equal(calls.length, 0);
  assert.equal(s.current("a").spent, 0);
});

test("two clients cannot replay one paid turn or transfer it to another period", async (t) => {
  const { phone, ai, body, calls, s } = devices(t);
  const authorized = async () => {};
  await assert.rejects(phone.draft("b", body, authorized), /period_changed/);
  await assert.rejects(phone.draft("b", { ...body, account: "b" }, authorized), /period_changed/);
  const replies = await Promise.allSettled([phone.draft("a", body, authorized), ai.draft("a", body, authorized)]);
  assert.equal(replies.filter((result) => result.status === "fulfilled").length, 1);
  await assert.rejects(phone.draft("a", body, authorized));
  assert.equal(calls.length, 1);
  assert.equal(s.current("a").spent, 4);
  assert.equal(s.current("a").pending, 0);
  assert.equal(s.current("b").spent, 0);
});
