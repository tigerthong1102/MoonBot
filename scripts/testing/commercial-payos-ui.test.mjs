// @vitest-environment happy-dom
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, it, vi } from "vitest";

const html = await readFile(resolve("apps/ai-pilot/commercial/index.html"), "utf8");

function plan(id, name, amount) {
  return {
    id,
    name,
    amount,
    allowance: 10000000,
    models: ["openai/gpt-4.1-mini"],
    concurrency: 1,
    available: true,
    daily: null,
    weekly: null,
  };
}

function profile(overrides = {}) {
  return {
    view: "fixture-view",
    email: "buyer@example.test",
    admin: false,
    revision: 1,
    plans: [plan("plus", "Plus", 1900), plan("super", "Super", 9900), plan("ultra", "Ultra", 19900)],
    models: ["openai/gpt-4.1-mini"],
    state: "none",
    subscribed: false,
    restart: false,
    payments: [],
    referrals: [],
    referralTerms: {
      version: 1,
      periods: 1,
      holdDays: 0,
      minimumCents: 0,
      fraudReview: false,
      methods: [],
      eligiblePlans: [],
    },
    attributed: false,
    usage: [],
    payos: { version: 0, prices: { plus: 0, super: 0, ultra: 0 } },
    ...overrides,
  };
}

function dashboard(overrides = {}) {
  return {
    totals: { gross: 0, retained: 0, processing: 0, referral: 0, total: 0, pending: 0, estimate: 0 },
    controls: [],
    catalog: {
      revision: 1,
      plans: [plan("plus", "Plus", 1900), plan("super", "Super", 9900), plan("ultra", "Ultra", 19900)],
    },
    models: ["openai/gpt-4.1-mini"],
    policy: profile().referralTerms,
    adjustments: [],
    accounts: [],
    holds: [],
    events: [],
    commissions: [],
    payouts: [],
    history: [],
    payosRates: { version: 0, prices: { plus: 0, super: 0, ultra: 0 } },
    payosSummary: [],
    ...overrides,
  };
}

