// @vitest-environment happy-dom
import { afterEach, it, expect, vi } from "vitest";
import html from "../../apps/ai-pilot/commercial/index.html?raw";
import { inferenceFixture } from "../../apps/ai-pilot/commercial/inference-fixture.mjs";
import { consumption } from "../../apps/ai-pilot/commercial/consumption.mjs";
import { workPanel } from "../../apps/ai-pilot/commercial/work-ui.js";
import { commercialUsage } from "../../apps/ai-pilot/mobile-commercial-ui.js";
import { mobileWork } from "../../apps/ai-pilot/mobile-work.js";

const el = (id) => document.getElementById(id);
const allow = async () => {};
const usd = String;
function setup(stepGate) {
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
    const run = () => ai.work("a", body, allow);
    return body.operation === "step" && stepGate ? stepGate(run) : run();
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
  for (const id of mobile.usage("a").models) model.append(new Option(id, id));
  function phone() {
    mobileWork(root, mobile.usage("a"), controls, model);
  }
  const click = (label) => [...root.querySelectorAll("button")].find((b) => b.textContent === label).click();
  return { s, calls, phone, panel, show, jobs, click, root, session, mobile, controls };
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
    expect(form.elements.model.value).toBe("");
    form.elements.model.value = s.catalog.read().plans[0].models[0];
    form.elements.saveProgress.checked = true;
    form.elements.text.value = "test task";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(el("workLog").textContent).toContain("test task"));
    expect(jobs[0].saveProgress).toBe(true);
    expect(jobs[0].budget).toBeNull();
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
    expect(calls[1].body.model).toBe(calls[0].body.model);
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

it("preserves displaced drafts in both clients and clears navigation on sign out", async () => {
  const { s, calls, phone, panel, show, root, click } = setup();
  try {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    const form = el("work");
    form.elements.model.value = s.catalog.read().plans[0].models[0];
    form.elements.saveProgress.checked = true;
    form.elements.text.value = "saved question";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(el("workLog").textContent).toContain("saved question"));
    panel();
    show();
    form.elements.text.value = "private unsent";
    el("savedRefresh").click();
    await vi.waitFor(() => expect(el("savedJobs").querySelector("button")).toBeTruthy());
    el("savedJobs").querySelector("button").click();
    await vi.waitFor(() => expect(el("workLog").textContent).toContain("saved question"));
    el("backWork").click();
    expect(form.elements.text.value).toBe("private unsent");
    expect(form.elements.saveProgress.checked).toBe(false);
    el("backWork").click();
    expect(el("workLog").textContent).toContain("saved question");
    panel();
    show();
    expect(el("backWork").hidden).toBe(true);
    el("backWork").click();
    expect(form.elements.text.value).toBe("");
    phone();
    const draft = root.querySelector("textarea");
    draft.value = "mobile unsent";
    draft.dispatchEvent(new Event("input"));
    click("commercialSaved");
    await vi.waitFor(() => expect(root.textContent).toContain("commercialOpen"));
    click("commercialOpen");
    await vi.waitFor(() => expect(root.querySelector("pre").textContent).toContain("saved question"));
    click("commercialBack");
    expect(draft.value).toBe("mobile unsent");
    expect(confirm).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
  } finally {
    s.db.close();
  }
});

it("reopens paid controls when a saved task returns updated headroom without touching unrelated controls", async () => {
  const { s, calls, root, click, mobile, controls } = setup();
  try {
    const form = el("work");
    form.elements.saveProgress.checked = true;
    expect(form.elements.model.value).toBe("");
    form.elements.model.value = s.catalog.read().plans[0].models[0];
    form.elements.text.value = "saved request";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(el("workLog").textContent).toContain("saved request"));
    const usage = mobile.usage("a");
    expect(usage.spendable).toBeGreaterThan(0);
    commercialUsage(root, { ...usage, spendable: 0 }, controls);
    const unrelated = document.createElement("button");
    root.append(unrelated);
    expect(root.querySelector("textarea")).toBeNull();
    click("commercialSaved");
    await vi.waitFor(() => expect(root.textContent).toContain("commercialOpen"));
    click("commercialOpen");
    await vi.waitFor(() => expect(root.querySelector("details textarea")).toBeTruthy());
    expect(root.querySelectorAll("details")).toHaveLength(1);
    expect(root.querySelector("pre").textContent).toContain("saved request");
    expect(root.contains(unrelated)).toBe(true);
    expect(calls).toHaveLength(1);
  } finally {
    s.db.close();
  }
});

