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
    if (path === "/device/start") return Response.json({ legacy: true });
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

it("keeps email sign-in before plan cards that load later", async () => {
  await start();
  expect(document.querySelector("#login, #preview")).toBe(get("login"));
  expect(get("login").hidden).toBe(false);
  expect(get("offers").children.length).toBeGreaterThan(0);
  expect(get("notice").textContent).toBe("");
});

it("still prompts a signed-out customer returning from checkout", async () => {
  await start({ query: "?lang=en&checkout=returned" });
  expect(get("notice").textContent).toBe("Please sign in.");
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
  expect(calls).toEqual(["/account", "/plans", "/device/start", "/otp", "/login"]);
});
it("keeps invitation requirements and honors a Vietnamese override", async () => {
  await start({ access: "listed" });
  expect(get("login").textContent).toContain("invited");
  await start({ query: "?lang=vi" });
  expect(get("submit").textContent).toBe("Tiếp tục");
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

const paidAccount = {
  state: "active", subscribed: true, renew: true, nextAt: Date.UTC(2027, 0, 15),
  plans: items.map(p => ({ ...p, available: true })),
  period: {
    id: "cycle", plan: "plus", start: Date.UTC(2026, 11, 15), end: Date.UTC(2027, 0, 15),
    allowance: 10_000_000, used: 7_999_999, pending: 1, remaining: 2_000_000, spendable: 500_000,
  },
  usage: [
    { kind: "team", step: 2, role: "finance", taskId: "test-team", state: "held", held: 1, cost: null, model: "model" },
    { kind: "routine", role: "scheduler", taskId: "test-daily", state: "settled", held: 170, cost: 100, model: "model" },
  ],
};

it("explains holds, the usable balance and settled task costs in English after returning from Paddle", async () => {
  const calls = await start({ query: "?lang=en&checkout=returned", profile: paidAccount });
  const summary = get("summary");
  expect(summary.textContent).toContain("Available now · $0.5");
  expect(summary.textContent).toContain("Remaining $2");
  expect(summary.textContent).toContain("80% of your allowance");
  expect(summary.querySelector('a[href="#history"]').textContent).toContain("usage");
  const history = get("history").textContent;
  expect(history).toContain("AI team · Step 3 · Finance");
  expect(history).toContain("On hold up to $0.000001");
  expect(history).toContain("Scheduled task");
  expect(history).toContain("Final cost · $0.0001");
  expect(history).toContain("Initially reserved $0.00017");
  expect(history).not.toMatch(/Đã|đối soát|Mã tác vụ|Bước|Tài chính/);
  expect(calls).toEqual(["/account"]);
});

it("explains full usage without reporting a missing cost as zero", async () => {
  await start({ profile: {
    ...paidAccount, period: { ...paidAccount.period, used: 9_999_999, remaining: 0, spendable: 0 },
    usage: [{ ...paidAccount.usage[0], state: "unknown" }],
  } });
  expect(get("summary").textContent).toContain("No allowance left");
  expect(get("history").textContent).toContain("Cost not confirmed");
  expect(get("history").textContent).not.toContain("$0");
});

it("confirms both the price and allowance of a future plan and sends nothing if declined", async () => {
  const calls = await start({ profile: paidAccount });
  const confirm = vi.fn(() => false);
  vi.stubGlobal("confirm", confirm);
  const change = [...get("plans").querySelectorAll("button")].find(button => button.textContent === "Change next period");
  change.click();
  const message = confirm.mock.calls[0][0];
  expect(message).toContain("$99/month before tax");
  expect(message).toContain("AI allowance $70");
  expect(message).toContain("after payment");
  expect(calls).toEqual(["/account"]);
});

it("keeps the Vietnamese usage statement and allowance warning for paid accounts", async () => {
  await start({ query: "?lang=vi", profile: paidAccount });
  expect(get("history").textContent).toContain("Nhóm AI · Bước 3 · Tài chính");
  expect(get("summary").textContent).toContain("ít nhất 80% hạn mức");
});

it("shows the scheduled contract price and cap separately from the active allowance", async () => {
  const plans = items.map(p => p.id === "super" ? { ...p, amount: 9549, allowance: 62_000_000 } : p);
  await start({ profile: { ...paidAccount, plans, nextPlan: "super" } });
  expect(get("summary").textContent).toContain("Requested for next period");
  expect(get("summary").textContent).toContain("$95.49/month before tax · AI allowance $62");
  expect(get("summary").textContent).toContain("Remaining $2");
  expect(get("plans").querySelector("button")).toBeNull();
});

it("shows a configured alert and the shorter rolling window only when supplied by the account", async () => {
  await start({ profile: { ...paidAccount, period: {
    ...paidAccount.period, noticeAt: 73, windows: [{ hours: 5, limit: 500000, remaining: 0, nextAt: Date.UTC(2026, 11, 17) }],
    spendable: 0,
  } } });
  const text = get("summary").textContent;
  expect(text).toContain("73% of your allowance");
  expect(text).toContain("Last 5 hours · Remaining $0 / $0.5");
  expect(text).toContain("Starts to recover");
  expect(text).toContain("Available now · $0");
  expect(text).not.toContain("Last 7 days");
});

it("never invents a billing date or refund balance when confirmation is missing", async () => {
  await start({ profile: {
    ...paidAccount, nextAt: null, payments: [{ plan: "plus", invoice: "SAMPLE", resolution: "pending", subtotal: null }],
  } });
  expect(get("summary").textContent).toContain("Check your next billing date on Paddle");
  expect(get("summary").textContent).not.toContain("Renews on —");
  expect(get("history").textContent).toContain("Pending");
  expect(get("history").textContent).not.toMatch(/Remaining before tax|NaN/);
});

it("keeps the original invoice separate from the confirmed amount after a partial refund", async () => {
  await start({ profile: {
    ...paidAccount, payments: [{
      currency: "USD", name: "StartupBot Plus", plan: "plus", invoice: "SAMPLE",
      amount: 1900, tax: 190, resolution: "partial", subtotal: 1000, retainedTax: 100,
    }],
  } });
  const receipt = get("history").textContent;
  expect(receipt).toContain("Original total$20.90");
  expect(receipt).toContain("Partially refunded");
  expect(receipt).toContain("Remaining $11 including tax");
});

it.each([
  ["cancel", "Auto-renewal off"],
  ["pause", "A pause is scheduled"],
  ["resume", "Check the restart date"],
])("distinguishes a scheduled %s without hiding the current allowance", async (scheduledAction, label) => {
  await start({ profile: { ...paidAccount, renew: 0, scheduledAction, nextAt: null } });
  const summary = get("summary").textContent;
  expect(summary).toContain(label);
  expect(summary).toContain("Remaining $2");
  expect(summary).not.toMatch(/Renew with|Cancel renewal|Renews on/);
});

const subscriber = { ...paidAccount, models: ["openai/gpt-4.1-mini"], scheduling: true };
it("keeps task limits, sharing and scheduling controls usable in English", async () => {
  await start({ profile: subscriber });
  const form = get("work").elements;
  expect(get("workspace").hidden).toBe(false);
  expect(get("workspace").closest("[lang]").lang).toBe("en");
  const kinds = Array.from(form.kind.options, (option) => option.value);
  const comparison = get("compareSecond") !== null;
  expect(get("analysisHint") !== null).toBe(comparison);
  expect(kinds).toEqual(comparison ? ["chat", "team", "compare", "workbook", "sheet"] : ["chat", "team", "sheet"]);
  expect(form.budget.value).toBe("");
  expect(form.budget.required).toBe(false);
  expect(get("work").textContent).toContain("Leave blank to use your remaining plan allowance.");
  expect(form.saveProgress.checked).toBe(false);
  expect(get("work").textContent).toContain("24 hours");
  expect(get("draft").elements.text.placeholder).toContain("instructions");
  expect(get("workLog").getAttribute("aria-label")).toContain("Step");
  expect(get("recurring").textContent).toContain("maximum cost");
  for (const section of [get("workspace"), get("draft").closest("section"), get("recurring")])
    expect(section.textContent).not.toMatch(/việc|vụ|lượt|nhất|Trợ lý|theo|Giờ|chi phí|người|tính|Mô hình/i);
});

it("shows a paid English chat response, the hold and the stop warning without repeating a request", async () => {
  await start({ profile: subscriber });
  const fetchAccount = fetch, work = [];
  vi.stubGlobal("fetch", (path, init) => {
    if (path !== "/work") return fetchAccount(path, init);
    const body = JSON.parse(init.body);
    work.push(body);
    return Response.json({ role: "assistant", reply: "Two options", steps: 1, cost: 17, pending: 120 });
  });
  get("work").elements.text.value = "Help me decide";
  get("work").elements.model.value = subscriber.models[0];
  get("work").elements.model.dispatchEvent(new Event("change"));
  get("work").dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() => expect(get("workStatus").textContent).toContain("On hold $0.00012"));
  expect(get("workLog").textContent).toContain("You\nHelp me decide");
  expect(get("workLog").textContent).toContain("Assistant · openai/gpt-4.1-mini\nTwo options");
  expect(work).toHaveLength(1);
  expect(work[0]).toMatchObject({ step: 0, kind: "chat", budget: null, saveProgress: false, stream: true });
  expect(work[0]).not.toHaveProperty("reportLanguage");
  get("stopWork").click();
  await vi.waitFor(() => expect(get("workStatus").textContent).toContain("may still be charged"));
  expect(work.map(w => w.operation)).toEqual(["step", "stop"]);
});

it("requests a two-step English spreadsheet report without saving by default", async () => {
  await start({ profile: subscriber });
  const fetchAccount = fetch, work = [];
  vi.stubGlobal("fetch", (path, init) => {
    if (path !== "/work") return fetchAccount(path, init);
    const body = JSON.parse(init.body);
    work.push(body);
    return Response.json({ role: body.step ? "report" : "analyst", reply: "Total 3",
      steps: body.step + 1, cost: 100, pending: 0, done: !!body.step, continuation: "next" });
  });
  get("work").elements.kind.value = "sheet";
  get("work").elements.kind.dispatchEvent(new Event("change"));
  get("work").elements.text.value = "1\n2";
  get("work").elements.model.value = subscriber.models[0];
  get("work").elements.model.dispatchEvent(new Event("change"));
  get("work").dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() => expect(get("workLog").textContent).toContain("Report ·"));
  expect(work).toHaveLength(2);
  expect(work[0]).toMatchObject({ kind: "sheet", reportLanguage: "en", text: "1\n2", saveProgress: false });
  expect(work[1]).toMatchObject({ step: 1, continuation: "next", task: work[0].task });
});

