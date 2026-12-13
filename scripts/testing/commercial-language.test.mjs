// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import html from "../../apps/ai-pilot/commercial/index.html?raw";
import { plans } from "../../apps/ai-pilot/commercial/catalog.mjs";

const items = plans.map((p, i) => ({ ...p, available: i === 0, models: ["model"], concurrency: 1,
  windows: [{ hours: 5, limit: 500000 }, { hours: 168, limit: 2500000 }] }));
const get = (id) => document.getElementById(id);
async function start({ access = "verified", query = "?lang=en", profile } = {}) {
  vi.resetModules();
  history.replaceState(null, "", "/" + query);
  document.documentElement.lang = "vi";
  document.body.innerHTML = html.split("<body>")[1].split("</body>")[0];
  if (access) document.documentElement.dataset.billing = access;
  const calls = [];
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("fetch", async (path) => {
    calls.push(path);
    if (path === "/plans") return Response.json({ plans: items });
    if (path === "/otp") return Response.json({});
    if (path === "/login") return Response.json({ error: "invalid_otp" }, { status: 400 });
    if (path === "/account" && profile) return Response.json({
      environment: "live", state: "none", view: "v", revision: 1, email: "test@example.org",
      plans: items, models: [], payments: [], usage: [], referrals: [], referralTerms: { eligiblePlans: [] }, ...profile,
    });
    return Response.json({ error: "signed_out" }, { status: 401 });
  });
  await import("../../apps/ai-pilot/commercial/account.js");
  await vi.waitFor(() => expect(get(profile ? "member" : "preview").hidden).toBe(false));
  return calls;
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.billing;
  document.documentElement.lang = "vi";
  history.replaceState(null, "", "/");
  sessionStorage.clear();
});

it("explains renewal, tax and email verification before a public purchase", async () => {
  const calls = await start();
  expect(document.documentElement.lang).toBe("en");
  expect(get("preview").textContent).toContain("until you cancel");
  expect(get("preview").textContent).toContain("before tax");
  expect(get("offers").textContent).toContain("$19 / month");
  expect(get("offers").querySelector("button")).toBeNull();
  expect(get("login").textContent).toContain("Enter your email");
  get("sign").elements.email.value = "test@example.org";
  get("submit").click();
  await vi.waitFor(() => expect(get("loginStatus").textContent).toContain("10 minutes"));
  get("sign").elements.otp.value = "12345678";
  get("submit").click();
  await vi.waitFor(() => expect(get("loginStatus").textContent).toContain("expired"));
  expect(calls).toEqual(["/account", "/plans", "/otp", "/login"]);
});
it("keeps invitation requirements and honors a Vietnamese override", async () => {
  await start({ access: "listed" });
  expect(get("login").textContent).toContain("invited");
  await start({ query: "?lang=vi" });
  expect(get("submit").textContent).toBe("Nhận mã");
  expect(get("offers").textContent).toContain("$19 / tháng");
});
it("keeps sandbox warnings even with an English preference", async () => {
  await start({ access: null });
  expect(document.documentElement.lang).toBe("vi");
  expect(document.querySelector("header").textContent).toContain("Thử nghiệm riêng");
});
it("shows a single funded choice and keeps the payment warning across a return", async () => {
  await start({ profile: {} });
  expect(get("plans").querySelectorAll("button")).toHaveLength(1);
  expect(get("plans").querySelector("button").textContent).toContain("Paddle");
  expect(get("plans").textContent).toContain("Unavailable");
  expect(get("plans").textContent).toContain("Last 5 hours");
  expect(get("plans").textContent).toContain("Last 7 days");
  expect(get("choose").hidden).toBe(false);
  vi.useFakeTimers();
  const calls = await start({ query: "?checkout=returned", profile: {
    state: "pending", paddlePending: { plan: "plus", canResume: true },
  } });
  expect(get("summary").textContent).toContain("Do not pay again");
  expect(get("summary").textContent).toContain("$19/month before tax");
  expect(get("choose").hidden).toBe(true);
  expect(get("summary").querySelector("button")).toBeNull();
  expect(get("plans").querySelector("button")).toBeNull();
  expect(calls).toEqual(["/account"]);
  vi.clearAllTimers();
});
