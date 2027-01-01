import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { Window } from "happy-dom";
import { commercialPlans } from "./catalog.mjs";

const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
const start = Date.UTC(2032, 1, 3, 12);
const end = Date.UTC(2032, 2, 3, 12);
const plans = commercialPlans.map(plan => ({ ...plan, models: ["openai/demo"], available: true }));

async function setup(t, { hash = "#billing", flags, status, manage, quote, storage } = {}) {
  const win = new Window({
    url: "https://billing.example.org/?lang=en" + hash,
    settings: { disableCSSFileLoading: true, disableJavaScriptFileLoading: true, disableJavaScriptEvaluation: true },
  });
  const doc = win.document;
  doc.write(html);
  const account = {
    email: "buyer@example.org", view: "session", revision: 2, billingProvider: "dodo", environment: "live",
    subscribed: true, renew: 1, state: "active", billingBusiness: "bus_test", subscriptionView: "stamp",
    nextAt: end, plans, models: [], usage: [], referrals: [], referralTerms: { eligiblePlans: [] },
    period: { id: "period", plan: "pro", start, end, used: 1, pending: 0, remaining: 99, allowance: 100 },
    payments: [{ currency: "USD", name: "StartupBot Pro", plan: "pro", amount: 5000, tax: 0, start, end, invoice: "INV-007" }],
    ...flags,
  };
  if (account.billingProvider === "dodo") doc.body.dataset.merchant = "dodo";
  const calls = [];
  const redirected = [];
  const location = Object.assign(new URL(win.location.href), {
    replace: url => redirected.push(url), reload: () => redirected.push("reload"),
  });
  const fetch = async (url, options) => {
    const data = JSON.parse(options.body);
    calls.push({ url, data, signal: options.signal });
    if (url === "/account") return Response.json(account);
    if (url === "/upgrade-status") return status(account);
    if (url === "/upgrade-quote" && quote) return quote(account, data);
    if (url === "/manage" && manage) return manage(account, data);
    if (url === "/logout") return Response.json({});
    return Response.json({ error: "unexpected" }, { status: 400 });
  };
  for (const [key, value] of Object.entries({
    window: win, document: doc, sessionStorage: storage ?? win.sessionStorage, BroadcastChannel: undefined, fetch, location,
  })) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (prior) Object.defineProperty(globalThis, key, prior);
      else delete globalThis[key];
    });
  }
  t.after(() => win.close());
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await import("./account.js?billingTest=" + encodeURIComponent(t.name));
  await setImmediate();
  const el = id => doc.getElementById(id);
  const go = target => {
    location.hash = target;
    win.dispatchEvent(new win.Event("hashchange"));
  };
  const tick = async (ms = 60000) => {
    t.mock.timers.tick(ms);
    await setImmediate();
  };
  assert.equal(el("notice").textContent, "");
  assert.equal(el("member").hidden, false);
  return { account, win, doc, el, calls, redirected, go, tick, paths: () => calls.map(c => c.url) };
}

for (const issued of [true, false]) test("billing shows one referral link, issuer available=" + issued, async t => {
  const code = "K7N3Q8TX52";
  const flags = { code: "older", friendCode: issued ? code : undefined,
    referralTerms: { version: 2, basisPoints: 1000, periods: 1, eligiblePlans: ["plus"], holdDays: 30, minimumCents: 0 } };
  const { el, paths } = await setup(t, { flags });
  const text = el("referral").textContent;
  assert.equal(text.includes("https://app.startupbot.ai/" + code), issued);
  assert.equal(text.includes("https://billing.example.org/?ref=older"), !issued);
  assert.deepEqual(paths(), ["/account"]);
});

for (const direct of [true, false]) test(`blocked session storage preserves only a direct web return link, direct=${direct}`, async t => {
  const hash = direct ? "&entry=web#plans" : "#plans";
  const blocked = () => { throw new DOMException("Storage disabled", "SecurityError"); };
  const f = await setup(t, { hash, storage: { getItem: blocked, setItem: blocked, removeItem: blocked } });
  assert.equal(Boolean(f.el("returnWeb")), direct);
  assert.deepEqual(f.paths(), ["/account"]);
});

