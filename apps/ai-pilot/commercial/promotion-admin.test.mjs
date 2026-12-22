import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { Ledger } from "../ledger.mjs";
import { periods } from "./periods.mjs";
import { renderPromotionAdmin } from "./promotion-admin.js";

const campaign = {
  code: "FALL-26-E12CD7A48B95F032BDA0", active: true,
  start: Date.parse("2026-11-01T06:30:55.217Z"), end: Date.parse("2026-12-17T13:44:59.999Z"),
  plans: ["plus", "max"], actions: ["checkout", "upgrade"], bps: 1234,
  maxUses: 1000, perBuyer: 2, allowReferral: true, funded: false,
};
const second = {
  code: "TEAM_1-E12CD7A48B95F032BDA1", active: false, start: campaign.start, end: campaign.end,
  plans: ["pro"], actions: ["upgrade"], cents: 125,
  maxUses: 50, perBuyer: 1, allowReferral: false, funded: true,
};

function setup(t, options = {}) {
  const win = new Window();
  t.after(() => win.close());
  const node = (parent, tag, text) => {
    const child = win.document.createElement(tag);
    child.textContent = text;
    parent.append(child);
    return child;
  };
  const root = node(win.document.body, "div", "");
  const policy = { revision: 7, campaigns: structuredClone([campaign, second]) };
  const calls = [], notices = [];
  renderPromotionAdmin({
    root, node, policy, t: (_vi, en) => en,
    submit: async payload => calls.push(payload), notify: message => notices.push(message),
    ...options,
  });
  const field = name => root.querySelector('[name="' + name + '"]');
  const toggle = (name, value) => root.querySelector('[name="' + name + '"][value="' + value + '"]').click();
  function enter(name, value) {
    const element = field(name);
    element.value = value;
    const event = element.localName === "select" ? "change" : "input";
    element.dispatchEvent(new win.Event(event, { bubbles: true }));
  }
  const save = () => root.querySelector("button").click();
  const discard = () => root.querySelectorAll("button")[1].click();
  const error = () => root.querySelector('[role="alert"]').textContent;
  return { root, policy, calls, notices, field, toggle, enter, save, discard, error };
}

test("promotion editor is opt-in, bilingual, collapsible and does not nest forms or autosave", t => {
  assert.equal(setup(t, { policy: undefined }).root.childElementCount, 0);
  const { root, calls, field } = setup(t, { t: vi => vi });
  const section = root.querySelector("details");
  assert.equal(section.open, false);
  assert.equal(section.lang, "vi");
  assert.match(section.querySelector("summary").textContent, /Mã khuyến mãi.*2.*7/);
  assert.match(section.textContent, /Hoa hồng.*sau giảm giá/);
  assert.match(section.textContent, /tỷ lệ của hợp đồng/);
  assert.match(section.textContent, /ngân sách tiếp thị/);
  assert.equal(root.querySelector("form"), null);
  for (const input of root.querySelectorAll("input, select")) assert.ok(input.closest("label")?.textContent);
  for (const button of root.querySelectorAll("button")) assert.equal(button.type, "button");
  assert.equal(root.querySelectorAll('[name="plans"]').length, 6);
  assert.equal(root.querySelectorAll('[name="actions"]').length, 2);
  for (const flag of ["active", "funded"]) assert.equal(field(flag).checked, false);
  assert.deepEqual([...root.querySelectorAll("input:checked")], [field("allowReferral")]);
  section.open = true;
  section.open = false;
  assert.equal(calls.length, 0);
});

test("creating a paused percentage campaign retains every other campaign and posts the exact revision", t => {
  const { field, toggle, enter, save, policy, calls } = setup(t);
  enter("code", " spring_26 ");
  enter("start", "2027-03-17T10:30");
  enter("end", "2027-04-01T08:15");
  enter("discount", "8.29");
  enter("maxUses", "250");
  toggle("plans", "starter");
  toggle("plans", "ultra");
  toggle("actions", "checkout");
  assert.equal(calls.length, 0);
  assert.equal(field("campaign").disabled, true);
  save();
  assert.deepEqual(calls, [{ revision: 7, campaigns: [campaign, second, {
    code: "SPRING_26", active: false,
    start: Date.parse("2027-03-17T10:30"), end: Date.parse("2027-04-01T08:15"),
    bps: 829, plans: ["starter", "ultra"], actions: ["checkout"],
    maxUses: 250, perBuyer: 1, funded: false, allowReferral: true,
  }] }]);
  assert.deepEqual(policy.campaigns, [campaign, second]);
});