it("explains paused runs in English and still lets the owner stop a pending dispatch", async () => {
  await start({ profile: subscriber });
  const operations = [];
  vi.stubGlobal("fetch", (path, init) => {
    const body = JSON.parse(init.body);
    operations.push(body.operation);
    return Response.json({
      schedules: body.operation === "list" ? [
        { id: "paused", prompt: "First", pauseReason: "quote_paused", remaining: 1 },
        { id: "queued", prompt: "Second", active: true, remaining: 0, pendingDispatch: true, version: 2 },
      ] : [],
      runs: [{ due: 1, status: "budget_paused" }],
    });
  });
  const section = get("recurring");
  section.open = true;
  await section.ontoggle();
  const list = get("schedules");
  expect(list.textContent).toContain("1 run left. This schedule will not restart automatically.");
  expect(list.textContent).toContain("Insufficient allowance. No AI request or charge was made.");
  expect(list.textContent).toContain("Waiting to send to AI");
  const stop = list.querySelector("button");
  expect(stop.textContent).toBe("Stop schedule");
  stop.click();
  await vi.waitFor(() => expect(operations).toContain("revoke"));
  expect(operations.filter(op => op !== "list")).toEqual(["revoke"]);
});

it("shows the price cap before approving a recurring task and honors a refusal", async () => {
  await start({ profile: subscriber });
  const actions = [];
  const confirm = vi.fn(() => false);
  vi.stubGlobal("confirm", confirm);
  vi.stubGlobal("fetch", (path, init) => {
    actions.push(JSON.parse(init.body).operation);
    return Response.json({ model: "openai/gpt-4.1-mini", nextAt: Date.now(), totalMicros: 40000 });
  });
  const fields = get("schedule").elements;
  expect(fields.model.value).toBe("");
  fields.model.value = subscriber.models[0];
  fields.instruction.value = "Plan my morning";
  fields.time.value = "10:30";
  fields.runs.value = "2";
  get("schedule").dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
  expect(confirm.mock.calls[0][0]).toContain("2 runs");
  expect(confirm.mock.calls[0][0]).toContain("$0.04");
  expect(confirm.mock.calls[0][0]).toContain("app is closed");
  expect(actions).toEqual(["quote"]);
});