test("account, billing and plans switch screens and focus without implicit actions", async t => {
  const f = await setup(t, { hash: "#account" });
  const { el, go } = f;
  assert.equal(el("billingHub").hidden, true);
  assert.equal(el("billingLink").hidden, false);
  assert.equal(el("billingLink").hash, "#billing");
  assert.equal(el("choose").hash, "#plans");
  assert.equal(el("historyTitle").textContent, "Usage history");
  assert.doesNotMatch(el("history").textContent, /INV-007/);
  go("#billing");
  assert.equal(el("billingHub").hidden, false);
  assert.ok(el("member").classList.contains("show-billing"));
  assert.equal(f.doc.activeElement, el("billingHub").querySelector("h1"));
  assert.equal(el("planHub").hidden, true);
  el("billingHub").querySelector("td button").click();
  assert.match(el("orderReview").textContent, /INV-007/);
  go("#plans");
  assert.equal(el("orderReview").open, false);
  assert.equal(el("orderReview").textContent, "");
  assert.equal(f.doc.activeElement, el("planHub").querySelector("h1"));
  assert.equal(el("billingHub").hidden, true);
  assert.ok(el("member").classList.contains("show-plans"));
  go("#billing");
  el("billingHub").querySelector(".billing-cancel").click();
  const stale = el("orderReview").querySelector(".billing-cancel");
  go("#account");
  await stale.onclick();
  assert.ok(!el("member").classList.contains("show-billing"));
  assert.equal(el("orderReview").open, false);
  assert.deepEqual(f.paths(), ["/account"]);
});

test("a direct billing link requires review and signed-in credentials before a cancellation refreshes expiry", async t => {
  const f = await setup(t, {
    manage(account) {
      Object.assign(account, { renew: 0, scheduledAction: "cancel", nextAt: null, subscriptionView: null });
      return Response.json({ ok: true });
    },
  });
  assert.equal(f.el("billingHub").hidden, false);
  f.el("billingHub").querySelector(".billing-cancel").click();
  assert.deepEqual(f.paths(), ["/account"]);
  await f.el("orderReview").querySelector(".billing-cancel").onclick();
  assert.deepEqual(f.paths(), ["/account", "/manage", "/account"]);
  assert.deepEqual(f.calls[1].data, {
    action: "cancel", plan: "pro", revision: 2, view: "session", subscriptionView: "stamp", amount: 5000,
  });
  assert.match(f.el("billingHub").textContent, /Expires on .*2032/);
  assert.equal(f.el("billingHub").querySelector(".billing-cancel"), null);
});

test("an upgrade checks status without issuing another order and refreshes after settlement", async t => {
  let pending = true;
  const f = await setup(t, {
    flags: { upgradePending: true },
    status(a) {
      if (pending) return Response.json({ pending: true });
      a.upgradePending = false;
      a.period.plan = "max";
      return Response.json({ pending: false });
    },
  });
  assert.equal(f.el("billingHub").querySelector(".billing-cancel"), null);
  await f.tick(1499);
  assert.deepEqual(f.paths(), ["/account"]);
  await f.tick(1);
  assert.deepEqual(f.calls[1].data, { subscriptionView: "stamp", view: "session" });
  pending = false;
  await f.tick();
  await f.tick();
  assert.deepEqual(f.paths(), ["/account", "/upgrade-status", "/upgrade-status", "/account"]);
  assert.match(f.el("billingHub").textContent, /StartupBot Max/);
  assert.ok(f.el("billingHub").querySelector(".billing-cancel"));
});