test("editing uses a stable code and preserves exact timestamps while switching between percent and cents", t => {
  const { field, enter, toggle, save, calls } = setup(t);
  enter("campaign", campaign.code);
  assert.equal(field("code").readOnly, true);
  assert.equal(field("discount").value, "12.34");
  assert.equal(field("active").checked, true);
  field("active").click();
  field("funded").click();
  field("allowReferral").click();
  toggle("actions", "upgrade");
  enter("discountType", "cents");
  assert.equal(field("discount").value, "");
  enter("discount", "250");
  assert.equal(calls.length, 0);
  save();
  const { bps, ...rest } = campaign;
  assert.equal(bps, 1234);
  assert.deepEqual(calls, [{ revision: 7, campaigns: [
    { ...rest, cents: 250, active: false, funded: true, allowReferral: false, actions: ["checkout"] }, second,
  ] }]);
});

test("discarding changes restores only the selected campaign and switching never saves an abandoned draft", t => {
  const { field, enter, discard, save, calls } = setup(t);
  enter("campaign", campaign.code);
  enter("maxUses", "300");
  assert.equal(field("campaign").disabled, true);
  discard();
  assert.equal(field("campaign").disabled, false);
  assert.equal(field("maxUses").value, "1000");
  enter("campaign", second.code);
  assert.equal(field("discountType").value, "cents");
  assert.equal(field("discount").value, "125");
  field("active").click();
  enter("perBuyer", "3");
  assert.equal(calls.length, 0);
  save();
  assert.deepEqual(calls, [{ revision: 7, campaigns: [campaign, { ...second, active: true, perBuyer: 3 }] }]);
});

test("invalid codes, dates, discounts, scope and redemption limits are rejected before submission", t => {
  const { calls, enter, toggle, save, error } = setup(t);
  function rejects(name, value, pattern) {
    enter(name, value);
    save();
    assert.match(error(), pattern);
    assert.equal(calls.length, 0);
  }
  for (const code of ["AA", "-BAD", "_BAD", "X".repeat(33), "ABC DEF", "AßB"])
    rejects("code", code, /format/);
  rejects("code", "fall-26", /exists/);
  rejects("code", "VALID", /start/);
  enter("start", "2027-01-01T12:00");
  rejects("end", "2027-01-01T12:00", /Expiry/);
  enter("end", "2027-03-01T12:00");
  for (const v of ["", "0", "100", "0.011", "-1"]) rejects("discount", v, /discount/);
  enter("discountType", "cents");
  for (const v of ["0", "0.5", "100000000"]) rejects("discount", v, /discount/);
  rejects("discount", "12", /plan/);
  toggle("plans", "max");
  save();
  assert.match(error(), /action/);
  toggle("actions", "upgrade");
  for (const v of ["0", "2.5", "2147483648"]) rejects("maxUses", v, /redemption/);
  enter("maxUses", "3");
  for (const v of ["0", "4", "1.5"]) rejects("perBuyer", v, /per-buyer/);
  enter("perBuyer", "2");
  save();
  assert.equal(calls.length, 1);
});

test("pending submissions cannot repeat and errors preserve the selected draft without exposing server details", async t => {
  const deferred = Promise.withResolvers();
  let attempts = 0;
  const { field, enter, save, error, notices } = setup(t, {
    submit() {
      attempts++;
      return deferred.promise;
    },
  });
  enter("campaign", campaign.code);
  enter("maxUses", "123");
  save();
  save();
  assert.equal(attempts, 1);
  deferred.reject(Error("internal response never shown"));
  await deferred.promise.catch(() => {});
  assert.equal(field("maxUses").value, "123");
  assert.equal(field("campaign").disabled, true);
  assert.match(error(), /Reload/);
  assert.deepEqual(notices, [error()]);
  assert.doesNotMatch(error(), /internal response/);
});

