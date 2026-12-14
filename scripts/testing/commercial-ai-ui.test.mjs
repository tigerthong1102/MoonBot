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
  form.elements.text.value = "customer";
  form.dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() => expect(requests[1]?.view).toBe("initial"));
  document.querySelector("#refresh").click();
  await vi.waitFor(() => expect(document.querySelector("#member").hidden).toBe(true));
  release();
  await vi.waitFor(() => expect(form.querySelector("button").disabled).toBe(false));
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
it("coordinates six steps with a single task budget and clears plaintext on account change", async () => {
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
  form.elements.kind.value = "team";
  form.elements.text.value = "brief";
  form.dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() => expect(document.querySelector("#workLog").textContent).toContain("private 5"));
  expect(work).toHaveLength(6);
  expect(new Set(work.map((w) => w.task)).size).toBe(1);
  expect(work[5]).toMatchObject({ continuation: "next-4", period: "p1", budget: 50000 });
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
