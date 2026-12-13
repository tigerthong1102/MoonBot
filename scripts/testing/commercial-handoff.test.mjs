// @vitest-environment happy-dom
import { afterEach, it, expect, vi } from "vitest";
import html from "../../apps/ai-pilot/commercial/index.html?raw";
import { inferenceFixture } from "../../apps/ai-pilot/commercial/inference-fixture.mjs";
import { consumption } from "../../apps/ai-pilot/commercial/consumption.mjs";
import { workPanel } from "../../apps/ai-pilot/commercial/work-ui.js";
import { mobileWork } from "../../apps/ai-pilot/mobile-work.js";

const el = (id) => document.getElementById(id);
const allow = async () => {};
const usd = String;
function setup() {
  vi.stubGlobal("Option", function Option(text, value) {
    const node = document.createElement("option");
    node.textContent = text;
    node.value = value;
    return node;
  });
  document.body.innerHTML = html.split("<body>")[1].split("</body>")[0];
  const { s, ai, calls } = inferenceFixture();
  const mobile = consumption(s, ai, ["a", "b"]);
  const period = s.active("a").id;
  const jobs = [];
  const api = async (path, body) => {
    expect(path).toBe("work");
    jobs.push(body);
    return ai.work("a", body, allow);
  };
  const panel = workPanel({
    api,
    usd,
    refresh: allow,
    bind(element, fn, event = "click") {
      element.addEventListener(event, (e) => {
        e.preventDefault();
        void fn();
      });
    },
  });
  const show = () =>
    panel({ state: "active", period: { id: period }, models: s.catalog.read().plans[0].models });
  show();
  const root = document.createElement("div");
  document.body.append(root);
  const session = { render: () => {} };
  const controls = {
    t: (k) => k,
    usd,
    current: () => true,
    authorized: () => true,
    session,
    api: async (path, body) => {
      expect(path).toBe("commercial-work");
      return Response.json(await mobile.work("a", { account: "a", ...body }, allow));
    },
  };
  const model = document.createElement("select");
  model.append(new Option("openai/gpt-4.1-mini", "openai/gpt-4.1-mini"));
  function phone() {
    mobileWork(root, mobile.usage("a"), controls, model);
  }
  const click = (label) => [...root.querySelectorAll("button")].find((b) => b.textContent === label).click();
  return { s, calls, phone, panel, show, jobs, click, root, session };
}
afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it("resumes web work on a phone and returns to web without a second charge for reading", async () => {
  const { s, calls, phone, panel, show, jobs, click, root, session } = setup();
  try {
    const form = el("work");
    expect(form.elements.saveProgress.checked).toBe(false);
    form.elements.saveProgress.checked = true;
    form.elements.text.value = "test task";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(el("workLog").textContent).toContain("test task"));
    expect(jobs[0].saveProgress).toBe(true);
    panel();
    expect(el("workLog").textContent).toBe("");
    phone();
    click("commercialSaved");
    await vi.waitFor(() => expect(root.textContent).toContain("commercialOpen"));
    click("commercialOpen");
    await vi.waitFor(() => expect(root.querySelector("pre").textContent).toContain("test task"));
    expect(calls).toHaveLength(1);
    const text = root.querySelector("textarea");
    text.value = "second turn";
    text.dispatchEvent(new Event("input"));
    click("send");
    await vi.waitFor(() => expect(session.work.job.step).toBe(2));
    expect(calls[1].body.messages[1].content).toBe("test task");
    show();
    el("savedRefresh").click();
    await vi.waitFor(() => expect(el("savedJobs").querySelector("button")).toBeTruthy());
    el("savedJobs").querySelector("button").click();
    await vi.waitFor(() => expect(el("workLog").textContent).toContain("second turn"));
    expect(calls).toHaveLength(2);
    expect(s.active("a").spent).toBe(8);
    expect(s.active("b").spent).toBe(0);
    vi.stubGlobal("confirm", () => true);
    click("commercialSaved");
    await vi.waitFor(() => expect(root.textContent).toContain("commercialRemove"));
    click("commercialRemove");
    await vi.waitFor(() => expect(root.querySelector("pre").textContent).toBe(""));
    expect(s.get("SELECT count(*) n FROM ai_saved_result").n).toBe(0);
    expect(s.active("a").spent).toBe(8);
  } finally {
    s.db.close();
  }
});

it("parallel mode requires an explicit selection and waits for five reviews before synthesis", async () => {
  document.body.innerHTML = html.split("<body>")[1].split("</body>")[0];
  const calls = [];
  const panel = workPanel({
    api: async (_, request) => {
      calls.push(request);
      return request.step === 0
        ? {
            steps: 5,
            reviews: ["chief", "salesDesk", "finance", "growth", "operations"].map((role) => ({
              role,
              reply: "Review " + role,
            })),
            cost: 20,
            pending: 0,
            continuation: "next",
          }
        : { done: true, steps: 6, role: "coordinator", reply: "Final report", pending: 0, cost: 24 };
    },
    usd,
    refresh: allow,
    bind(e, fn, type = "click") {
      e.addEventListener(type, (event) => {
        event.preventDefault();
        void fn();
      });
    },
  });
  const render = (concurrency) =>
    panel({ state: "active", period: { id: "one", concurrency }, models: ["demo"] });
  render(1);
  const form = el("work");
  form.elements.kind.value = "team";
  form.elements.kind.dispatchEvent(new Event("change"));
  expect(el("parallelOption").hidden).toBe(true);
  render(5);
  expect(el("parallelOption").hidden).toBe(false);
  expect(form.elements.parallel.checked).toBe(false);
  form.elements.parallel.click();
  expect(form.elements.saveProgress.disabled).toBe(true);
  expect(form.elements.budget.value).toBe("0.05");
  expect(form.elements.budget.min).toBe("0.1");
  form.elements.budget.value = "0.1";
  form.elements.text.value = "Review the launch";
  form.dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() => expect(el("workLog").textContent).toContain("Final report"));
  expect(calls.map((r) => r.step)).toEqual([0, 5]);
  expect(calls[0].parallel).toBe(true);
  expect(calls[1].continuation).toBe("next");
  expect(el("workLog").textContent).toContain("Review operations");
  expect(el("workLog").textContent).not.toContain("undefined");
});
