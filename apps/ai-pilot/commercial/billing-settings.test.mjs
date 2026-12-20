import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { renderBillingSettings } from "./billing-settings.js";
import { commercialPlans } from "./catalog.mjs";

const start = Date.UTC(2032, 1, 3, 12);
const end = Date.UTC(2032, 2, 3, 12);
const period = { plan: "pro", start, end };
const paid = { ...period, currency: "USD", amount: 4800, name: "Pro 2029", invoice: "INV-001", tax: 240 };

function setup(t, flags = {}, options = {}) {
  const win = new Window();
  t.after(() => win.close());
  const doc = win.document;
  const node = (parent, tag, text) => {
    const child = doc.createElement(tag);
    child.textContent = text;
    parent.append(child);
    return child;
  };
  const root = node(doc.body, "main", "");
  const modal = node(doc.body, "dialog", "");
  modal.id = "orderReview";
  modal.setAttribute("aria-labelledby", "reviewHeading");
  const calls = [];
  const notices = [];
  let valid = true;
  const a = {
    email: "buyer@example.org", environment: "sandbox", billingProvider: "dodo", billingBusiness: "bus_test",
    plans: commercialPlans, payments: [], revision: 2, subscriptionView: "viewA", period,
    state: "active", renew: 1, subscribed: true, nextAt: end, ...flags,
  };
  const show = account => renderBillingSettings({
    root, a: account, modal, node, t: (_vi, en) => en, price: amount => "$" + amount / 100,
    current: () => valid, checkout: async (...args) => { calls.push(args); },
    api: async (...args) => { calls.push(args); }, refresh: async () => { calls.push(["refresh"]); },
    notify: message => notices.push(message), ...options,
  });
  show(a);
  return {
    a, root, modal, doc, show, calls, notices, invalidate() { valid = false; },
    cancel: () => root.querySelector(".billing-cancel"),
    confirm: () => modal.querySelector(".billing-cancel"),
  };
}

test("Vietnamese billing uses the signed-in account and the test business portal with no payment data entry", t => {
  const f = setup(t, { payments: [paid] }, { t: vi => vi });
  assert.equal(f.root.querySelector("h1").textContent, "Thanh toán");
  assert.equal(f.root.querySelector(".billing-intro").textContent, "Xem lại thông tin gói đăng ký và thanh toán của bạn");
  assert.deepEqual(Array.from(f.root.querySelectorAll("h2"), h => h.textContent), [
    "StartupBot Pro", "Lịch sử giao dịch", "Thông tin thanh toán", "Phương thức thanh toán", "Huỷ gói",
  ]);
  assert.deepEqual(Array.from(f.root.querySelectorAll("th"), h => h.textContent), [
    "Loại", "Ngày", "Trạng thái", "Số tiền", "Hành động",
  ]);
  assert.match(f.root.textContent, /Đã thanh toán/);
  assert.match(f.root.textContent, /Gia hạn/);
  assert.ok(f.root.querySelector('a[href="#account"]'));
  assert.equal(f.root.querySelector('a[href="#plans"]').textContent, "Đổi gói");
  const links = Array.from(f.root.querySelectorAll("a[target]"));
  assert.deepEqual(links.map(a => a.textContent), ["Chỉnh sửa", "Thêm mới"]);
  for (const a of links) {
    assert.equal(a.href, "https://test.customer.dodopayments.com/login/bus_test");
    assert.equal(a.target, "_blank");
    assert.equal(a.rel, "noopener noreferrer");
    assert.equal(a.referrerPolicy, "no-referrer");
  }
  assert.equal(f.root.querySelector("input, form, iframe"), null);
  assert.doesNotMatch(f.root.innerHTML, /refund|hoàn tiền|điều khoản/i);
  assert.equal(f.cancel().textContent, "Huỷ gói");
  f.cancel().click();
  assert.equal(f.confirm().textContent, "Huỷ gói");
  assert.match(f.modal.textContent, /03.*2032|3.*2032/);
  assert.doesNotMatch(f.modal.innerHTML, /refund|hoàn tiền|điều khoản/i);
  assert.deepEqual(f.calls, []);
});