it.each(["limit", "no routes"])("opens saved results on a fresh mobile session after spending stops (%s)", async reason => {
  const { s, calls, root, click, mobile, controls } = setup();
  try {
    const form = el("work");
    form.elements.model.value = s.catalog.read().plans[0].models[0];
    form.elements.saveProgress.checked = true;
    form.elements.text.value = "readable";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(el("workLog").textContent).toContain("readable"));
    const g = s.active("a");
    if (reason === "no routes") s.availableModels = () => [];
    else s.run("UPDATE ai_periods SET ceiling=? WHERE grantId=?", g.spent, g.id);
    const usage = mobile.usage("a");
    expect(usage.spendable).toBe(0);
    commercialUsage(root, usage, controls);
    click("commercialSaved");
    await vi.waitFor(() => expect(root.textContent).toContain("commercialOpen"));
    click("commercialOpen");
    await vi.waitFor(() => expect(root.querySelector("pre").textContent).toContain("readable"));
    expect([...root.querySelectorAll("button")].find((b) => b.textContent === "send").disabled).toBe(true);
    expect(calls).toHaveLength(1);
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
  expect(form.elements.budget.value).toBe("");
  expect(form.elements.budget.required).toBe(false);
  expect(form.elements.budget.min).toBe("0.1");
  form.elements.budget.value = "0.1";
  form.elements.text.value = "Review the launch";
  expect(form.elements.model.value).toBe("");
  form.dispatchEvent(new Event("submit", { cancelable: true }));
  expect(calls).toHaveLength(0);
  form.elements.model.value = "demo";
  form.dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() => expect(el("workLog").textContent).toContain("Final report"));
  expect(calls.map((r) => r.step)).toEqual([0, 5]);
  expect(calls.map(r => r.budget)).toEqual([100000, 100000]);
  expect(calls[0].parallel).toBe(true);
  expect(calls[1].continuation).toBe("next");
  expect(el("workLog").textContent).toContain("Review operations");
  expect(el("workLog").textContent).not.toContain("undefined");
});

function compareForm() {
  const workers = [];
  const revoke = vi.fn();
  vi.stubGlobal("Worker", class {
    terminate = vi.fn();
    postMessage = vi.fn();
    constructor() { workers.push(this); }
  });
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:local-report");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(revoke);
  const form = el("work");
  const { kind, book, text, shareSummary, against } = form.elements;
  form.elements.model.value = Array.from(form.elements.model.options).filter(o => o.value && !o.disabled).at(-1).value;
  kind.value = "compare";
  kind.dispatchEvent(new Event("change"));
  text.value = "Tôi nên kiểm tra gì?";
  const choose = (arrayBuffer = async () => new ArrayBuffer(10)) => {
    Object.defineProperty(book, "files", {
      configurable: true,
      value: [{ size: 10, name: "private.xlsx", arrayBuffer }],
    });
    return book.onchange();
  };
  const submit = () => form.dispatchEvent(new Event("submit", { cancelable: true }));
  const summary = "3 dòng · 2 dòng lệch\nTổng A = 30 · Tổng B = 30";
  const finish = (worker) => worker.onmessage({ data: { summary, report: "private-rows" } });
  const consent = () => {
    shareSummary.checked = true;
    shareSummary.dispatchEvent(new Event("change"));
  };
  return { workers, revoke, choose, submit, finish, consent, summary, shareSummary, text, against };
}

