import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import assert from "node:assert/strict";
import { Ledger } from "../ledger.mjs";
import { acquireLedger } from "../restore-guard.mjs";
import { accountServer } from "./account.mjs";
import { randomBytes, randomUUID } from "node:crypto";
import { inference } from "./inference.mjs";
import { periods } from "./periods.mjs";

test("account session, sign out, revoked issuer and administrator boundaries", async (t) => {
  const s = periods(new Ledger(":memory:"), "sandbox");
  s.db.exec("DROP TABLE ai_usage_notices");
  assert.deepEqual(periods(s.ledger, "sandbox").noticePolicy(), { version: 1, thresholds: [50, 80, 95] });
  const config = {
    admin: "admin",
    origin: "https://stage.example.org",
    owners: ["a", "b", "c"],
    clientToken: "test_fixture",
  };
  let failure;
  const client = {
    verifyOTP: async (email) => ({ accountToken: email }),
    me: async (token, options) => {
      if (failure) throw Object.assign(new Error(), { status: failure });
      const referral = options?.referral && token === "a@example.org"
        ? { code: "a".repeat(24), invitedBy: null, joined: null, review: false } : undefined;
      return { id: token.split("@")[0], email: token, referral };
    },
  };
  const ai = inference(
    s,
    {
      ...config,
      environment: "sandbox",
      workspace: randomUUID(),
      guardrail: randomUUID(),
      management: "fixture",
      master: randomBytes(32),
    },
    async () => {
      throw new Error("unexpected");
    },
  );
  const billing = {};
  const server = accountServer(s, config, billing, ai, client);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    s.db.close();
  });
  const url = "http://127.0.0.1:" + server.address().port;
  const views = new Map();
  const post = (path, cookie = "", data = {}) =>
    fetch(url + path, {
      method: "POST",
      headers: { cookie, origin: config.origin, "Content-Type": "application/json" },
      body: JSON.stringify({ view: views.get(cookie), ...data }),
    });
  assert.match(await (await fetch(url)).text(), /Startup AI Plan/);
  const icons = await fetch(url + "/compact-action.js");
  assert.match(icons.headers.get("content-type"), /javascript/);
  assert.match(await icons.text(), /export function compactAction/);
  assert.match(await (await fetch(url + "/checkout.js")).text(), /test_fixture/);
  const txn = "txn_" + "a".repeat(26);
  const checkout = await fetch(url + "/?_ptxn=" + txn);
  assert.equal(checkout.url, url + "/checkout?_ptxn=" + txn);
  assert.match(await checkout.text(), /cdn.paddle.com/);
  const login = async (who) => {
    const cookie = (await post("/login", "", { email: who + "@example.org" })).headers
      .get("set-cookie")
      .split(";")[0];
    const initial = await (await post("/account", cookie)).json();
    views.set(cookie, initial.view);
    return cookie;
  };
  const offers = await (await fetch(url + "/plans")).json();
  assert.deepEqual(offers, { ...s.catalog.read(), publicCheckout: false });
  s.availableModels = () => ["openai/gpt-4.1-mini"];
  const filtered = await (await fetch(url + "/plans")).json();
  for (const item of filtered.plans) assert.deepEqual(item.models, ["openai/gpt-4.1-mini"]);
  s.availableModels = () => [];
  const offline = await (await fetch(url + "/plans")).json();
  assert.ok(offline.plans.every((item) => !item.available && item.models.length === 0));
  delete s.availableModels;
  assert.deepEqual(offers, { ...s.catalog.read(), publicCheckout: false });
  assert.deepEqual(
    offers.plans.map((p) => p.amount),
    [1900, 9900, 19900],
  );
  const a = await login("a"),
    b = await login("b");
  const admin = await login("admin");
  assert.notEqual(views.get(a), views.get(b));
  for (const path of ["/account", "/admin", "/draft", "/manage", "/checkout", "/budget", "/logout"]) {
    const response = await post(path, b, { view: views.get(a) });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error, "view_changed");
  }
  assert.equal((await post("/account", b)).status, 200);
  const dashboard = await (await post("/admin", admin)).json();
  assert.deepEqual(dashboard.payosRates.prices, { plus: 0, super: 0, ultra: 0 });
  assert.deepEqual(dashboard.notices, { version: 1, thresholds: [50, 80, 95] });
  const alert = { action: "notices", subject: 1, confirm: "notices:1", thresholds: [25, 60, 90] };
  assert.equal((await post("/admin", a, alert)).status, 403);
  assert.equal((await post("/admin", admin, { ...alert, confirm: "notices:2" })).status, 409);
  for (const thresholds of [null, "25,60,90", [0, 80, 95], [10, 10, 90], [10, 90, 20], [15, 85, 100],
    [25.5, 50, 90], ["5", 80, 90], [10, 20], [5, 10, 15, 20]]) {
    const response = await post("/admin", admin, { ...alert, thresholds });
    assert.equal((await response.json()).error, "invalid_notices");
  }
  const concurrent = await Promise.all([post("/admin", admin, alert), post("/admin", admin, alert)]);
  assert.deepEqual(concurrent.map(r => r.status).sort(), [200, 409]);
  assert.equal((await concurrent.find(r => r.status === 409).json()).error, "stale_notices");
  const saved = await concurrent.find(r => r.status === 200).json();
  assert.deepEqual(saved.notices, { version: 2, thresholds: alert.thresholds });
  assert.deepEqual(saved.catalog, dashboard.catalog);
  assert.deepEqual(saved.payosRates, dashboard.payosRates);
  const log = s.all("SELECT * FROM ai_history WHERE action='notices'");
  assert.equal(log.length, 1);
  assert.deepEqual(JSON.parse(log[0].detail), { actor: "admin", previous: [50, 80, 95], thresholds: alert.thresholds });
  const domestic = {
    action: "payosRates",
    subject: 0,
    confirm: "payosRates:0",
    prices: { plus: 44000, super: 0, ultra: 0 },
    revision: 1,
  };
  assert.equal((await post("/admin", b, domestic)).status, 403);
  const updated = await (await post("/admin", admin, domestic)).json();
  assert.equal(updated.payosRates.version, 1);
  assert.deepEqual(updated.payosRates.prices, domestic.prices);
  assert.equal((await post("/admin", admin, domestic)).status, 409);
  assert.equal((await (await post("/account", b)).json()).payos, undefined);
  assert.equal(
    (await (await post("/payos", b, { plan: "plus", version: 1, revision: 1, amount: 44000 })).json()).error,
    "payos_disabled",
  );
  assert.equal(dashboard.totals.estimate, 0);
  assert.equal(dashboard.exposure.customers, 2);
  assert.equal(dashboard.exposure.funding, 0);
  assert.ok(dashboard.controls.every((c) => c.paused === 1));
  assert.equal((await post("/admin", admin, { action: "resume", subject: "inference" })).status, 409);
  assert.equal(
    (await post("/admin", admin, { action: "resume", subject: "inference", confirm: "resume:inference" })).status,
    200,
  );
  assert.equal(s.get("SELECT paused FROM ai_controls WHERE scope='inference'").paused, 0);
  const openCheckout = { action: "resume", subject: "checkout", confirm: "resume:checkout" };
  assert.equal((await post("/admin", admin, openCheckout)).status, 409);
  billing.preflight = async () => {
    await post("/admin", admin, { action: "pause", subject: "checkout", confirm: "pause:checkout" });
  };
  assert.equal((await post("/admin", admin, openCheckout)).status, 409);
  assert.equal(s.get("SELECT paused FROM ai_controls WHERE scope='checkout'").paused, 1);
  billing.preflight = async () => {};
  assert.equal((await post("/admin", admin, openCheckout)).status, 200);
  const profile = await (await post("/account", a)).json();
  assert.equal(profile.email, "a@example.org");
  assert.equal(profile.friendCode, "a".repeat(24));
  assert.equal(profile.referralLabels.commission, "Commission");
  const localized = await (await post("/account", a, { referralLocale: "vi-VN" })).json();
  assert.equal(localized.referralLabels.commission, "Hoa hồng");
  assert.equal(localized.referralLabels.tag, "vi");
  assert.equal((await (await post("/account", b)).json()).friendCode, undefined);
  assert.equal((await post("/admin", a)).status, 403);
  assert.equal(
    (await post("/referral", b, { code: profile.code, version: profile.referralTerms.version })).status,
    200,
  );
  assert.equal(
    (await post("/referral", a, { code: profile.code, version: profile.referralTerms.version })).status,
    409,
  );
  const change = {
    action: "policy",
    subject: 1,
    confirm: "policy:1",
    terms: { ...dashboard.policy, holdDays: 7 },
  };
  assert.equal((await post("/admin", a, change)).status, 403);
  assert.equal((await post("/admin", admin, change)).status, 200);
  assert.equal((await post("/admin", admin, change)).status, 409);
  const incompatiblePolicy = await (await post("/account", a)).json();
  assert.equal(incompatiblePolicy.friendCode, undefined);
  assert.equal(incompatiblePolicy.code, profile.code);
  assert.equal((await post("/referral", a, { code: profile.code, version: 1 })).status, 409);
  assert.equal(s.referrals.policy().holdDays, 7);
  assert.equal(s.referrals.policy(1).holdDays, 30);
  const update = { action: "catalog", subject: 1, confirm: "catalog:1", plans: dashboard.catalog.plans };
  update.plans[0].daily = 100000;
  assert.equal((await post("/admin", a, update)).status, 403);
  assert.equal((await post("/admin", admin, update)).status, 200);
  assert.equal((await post("/admin", admin, update)).status, 409);
  const revised = await (await post("/account", b)).json();
  assert.equal(revised.revision, 2);
  assert.equal(revised.plans[0].daily, 100000);
  await post("/admin", admin, { action: "pause", subject: "checkout", confirm: "pause:checkout" });
  billing.preflight = async () => s.catalog.publish("admin", 2, s.catalog.read().plans);
  assert.equal((await (await post("/admin", admin, openCheckout)).json()).error, "stale_catalog");
  assert.equal(s.get("SELECT paused FROM ai_controls WHERE scope='checkout'").paused, 1);
  s.run("UPDATE ai_controls SET paused=0 WHERE scope='checkout'");
  s.order("b", "plus", s.catalog.read().revision);
  s.run("UPDATE ai_customers SET customer='b' WHERE owner='b'");
  s.run("UPDATE orders SET session='notices-fixture' WHERE owner='b'");
  s.run("UPDATE ai_contracts SET state='active' WHERE owner='b'");
  const start = Date.now() - 10000;
  s.grant(s.contract("b"), {
    payment: "notices-fixture", subscription: "sub", plan: "plus", start, end: start + 30 * 86400000,
    fee: null, tax: 0, invoice: null,
  });
  s.run("UPDATE grants SET spent=3750000 WHERE owner='b'");
  const current = await (await post("/account", b)).json();
  assert.equal(current.period.noticeAt, 25);
  assert.equal(current.period.remaining, 11250000);
  assert.equal((await post("/logout", a)).status, 200);
  assert.equal((await post("/account", a)).status, 401);
  assert.equal((await post("/account", b)).status, 200);
  failure = 503;
  assert.equal((await post("/account", b)).status, 503);
  failure = 0;
  assert.equal((await post("/account", b)).status, 200);
  failure = 401;
  assert.equal((await post("/account", b)).status, 401);
});
test(
  "export guard preserves an outstanding reservation across a restart",
  { skip: process.platform === "win32" },
  (t) => {
    const root = mkdtempSync(join(tmpdir(), "sb-v1-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const boot = (cmd) => acquireLedger(join(root, "export"), join(root, "authority"), cmd);
    const original = boot("init-empty");
    const s = periods(original.ledger, "sandbox");
    s.run("UPDATE ai_controls SET paused=0");
    s.ledger.issue("a");
    s.order("a", "plus");
    s.run("UPDATE ai_customers SET customer='a'");
    s.run("UPDATE orders SET session='txn'");
    s.run("UPDATE ai_contracts SET state='active'");
    const start = Date.now() - 10000;
    const grant = s.grant(s.contract("a"), {
      payment: "txn",
      subscription: "sub",
      plan: "plus",
      start,
      end: start + 30 * 86400000,
      fee: null,
      tax: 0,
      invoice: null,
    });
    s.reserve("a", grant, "r", "openai/gpt-4.1-nano", 1000, 2000);
    s.publishNotices("admin", 1, [25, 60, 90]);
    original.finish();
    const next = boot("serve");
    const restored = periods(next.ledger, "sandbox");
    assert.deepEqual(restored.noticePolicy(), { version: 2, thresholds: [25, 60, 90] });
    assert.equal(restored.current("a").pending, 1000);
    assert.throws(
      () => restored.reserve("a", grant, "r2", "openai/gpt-4.1-nano", 100, 2000),
      /pending_reconciliation/,
    );
    next.finish();
  },
);
