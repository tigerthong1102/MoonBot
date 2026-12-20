import test from "node:test";
import assert from "node:assert/strict";
import { consumption } from "./consumption.mjs";
import { inferenceFixture } from "./inference-fixture.mjs";
import { webPlanResponse } from "./web-usage.mjs";

const url = "https://app.startupbot.ai/api/account-usage";
const identity = () => ({
  owner: "opaque-workspace", user: { id: "a", emailVerified: true },
  session: { userId: "a", id: "tab-session", exp: Date.now() + 60000 },
});
const headers = { "x-startupbot-session": "tab-session" };
const req = () => new Request(url, { headers });

test("web plan returns only the current owner's display fields from the paid ledger", async t => {
  const { s, ai } = inferenceFixture();
  t.after(() => s.db.close());
  const { usage } = consumption(s, ai, ["a"]);
  const a = identity(), plan = usage("a");
  const r = await webPlanResponse(req(), a, usage);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await r.json(), {
    account: a.owner, sessionId: a.session.id, commercial: { name: plan.name, end: plan.end, active: true },
  });
  const b = identity();
  b.user.id = b.session.userId = "b";
  b.owner = "other";
  const res = await webPlanResponse(req(), b, usage);
  assert.deepEqual(await res.json(), { account: "other", sessionId: b.session.id });
});

test("web gateway rejects external callers, mismatched sessions and user-supplied selectors before reading", async () => {
  let calls = 0;
  const read = () => { calls++; };
  for (const request of [
    new Request(url), new Request(url + "?account=b", { headers }),
    new Request(url, { method: "POST", headers }),
    new Request(url, { headers: { ...headers, origin: "https://other.startupbot.ai" } }),
    new Request(url, { headers: { ...headers, "sec-fetch-site": "cross-site" } }),
    new Request(url, { headers: { "x-startupbot-session": "another-session" } }),
  ]) assert.ok((await webPlanResponse(request, identity(), read)).status >= 400);
  for (const change of [{ userId: "b" }, { exp: 1 }]) {
    const a = identity();
    Object.assign(a.session, change);
    assert.equal((await webPlanResponse(req(), a, read)).status, 401);
  }
  const a = identity();
  a.user.emailVerified = false;
  assert.equal((await webPlanResponse(req(), a, read)).status, 401);
  assert.equal(calls, 0);
});

test("a revoked session, unavailable reader or expired plan cannot produce a badge", async () => {
  const a = identity();
  const plan = { active: true, end: Date.now() + 60000, name: "StartupBot Max" };
  const failed = await webPlanResponse(req(), a, () => { throw Error("private"); });
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), {});
  for (const update of [{ end: 1 }, { active: false }, { name: "" }]) {
    const res = await webPlanResponse(req(), a, () => ({ ...plan, ...update }));
    assert.equal((await res.json()).commercial, undefined);
  }
  const delayed = await webPlanResponse(req(), a, () => { a.session.exp = 1; return plan; });
  assert.equal(delayed.status, 401);
  assert.deepEqual(await delayed.json(), {});
});