test("upgrade checks stop after ten attempts and never run on the usage screen", async t => {
  const f = await setup(t, {
    hash: "#account", flags: { upgradePending: true }, status: () => Response.json({ pending: true }),
  });
  await f.tick();
  assert.deepEqual(f.paths(), ["/account"]);
  f.go("#plans");
  for (let i = 0; i < 10; i++) await f.tick();
  assert.deepEqual(f.paths(), ["/account", ...Array(10).fill("/upgrade-status")]);
  assert.match(f.el("notice").textContent, /Waiting for Dodo/);
});

test("navigating away aborts a pending check and ignores late results", async t => {
  const wait = Promise.withResolvers();
  const f = await setup(t, { flags: { upgradePending: true }, status: () => wait.promise });
  await f.tick();
  assert.equal(f.calls[1].signal.aborted, false);
  f.go("#account");
  assert.equal(f.calls[1].signal.aborted, true);
  wait.resolve(Response.json({ pending: false }));
  await f.tick();
  await f.tick();
  assert.deepEqual(f.paths(), ["/account", "/upgrade-status"]);
  f.go("#billing");
  f.win.dispatchEvent(new f.win.Event("pagehide"));
  await f.tick();
  assert.deepEqual(f.paths(), ["/account", "/upgrade-status"]);
});

test("logout erases hidden billing details, closes the dialog and stops upgrade checks", async t => {
  const f = await setup(t, { flags: { upgradePending: true } });
  f.el("billingHub").querySelector("td button").click();
  f.el("logout").click();
  await setImmediate();
  await f.tick();
  assert.deepEqual(f.paths(), ["/account", "/logout"]);
  assert.deepEqual(f.redirected, ["/"]);
  assert.equal(f.el("member").hidden, true);
  assert.equal(f.el("billingLink").hidden, true);
  for (const id of ["billingHub", "planHub", "orderReview", "identity", "history"]) {
    assert.equal(f.el(id).textContent, "");
  }
});

test("a changed subscription requires a fresh account, never a retry using the old stamp", async t => {
  const f = await setup(t, {
    flags: { upgradePending: true },
    status: () => Response.json({ error: "subscription_changed" }, { status: 409 }),
  });
  for (let i = 0; i < 4; i++) await f.tick();
  assert.deepEqual(f.paths(), ["/account", "/upgrade-status", "/account"]);
});

test("provider review stops polling and asks the subscriber to verify the amount", async t => {
  const f = await setup(t, {
    flags: { upgradePending: true },
    status: () => Response.json({ error: "upgrade_review" }, { status: 409 }),
  });
  await f.tick();
  await f.tick();
  assert.deepEqual(f.paths(), ["/account", "/upgrade-status"]);
  assert.match(f.el("notice").textContent, /verify the upgrade total/);
});

test("Paddle keeps the original receipt and management flow even with a billing hash", async t => {
  const f = await setup(t, { flags: { billingProvider: "paddle", billingBusiness: undefined } });
  assert.equal(f.el("billingLink").hidden, true);
  assert.equal(f.el("billingHub").hidden, true);
  assert.equal(f.el("planHub").hidden, true);
  assert.equal(f.el("billingHub").textContent, "");
  assert.match(f.el("history").textContent, /INV-007/);
  assert.match(f.el("summary").textContent, /Invoices and billing support/);
  assert.deepEqual(f.paths(), ["/account"]);
});

test("navigation while an approved cancellation is in flight refreshes the subscription without another mutation", async t => {
  const pending = Promise.withResolvers();
  const f = await setup(t, { manage: () => pending.promise });
  f.el("billingHub").querySelector(".billing-cancel").click();
  const done = f.el("orderReview").querySelector(".billing-cancel").onclick();
  f.go("#plans");
  Object.assign(f.account, { renew: 0, scheduledAction: "cancel", nextAt: null, subscriptionView: null });
  pending.resolve(Response.json({ ok: true }));
  await done;
  assert.deepEqual(f.paths(), ["/account", "/manage", "/account"]);
  assert.equal(f.el("planHub").hidden, false);
  f.go("#billing");
  assert.equal(f.el("billingHub").querySelector(".billing-cancel"), null);
  assert.match(f.el("billingHub").textContent, /Expires on .*2032/);
});

