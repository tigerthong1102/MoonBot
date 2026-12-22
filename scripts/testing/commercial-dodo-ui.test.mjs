// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import html from "../../apps/ai-pilot/commercial/index.html?raw";
import { commercialPlans } from "../../apps/ai-pilot/commercial/catalog.mjs";
import { planChoices } from "../../apps/ai-pilot/commercial/plan-picker.js";

const plans = commercialPlans.map(p => ({ ...p, available: true, models: ["provider/model"], concurrency: 1 }));
const get = id => document.getElementById(id);
const activeButtons = selector => [...get("planHub").querySelectorAll(selector)].filter(b => !b.disabled);
const now = Date.UTC(2026, 11, 15);
const end = Date.UTC(2027, 0, 15);
const paid = {
  state: "active", subscribed: true, renew: true, nextAt: end, subscriptionView: "subscription",
  period: { id: "grant", plan: "pro", start: now, end, allowance: 40000000, used: 0,
    pending: 0, remaining: 40000000, spendable: 40000000 },
  payments: [{ plan: "pro", name: "StartupBot Pro", currency: "USD", start: now, amount: 5000, tax: 500 }],
};
const pending = {
  state: "pending", checkoutView: "order", paddlePending: { plan: "pro", canCheckStatus: true, canResume: true },
};

async function start(first, afterStatus, query = "?lang=en&checkout=returned") {
  vi.resetModules();
  vi.spyOn(window, "addEventListener");
  history.replaceState(null, "", "/" + query);
  document.documentElement.dataset.billing = "verified";
  document.body.dataset.merchant = "dodo";
  document.body.innerHTML = html.split("<body>")[1].split("</body>")[0];
  const calls = [];
  let profile = first;
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("fetch", async (path, init) => {
    const body = init?.body && JSON.parse(init.body);
    calls.push([path, body]);
    if (path === "/plans") return Response.json({ plans: planChoices(plans) });
    if (path === "/checkout-status") {
      profile = afterStatus;
      return Response.json({ error: profile === paid ? "checkout_in_review" : "checkout_expired" }, { status: 409 });
    }
    if (path === "/account" && profile) return Response.json({
      billingProvider: "dodo", environment: "live", state: "none", view: "account", revision: 2,
      email: "tester@example.org", plans, models: [], usage: [], payments: [], referrals: [],
      referralTerms: { eligiblePlans: [] }, ...profile,
    });
    return Response.json({ error: "signed_out" }, { status: 401 });
  });
  await import("../../apps/ai-pilot/commercial/account.js");
  await vi.waitFor(() => expect(get(first ? "member" : "preview").hidden).toBe(false));
  return calls;
}

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.billing;
  delete document.body.dataset.merchant;
  for (const [event, callback] of window.addEventListener.mock.calls) window.removeEventListener(event, callback);
  vi.restoreAllMocks();
  document.body.replaceChildren();
  history.replaceState(null, "", "/");
  sessionStorage.clear();
});

it("checks a Dodo return once and displays the verified tax and total without creating a checkout", async () => {
  vi.useFakeTimers();
  const calls = await start(pending, paid);
  expect(get("planHub").hidden).toBe(true);
  expect(get("summary").textContent).toContain("Do not pay again");
  await vi.advanceTimersByTimeAsync(2000);
  expect(calls.map(([path]) => path)).toEqual(["/account", "/checkout-status", "/account"]);
  expect(calls[1][1]).toEqual({ view: "account", checkoutView: "order" });
  expect(get("planHub").hidden).toBe(false);
  expect(activeButtons("button.downgrade")).toHaveLength(2);
  expect(activeButtons("button.upgrade")).toHaveLength(3);
  expect(get("planHub").querySelector(".current-plan button")).toBeNull();
  expect(get("planHub").querySelector('a[href="#billing"]')).toBeTruthy();
  history.replaceState(null, "", "/?lang=en#billing");
  window.dispatchEvent(new Event("hashchange"));
  expect(get("billingHub").hidden).toBe(false);
  get("billingHub").querySelector("tbody button").click();
  expect(get("orderReview").open).toBe(true);
  expect([...get("orderReview").querySelectorAll("dd")].slice(-3).map(e => e.textContent))
    .toEqual(["$50 USD", "$5 USD", "$55 USD"]);
  expect(get("planHub").textContent).not.toMatch(/\$40\b|\$160\b|\$400\b/);
  await vi.advanceTimersByTimeAsync(60000);
  expect(calls).toHaveLength(3);
});

it("makes all six choices available after a server-confirmed expiry on return", async () => {
  vi.useFakeTimers();
  const calls = await start(pending, {});
  await vi.advanceTimersByTimeAsync(2000);
  expect(calls.map(([path]) => path)).toEqual(["/account", "/checkout-status", "/account"]);
  expect(location.hash).toBe("#plans");
  expect(location.search).toBe("?lang=en");
  expect(get("planHub").hidden).toBe(false);
  expect(activeButtons(".plan-grid button")).toHaveLength(6);
});

it("never offers a second purchase after an unknown return or while signed out", async () => {
  const calls = await start({});
  expect(get("planHub").querySelectorAll(".plan-grid button")).toHaveLength(0);
  expect(get("planHub").textContent).toContain("unconfirmed");
  expect(calls.map(([path]) => path)).toEqual(["/account"]);
  const signedOut = await start(null);
  expect(get("planHub").hidden).toBe(true);
  expect(get("orderReview").open).toBe(false);
  expect(get("offers").querySelectorAll("button")).toHaveLength(6);
  get("offers").querySelector("button").click();
  expect(document.activeElement).toBe(get("sign").elements.email);
  expect(signedOut.map(([path]) => path)).toEqual(["/account", "/plans"]);
});
