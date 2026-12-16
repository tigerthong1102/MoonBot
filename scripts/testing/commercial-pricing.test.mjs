// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import html from "../../apps/ai-pilot/commercial/index.html?raw";
import { plans } from "../../apps/ai-pilot/commercial/catalog.mjs";

const code = "pri_" + "a".repeat(26);
const models = ["openai/gpt-4.1-mini"];
const terms = { version: 3, periods: 1, eligiblePlans: ["plus"], holdDays: 30, minimumCents: 0, methods: [] };
const admin = {
  notices: { version: 3, thresholds: [30, 70, 90] },
  catalog: { revision: 7, plans: plans.map(p => ({ ...p, available: true, models, concurrency: 1 })) },
  models, policy: terms, controls: [], adjustments: [], accounts: [], holds: [], events: [], payouts: [],
  commissions: [], history: [], totals: {},
};

async function open(queue, dashboard = admin) {
  vi.resetModules();
  document.body.innerHTML = html.split("<body>")[1].split("</body>")[0];
  vi.stubGlobal("BroadcastChannel", undefined);
  const mutations = [];
  vi.stubGlobal("fetch", async (path, init) => {
    if (path === "/account")
      return Response.json({
        email: "operator@example.test", view: "operator", admin: true, state: "none", models,
        plans: admin.catalog.plans, usage: [], payments: [], referrals: [], referralTerms: terms,
      });
    if (path !== "/admin") throw Error(path);
    const body = JSON.parse(init.body);
    if (body.action === "commissionQueue") return Response.json(await queue(body));
    if (body.action) mutations.push(body);
    return Response.json(dashboard);
  });
  await import("../../apps/ai-pilot/commercial/account.js");
  const editors = () => [...document.querySelectorAll("#admin fieldset > details")];
  await vi.waitFor(() => expect(editors()).toHaveLength(dashboard.catalog.plans.length));
  return { editors: editors(), mutations };
}

