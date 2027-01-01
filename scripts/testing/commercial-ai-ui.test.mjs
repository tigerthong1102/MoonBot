// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import html from "../../apps/ai-pilot/commercial/index.html?raw";
import { plans } from "../../apps/ai-pilot/commercial/catalog.mjs";

const items = plans.map((p) => ({ ...p, available: true, models: ["openai/gpt-4.1-nano"], concurrency: 1 }));
async function start(fetch) {
  vi.resetModules();
  document.body.innerHTML = html.split("<body>")[1].split("</body>")[0];
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("fetch", fetch);
  await import("../../apps/ai-pilot/commercial/account.js");
}
afterEach(() => vi.unstubAllGlobals());
it("shows the current plan catalog before sign-in without purchase actions", async () => {
  await start(async (path) =>
    path === "/plans" ? Response.json({ plans: items }) : Response.json({ error: "signed_out" }, { status: 401 }),
  );
  await vi.waitFor(() => expect(document.querySelectorAll("#offers section")).toHaveLength(3));
  expect(document.querySelector("#offers").textContent).toContain("$199 / tháng");
  expect(document.querySelector("#offers button")).toBeNull();
  expect(document.querySelector("#member").hidden).toBe(true);
});
it("clears the former account and ignores a late response when authorization expires", async () => {
  let calls = 0;
  let release;
  const hold = new Promise((resolve) => {
    release = resolve;
  });
  const profile = {
    view: "initial",
    email: "first@example.org",
    state: "none",
    plans: items,
    models: items[0].models,
    payments: [],
    usage: [],
    referrals: [],
    referralTerms: { version: 1, periods: 1, eligiblePlans: ["plus"], holdDays: 30, minimumCents: 0 },
  };
  const requests = [];
  await start(async (path, init) => {
    requests.push(JSON.parse(init.body));
    if (path === "/draft") {
      await hold;
      return Response.json({ reply: "Previous message" });
    }
    if (++calls === 1) return Response.json(profile);
    return Response.json({ error: "signed_out" }, { status: 401 });
  });
  const form = document.querySelector("#draft");
  await vi.waitFor(() => expect(document.querySelectorAll("#plans button")).toHaveLength(3));
  expect(form.elements.model.value).toBe("");
  form.elements.model.value = items[0].models[0];
  form.elements.model.dispatchEvent(new Event("change"));
  form.elements.text.value = "customer";
  form.dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() => expect(requests[1]?.view).toBe("initial"));
  document.querySelector("#refresh").click();
  await vi.waitFor(() => expect(document.querySelector("#member").hidden).toBe(true));
  release();
  await vi.waitFor(() => expect(form.elements.model.disabled).toBe(false));
  expect(form.elements.model.value).toBe("");
  expect(form.querySelector("button").disabled).toBe(true);
  const before = requests.length;
  form.dispatchEvent(new Event("submit", { cancelable: true }));
  expect(requests).toHaveLength(before);
  expect(form.elements.text.value).toBe("");
  expect(document.querySelector("#answer").textContent).toBe("");
  expect(document.querySelector("#identity").textContent).toBe("");
});
it("uses the last answer only for the same work item and clears it on reset", async () => {
  const turns = [];
  await start(async (path, init) => {
    if (path === "/draft") {
      turns.push(JSON.parse(init.body));
      return Response.json({ reply: "output " + turns.length, cost: 4 });
    }
    return Response.json({
      view: "v",
      email: "test@example.org",
      state: "none",
      plans: items,
      models: items[0].models,
      payments: [],
      usage: [],
      referrals: [],
      referralTerms: { version: 1, periods: 1, eligiblePlans: ["plus"], holdDays: 30, minimumCents: 0 },
    });
  });
  const form = document.querySelector("#draft");
  await vi.waitFor(() => expect(document.querySelectorAll("#plans button")).toHaveLength(3));
  form.elements.task.value = "summary";
  const send = async (n) => {
    form.elements.model.value = items[0].models[0];
    form.elements.model.dispatchEvent(new Event("change"));
    form.elements.text.value = "notes";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => {
      expect(turns).toHaveLength(n);
      expect(form.querySelector("button").disabled).toBe(false);
    });
  };
  await send(1);
  await send(2);
  expect(turns[1]).toMatchObject({ previous: "output 1", task: "summary" });
  expect(turns[1].id).not.toBe(turns[0].id);
  document.querySelector("#resetTask").click();
  expect(document.querySelector("#answer").textContent).toBe("");
  await send(3);
  expect(turns[2].previous).toBe("");
});
it.each([
  ["", null],
  ["0.05", 50000],
])("keeps the chosen budget %j across six steps and clears plaintext on account change", async (input, expected) => {
  const work = [];
  let period = "p1";
  await start(async (path, init) => {
    if (path === "/work") {
      const job = JSON.parse(init.body);
      work.push(job);
      return Response.json({
        role: job.step === 5 ? "coordinator" : "chief",
        reply: "private " + job.step,
        steps: job.step + 1,
        cost: 4 * (job.step + 1),
        pending: 0,
        done: job.step === 5,
        continuation: "next-" + job.step,
      });
    }
    return Response.json({
      view: "v",
      email: "qa@example.org",
      state: "active",
      period: { id: period, plan: "plus", used: 0, pending: 0, remaining: 1e7, allowance: 1e7, start: 1, end: 2 },
      plans: items,
      models: items[0].models,
      payments: [],
      usage: [],
      referrals: [],
      referralTerms: { version: 1, periods: 1, eligiblePlans: ["plus"], holdDays: 30, minimumCents: 0 },
    });
  });
  const form = document.querySelector("#work");
  await vi.waitFor(() => expect(document.querySelector("#workspace").hidden).toBe(false));
  expect(form.elements.model.value).toBe("");
  form.elements.model.value = items[0].models[0];
  form.elements.model.dispatchEvent(new Event("change"));
  form.elements.kind.value = "team";
  expect(form.elements.budget.value).toBe("");
  if (input) form.elements.budget.value = input;
  form.elements.text.value = "brief";
  form.dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() => expect(document.querySelector("#workLog").textContent).toContain("private 5"));
  expect(work).toHaveLength(6);
  expect(work.every(job => job.model === items[0].models[0])).toBe(true);
  expect(new Set(work.map((w) => w.task)).size).toBe(1);
  expect(work.map(job => job.budget)).toEqual(Array(6).fill(expected));
  expect(work[5]).toMatchObject({ continuation: "next-4", period: "p1" });
  period = "p2";
  document.querySelector("#refresh").click();
  await vi.waitFor(() => expect(document.querySelector("#workLog").textContent).toBe(""));
  expect(form.elements.text.value).toBe("");
});