it("keeps the detailed Excel report local, then bills only approved questions on one chat task", async () => {
  const { s, calls, jobs, panel } = setup();
  try {
    const x = compareForm();
    await x.choose();
    x.finish(x.workers[0]);
    expect(el("compareDownload").getAttribute("href")).toBe("blob:local-report");
    expect(el("comparePreview").textContent).toBe(x.summary);
    expect(el("runWork").disabled).toBe(true);
    x.submit();
    expect(jobs).toHaveLength(0);
    x.consent();
    const question = x.text.value;
    x.text.value = "ế".repeat(2500);
    x.submit();
    expect(jobs).toHaveLength(0);
    expect(el("workStatus").textContent).toContain("6.000 byte");
    expect(el("work").elements.kind.disabled).toBe(false);
    x.text.value = question;
    x.submit();
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(jobs[0].text).toBe(x.summary + "\n\n" + question);
    expect(jobs[0].kind).toBe("chat");
    expect(jobs[0].saveProgress).toBe(false);
    expect(x.text.readOnly).toBe(false);
    x.text.value = "Đưa ra thứ tự ưu tiên.";
    x.submit();
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(jobs[1].task).toBe(jobs[0].task);
    expect(jobs[1].text).toBe("Đưa ra thứ tự ưu tiên.");
    expect(calls[1].body.messages[1].content).toBe(jobs[0].text);
    expect(JSON.stringify(jobs)).not.toMatch(/private|local-report|arrayBuffer/);
    expect(s.active("a").spent).toBe(8);
    expect(s.active("b").spent).toBe(0);
    panel();
    expect(x.revoke).toHaveBeenCalledWith("blob:local-report");
    expect(el("compareDownload").hasAttribute("href")).toBe(false);
    expect(el("comparePreview").textContent).toBe("");
    expect(el("workLog").textContent).toBe("");
  } finally {
    s.db.close();
  }
});

it("invalidates stale reads and consent on edits, new files, and session changes", async () => {
  const { s, jobs, panel, show } = setup();
  try {
    const x = compareForm();
    let release;
    const late = x.choose(() => new Promise((resolve) => { release = resolve; }));
    await x.choose();
    release(new ArrayBuffer(10));
    await late;
    expect(x.workers).toHaveLength(1);
    x.finish(x.workers[0]);
    x.consent();
    x.against.value = "C";
    x.against.dispatchEvent(new Event("input"));
    expect(el("comparePreview").textContent).toBe("");
    expect(x.shareSummary.checked).toBe(false);
    expect(x.text.value).toBe("Tôi nên kiểm tra gì?");
    x.submit();
    await x.choose();
    await x.choose();
    x.finish(x.workers[1]);
    expect(el("compareDownload").hasAttribute("href")).toBe(false);
    panel();
    x.finish(x.workers[2]);
    expect(el("comparePreview").textContent).toBe("");
    expect(el("workspace").hidden).toBe(true);
    expect(el("runWork").disabled).toBe(true);
    x.submit();
    expect(jobs).toHaveLength(0);
    show();
    expect(el("comparePreview").textContent).toBe("");
    const { model } = el("work").elements;
    expect(model.value).toBe("");
    expect(el("runWork").disabled).toBe(true);
    model.value = s.catalog.read().plans[0].models[0];
    model.dispatchEvent(new Event("change"));
    expect(el("runWork").disabled).toBe(false);
    expect(jobs).toHaveLength(0);
  } finally {
    s.db.close();
  }
});

it("returns to the selected column pair without keeping a workbook or permission across drafts", async () => {
  const { s, panel, show, jobs } = setup();
  try {
    const form = el("work");
    form.elements.model.value = s.catalog.read().plans[0].models[0];
    form.elements.text.value = "saved question";
    form.elements.saveProgress.checked = true;
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(el("workLog").textContent).toContain("saved question"));
    panel();
    show();
    const x = compareForm();
    x.against.value = "C";
    x.text.value = "";
    await x.choose();
    x.finish(x.workers[0]);
    x.consent();
    expect(el("newWork").hidden).toBe(false);
    el("savedRefresh").click();
    await vi.waitFor(() => expect(el("savedJobs").querySelector("button")).toBeTruthy());
    el("savedJobs").querySelector("button").click();
    await vi.waitFor(() => expect(el("workLog").textContent).toContain("saved question"));
    el("backWork").click();
    expect(form.elements.kind.value).toBe("compare");
    expect(x.against.value).toBe("C");
    expect(el("workStatus").textContent).toContain("Chọn lại tệp");
    expect(el("compareDownload").hasAttribute("href")).toBe(false);
    expect(x.shareSummary.checked).toBe(false);
    expect(el("runWork").disabled).toBe(true);
    expect(jobs.filter((j) => j.operation === "step")).toHaveLength(1);
  } finally {
    s.db.close();
  }
});