it("restores a saved task without resubmitting and keeps its protected cost history on a declined deletion", async () => {
  await start({ profile: subscriber });
  const operations = [];
  const confirm = vi.fn(() => false);
  vi.stubGlobal("confirm", confirm);
  vi.stubGlobal("fetch", (path, init) => {
    const action = JSON.parse(init.body).operation;
    operations.push(action);
    return Response.json(action === "recent"
      ? { jobs: [{ kind: "team", steps: 1, task: "saved-task", budget: 40000, cost: 300, pending: 0, expires: Date.now() + 60000 }] }
      : { steps: 1, cost: 300, pending: 0, continuation: "state",
          log: [{ question: "Review this", role: "chief", model: subscriber.models[0], reply: "Review complete" }] });
  });
  get("savedRefresh").click();
  await vi.waitFor(() => expect(get("savedJobs").textContent).toContain("1 step"));
  const buttons = get("savedJobs").querySelectorAll("button");
  expect(buttons).toHaveLength(3);
  expect(buttons[0].getAttribute("aria-label")).toBe("Open saved-ta");
  expect(buttons[0].title).toBe("Open saved-ta");
  expect(buttons[0].querySelector("svg")).not.toBeNull();
  expect([...buttons].slice(1).map(b => b.textContent)).toEqual(["Stop", "Delete saved copy"]);
  buttons[2].click();
  expect(confirm.mock.calls[0][0]).toContain("cost history");
  get("work").elements.text.value = "Private, unsent draft";
  buttons[0].click();
  await vi.waitFor(() => expect(get("workLog").textContent).toContain("Management ·"));
  expect(get("workStatus").textContent).toContain("1 step · Used $0.0003");
  expect(get("runWork").textContent).toBe("Continue");
  expect(get("work").elements.budget.value).toBe("0.04");
  expect(get("backWork").textContent).toBe("Back to previous task");
  get("savedRefresh").click();
  await vi.waitFor(() => expect(get("savedJobs").textContent).toContain("1 step"));
  get("savedJobs").querySelector("button").click();
  await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
  expect(confirm.mock.calls[1][0]).toContain("previous backup");
  get("backWork").click();
  expect(get("work").elements.text.value).toBe("Private, unsent draft");
  expect(operations).toEqual(["recent", "restore", "recent"]);
});