test("only recognized Dodo subscriptions and environments expose external links", t => {
  const f = setup(t, { environment: "live" });
  assert.deepEqual(Array.from(f.root.querySelectorAll("a[target]"), a => a.href),
    Array(2).fill("https://customer.dodopayments.com/login/bus_test"));
  for (const flags of [{ environment: "testing" }, { subscribed: false }, { billingProvider: "paddle" },
    ...[undefined, "bus_", "bus_test?email=private", "bus_test/../prod", "bus_test#x", "other", ["bus_x"]].map(billingBusiness => ({ billingBusiness }))]) {
    f.show({ ...f.a, ...flags });
    assert.equal(f.root.querySelector("a[target]"), null);
  }
  assert.deepEqual(f.calls, []);
});

test("invoice details use the actual transaction, taxes, adjustments, currency and upgrade flag", t => {
  const f = setup(t, { payments: [
    { ...paid, upgrade: true, invoice: "<img src=x>" },
    { ...paid, resolution: "partial", subtotal: 2000, retainedTax: 100 },
    { ...paid, currency: "VND", amount: 450000, frozen: true, tax: null },
    { ...paid, tax: null },
  ] });
  const rows = Array.from(f.root.querySelectorAll("tbody tr"));
  assert.equal(rows.length, 4);
  assert.match(rows[0].textContent, /Upgrade · Pro 2029.*Paid.*\$50.4 USD/);
  assert.match(rows[1].textContent, /Adjusted/);
  assert.match(rows[2].textContent, /On hold.*450\.000 ₫/);
  assert.match(rows[3].textContent, /\$48 USD before tax/);
  rows[0].querySelector("button").click();
  assert.equal(f.modal.open, true);
  assert.equal(f.modal.querySelector("#reviewHeading").textContent, "Invoice details");
  assert.match(f.modal.textContent, /<img src=x>/);
  assert.equal(f.modal.querySelector("img"), null);
  assert.match(f.modal.textContent, /Before tax\$48 USD.*Tax\$2.4 USD/);
  assert.equal(f.confirm(), null);
  f.modal.querySelector("button").click();
  rows[1].querySelector("button").click();
  assert.match(f.modal.textContent, /INV-001.*Adjusted total\$21 USD/);
  assert.deepEqual(f.calls, []);
});

test("only explicit confirmation cancels once for the reviewed subscription and plan", async t => {
  const f = setup(t);
  assert.match(f.root.textContent, /No transactions yet/);
  f.cancel().click();
  assert.equal(f.modal.querySelector("#reviewHeading").textContent, "Cancel plan?");
  assert.match(f.modal.textContent, /StartupBot Pro.*buyer@example.org.*2032/);
  const back = f.modal.querySelector("button");
  assert.equal(back.textContent, "Back");
  assert.equal(f.doc.activeElement, back);
  const old = f.confirm();
  back.click();
  assert.equal(f.modal.open, false);
  assert.deepEqual(f.calls, []);
  f.cancel().click();
  await old.onclick();
  assert.deepEqual(f.calls, []);
  const go = f.confirm();
  await Promise.all([go.onclick(), go.onclick()]);
  assert.equal(f.modal.open, false);
  assert.equal(f.cancel(), null);
  assert.deepEqual(f.calls, [["manage", {
    action: "cancel", subscriptionView: "viewA", revision: 2, plan: "pro", amount: 5000,
  }], ["refresh"]]);
});

test("replaced views, hidden billing, closed dialogs and sign-out invalidate old confirmations", async t => {
  const f = setup(t);
  f.cancel().click();
  const go = f.confirm();
  f.show({ ...f.a, email: "other@example.org", subscriptionView: "viewB" });
  assert.equal(f.modal.open, false);
  f.cancel().click();
  await go.onclick();
  assert.match(f.modal.textContent, /other@example.org/);
  f.root.hidden = true;
  await f.confirm().onclick();
  f.root.hidden = false;
  f.modal.close();
  await f.confirm().onclick();
  f.cancel().click();
  f.invalidate();
  await f.confirm().onclick();
  assert.deepEqual(f.calls, []);
});

test("a delayed response cannot refresh a new user or replace their active dialog", async t => {
  const pending = Promise.withResolvers();
  const f = setup(t, {}, { checkout: () => pending.promise });
  f.cancel().click();
  const sent = f.confirm().onclick();
  f.show({ ...f.a, email: "other@example.org", subscriptionView: "viewB" });
  f.cancel().click();
  pending.resolve();
  await sent;
  assert.match(f.modal.textContent, /other@example.org/);
  assert.equal(f.modal.open, true);
  assert.deepEqual(f.calls, []);
});