it("removes the signed-out account and partial text after an in-stream auth failure", async () => {
  const period = "qa";
  await start(async (path) => {
    if (path === "/work") {
      return new Response(
        [JSON.stringify({ text: "private" }), JSON.stringify({ error: "signed_out" }), ""].join("\n"),
        { headers: { "content-type": "application/x-ndjson" } },
      );
    }
    return Response.json({
      view: "v",
      email: "qa@example.org",
      state: "active",
      period: { id: period, plan: "plus", used: 0, pending: 0, remaining: 1e7, allowance: 1e7, start: 1, end: 2 },
      plans: items,
      models: items[0].models,
      payments: [],
      usage: [],
      referrals: [],
      referralTerms: { version: 1, periods: 1, eligiblePlans: ["plus"], holdDays: 30, minimumCents: 0 },
    });
  });
  const form = document.querySelector("#work");
  await vi.waitFor(() => expect(document.querySelector("#workspace").hidden).toBe(false));
  expect(form.elements.model.value).toBe("");
  form.elements.model.value = items[0].models[0];
  form.elements.model.dispatchEvent(new Event("change"));
  form.elements.kind.value = "chat";
  form.elements.text.value = "private";
  form.dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() => expect(document.querySelector("#member").hidden).toBe(true));
  expect(document.querySelector("#login").hidden).toBe(false);
  expect(document.querySelector("#workStatus").textContent).toBe("");
  expect(document.querySelector("#identity").textContent).toBe("");
  expect(form.elements.text.value).toBe("");
});
it("keeps paid routine history readable without a new period and identifies incomplete attempts", async () => {
  await start(async (path) =>
    path === "/routine"
      ? Response.json({
          schedules: [],
          runs: [
            { due: 1, status: "completed", output: "paid result" },
            { due: 2, status: "incomplete" },
          ],
        })
      : Response.json({
          view: "v",
          email: "qa@example.org",
          scheduling: true,
          state: "none",
          plans: items,
          models: [],
          payments: [],
          usage: [],
          referrals: [],
          referralTerms: { version: 1, periods: 1, eligiblePlans: ["plus"], holdDays: 30, minimumCents: 0 },
        }),
  );
  const panel = document.querySelector("#recurring");
  await vi.waitFor(() => expect(panel.hidden).toBe(false));
  expect(document.querySelector("#schedule").hidden).toBe(true);
  panel.open = true;
  panel.dispatchEvent(new Event("toggle"));
  await vi.waitFor(() => expect(panel.textContent).toContain("paid result"));
  expect(panel.textContent).toContain("không đầy đủ");
});