test("a signed-out check clears both private screens and never polls the next session", async t => {
  const f = await setup(t, {
    flags: { upgradePending: true },
    status: () => Response.json({ error: "signed_out" }, { status: 401 }),
  });
  await f.tick();
  await f.tick();
  assert.deepEqual(f.paths(), ["/account", "/upgrade-status"]);
  assert.equal(f.el("member").hidden, true);
  assert.equal(f.el("login").hidden, false);
  assert.equal(f.el("billingHub").textContent, "");
  assert.equal(f.el("planHub").textContent, "");
});

function maxQuote(request, tax = 1750) {
  return Response.json({
    request, list: 20000, credit: 2500, amount: 17500, tax, total: 17500 + tax, elapsedBps: 2666, usageBps: 5000,
    expiresAt: Date.now() + 120000, nextAt: Date.now() + 30 * 86400000,
  });
}

async function openMax(f) {
  const button = Array.from(f.el("planHub").querySelectorAll("button")).find(b => b.textContent === "Upgrade to Max");
  button.click();
  await setImmediate();
  const pay = f.el("orderReview").querySelector(".review-controls button:last-child");
  assert.equal(pay.textContent, "Pay $192.50");
  return pay;
}

test("an upgrade price change stays in review until the buyer confirms the replacement total", async t => {
  let quotes = 0, polls = 0;
  const updated = Promise.withResolvers();
  const f = await setup(t, {
    hash: "#plans",
    quote: () => ++quotes === 1 ? maxQuote("first") : updated.promise,
    manage(account, data) {
      if (data.quote === "first") return Response.json({ error: "upgrade_quote_changed" }, { status: 409 });
      Object.assign(account, { upgradePending: true, subscriptionView: "pending" });
      return Response.json({ ok: true });
    },
    status(account) {
      if (++polls < 10) return Response.json({ pending: true });
      Object.assign(account, { upgradePending: false, subscriptionView: "paid" });
      account.period.plan = "max";
      account.payments.unshift({
        currency: "USD", name: "StartupBot Max", plan: "max", amount: 17500, tax: 1800, start, end,
        upgrade: true, breakdown: { from: "StartupBot Pro", list: 20000, credit: 2500, elapsedBps: 2666, usageBps: 5000 },
      });
      return Response.json({ pending: false });
    },
  });
  const pay = await openMax(f);
  const review = f.el("orderReview");
  const first = pay.onclick();
  await setImmediate();
  assert.equal(review.open, true);
  assert.equal(pay.disabled, true);
  assert.match(review.textContent, /Updating your total/);
  await pay.onclick();
  updated.resolve(maxQuote("updated", 1800));
  await first;
  assert.deepEqual(f.paths(), ["/account", "/upgrade-quote", "/manage", "/upgrade-quote"]);
  assert.equal(review.open, true);
  assert.equal(pay.textContent, "Pay $193");
  assert.match(review.textContent, /Review the updated quote/);
  assert.equal(pay.disabled, false);
  await Promise.all([pay.onclick(), pay.onclick()]);
  const request = { view: "session", subscriptionView: "stamp", action: "upgrade", amount: 20000, plan: "max", revision: 2 };
  assert.deepEqual(f.calls.filter(c => c.url === "/manage").map(c => c.data), [
    { ...request, quote: "first", total: 19250 },
    { ...request, quote: "updated", total: 19300 },
  ]);
  assert.equal(review.open, false);
  assert.match(f.el("planHub").textContent, /Do not pay again/);
  for (const ms of [1500, 2500, 4000, 6000, 10000, 15000, 15000, 20000, 30000]) await f.tick(ms);
  await f.tick(29999);
  assert.equal(polls, 9);
  await f.tick(1);
  await f.tick();
  assert.equal(polls, 10);
  assert.deepEqual(f.paths().slice(5), ["/account", ...Array(10).fill("/upgrade-status"), "/account"]);
  for (const call of f.calls.filter(c => c.url === "/upgrade-status"))
    assert.deepEqual(call.data, { view: "session", subscriptionView: "pending" });
  f.go("#billing");
  f.el("billingHub").querySelector("td button").click();
  assert.match(review.textContent, /Upgrade · StartupBot Max.*26.66%.*50%.*−\$25 USD.*\$175 USD.*\$18 USD.*\$193 USD/);
});

