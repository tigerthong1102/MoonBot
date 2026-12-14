// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import html from "../../apps/ai-pilot/commercial/index.html?raw";
import { routinePanel } from "../../apps/ai-pilot/commercial/recurring-ui.js";

function node(parent, tag, label) {
  const el = document.createElement(tag);
  el.textContent = label;
  parent.append(el);
  return el;
}

it("requires explicit model consent and never silently replaces an unavailable selection", async () => {
  document.body.innerHTML = html.split("<body>")[1].split("</body>")[0];
  const luna = "openai/gpt-6-luna";
  const other = "openai/gpt-4.1-mini";
  const api = vi.fn(async (_, body) => body.operation === "quote"
    ? { model: body.model, nextAt: Date.now(), totalMicros: 16536 }
    : { schedules: [], runs: [] });
  let submit;
  const render = routinePanel({
    api, usd: String,
    bind: (_, run) => { submit = run; },
    node,
  });
  const profile = { period: { id: "period" }, scheduling: true, state: "active", models: [other, luna] };
  render(profile);
  const model = document.querySelector("#schedule").elements.model;
  expect(model.value).toBe("");
  await submit();
  expect(api).not.toHaveBeenCalled();
  model.value = luna;
  render(profile);
  expect(model.value).toBe(luna);
  render({ ...profile, models: [other] });
  expect(model.value).toBe("");
  render(profile);
  model.value = luna;
  const confirm = vi.fn(() => true);
  vi.stubGlobal("confirm", confirm);
  try {
    api.mockResolvedValueOnce({ model: other });
    await expect(submit()).rejects.toThrow("Mô hình đã thay đổi");
    expect(confirm).not.toHaveBeenCalled();
    await submit();
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining(luna));
    expect(api.mock.calls.map(([, b]) => [b.operation, b.model])).toEqual([
      ["quote", luna], ["quote", luna], ["enable", luna],
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("restores only unfinished work to the form and requires fresh model selection and consent", async () => {
  document.body.innerHTML = html.split("<body>")[1].split("</body>")[0];
  const model = "openai/gpt-4.1-mini";
  const api = vi.fn(async () => ({
    schedules: [{
      pauseReason: "budget_paused", prompt: "Daily review", remaining: 2, model, time: "10:45",
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }],
    runs: [{ due: 123, status: "budget_paused" }],
  }));
  const render = routinePanel({
    api, usd: String,
    bind: (el, fn, event = "click") => el.addEventListener(event, fn),
    node,
  });
  render({ period: { id: "p" }, scheduling: true, state: "active", models: [model] });
  const form = document.querySelector("#schedule");
  const panel = document.querySelector("#recurring");
  panel.open = true;
  await panel.ontoggle();
  expect(panel.textContent).toContain("2 lượt chưa chạy");
  expect(panel.textContent).toContain("không bị tính phí");
  form.elements.model.value = model;
  form.elements.instruction.value = "My unfinished draft";
  const confirm = vi.fn(() => false);
  vi.stubGlobal("confirm", confirm);
  try {
    const button = panel.querySelector("#schedules button");
    button.click();
    expect(form.elements.instruction.value).toBe("My unfinished draft");
    confirm.mockReturnValue(true);
    button.click();
    expect(form.elements.instruction.value).toBe("Daily review");
    expect(form.elements.time.value).toBe("10:45");
    expect(form.elements.runs.value).toBe("2");
    expect(form.elements.model.value).toBe("");
    form.dispatchEvent(new Event("submit"));
    expect(api.mock.calls.every(([, data]) => data.operation === "list")).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("shows the newly enabled schedule without clearing a refill made while saving", async () => {
  document.body.innerHTML = html.split("<body>")[1].split("</body>")[0];
  const model = "openai/gpt-4.1-mini";
  const paused = {
    pauseReason: "reconciliation_paused", prompt: "Same prompt", remaining: 2, model, time: "10:45",
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
  const saving = Promise.withResolvers();
  const api = vi.fn(async (_, body) => {
    if (body.operation === "quote") return { model, nextAt: Date.now(), totalMicros: 10 };
    if (body.operation === "enable") return saving.promise;
    return { schedules: [paused], runs: [] };
  });
  let submit;
  const render = routinePanel({
    api, usd: String,
    bind: (el, fn, event) => {
      if (event === "submit") submit = fn;
      else el.onclick = fn;
    },
    node,
  });
  render({ period: { id: "p" }, scheduling: true, state: "active", models: [model] });
  const panel = document.querySelector("#recurring");
  panel.open = true;
  await panel.ontoggle();
  const form = document.querySelector("#schedule");
  expect(panel.textContent).toContain("đang đối soát");
  form.elements.instruction.value = paused.prompt;
  form.elements.model.value = model;
  form.elements.time.value = "13:00";
  const confirm = vi.fn(() => true);
  vi.stubGlobal("confirm", confirm);
  try {
    const pending = submit();
    await vi.waitFor(() => expect(api.mock.calls.some(([, b]) => b.operation === "enable")).toBe(true));
    panel.querySelector("#schedules button").click();
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining("Thay nội dung"));
    saving.resolve({ schedules: [{
      active: 1, remaining: 1, model, prompt: paused.prompt, nextAt: Date.now() + 1000, expires: Date.now() + 60000,
    }], runs: [] });
    await pending;
    expect(panel.textContent).toContain("Ngừng lịch");
    expect(form.elements.time.value).toBe("10:45");
    expect(form.elements.model.value).toBe("");
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([0, 1])("keeps the stop control when the last eligible run is awaiting dispatch (%i remaining)", async (remaining) => {
  document.body.innerHTML = html.split("<body>")[1].split("</body>")[0];
  const model = "openai/gpt-6-luna";
  const schedule = { id: "daily", version: 2, active: 1, prompt: "Review", model, remaining,
    nextAt: Date.now() + 120000, expires: Date.now() + 60000, pendingDispatch: true };
  const api = vi.fn(async (_, body) => ({
    schedules: [body.operation === "revoke" ? { ...schedule, active: 0, pendingDispatch: false } : schedule],
    runs: [],
  }));
  const render = routinePanel({ api, usd: String, node, bind: (el, fn, event = "click") => el.addEventListener(event, fn) });
  render({ period: { id: "p" }, scheduling: true, state: "active", models: [model] });
  const panel = document.querySelector("#recurring");
  panel.open = true;
  await panel.ontoggle();
  const list = panel.querySelector("#schedules");
  expect(list.textContent).not.toContain("Đã dừng");
  expect(list.textContent).toContain("Đang chờ gửi");
  list.querySelector("button").click();
  await vi.waitFor(() => expect(list.querySelector("button")).toBeNull());
  expect(api).toHaveBeenCalledWith("routine", { operation: "revoke", id: "daily", version: 2 });
});

it("keeps the second quote and confirmation when the earlier save refreshes the list", async () => {
  document.body.innerHTML = html.split("<body>")[1].split("</body>")[0];
  const model = "openai/gpt-4.1-mini";
  const firstSave = Promise.withResolvers();
  const secondQuote = Promise.withResolvers();
  const quote = { model, nextAt: Date.now(), totalMicros: 10 };
  const enabled = [];
  const api = async (_, body) => {
    if (body.operation === "quote") return body.prompt === "second" ? secondQuote.promise : quote;
    if (body.operation === "enable") {
      enabled.push(body.prompt);
      if (body.prompt === "first") return firstSave.promise;
    }
    return { schedules: enabled.map(prompt => ({ prompt, model })), runs: [] };
  };
  let submit;
  const render = routinePanel({ api, usd: String, node, bind: (_, fn, event) => {
    if (event === "submit") submit = fn;
  } });
  render({ period: { id: "p" }, scheduling: true, state: "active", models: [model] });
  const panel = document.querySelector("#recurring");
  panel.open = true;
  await panel.ontoggle();
  const form = document.querySelector("#schedule");
  form.elements.model.value = model;
  form.elements.time.value = "09:00";
  const confirm = vi.fn(() => true);
  vi.stubGlobal("confirm", confirm);
  try {
    form.elements.instruction.value = "first";
    const first = submit();
    await vi.waitFor(() => expect(enabled).toEqual(["first"]));
    form.elements.instruction.value = "second";
    const second = submit();
    firstSave.resolve({ schedules: [{ prompt: "first", model }], runs: [] });
    await first;
    expect(form.elements.instruction.value).toBe("second");
    secondQuote.resolve(quote);
    await second;
    expect(enabled).toEqual(["first", "second"]);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(panel.textContent).toContain("second");
  } finally {
    vi.unstubAllGlobals();
  }
});