it("does not silently replace a paid model on refresh or submit a draft before reselection", async () => {
  let models = ["mini", "nano"];
  const paid = [];
  await start(async (path, init) => {
    if (path === "/work" || path === "/draft") {
      paid.push(JSON.parse(init.body));
      return Response.json({ error: "invalid_draft" }, { status: 400 });
    }
    return Response.json({
      view: "v", email: "qa@example.org", state: "active",
      period: { id: "period", plan: "plus", used: 0, pending: 0, remaining: 1e7, allowance: 1e7, start: 1, end: 2 },
      plans: items, models, payments: [], usage: [], referrals: [],
      referralTerms: { version: 1, periods: 1, eligiblePlans: ["plus"], holdDays: 30, minimumCents: 0 },
    });
  });
  const forms = ["work", "draft"].map(id => document.getElementById(id));
  await vi.waitFor(() => expect(document.querySelector("#workspace").hidden).toBe(false));
  for (const form of forms) {
    form.elements.text.value = "Keep my draft";
    form.elements.model.value = "nano";
    form.elements.model.dispatchEvent(new Event("change"));
  }
  for (const next of [["mini"], ["mini", "nano"]]) {
    models = next;
    const button = document.querySelector("#refresh");
    button.click();
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    for (const form of forms) {
      expect(form.elements.model.value).toBe("");
      expect(form.elements.text.value).toBe("Keep my draft");
      expect(form.querySelector("button").disabled).toBe(true);
      form.dispatchEvent(new Event("submit", { cancelable: true }));
    }
    expect(paid).toHaveLength(0);
  }
  for (const form of forms) {
    form.elements.model.value = "mini";
    form.elements.model.dispatchEvent(new Event("change"));
    expect(form.querySelector("button").disabled).toBe(false);
    form.dispatchEvent(new Event("submit", { cancelable: true }));
  }
  await vi.waitFor(() => expect(paid.map(body => body.model)).toEqual(["mini", "mini"]));
});

function pendingProfile() {
  return {
    view: "pending-buyer",
    email: "buyer@example.test",
    state: "pending",
    revision: 1,
    plans: items,
    paddlePending: { plan: "plus", canResume: true },
    models: items[0].models,
    payments: [],
    usage: [],
    referrals: [],
    referralTerms: { version: 1, periods: 1, eligiblePlans: ["plus"], holdDays: 30, minimumCents: 0 },
    payos: { version: 2, prices: { plus: 50000 } },
  };
}