test("a changed subscription still refreshes the account and cannot reuse the old quote", async t => {
  const f = await setup(t, {
    hash: "#plans",
    quote: () => maxQuote("first"),
    manage: () => Response.json({ error: "subscription_changed" }, { status: 409 }),
  });
  const pay = await openMax(f);
  await pay.onclick();
  assert.equal(f.el("orderReview").open, false);
  await pay.onclick();
  assert.deepEqual(f.paths(), ["/account", "/upgrade-quote", "/manage", "/account"]);
  assert.match(f.el("notice").textContent, /subscription changed/);
});

test("billing help carries no identity and small pending amounts do not look like zero usage", async t => {
  const { el } = await setup(t, { hash: "#account", flags: {
    period: { id: "period", plan: "pro", start, end, used: 1, pending: 3, remaining: 99996, allowance: 100000,
      spendable: 2, windows: [{ hours: 168, fixed: true, limit: 15000, remaining: 1 }] },
  } });
  const summary = el("summary").textContent;
  assert.match(summary, /Used or on hold <0.01% · Remaining this month 99.99%/);
  assert.match(summary, /Current interval · Remaining <0.01%/);
  assert.match(summary, /Available now · <0.01% of monthly allowance/);
  assert.match(summary, /Reconciling <0.01%/);
  for (const id of ["billingHub", "planHub"]) {
    const link = el(id).querySelector('a[href^="mailto:"]');
    assert.equal(link.href, "mailto:support@startupbot.ai");
    assert.equal(link.referrerPolicy, "no-referrer");
  }
});

test("web app handoff accepts only the two navigation messages and never overrides confirmation", async t => {
  const { win, el, paths } = await setup(t, { hash: "&entry=web#plans" });
  assert.equal(el("returnWeb").textContent, "Back to StartupBot");
  const send = (origin, section) => win.dispatchEvent(new win.MessageEvent("message", {
    origin, data: { type: "startupbot-billing-section", section },
  }));
  const origin = "https://app.startupbot.ai";
  send(origin + ".invalid", "#billing");
  send(origin, "https://other.example.com");
  assert.equal(el("planHub").hidden, false);
  el("planHub").querySelector("button.downgrade").click();
  assert.ok(el("orderReview").open);
  send(origin, "#billing");
  assert.ok(el("orderReview").open);
  el("orderReview").querySelector(".review-close").click();
  send(origin, "#billing");
  win.dispatchEvent(new win.Event("hashchange"));
  assert.equal(el("billingHub").hidden, false);
  assert.deepEqual(paths(), ["/account"]);
});

test("unknown return parameters cannot add a link to an untrusted app", async t => {
  const { el } = await setup(t, { hash: "&entry=https://other.example.org/#plans" });
  assert.equal(el("returnWeb"), null);
});

test("a language handoff uses the existing language control and cannot interrupt a bill", async t => {
  const { win, el } = await setup(t, { hash: "&entry=web#plans" });
  let clicks = 0;
  el("language").addEventListener("click", e => { e.preventDefault(); clicks++; });
  const send = lang => win.dispatchEvent(new win.MessageEvent("message", {
    origin: "https://app.startupbot.ai", data: { type: "startupbot-billing-section", section: "#plans", lang },
  }));
  send("en");
  send("invalid");
  assert.equal(clicks,0);
  send("vi");
  assert.equal(clicks,1);
  el("planHub").querySelector("button.downgrade").click();
  send("vi");
  assert.equal(clicks,1);
  assert.ok(el("orderReview").open);
});