test("pending cancellation can check status without resending, expiry requires verified cancellation", async t => {
  const f = setup(t, { cancellationPending: true });
  assert.equal(f.cancel(), null);
  assert.equal(f.root.querySelector('a[href="#plans"]'), null);
  assert.match(f.root.textContent, /Waiting for Dodo to confirm cancellation/);
  const check = f.root.querySelector("button");
  await Promise.all([check.onclick(), check.onclick()]);
  assert.deepEqual(f.calls, [["cancellation-status", { subscriptionView: "viewA" }], ["refresh"]]);
  const stopped = { ...f.a, cancellationPending: false, renew: 0, nextAt: null, subscriptionView: undefined };
  f.show(stopped);
  assert.doesNotMatch(f.root.textContent, /Auto-renewal is off/);
  f.show({ ...stopped, scheduledAction: "cancel" });
  assert.match(f.root.textContent, /Expires on .*2032.*Auto-renewal is off/);
  assert.doesNotMatch(f.root.textContent, /Renews on|Cancel plan/);
  assert.equal(f.cancel(), null);
});

test("no cancellation on held, pending, mismatched, incomplete or prepaid subscriptions", t => {
  const f = setup(t);
  for (const flags of [{ state: "none" }, { admin: true }, { subscribed: false }, { billingProvider: "paddle" },
    { period: null }, { period: { ...period, frozen: true } }, { period: { ...period, plan: "missing" } },
    { nextAt: end + 1 }, { subscriptionView: null }, { revision: undefined }, { renew: false },
    { paddlePending: {} }, { payos: { prepaid: true } }, { payos: { pending: {} } },
    { upgradePending: true }, { planChangePending: true }, { cancellationPending: true }]) {
    f.show({ ...f.a, ...flags });
    assert.equal(f.cancel(), null, JSON.stringify(flags));
  }
  for (const planChangePending of [false, true]) {
    f.show({ ...f.a, nextPlan: "plus", planChangePending });
    assert.equal(f.cancel(), null);
    assert.match(f.root.textContent, /Keep Pro/);
    assert.ok(f.root.querySelector('a[href="#plans"]'));
  }
  assert.deepEqual(f.calls, []);
});

test("a lost cancellation response requires refresh before a new confirmation", async t => {
  const f = setup(t, {}, { checkout: async () => { throw new Error("Unknown status"); } });
  f.cancel().click();
  await f.confirm().onclick();
  assert.equal(f.cancel(), null);
  assert.equal(f.notices.at(-1), "Unknown status");
  assert.doesNotMatch(f.root.textContent, /Auto-renewal is off/);
  await f.root.querySelector("button").onclick();
  assert.deepEqual(f.calls, [["refresh"]]);
});

test("a verified pending status lets the same subscriber explicitly review and confirm a retry", async t => {
  const f = setup(t, { cancellationPending: true }, {
    api: async () => ({ pending: true }),
    refresh: async () => f.show({ ...f.a }),
  });
  assert.equal(f.cancel(), null);
  await f.root.querySelector("button").onclick();
  assert.equal(f.cancel().textContent, "Retry cancellation");
  f.cancel().click();
  f.modal.querySelector("button").click();
  assert.deepEqual(f.calls, []);
  f.cancel().click();
  await f.confirm().onclick();
  assert.deepEqual(f.calls, [["manage", {
    action: "cancel", subscriptionView: "viewA", revision: 2, plan: "pro", amount: 5000,
  }]]);
  assert.equal(f.cancel(), null);
});

test("a retry never carries over to a stale or blocked subscription or another account", async t => {
  let next;
  const f = setup(t, { cancellationPending: true }, {
    api: async () => ({ pending: true }),
    refresh: async () => f.show({ ...f.a, ...next }),
  });
  for (next of [{ subscriptionView: "viewB" }, { view: "new" }, { email: "other@example.org" },
    { period: { ...period, plan: "max" } }, { revision: 3 }, { upgradePending: true },
    { planChangePending: true }, { nextPlan: "plus" }, { period: { ...period, frozen: true } }]) {
    f.show(f.a);
    await f.root.querySelector("button").onclick();
    assert.equal(f.cancel(), null);
    f.show(f.a);
    assert.equal(f.cancel(), null);
  }
  assert.deepEqual(f.calls, []);
});