async function returnedCheckout(read, run) {
  const before = window.location.href;
  window.history.replaceState(null, "", "/?checkout=returned&lang=vi");
  const requests = [];
  vi.useFakeTimers();
  try {
    await start(async (path, init) => {
      requests.push([path, JSON.parse(init.body)]);
      return read(requests.length);
    });
    await vi.advanceTimersByTimeAsync(0);
    await run(requests);
    expect(requests.every(([path]) => path === "/account")).toBe(true);
  } finally {
    vi.useRealTimers();
    window.history.replaceState(null, "", before);
  }
}
it("treats a checkout return as a bounded read-only wait and displays the verified grant", async () => {
  const pending = pendingProfile();
  await returnedCheckout(
    (n) =>
      Response.json(
        n === 1
          ? pending
          : {
              ...pending,
              paddlePending: undefined,
              state: "active",
              subscribed: true,
              period: { plan: "plus", id: "period", start: 1, end: 2, used: 0, allowance: 1e7, remaining: 1e7 },
            },
      ),
    async (requests) => {
      expect(document.querySelector("#summary").textContent).toContain("Đang chờ máy chủ");
      expect(document.querySelector("#plans button")).toBeNull();
      expect(document.querySelector("#summary button")).toBeNull();
      expect(document.querySelector("#draft").hidden).toBe(true);
      await vi.advanceTimersByTimeAsync(90000);
      expect(requests).toEqual([
        ["/account", { referralLocale: "vi" }],
        ["/account", { referralLocale: "vi", view: "pending-buyer" }],
      ]);
      expect(document.querySelector("#summary").textContent).toContain("Đang hoạt động");
      expect(document.querySelector("#workspace").hidden).toBe(false);
    },
  );
});

it("stops waiting without selling a second plan when the provider result is still unknown", async () => {
  await returnedCheckout(
    () => Response.json({ ...pendingProfile(), checkoutView: "current" }),
    async (requests) => {
      await vi.advanceTimersByTimeAsync(100000);
      expect(requests).toHaveLength(7);
      expect(document.querySelector("#summary").textContent).toContain("Chưa xác nhận kích hoạt");
      expect(document.querySelector("#summary button")).toBeNull();
      expect(document.querySelector("#plans button")).toBeNull();
      expect(document.querySelector("#workspace").hidden).toBe(true);
    },
  );
});

it("stops account polling on session revocation", async () => {
  await returnedCheckout(
    (n) => (n === 1 ? Response.json(pendingProfile()) : Response.json({ error: "signed_out" }, { status: 401 })),
    async (requests) => {
      await vi.advanceTimersByTimeAsync(90000);
      expect(requests).toHaveLength(2);
      expect(document.querySelector("#member").hidden).toBe(true);
      expect(document.querySelector("#summary").textContent).toBe("");
    },
  );
});

it("only lets a pending customer resume their own existing checkout outside the return flow", async () => {
  const profile = pendingProfile();
  await start(async () => Response.json(profile));
  await vi.waitFor(() =>
    expect(document.querySelector("#summary button")?.textContent).toMatch(/Tiếp tục đơn Paddle/),
  );
  expect(document.querySelector("#plans button")).toBeNull();
  profile.paddlePending.canResume = false;
  document.querySelector("#refresh").click();
  await vi.waitFor(() => expect(document.querySelector("#summary button")).toBeNull());
});

it("confirms an unpaid cancellation against the current order even when its checkout URL is unavailable", async () => {
  let profile = { ...pendingProfile(), checkoutView: "pending-v1" };
  profile.paddlePending.canResume = false;
  const confirmations = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  vi.stubGlobal("confirm", confirmations);
  const writes = [];
  await start(async (path, init) => {
    if (path === "/account") return Response.json(profile);
    writes.push([path, JSON.parse(init.body)]);
    if (path === "/checkout") return Response.json({ error: "subscription_changed" }, { status: 409 });
    profile = { ...profile, state: "none", paddlePending: undefined, checkoutView: undefined, checkoutGeneration: "next" };
    return Response.json({ ok: true });
  });
  const button = () => document.querySelector("#summary button");
  await vi.waitFor(() => expect(button()?.textContent).toBe("Hủy đơn chưa thanh toán"));
  button().click();
  await vi.waitFor(() => expect(button().disabled).toBe(false));
  expect(writes).toEqual([]);
  expect(confirmations.mock.calls[0][0]).toContain("StartupBot Plus");
  button().click();
  await vi.waitFor(() => expect(document.querySelector("#plans button")).not.toBeNull());
  expect(writes).toEqual([["/cancel-checkout", { checkoutView: "pending-v1", view: "pending-buyer" }]]);
  expect(button()).toBeNull();
  document.querySelector("#plans button").click();
  await vi.waitFor(() => expect(writes[1]).toEqual(["/checkout", expect.objectContaining({ checkoutGeneration: "next" })]));
});