it.each(["en", "vi"])("keeps %s for both the first sign-in email and a resend", async (language) => {
  await start({ query: "?lang=" + language });
  const messages = [];
  vi.stubGlobal("fetch", (path, init) => {
    if (path === "/device/start") return Response.json({ legacy: true });
    messages.push([path, JSON.parse(init.body).language]);
    return Response.json({});
  });
  get("sign").elements.email.value = "buyer@example.org";
  get("submit").click();
  await vi.waitFor(() => expect(get("resend").hidden).toBe(false));
  get("resend").click();
  await vi.waitFor(() => expect(messages).toEqual([["/otp", language], ["/otp", language]]));
});

it("asks before cancelling an unpaid order in English and makes no request on refusal", async () => {
  const confirm = vi.fn(() => false);
  vi.stubGlobal("confirm", confirm);
  const calls = await start({ query: "?lang=en", profile: {
    state: "pending", paddlePending: { plan: "plus", canResume: true },
    checkoutView: "pending-v1", checkoutGeneration: "gen-1",
  } });
  const buttons = [...get("summary").querySelectorAll("button")];
  expect(buttons.map(b => b.textContent)).toEqual(["Resume Paddle checkout only if unpaid", "Cancel unpaid order"]);
  buttons[1].click();
  await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
  expect(confirm.mock.calls[0][0]).toContain("If you have paid, go back and refresh your payment status.");
  expect(calls).toEqual(["/account"]);
  expect(get("choose").hidden).toBe(true);
});