it.each(["completed", "stopped"])("keeps checking a %s saved job until the final hold clears without sending another step", async state => {
  const { s, root, controls, click, mobile } = setup();
  const usage = mobile.usage("a");
  const held = { ...usage, pending: 100, spendable: 0 };
  const job = {task:"sample", kind:"sheet", budget:50000, steps:2, cost:10, pending:100, stopped:false, expires:usage.end};
  const operations = [];
  controls.api = async (path, {operation}) => {
    operations.push(operation);
    if (operation === "recent") return Response.json({commercial:held,jobs:[job]});
    if (operation === "restore") return Response.json({...job, commercial:held, done:state === "completed",
      log:[{question:"saved",role:"review",model:usage.models[0],reply:"finished"}]});
    if (operation === "stop") return Response.json({...job,commercial:held,stopped:true});
    if (operation === "status") return Response.json({...job,commercial:usage,pending:0,stopped:state === "stopped"});
    throw Error("Unexpected paid operation");
  };
  try {
    commercialUsage(root, held, controls);
    click("commercialSaved");
    await vi.waitFor(() => expect(root.textContent).toContain("commercialOpen"));
    vi.useFakeTimers();
    const action = label => [...root.querySelectorAll("button")].find(b => b.textContent === label).onclick();
    await action("commercialOpen");
    if (state === "stopped") {
      await action("commercialSaved");
      await action("commercialStop");
    }
    expect(root.querySelector("textarea")).toBeNull();
    await vi.advanceTimersByTimeAsync(6200);
    expect(operations).toEqual(state === "completed" ? ["recent","restore","status"] : ["recent","restore","recent","stop","status"]);
    expect(root.querySelector("textarea")).toBeTruthy();
    expect(root.querySelector("details button").disabled).toBe(true);
    expect(root.querySelector("pre").textContent).toContain("finished");
    expect(controls.session.work.done).toBe(true);
  } finally {
    vi.useRealTimers();
    s.db.close();
  }
});

it("allows web recovery, export and deletion without a routable model and prevents paid dispatch", async () => {
  const { s, calls, jobs, panel } = setup();
  try {
    const form = el("work");
    form.elements.model.value = s.catalog.read().plans[0].models[0];
    form.elements.saveProgress.checked = true;
    form.elements.text.value = "recover offline";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(el("workLog").textContent).toContain("recover offline"));
    panel();
    const period = s.active("a");
    s.availableModels = () => [];
    panel({ state:"active", period, models:[] });
    expect(el("workspace").hidden).toBe(false);
    expect(el("savedPanel").hidden).toBe(false);
    expect(el("runWork").disabled).toBe(true);
    el("savedRefresh").click();
    await vi.waitFor(() => expect(el("savedJobs").querySelector("button")).toBeTruthy());
    el("savedJobs").querySelector("button").click();
    await vi.waitFor(() => expect(el("workLog").textContent).toContain("recover offline"));
    expect(el("saveWork").hidden).toBe(false);
    form.elements.text.value = "do not send";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(jobs.filter(x => x.operation === "step")).toHaveLength(1);
    vi.stubGlobal("confirm", () => true);
    el("savedRefresh").click();
    await vi.waitFor(() => expect(el("savedJobs").querySelector("button")).toBeTruthy());
    [...el("savedJobs").querySelectorAll("button")].at(-1).click();
    await vi.waitFor(() => expect(s.get("SELECT count(*) n FROM ai_saved_result").n).toBe(0));
    expect(calls).toHaveLength(1);
    panel({state:"active",period:{...period, frozen:true},models:[]});
    expect(el("workspace").hidden).toBe(true);
  } finally {
    s.db.close();
  }
});

it("requires a new model choice after restoring an unavailable selection or returning to it", async () => {
  const { s, calls, panel } = setup();
  try {
    const form = el("work");
    const { model, saveProgress, text } = form.elements;
    const [saved, replacement] = s.catalog.read().plans[0].models;
    const period = { id: s.active("a").id };
    model.value = saved;
    saveProgress.checked = true;
    text.value = "first question";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(el("workLog").textContent).toContain("first question"));
    panel();
    model.replaceChildren();
    panel({ state: "active", period, models: [replacement] });
    model.value = replacement;
    text.value = "unrelated draft";
    el("savedRefresh").click();
    await vi.waitFor(() => expect(el("savedJobs").querySelector("button")).toBeTruthy());
    el("savedJobs").querySelector("button").click();
    await vi.waitFor(() => expect(el("workLog").textContent).toContain("first question"));
    expect(model.value).toBe("");
    expect(el("runWork").disabled).toBe(true);
    text.value = "do not charge";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    el("backWork").click();
    expect(model.value).toBe(replacement);
    expect(text.value).toBe("unrelated draft");
    panel({ state: "active", period, models: [saved] });
    el("backWork").click();
    el("backWork").click();
    expect(model.value).toBe("");
    expect(el("runWork").disabled).toBe(true);
    expect(calls).toHaveLength(1);
  } finally {
    s.db.close();
  }
});

