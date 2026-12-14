// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import html from "../../apps/ai-pilot/commercial/index.html?raw";
import { routinePanel } from "../../apps/ai-pilot/commercial/recurring-ui.js";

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
    node: (parent, tag, label) => {
      const el = document.createElement(tag);
      el.textContent = label;
      parent.append(el);
      return el;
    },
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