it("explains what leaves the device and requires fresh approval when changing models", async () => {
  await start({ profile: { ...subscriber, models: ["first", "second"] } });
  const work = get("work").elements;
  const note = get("memoryExtract").elements;
  expect(get("compareConsent").textContent).toContain("individual rows stay on this device");
  expect(work.approveMetrics.closest("label").textContent).toContain("my original question");
  expect(get("memoryPanel").textContent).toContain("within my selected spending limit");
  for (const form of [work, note]) {
    expect(Array.from(form.model.options, option => option.value)).toEqual(["", "first", "second"]);
    form.model.value = "first";
    form.model.dispatchEvent(new Event("change"));
  }
  get("memoryText").value = "Unsent private note";
  get("memoryText").dispatchEvent(new Event("input"));
  note.approved.click();
  expect(get("memorySubmit").disabled).toBe(false);
  work.shareSummary.checked = work.approveMetrics.checked = true;
  for (const form of [work, note]) {
    form.model.value = "second";
    form.model.dispatchEvent(new Event("change"));
    expect(form.model.value).toBe("second");
  }
  expect(note.approved.checked).toBe(false);
  expect(get("memorySubmit").disabled).toBe(true);
  expect(work.shareSummary.checked).toBe(false);
  expect(work.approveMetrics.checked).toBe(false);
});

it.each(["en", "vi"])("guides the buyer through hosted approval in %s without sending an OTP", async (language) => {
  await start({ query: "?lang=" + language });
  const calls = [];
  const issuer = "https://identity.example.org";
  const email = "buyer@example.org", code = "ABCDEF1234";
  vi.stubGlobal("fetch", async (path, init) => {
    calls.push([path, JSON.parse(init.body)]);
    if (path === "/device/start") return Response.json({ issuer, code });
    return Response.json({ pending: true }, { status: 202 });
  });
  get("sign").elements.email.value = email;
  get("submit").click();
  await vi.waitFor(() => expect(get("approval").hidden).toBe(false));
  expect(get("sign").elements.email.readOnly).toBe(true);
  expect(get("approvalCode").textContent).toBe(code);
  expect(get("approvalLink").href).toBe(issuer + "/account#code=" + code);
  expect(get("submit").textContent).toBe(language === "en" ? "Sign in" : "Đăng nhập");
  get("submit").click();
  await vi.waitFor(() => expect(get("submit").disabled).toBe(false));
  expect(get("loginStatus").textContent).toContain(language === "en" ? "10 minutes" : "10 phút");
  expect(get("member").hidden).toBe(true);
  expect(get("resend").hidden).toBe(true);
  expect(calls).toEqual([["/device/start", { email }], ["/device/poll", { email, code }]]);
  get("editEmail").click();
  expect(get("approval").hidden).toBe(true);
  expect(get("approvalCode").textContent).toBe("");
  expect(get("approvalLink").hasAttribute("href")).toBe(false);
  expect(get("sign").elements.email.readOnly).toBe(false);
});

it("labels a fixed week as a reset at the server timestamp in both languages", async () => {
  const nextAt = Date.UTC(2026, 11, 17, 12, 30);
  const period = { ...paidAccount.period, allowance: 15000000,
    windows: [{ hours: 168, fixed: true, limit: 3750000, remaining: 1000000, nextAt }] };
  for (const [query, label, locale] of [
    ["?lang=en", "Current interval · Remaining $1 / $3.75 · Resets ", "en-US"],
    ["?lang=vi", "Đợt hiện tại · Còn $1 / $3.75 · Đặt lại ", "vi-VN"],
  ]) {
    await start({ query, profile: { ...paidAccount, period } });
    expect(get("summary").textContent).toContain(label + new Date(nextAt).toLocaleString(locale));
  }
});