it("refreshes a rejected payment link without offering another checkout", async () => {
  const pending = { ...pendingProfile(), checkoutView: "current" };
  pending.paddlePending.canResume = false;
  const requests = [];
  await start(async (path) => {
    requests.push(path);
    if (path === "/checkout") return Response.json({ error: "checkout_domain" }, { status: 409 });
    return Response.json(requests.length === 1 ? { ...pending, state: "none", paddlePending: undefined } : pending);
  });
  await vi.waitFor(() => expect(document.querySelector("#plans button")).not.toBeNull());
  document.querySelector("#plans button").click();
  await vi.waitFor(() => expect(document.querySelector("#summary button")?.textContent).toBe("Hủy đơn chưa thanh toán"));
  expect(document.querySelector("#plans button")).toBeNull();
  expect(requests).toEqual(["/account", "/checkout", "/account"]);
});

it("reloads the account after a lost checkout response to find any reservation", async () => {
  const pending = { ...pendingProfile(), checkoutView: "escrow" };
  let reads = 0;
  await start(async (path) => {
    if (path === "/checkout") throw new TypeError("offline");
    return Response.json(++reads === 1 ? { ...pending, state: "none", paddlePending: undefined } : pending);
  });
  await vi.waitFor(() => expect(document.querySelector("#plans button")).not.toBeNull());
  document.querySelector("#plans button").click();
  await vi.waitFor(() => expect(document.querySelector("#summary button")?.textContent).toMatch(/Tiếp tục đơn Paddle/));
  expect(document.querySelector("#plans button")).toBeNull();
  expect(reads).toBe(2);
});

it("keeps the requested email pinned until the customer chooses another and handles code retries", async () => {
  const sent = [];
  await start(async (path, init) => {
    if (path === "/plans") return Response.json({ plans: items });
    if (path === "/account") return Response.json({ error: "signed_out" }, { status: 401 });
    sent.push([path, JSON.parse(init.body).email]);
    if (path === "/device/start") return Response.json({ legacy: true });
    return path === "/login"
      ? Response.json({ error: "invalid_otp" }, { status: 400 })
      : Response.json({ ok: true });
  });
  await vi.waitFor(() => expect(document.querySelector("#preview").hidden).toBe(false));
  const form = document.querySelector("#sign");
  const email = form.querySelector("[name=email]");
  const otp = form.querySelector("[name=otp]");
  const submit = () => form.dispatchEvent(new Event("submit", { cancelable: true }));
  email.value = "one@example.org";
  submit();
  submit();
  await vi.waitFor(() => expect(otp.required).toBe(true));
  expect(email.readOnly).toBe(true);
  otp.value = "12345678";
  submit();
  await vi.waitFor(() => expect(document.querySelector("#loginStatus").textContent).toContain("hết hạn"));
  document.querySelector("#resend").click();
  await vi.waitFor(() => expect(otp.value).toBe(""));
  document.querySelector("#editEmail").click();
  expect(email.readOnly).toBe(false);
  expect(otp.required).toBe(false);
  email.value = "two@example.org";
  submit();
  await vi.waitFor(() => expect(otp.required).toBe(true));
  expect(sent).toEqual([
    ["/device/start", "one@example.org"],
    ["/otp", "one@example.org"],
    ["/login", "one@example.org"],
    ["/otp", "one@example.org"],
    ["/device/start", "two@example.org"],
    ["/otp", "two@example.org"],
  ]);
});