test("the editor publishes a valid fixed campaign and a stale editor cannot overwrite later changes", async t => {
  const s = periods(new Ledger(":memory:"), "sandbox", { commercial: true });
  t.after(() => s.db.close());
  s.ledger.issue("buyer");
  const p = s.promotions;
  p.publish("admin", 1, [{ ...second, start: Date.now() - 60000, end: Date.now() + 60000 }, campaign]);
  const options = {
    policy: p.read(),
    submit: async ({ revision, campaigns }) => p.publish("admin", revision, campaigns),
  };
  const fresh = setup(t, options), stale = setup(t, options);
  fresh.enter("campaign", second.code);
  fresh.field("active").click();
  fresh.save();
  assert.equal(p.quote("buyer", "upgrade", "pro", 2000, second.code).promoAmount, 125);
  stale.enter("campaign", campaign.code);
  stale.field("active").click();
  stale.save();
  await Promise.resolve();
  assert.match(stale.error(), /Reload/);
  assert.equal(p.read().revision, 3);
  assert.equal(p.read().campaigns[0].active, true);
  assert.deepEqual(p.read().campaigns[1], campaign);
});

test("campaign editor forecasts net revenue, funding and commission without publishing or changing buyer prices", t => {
  const { root, enter, field, calls } = setup(t, { aiBps: 8000 });
  const output = () => root.querySelector("output").textContent;
  enter("sampleSubtotal", "150");
  assert.equal(field("campaign").disabled, false);
  enter("discount", "10");
  assert.equal(output(), "Before tax $135.00 · Margin $11.75 · With a 10% referral fee −$1.75");
  field("allowReferral").click();
  assert.equal(output(), "Before tax $135.00 · Margin $11.75");
  field("funded").click();
  assert.equal(output(), "Before tax $135.00 · Margin −$0.91");
  assert.deepEqual(calls, []);
});

test("campaign warning compares actual selected catalog prices and does not alter the offer", t => {
  const catalog = [{ id: "starter", name: "Starter", amount: 1000 }, { id: "max", name: "Max", amount: 20000 }];
  const { root, enter, field, toggle, calls } = setup(t, { aiBps: 8000, commissionBps: 625, catalog });
  const warning = () => root.querySelector(".campaign-warning");
  enter("discount", "10");
  toggle("actions", "checkout");
  toggle("plans", "starter");
  toggle("plans", "max");
  assert.equal(warning().hidden, false);
  assert.match(warning().textContent, /Starter/);
  assert.doesNotMatch(warning().textContent, /Max/);
  assert.match(root.querySelector("dl").textContent, /Starter−\$0\.16.*4\.55%.*Max\$4\.55.*8\.78%/);
  field("allowReferral").click();
  assert.equal(warning().hidden, true);
  field("funded").click();
  assert.match(warning().textContent, /Starter, Max/);
  toggle("actions", "checkout");
  assert.equal(root.querySelector("dl").childElementCount, 0);
  assert.equal(warning().hidden, true);
  toggle("actions", "upgrade");
  assert.match(warning().textContent, /sample upgrade/);
  enter("sampleSubtotal", "0.50");
  assert.equal(warning().hidden, true);
  assert.match(root.querySelector("output").textContent, /valid subtotal/);
  assert.deepEqual(calls, []);
});

test("the displayed ceiling is the last nonnegative whole basis point after actual referral rounding", async () => {
  const { breakEvenCommission, estimatePeriod } = await import("./economics.js");
  const { commissionAmount } = await import("./commissions.mjs");
  for (const eligible of [100, 101, 899, 900, 991, 1800, 4500, 9000, 13500, 18000, 45000, 99999999]) {
    for (const rate of [1, 7425, 8000, 10000]) {
      for (const bps of [1, 625, 1000, 10000]) {
        const tax = Math.round(eligible / 10);
        const cost = estimatePeriod({ amount: eligible + tax, allowance: eligible * rate },
          { provider: "dodo", tax, commissionBps: bps });
        const limit = breakEvenCommission(cost);
        const available = cost.contribution + cost.referral;
        if (limit === null) assert.ok(available < 0);
        else {
          assert.ok(limit >= 0 && limit <= 10000);
          if (limit) assert.ok(commissionAmount(eligible, limit) <= available);
          if (limit < 10000) assert.ok(commissionAmount(eligible, limit + 1) > available);
        }
      }
    }
  }
  assert.equal(breakEvenCommission({ eligible: 0, contribution: 0, referral: 0 }), null);
  assert.equal(breakEvenCommission({ eligible: 100, contribution: 100, referral: 0 }), 10000);
  assert.equal(breakEvenCommission({ eligible: 10000, contribution: 0, referral: 0 }), 0);
});