async function mount(initialAccount, initialDashboard = dashboard()) {
  document.body.innerHTML = html.match(/<body>([\s\S]*?)<\/body>/)[1];
  const apiCalls = [];
  let account = initialAccount;
  let adminData = initialDashboard;
  const fetchMock = vi.fn(async (input, init = {}) => {
    const path = String(input);
    const body = init.body ? JSON.parse(init.body) : {};
    apiCalls.push({ path, body });
    let result;
    if (path === "/account") result = account;
    else if (path === "/admin" && body.action === "payosRates") result = adminData;
    else if (path === "/admin") result = adminData;
    else if (path === "/payos" && body.orderCode !== undefined) result = { paid: true };
    else if (path === "/payos") result = { paid: true };
    else throw new Error("Unexpected fixture request: " + path);
    return new Response(JSON.stringify(result), { status: 200, headers: { "content-type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("BroadcastChannel", undefined);
  window.confirm = vi.fn(() => true);
  window.prompt = vi.fn((message) => {
    const match = message.match(/xác nhận (.+)$/);
    return match?.[1] ?? null;
  });
  vi.resetModules();
  await import("../../apps/ai-pilot/commercial/account.js");
  await vi.waitFor(() => assert.equal(document.getElementById("member").hidden, false));
  return {
    apiCalls,
    fetchMock,
    setAccount(value) {
      account = value;
    },
    setAdmin(value) {
      adminData = value;
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it("renders zero initial VND prices, enforces the configured range, and keeps payOS totals in VND", async () => {
  const app = await mount(
    profile({ admin: true }),
    dashboard({
      payosSummary: [
        { status: "pending", orders: 2, vnd: 10000 },
        { status: "paid", orders: 1, vnd: 49000 },
      ],
    }),
  );
  const admin = document.getElementById("admin");
  const section = [...admin.querySelectorAll("details")].find((item) => item.textContent.includes("Giá payOS"));
  assert.ok(section);
  const prices = [...section.querySelectorAll("input")];
  assert.deepEqual(
    prices.map((input) => input.value),
    ["0", "0", "0"],
  );
  assert.match(section.textContent, /2\.000 đến 999\.999\.999 VND/);
  assert.match(admin.textContent, /Đang chờ · 2 đơn · 10\.000 ₫/);
  assert.match(admin.textContent, /Đã nhận · 1 đơn · 49\.000 ₫/);
  assert.match(admin.textContent, /tổng riêng bằng VND/);

  prices[0].value = "1000";
  section.querySelector("button").click();
  await vi.waitFor(() => assert.match(document.getElementById("notice").textContent, /2\.000/));
  assert.equal(
    app.apiCalls.filter((call) => call.path === "/admin" && call.body.action === "payosRates").length,
    0,
  );
  await vi.waitFor(() => assert.equal(section.querySelector("button").disabled, false));
  document.getElementById("notice").textContent = "";
  prices[0].value = "1000000000";
  section.querySelector("button").click();
  await vi.waitFor(() => assert.match(document.getElementById("notice").textContent, /999\.999\.999/));
  assert.equal(
    app.apiCalls.filter((call) => call.path === "/admin" && call.body.action === "payosRates").length,
    0,
  );

  await vi.waitFor(() => assert.equal(section.querySelector("button").disabled, false));
  document.getElementById("notice").textContent = "";
  prices[0].value = "2000";
  prices[1].value = "999999999";
  prices[2].value = "0";
  section.querySelector("button").click();
  await vi.waitFor(() =>
    assert.equal(
      app.apiCalls.filter((call) => call.path === "/admin" && call.body.action === "payosRates").length,
      1,
    ),
  );
  const update = app.apiCalls.find((call) => call.path === "/admin" && call.body.action === "payosRates");
  assert.deepEqual(update.body.prices, { plus: 2000, super: 999999999, ultra: 0 });
  assert.equal(update.body.subject, 0);
  assert.equal(update.body.revision, 1);
});

it("shows a separate payOS purchase price and labels the one-month, non-renewing term", async () => {
  const app = await mount(profile({ payos: { version: 3, prices: { plus: 49000, super: 0, ultra: 0 } } }));
  const plus = [...document.querySelectorAll("#plans section")].find((card) => card.textContent.includes("Plus"));
  assert.match(plus.textContent, /49\.000 ₫ · payOS/);
  assert.match(plus.textContent, /một lần cho một tháng, không tự gia hạn/);
  assert.ok([...plus.querySelectorAll("button")].some((button) => button.textContent.includes("Paddle")));
  const buy = [...plus.querySelectorAll("button")].find((button) => button.textContent.includes("payOS"));
  buy.click();
  await vi.waitFor(() =>
    assert.deepEqual(app.apiCalls.find((c) => c.path === "/payos")?.body, {
      plan: "plus",
      revision: 1,
      version: 3,
      amount: 49000,
      view: "fixture-view",
    }),
  );
});

it("pending payOS shows only a same-order action and prepaid VND history has no Paddle billing controls", async () => {
  const pending = profile({
    payos: { version: 2, prices: {}, pending: { orderCode: 123456789012, plan: "plus", amount: 49000 } },
  });
  const app = await mount(pending);
  assert.equal(document.querySelectorAll("#plans button").length, 0);
  assert.equal(document.querySelectorAll("#summary button").length, 1);
  document.querySelector("#summary button").click();
  await vi.waitFor(() =>
    assert.ok(app.apiCalls.some((call) => call.path === "/payos" && call.body.orderCode === 123456789012)),
  );

  vi.resetModules();
  const paid = profile({
    subscribed: true,
    payments: [{ plan: "plus", currency: "VND", amount: 49000 }],
    payos: { prepaid: true, prices: {} },
  });
  await mount(paid);
  assert.match(document.getElementById("history").textContent, /payOS · 49\.000 ₫/);
  assert.equal(
    [...document.querySelectorAll("#summary button")].some((button) =>
      /Hóa đơn|Hủy gia hạn/.test(button.textContent),
    ),
    false,
  );
  assert.equal(
    [...document.querySelectorAll("#plans button")].some((button) => button.textContent.includes("Paddle")),
    false,
  );
});

it("confirms a single Paddle readback for the reviewed event and observed attempt", async () => {
  const id = "evt_" + "1".repeat(26);
  const app = await mount(profile({ admin: true }), dashboard({ events: [
    { id, kind: "transaction.completed", state: "review", attempts: 16, retryable: 1 },
    { id: "other", kind: "adjustment.updated", state: "review", attempts: 16, retryable: 0 },
  ] }));
  const buttons = () => [...document.querySelectorAll("#admin button")].filter((b) => b.textContent.includes(id));
  assert.equal(buttons().length, 1);
  const writes = () => app.apiCalls.filter(({ body }) => body.action === "retryPayment");
  window.prompt.mockReturnValueOnce(null);
  buttons()[0].click();
  await vi.waitFor(() => assert.equal(buttons()[0].disabled, false));
  assert.equal(writes().length, 0);
  app.setAdmin(dashboard());
  buttons()[0].click();
  await vi.waitFor(() => assert.equal(buttons().length, 0));
  assert.equal(writes().length, 1);
  const { subject, confirm, attempts } = writes()[0].body;
  assert.deepEqual([subject, confirm, attempts], [id, "retryPayment:" + id, 16]);
});

it("distinguishes funded current periods from a renewal shortfall in the founder dashboard", async () => {
  const live = { status: "funded", committed: 10000000, renewals: 70000000, shortfall: 500000, headroom: 0 };
  const app = await mount(profile({ admin: true }), dashboard({
    exposure: { live, plans: [], contracts: [], customers: 1, failures: [], funding: 10000000, usage: { recent: 0 } },
  }));
  const admin = document.getElementById("admin");
  await vi.waitFor(() => assert.match(admin.textContent, /Dự phòng gia hạn \$70/));
  assert.match(admin.textContent, /Còn thiếu \$0.5 /);
  assert.match(admin.textContent, /Kỳ đã mua vẫn dùng được/);
  const check = [...admin.querySelectorAll("button")].find((b) => b.textContent === "Kiểm tra vốn và gia hạn");
  app.setAdmin({ live: { ...live, status: "unknown", headroom: null, shortfall: null } });
  check.click();
  await vi.waitFor(() => assert.match(admin.textContent, /Chưa xác minh được số dư/));
  assert.doesNotMatch(admin.textContent, /Còn thiếu \$0.5|Trần toàn thời gian|undefined/);
});

it("alerts the founder about excess exposure separately from the customer's hold", async () => {
  await mount(profile({ admin: true }), dashboard({
    holds: [{ held: 2500, observed: 25000 }, { held: 2000, observed: null }, { held: 3000 }],
  }));
  const root = document.getElementById("admin");
  await vi.waitFor(() => assert.match(root.textContent, /vượt khoản giữ \$0\.0225\./));
  assert.match(root.textContent, /Chưa trừ phần vượt vào hạn mức khách/);
  assert.doesNotMatch(root.textContent, /NaN/);
});

it("looks up older invoices and clears stale results when the search changes", async () => {
  const app = await mount(profile({ admin: true }));
  const box = document.querySelector(".account-lookup");
  assert.ok(box);
  assert.match(document.querySelector("#ops h2").textContent, /Thử nghiệm/);
  const input = box.querySelector("input"), field = box.querySelector("select");
  const button = (label) => [...box.querySelectorAll("button")].find((b) => b.textContent === label);
  const search = button("Tra cứu"), more = button("Xem thêm");
  assert.ok(search && more);
  const row = {
    owner:"customer", orderId:"order", payment:"payment", invoice:"Invoice <strong>15</strong>",
    name:"StartupBot Plus", state:"active", currency:"USD", amount:1900, tax:133, fee:null,
    start:1, end:1000, credits:10000000, pending:100000, used:200000, remaining:9700000,
    hash:"reference", paused:1, frozen:1, resolution:"partial", subtotal:1200, retainedTax:84,
  };
  const cursor = {at:1,order:"order"};
  app.setAdmin({rows:[row],next:cursor});
  input.value = " customer ";
  search.click();
  await vi.waitFor(() => assert.equal(box.querySelectorAll("article").length,1));
  assert.match(box.textContent,/Đã dùng \$0\.2 .*Đang giữ \$0\.1 .*Còn lại trong kỳ \$9\.7/);
  assert.equal(box.querySelector("progress").value, 300000);
  assert.equal(box.querySelector("progress").max, 10000000);
  assert.match(box.textContent,/Hoàn một phần · Còn lại trước thuế \$12 · Sau thuế \$12\.84/);
  assert.match(box.textContent,/Quản trị đã tạm dừng/);
  assert.ok(box.textContent.includes(row.invoice));
  assert.equal(box.querySelector("details strong"),null);
  assert.equal(more.hidden,false);
  app.setAdmin({rows:[{ ...row, payment:null, currency:"VND", amount:49000 }],next:null});
  more.click();
  await vi.waitFor(() => assert.equal(box.querySelectorAll("article").length,2));
  assert.equal(more.hidden,true);
  assert.match(box.textContent,/49\.000 ₫/);
  const calls = app.apiCalls.filter(c=>c.body.action==="lookup");
  assert.equal(calls.length,2);
  assert.deepEqual(calls[1].body,{action:"lookup",field:"owner",value:"customer",view:"fixture-view",cursor});
  field.value = "invoice";
  field.dispatchEvent(new Event("change"));
  assert.equal(box.querySelectorAll("article").length,0);
  let release;
  app.fetchMock.mockImplementationOnce(() => new Promise(resolve=> { release=resolve; }));
  input.value = "previous";
  search.click();
  await vi.waitFor(() => assert.ok(release));
  input.value = "new";
  input.dispatchEvent(new Event("input"));
  release(Response.json({rows:[row],next:cursor}));
  await vi.waitFor(() => assert.equal(search.disabled,false));
  assert.equal(box.querySelectorAll("article").length,0);
  assert.equal(more.hidden,true);
  app.setAdmin({rows:[],next:null});
  search.click();
  await vi.waitFor(() => assert.match(box.textContent,/Không tìm thấy đơn hàng/));
  assert.equal(app.apiCalls.at(-1).body.field,"invoice");

  app.setAdmin({ rows: [row], next: cursor });
  button("Xem tất cả tài khoản trong kỳ").click();
  await vi.waitFor(() => assert.equal(box.querySelectorAll("article").length, 1));
  assert.equal(input.value, "");
  assert.deepEqual(app.apiCalls.at(-1).body, { action: "lookup", field: "current", view: "fixture-view" });
  app.setAdmin({ rows: [{ ...row, owner: "second" }], next: null });
  more.click();
  await vi.waitFor(() => assert.equal(box.querySelectorAll("article").length, 2));
  assert.deepEqual(app.apiCalls.at(-1).body, { action: "lookup", field: "current", view: "fixture-view", cursor });
  assert.equal(more.hidden, true);
});

it("labels the real billing dashboard separately from the test environment", async () => {
  await mount(profile({ admin: true }), dashboard({ environment: "live" }));
  await vi.waitFor(() => assert.match(document.querySelector("#ops h2").textContent, /Thanh toán thật/));
});