it("distinguishes a scheduled pause from the end of automatic renewal", async () => {
  const profile = {
    view: "v", email: "qa@example.org", state: "active", subscribed: true, scheduledAction: "pause", renew: 0,
    period: { id: "p1", plan: "plus", used: 0, pending: 0, remaining: 1e7, allowance: 1e7, start: 1, end: 2 },
    plans: items, models: items[0].models, payments: [], usage: [], referrals: [],
    referralTerms: { version: 1, periods: 1, eligiblePlans: ["plus"], holdDays: 30, minimumCents: 0 },
  };
  await start(async () => Response.json(profile));
  const summary = () => document.querySelector("#summary").textContent;
  await vi.waitFor(() => expect(summary()).toContain("Gói có thể tự hoạt động lại"));
  expect(summary()).not.toContain("Không tự gia hạn");
  profile.scheduledAction = null;
  document.querySelector("#refresh").click();
  await vi.waitFor(() => expect(summary()).toContain("Kiểm tra tình trạng gia hạn"));
  profile.scheduledAction = "cancel";
  document.querySelector("#refresh").click();
  await vi.waitFor(() => expect(summary()).toContain("Không tự gia hạn"));
  profile.state = "paused";
  profile.scheduledAction = "resume";
  delete profile.period;
  document.querySelector("#refresh").click();
  await vi.waitFor(() => expect(summary()).toContain("Kiểm tra ngày mở lại"));
});

it.each([10, 15])("shows the quoted price for an unfinished order with a $%i allowance", async (allowance) => {
  const profile = { ...pendingProfile(), revision: 3, contractRevision: 1,
    plans: items.map((p) => p.id === "plus" ? { ...p, allowance: allowance * 1e6 } : p) };
  await start(async () => Response.json(profile));
  await vi.waitFor(() => expect(document.querySelector("#summary").textContent).toContain("Chưa xác nhận"));
  expect(document.querySelector("#summary").textContent).toContain(
    "StartupBot Plus · $19/tháng trước thuế · Hạn mức AI $" + allowance,
  );
  expect(document.querySelector("#plans button")).toBeNull();
});

it("shows the original invoice and retained amount, and binds changes and cancellation to the displayed terms", async () => {
  const profile = {
    ...pendingProfile(),
    state: "active",
    subscribed: true,
    paddlePending: undefined,
    renew: 1,
    revision: 3,
    contractRevision: 1,
    subscriptionView: "first",
    period: { plan: "plus", id: "p1", start: 1, end: 2, used: 0, allowance: 1e7, remaining: 1e7 },
    payments: [
      {
        currency: "USD",
        name: "Super Classic",
        plan: "super",
        amount: 9900,
        tax: 990,
        invoice: "INV-B",
        resolution: "partial",
        subtotal: 8000,
        retainedTax: 800,
        start: 1,
      },
    ],
  };
  const confirm = vi.fn(() => true);
  vi.stubGlobal("confirm", confirm);
  const changes = [];
  await start(async (path, init) => {
    if (path !== "/manage") return Response.json(profile);
    const body = JSON.parse(init.body);
    changes.push(body);
    if (body.action === "change") Object.assign(profile, { nextPlan: "super", subscriptionView: "second" });
    else if (body.action === "cancel") Object.assign(profile, { renew: 0, scheduledAction: "cancel" });
    else throw new Error("unexpected subscription operation");
    return Response.json({});
  });
  const summary = () => document.querySelector("#summary").textContent;
  await vi.waitFor(() => expect(document.querySelector("#plans button")).not.toBeNull());
  const history = document.querySelector("#history").textContent;
  expect(document.querySelector(".receipt strong").textContent).toBe("Super Classic");
  expect([...document.querySelectorAll(".receipt dd")].map(e => e.textContent)).toEqual(["$99", "$9.90", "$108.90"]);
  expect(history).toContain("INV-B");
  expect(history).toContain("Còn lại $88 (đã gồm thuế)");
  document.querySelector("#plans button").click();
  await vi.waitFor(() => expect(summary()).toContain("Đã yêu cầu chuyển sang StartupBot Super"));
  expect(summary()).toContain("$99/tháng trước thuế · Hạn mức AI $70");
  expect(confirm.mock.calls[0][0]).toContain("$99/tháng trước thuế · Hạn mức AI $70");
  expect(changes[0]).toMatchObject({
    action: "change",
    plan: "super",
    revision: 3,
    subscriptionView: "first",
    amount: 9900,
  });
  const cancel = [...document.querySelectorAll("#summary button")].find(
    (b) => b.textContent === "Hủy gia hạn",
  );
  cancel.click();
  await vi.waitFor(() => expect(summary()).toContain("Không tự gia hạn"));
  expect(summary()).not.toContain("Đã yêu cầu chuyển sang");
  expect(changes[1]).toMatchObject({ action: "cancel", subscriptionView: "second" });
});