it("does not charge the only remaining phone model when opening work from a removed model", async () => {
  const { s, calls, root, click, mobile, controls, session } = setup();
  try {
    const form = el("work");
    const [saved, replacement] = s.catalog.read().plans[0].models;
    form.elements.model.value = saved;
    form.elements.saveProgress.checked = true;
    form.elements.text.value = "first question";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(el("workLog").textContent).toContain("first question"));
    s.availableModels = () => [replacement];
    commercialUsage(root, mobile.usage("a"), controls);
    const model = root.querySelector("select");
    model.value = replacement;
    model.dispatchEvent(new Event("change"));
    const text = root.querySelector("details textarea");
    text.value = "other draft";
    text.dispatchEvent(new Event("input"));
    click("commercialSaved");
    await vi.waitFor(() => expect(root.textContent).toContain("commercialOpen"));
    click("commercialOpen");
    await vi.waitFor(() => expect(root.querySelector("pre").textContent).toContain("first question"));
    expect(model.value).toBe("");
    expect(session.model).toBe("");
    text.value = "not yet";
    text.dispatchEvent(new Event("input"));
    const send = [...root.querySelectorAll("details button")].find((b) => b.textContent === "send");
    expect(send.disabled).toBe(true);
    click("commercialBack");
    expect(model.value).toBe(replacement);
    expect(text.value).toBe("other draft");
    click("commercialBack");
    expect(model.value).toBe("");
    model.value = replacement;
    model.dispatchEvent(new Event("change"));
    expect(send.disabled).toBe(false);
    expect(calls).toHaveLength(1);
  } finally {
    s.db.close();
  }
});

it.each(["before reservation", "before response"])("persists a stop on the first saved step %s", async (timing) => {
  const gate = Promise.withResolvers();
  const paused = Promise.withResolvers();
  const { s, calls, jobs, mobile } = setup(async (run) => {
    if (timing === "before reservation") {
      paused.resolve();
      await gate.promise;
    }
    const result = await run();
    paused.resolve();
    await gate.promise;
    return result;
  });
  try {
    const form = el("work");
    form.elements.model.value = s.catalog.read().plans[0].models[0];
    form.elements.saveProgress.checked = true;
    form.elements.text.value = "first and only request";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await paused.promise;
    expect(el("stopWork").hidden).toBe(false);
    el("stopWork").click();
    gate.resolve();
    await vi.waitFor(() => expect(s.get("SELECT stopped FROM ai_work WHERE owner='a'")?.stopped).toBe(1));
    const { task, period, kind, budget } = jobs[0];
    const restored = await mobile.work("a", { account: "a", operation: "restore", task, period, kind, budget }, allow);
    expect(restored).toMatchObject({ stopped: true, done: true, steps: 1 });
    expect(restored.continuation).toBeUndefined();
    expect(jobs.filter((body) => body.operation === "step")).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(s.active("a").spent).toBe(4);
    expect(s.active("b").spent).toBe(0);
  } finally {
    gate.resolve();
    s.db.close();
  }
});

it("keeps localized file requirements visible for the prefilled spreadsheet column", () => {
  const { phone, root, s } = setup();
  try {
    phone();
    const mode = root.querySelector("select");
    const column = root.querySelector('input[aria-label="commercialColumn"]');
    const label = column.closest("label");
    expect(label.hidden).toBe(true);
    mode.value = "sheet";
    mode.dispatchEvent(new Event("change"));
    expect(label.hidden).toBe(false);
    expect(label.textContent).toBe("commercialColumn");
    expect(column.value).toBe("A");
    expect(column.dir).toBe("ltr");
    mode.value = "chat";
    mode.dispatchEvent(new Event("change"));
    expect(label.hidden).toBe(true);
  } finally {
    s.db.close();
  }
});