test("background confirmation invalidating a pending status check fetches a fresh account without retrying", async t => {
  const f = setup(t, { cancellationPending: true }, {
    api: async () => { throw Object.assign(new Error("Subscription changed"), { code: "subscription_changed" }); },
    refresh: async () => f.show({ ...f.a, renew: 0, scheduledAction: "cancel", cancellationPending: false }),
  });
  await f.root.querySelector("button").onclick();
  assert.match(f.root.textContent, /Auto-renewal is off/);
  assert.equal(f.cancel(), null);
  assert.deepEqual(f.calls, []);
});

test("upgrade receipt explains the same time and usage credit as the confirmed bill", t => {
  const f = setup(t, { payments: [{ ...paid, upgrade:true, amount:17500, tax:1750, name:"StartupBot Max",
    breakdown:{list:20000,credit:2500,from:"StartupBot Pro",elapsedBps:2666,usageBps:5000} }] });
  f.root.querySelector("tbody button").click();
  const lines = Array.from(f.modal.querySelectorAll("dd"),el => el.textContent);
  assert.deepEqual(lines.slice(-7),["$200 USD","26.66%","50%","−$25 USD","$175 USD","$17.5 USD","$192.5 USD"]);
  assert.match(f.modal.textContent,/Unused value of StartupBot Pro/);
});

test("a first-month promotion receipt omits prior usage, private costs and commissions", t => {
  const f = setup(t, { payments: [{ ...paid, amount: 4500, tax: 450,
    breakdown: { list: 5000, promoCode: "FEB10", promoAmount: 500, cost: 1321, affiliate: "private", commission: 782 } }] });
  f.root.querySelector("tbody button").click();
  assert.match(f.modal.textContent, /First month\$50 USDPromo FEB10−\$5 USDBefore tax\$45 USDTax\$4.5 USDAmount\$49.5 USD/);
  assert.doesNotMatch(f.modal.textContent, /Time elapsed|Unused value|Upgrade|NaN|undefined|private|1321|782|commission|affiliate/i);
});

test("upgrades separate unused credit and campaign discounts, including receipts with no public code", t => {
  const f = setup(t, { payments: [{ ...paid, upgrade: true, amount: 16500, tax: 1650,
    breakdown: { list: 20000, credit: 2500, from: "StartupBot Pro", elapsedBps: 2666, usageBps: 5000, promoAmount: 1000 } }] },
    { t: vi => vi });
  f.root.querySelector("tbody button").click();
  assert.match(f.modal.textContent, /Trừ phần còn lại của StartupBot Pro−\$25 USDƯu đãi−\$10 USDTrước thuế\$165 USDThuế\$16.5 USDSố tiền\$181.5 USD/);
});

test("invoice download is single-flight and cannot deliver into a replaced dialog", async t => {
  let deliver, requests = 0;
  const f = setup(t, { payments: [{ ...paid, invoiceView: "receipt" }] }, {
    api: (path, data) => {
      assert.equal(path, "invoice");
      assert.deepEqual(data, { invoiceView: "receipt" });
      requests++;
      return new Promise(resolve => { deliver = resolve; });
    },
  });
  const win = f.doc.defaultView;
  const downloads = [];
  let release;
  const winTimer = win.setTimeout.bind(win);
  win.setTimeout = (fn, ms, ...args) => {
    if (ms !== 30000) return winTimer(fn, ms, ...args);
    release = fn;
  };
  const pdf = new win.Blob(["%PDF-1.7\n%%EOF"], { type: "application/pdf" });
  win.HTMLAnchorElement.prototype.click = function() { downloads.push([this.href, this.download]); };
  const open = () => {
    f.root.querySelector("tbody button").click();
    return f.modal.querySelector(".billing-download");
  };
  const button = open();
  const pending = button.onclick();
  await button.onclick();
  assert.equal(requests, 1);
  f.modal.querySelector("button").click();
  const retry = open();
  deliver(pdf);
  await pending;
  assert.deepEqual(downloads, []);
  const failed = retry.onclick();
  deliver({});
  await failed;
  assert.ok(!retry.disabled);
  assert.match(f.modal.textContent, /try again/);
  const ready = retry.onclick();
  deliver(pdf);
  await ready;
  assert.equal(downloads.length, 1);
  assert.match(downloads[0][0], /^blob:/);
  assert.equal(downloads[0][1], "StartupBot-invoice.pdf");
  assert.equal(f.modal.querySelector("a"), null);
  release();
});