it("does not present an unresolved adjustment as a final balance", async () => {
  const profile = pendingProfile();
  profile.payments = [
    { currency: "USD", name: "Plus", plan: "plus", amount: 2295, tax: 0, resolution: "review", subtotal: 0, retainedTax: 0, start: 1 },
  ];
  await start(async () => Response.json(profile));
  await vi.waitFor(() => expect(document.querySelector(".receipt")?.textContent).toContain("Đang kiểm tra"));
  expect(document.querySelector(".receipt").textContent).not.toContain("Còn lại");
  expect(document.querySelector(".receipt dd").textContent).toBe("$22.95");
});

it("shows one localized friend balance across policy changes", async () => {
  const row = { friend: true, state: "approved", amount: 190, minimumCents: 20000 };
  const profile = {
    ...pendingProfile(),
    state: "none",
    paddlePending: undefined,
    referrals: [{ ...row, policy: 3 }, { ...row, policy: 2 }],
    commissionSummary: [{ ...row, amount: 380 }],
    referralLabels: {
      tag: "vi", dir: "ltr", dashboard: "Giới thiệu", balance: "Số dư hoa hồng",
      firstMinimum: "Tối thiểu", noMinimum: "Lần sau", payoutRequirements: "Xác minh",
      amounts: { 380: "3,80 USD", 20000: "200 USD" },
    },
  };
  await start(async () => Response.json(profile));
  const cards = () => [...document.querySelectorAll("#referral article")];
  await vi.waitFor(() => expect(cards()).toHaveLength(1));
  expect(cards()[0].textContent).toContain("Số dư hoa hồng · 3,80 USD");
  expect(cards()[0].textContent).toContain("Tối thiểu · 200 USD");
});

it("keeps separate commission minimums, method holds and recorded reversals visible", async () => {
  const row = { state: "approved", amount: 190, n: 1, minimumCents: 300, methods: ["bank_transfer"] };
  const profile = {
    ...pendingProfile(),
    state: "none",
    paddlePending: undefined,
    referrals: [
      { ...row, policy: 4, methods: [], amount: 400 },
      { ...row, policy: 3, minimumCents: 350 },
      { ...row, policy: 2 },
      { ...row, policy: 2, state: "recover", recorded: 190, amount: 90 },
    ],
  };
  await start(async () => Response.json(profile));
  const summaries = () => [...document.querySelectorAll("#referral article")].map(n => n.textContent);
  await vi.waitFor(() => expect(summaries()).toHaveLength(4));
  expect(summaries()[0]).toContain("Tạm dừng chi trả");
  expect(summaries()[1]).toContain("Còn thiếu $1.60");
  expect(summaries()[2]).toContain("Còn thiếu $1.10");
  expect(summaries()[3]).toContain("Đã ghi nhận chi $1.90");
  expect(summaries()[3]).toContain("Cần đối soát");
  expect(summaries()[3]).not.toContain("Còn thiếu");
});