function fill(input, value) {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it("previews new customer terms in isolation without posting any draft settings", async () => {
  const { editors, mutations } = await open();
  const headline = (element) => element.querySelector("[role=status]").textContent;
  expect(editors.map(headline)).toEqual(["Lỗ $0.18 · -0,9%", "Còn $9.80 · 9,9%", "Còn $10.40 · 5,2%"]);
  const ultra = editors[2];
  const preview = ultra.querySelector(".rate-preview");
  expect([...preview.querySelectorAll("dd")].map(d => d.textContent)).toEqual([
    "Còn $129.08", "Còn $89.52", "Còn $49.96", "Còn $10.40", "$158.25", "Lỗ $168.70",
  ]);
  const [fx, gateway, support] = preview.querySelectorAll("input");
  fill(fx, "2");
  fill(gateway, "1");
  fill(support, "8");
  expect(headline(ultra)).toContain("Lỗ $2.58");
  fill(preview.querySelector("select"), "800");
  expect(headline(ultra)).toContain("Lỗ $6.33");
  expect(headline(editors[0])).toContain("Lỗ $0.18");
  expect(mutations).toEqual([]);
});

it("shows a loss at confirmation, keeps both approval steps and sends only contract terms", async () => {
  const { editors, mutations } = await open();
  const plus = editors[0];
  const [id, monthly, credits] = plus.querySelectorAll("input");
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
  const prompt = vi.fn().mockReturnValueOnce(null).mockReturnValueOnce("rate:7");
  vi.stubGlobal("confirm", confirm);
  vi.stubGlobal("prompt", prompt);
  fill(id, code);
  fill(monthly, "22,95");
  fill(credits, "21.40");
  const save = async () => {
    const button = plus.querySelector("button");
    button.click();
    await vi.waitFor(() => expect(button.disabled).toBe(false));
  };
  await save();
  expect(confirm.mock.calls[0][0]).toContain("Giá tháng $19.00 → $22.95");
  expect(confirm.mock.calls[0][0]).toContain("Lỗ $3.57");
  expect(prompt).not.toHaveBeenCalled();
  await save();
  expect(mutations).toEqual([]);
  await save();
  expect(mutations).toEqual([{
    action: "rate", subject: 7, confirm: "rate:7", view: "operator",
    rate: { plan: "plus", price: code, amount: 2295, allowance: 21400000 },
  }]);
});

it("clears obsolete amounts while editing and refuses invalid terms before confirmation", async () => {
  const { editors, mutations } = await open();
  const plus = editors[0];
  const [id, monthly, credits, fx] = plus.querySelectorAll("input");
  const confirm = vi.fn();
  vi.stubGlobal("confirm", confirm);
  fill(id, code);
  for (const [input, value] of [[monthly, "0"], [monthly, ""], [monthly, "1e4"], [credits, "19.01"], [credits, "5.678"], [fx, "101"]]) {
    const initial = input.value;
    fill(input, value);
    expect(plus.querySelector("dl").childElementCount).toBe(0);
    expect(plus.querySelector(".warning")).not.toBeNull();
    plus.querySelector("button").click();
    await vi.waitFor(() => expect(plus.querySelector("button").disabled).toBe(false));
    fill(input, initial);
    expect(plus.querySelector("dl").childElementCount).toBe(12);
  }
  expect(confirm).not.toHaveBeenCalled();
  expect(mutations).toEqual([]);
});

it("renders all ai-v2 tiers, derives exact 80 percent allowances and builds referral choices from the catalog", async () => {
  const amounts = [1000, 2000, 5000, 10000, 20000, 50000];
  const ids = ["starter", "plus", "pro", "super", "ultra", "max"];
  const catalog = ids.map((id, index) => ({
    id, name: "StartupBot " + id[0].toUpperCase() + id.slice(1), version: "ai-v2", aiBps: 8000,
    currency: "USD", interval: "month", amount: amounts[index], allowance: amounts[index] * 8000,
    available: true, models, concurrency: 1,
  }));
  const dashboard = { ...admin, catalog: { revision: 8, plans: catalog }, policy: { ...terms, eligiblePlans: ids } };
  const { editors, mutations } = await open(undefined, dashboard);
  expect(editors).toHaveLength(6);
  expect(editors[0].textContent).toContain("80% giá tháng");
  expect(editors[0].textContent).toContain("Bán trực tiếp · Còn $0.56");
  expect(editors[0].textContent).toContain("Có giới thiệu 10% · Lỗ $0.44");
  const category = [...document.querySelectorAll("#admin details")].find(el => el.querySelector("summary")?.textContent.startsWith("Chính sách giới thiệu"));
  const referralChoices = [...category.querySelectorAll('input[type="checkbox"]')].map(input => input.parentElement.textContent.trim());
  expect(catalog.every(p => referralChoices.includes(p.name))).toBe(true);

  const plus = editors.find(el => el.parentElement.querySelector("legend")?.textContent.startsWith("plus ·"));
  const [id, monthly, credits] = plus.querySelectorAll("input");
  expect(credits.disabled).toBe(true);
  fill(id, code);
  fill(monthly, "22.95");
  expect(credits.value).toBe("18.36");
  vi.stubGlobal("confirm", () => true);
  vi.stubGlobal("prompt", () => "rate:8");
  const save = plus.querySelector("button");
  save.click();
  await vi.waitFor(() => expect(mutations).toHaveLength(1));
  expect(mutations[0].rate).toEqual({ plan: "plus", price: code, amount: 2295, allowance: 18360000, aiBps: 8000 });

  const starter = editors.find(el => el.parentElement.querySelector("legend")?.textContent.startsWith("starter ·"));
  const [, starterPrice, starterAllowance] = starter.querySelectorAll("input");
  fill(starterPrice, "0.99");
  expect(starterAllowance.value).toBe("0.792");
});

it("checks threshold order, allows a cancelled reset and sends only the confirmed version", async () => {
  const { mutations } = await open();
  const panel = document.querySelector("#usage-notices");
  const inputs = [...panel.querySelectorAll("input")];
  const [restore, save] = panel.querySelectorAll("button");
  const prompt = vi.fn().mockReturnValueOnce(null).mockReturnValueOnce("notices:3");
  vi.stubGlobal("prompt", prompt);
  expect(inputs.map(i => i.valueAsNumber)).toEqual([30, 70, 90]);
  fill(inputs[1], "30");
  save.click();
  await vi.waitFor(() => expect(save.disabled).toBe(false));
  expect(prompt).not.toHaveBeenCalled();
  expect(panel.textContent).toContain("tăng dần");
  restore.click();
  expect(panel.textContent).toContain("50% · 80% · 95% · 100%");
  save.click();
  await vi.waitFor(() => expect(save.disabled).toBe(false));
  expect(mutations).toEqual([]);
  fill(inputs[0], "25");
  save.click();
  await vi.waitFor(() => expect(mutations).toHaveLength(1));
  expect(mutations[0]).toEqual({ action: "notices", subject: 3, confirm: "notices:3", thresholds: [25, 80, 95], view: "operator" });
});

const review = { payment: "txn_1", amount: 190, eligible: 1900, policy: 1, affiliate: "owner", releaseAt: 100 };
const panel = () => [...document.querySelectorAll("#admin details")].find(el => el.querySelector("summary")?.textContent === "Duyệt hoa hồng");
const button = title => [...panel().querySelectorAll("button")].find(b => b.textContent === title);

it("asks to approve only a due commission and sends exactly the reviewed amounts", async () => {
  const { mutations } = await open(() => ({ rows: [review, { ...review, payment: "later", releaseAt: 101 }], now: 100 }));
  panel().open = true;
  await vi.waitFor(() => expect(button("Duyệt txn_1")).toBeTruthy());
  expect(button("Duyệt later")).toBeUndefined();
  vi.stubGlobal("confirm", () => false);
  button("Duyệt txn_1").click();
  await vi.waitFor(() => expect(button("Duyệt txn_1").disabled).toBe(false));
  expect(mutations).toEqual([]);
  vi.stubGlobal("confirm", () => true);
  vi.stubGlobal("prompt", () => "approve:txn_1");
  button("Duyệt txn_1").click();
  await vi.waitFor(() => expect(mutations).toEqual([{
    view: "operator", action: "approve", subject: "txn_1", confirm: "approve:txn_1", reviewed: true, expected: review,
  }]));
});

it("keeps the selection across pages and records only one recipient and policy", async () => {
  const next = { state: "approved", payment: "txn_1", releaseAt: 100 };
  const { mutations } = await open(({ state, cursor }) =>
    state === "pending" ? { rows: [] } : cursor ? { rows: [
      { ...review, payment: "txn_2" }, { ...review, payment: "txn_3", affiliate: "other" },
      { ...review, payment: "txn_4", policy: 2 },
    ] } : { rows: [review], next });
  panel().open = true;
  const select = panel().querySelector("select");
  select.value = "approved";
  select.dispatchEvent(new Event("change"));
  const inputs = () => panel().querySelectorAll('input[type="checkbox"]');
  await vi.waitFor(() => expect(inputs()).toHaveLength(1));
  inputs()[0].click();
  button("Xem thêm").click();
  await vi.waitFor(() => expect(inputs()).toHaveLength(4));
  inputs()[1].click();
  const record = "Ghi nhận tiền đã chuyển bên ngoài";
  for (const i of [2, 3]) {
    inputs()[i].click();
    expect(button(record)).toBeUndefined();
    inputs()[i].click();
  }
  expect(panel().textContent).toContain("owner · 2 · $3.8");
  const responses = ["bank_transfer", "380", "batch_01", "paid:batch_01"];
  vi.stubGlobal("prompt", () => responses.shift());
  button(record).click();
  await vi.waitFor(() => expect(mutations).toEqual([{
    view: "operator", action: "paid", subject: "batch_01", confirm: "paid:batch_01", payments: ["txn_1", "txn_2"],
    method: "bank_transfer", amount: 380, reference: "batch_01",
  }]));
});

it("keeps manual commission operations off the live dashboard", async () => {
  await open(undefined, { ...admin, environment: "live", policy: undefined });
  expect(panel()).toBeUndefined();
  const actions = [...document.querySelectorAll("#admin button")].map(b => b.textContent);
  expect(actions).not.toContain("approve");
  expect(actions).not.toContain("paid");
});
