// @vitest-environment happy-dom
import { mobileCatalog, renderMobilePage } from "../../apps/ai-pilot/mobile-catalog.mjs";
import html from "../../apps/ai-pilot/mobile.html?raw";
import { afterEach, expect, it, vi } from "vitest";

const el = id => document.getElementById(id);
const idle = () => vi.waitFor(() => expect(el("send").disabled).toBe(false));

function installOption() {
  vi.stubGlobal("Option", function Option(text, value) {
    const node = document.createElement("option");
    node.textContent = text;
    node.value = value;
    return node;
  });
}

async function open(path, connected, usage, failRefresh = false, waitForDraft, workResponse) {
  vi.resetModules();
  history.replaceState(null, "", path);
  document.documentElement.lang = "en";
  document.body.innerHTML = renderMobilePage(html, mobileCatalog("en")).split("<body>")[1].split('<script type="module"')[0];
  vi.stubGlobal("BroadcastChannel", undefined);
  installOption();
  const requests = [];
  vi.stubGlobal("fetch", async (url, init) => {
    if (url === "/mobile/account-usage" && usage) {
      if (failRefresh && requests.length) return Response.json({error:{code:"account_unavailable"}},{status:503});
      return Response.json(usage);
    }
    if(url==="/mobile/commercial-work" && usage?.commercial) {
      const data=JSON.parse(init.body);
      requests.push(data);
      if (workResponse) return workResponse(data);
      return Response.json({task:data.task,steps:data.step+1,reply:"turn-"+data.step,role:"assistant",continuation:"next",cost:4,pending:0,commercial:usage.commercial});
    }
    if (url === "/mobile/commercial-draft" && usage?.commercial) {
      const data=JSON.parse(init.body);
      requests.push(data);
      const snapshot = { ...usage.commercial, remaining: 900000 };
      await waitForDraft;
      return Response.json({id:data.id,reply:"example reply",commercial:snapshot});
    }
    if (url === "/mobile/provider/reconcile" && usage) {
      requests.push(JSON.parse(init.body));
      usage.byokReview = [];
      usage.byokPendingBeforeTodayUTC = 0;
      return Response.json({costMicros:30000});
    }
    if (url === "/mobile/provider/models") return Response.json({account:"fixture",payer:"personal",provider:"openrouter",
      models:[{model:"unpriced",unavailable:true},{model:"openai/gpt-6.3-astra",quote:"bound",maxPromptUsdPerMillion:8,maxOutputUsdPerMillion:40}]});
    if (url === "/mobile/threads") return Response.json({ account:"fixture", threads:[], provider:{ enabled:true, connected } });
    if (url === "/mobile/provider/complete") return Response.json({ error:{ code:"provider_denied" } }, { status:400 });
    if (url === "/mobile/provider/disconnect") { connected = false; return Response.json({ ok:true }); }
    if (url === "/mobile/send") {
      requests.push(JSON.parse(init.body));
      return new Response('{"state":"complete"}\n');
    }
    throw Error("Unexpected route " + url);
  });
  await import("../../apps/ai-pilot/mobile-ui.js");
  await vi.waitFor(() => expect(el("chat").hidden).toBe(false));
  await idle();
  return requests;
}

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/mobile");
});

it("stops account polling when the mobile page closes even if focus fires again", async () => {
  vi.useFakeTimers();
  try {
    await open("/mobile", false);
    const sync = vi.fn(async () => Response.json({ unchanged: true }));
    vi.stubGlobal("fetch", sync);
    await vi.advanceTimersByTimeAsync(4100);
    expect(sync.mock.calls.map(([url]) => url)).toEqual(["/mobile/sync"]);
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(8100);
    expect(sync).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("can send from the same page after a provider denies its callback", async () => {
  const sends = await open("/mobile/callback?error=access_denied", false);
  el("prompt").value = "hello";
  el("compose").dispatchEvent(new Event("submit", { cancelable:true }));
  await idle();
  expect(sends).toHaveLength(1);
  expect(sends[0]).toMatchObject({ thread:expect.stringMatching(/^[a-f0-9-]{36}$/), provider:"managed" });
});

it("stops chat refresh when the mobile page closes, including a late response and focus event", async () => {
  vi.useFakeTimers();
  try {
    await open("/mobile", true);
    const pending = Promise.withResolvers();
    const sync = vi.fn(() => pending.promise);
    vi.stubGlobal("fetch", sync);
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(1);
    expect(sync).toHaveBeenCalledTimes(1);
    expect(sync.mock.calls[0][0]).toBe("/mobile/sync");
    window.dispatchEvent(new Event("pagehide"));
    pending.resolve(Response.json({ unchanged:true }));
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(15000);
    expect(sync).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps the selected funding source when personal credit disconnects", async () => {
  await open("/mobile", true);
  el("provider").value = "openrouter";
  el("disconnectProvider").click();
  await idle();
  expect(el("provider").value).toBe("openrouter");
  expect(el("consent")).toBeNull();
  expect(el("billing").hidden).toBe(false);
});

it("shows earlier unresolved holds separately from today's personal usage", async () => {
  await open("/mobile",true,{available:0,byokTodayUTC:{settled:10000,pending:20000},byokPendingBeforeTodayUTC:220000});
  el("usage").open = true;
  await el("usage").ontoggle();
  expect(el("usageText").textContent).toContain("$0.01 / $0.02");
  expect(el("usageText").textContent).toContain("OpenRouter · Amounts still reserved for earlier days (UTC) · $0.22");
});

it("checks the selected personal cost only on request and refreshes the held amount", async () => {
  const requests = await open("/mobile",true,{available:0,byokTodayUTC:{settled:0,pending:0},
    byokPendingBeforeTodayUTC:50000,byokReview:[{id:"turn",created:0,model:"fixture/text",reserved:50000}]});
  el("usage").open = true;
  await vi.waitFor(() => expect(el("usageReview").querySelector("button")?.textContent).toContain("fixture/text"));
  expect(requests).toEqual([]);
  el("usageReview").querySelector("button").click();
  await vi.waitFor(() => expect(el("usageReceipt").textContent).toContain("$0.03"));
  expect(requests).toEqual([{id:"turn",account:"fixture"}]);
  expect(el("usageReview").children).toHaveLength(0);
  expect(el("usageText").textContent).not.toContain("$0.05");
});

it("keeps a confirmed receipt and clears stale balances when refresh fails", async () => {
  const requests = await open("/mobile",true,{available:100000,byokTodayUTC:{settled:0,pending:50000},
    byokReview:[{id:"turn",created:0,model:"fixture/text",reserved:50000}]},true);
  el("usage").open = true;
  await vi.waitFor(() => expect(el("usageText").textContent).toContain("$0.05"));
  el("usageReview").querySelector("button").click();
  await vi.waitFor(() => expect(el("usageReceipt").textContent).toContain("$0.03"));
  expect(el("status").textContent).not.toBe("");
  expect(el("usageText").textContent).toBe("");
  expect(el("usageReview").children).toHaveLength(0);
  expect(requests).toHaveLength(1);
});

function choosePaidModel(root, value = "fixture/text") {
  const select = root.querySelector("select");
  select.value = value;
  select.dispatchEvent(new Event("change"));
}

it("uses a paid reply explicitly without redirecting personal or pilot chat",async()=>{
  const requests=await open("/mobile",true,{available:0,byokTodayUTC:{settled:0,pending:0},
    commercial:{active:true,name:"StartupBot Plus",models:["fixture/text"],remaining:1000000,
      period:"p",end:Date.now()+10000,pending:0,allowance:10000000}});
  el("usage").open=true;
  await vi.waitFor(()=>expect(el("usageReview").querySelector("textarea")).toBeTruthy());
  const root=el("usageReview");
  expect(root.querySelector("a")).toBeNull();
  choosePaidModel(root);
  root.querySelector("textarea").value="Thanks";
  root.querySelector("button").click();
  await vi.waitFor(()=>expect(root.textContent).toContain("example reply"));
  expect(root.textContent).toContain("$0.90");
  expect(requests).toMatchObject([{period:"p",text:"Thanks",model:"fixture/text",account:"fixture"}]);
});

it.each([true,false])("preserves paid replies across panel toggles, reopen before response %s",async(early)=>{
  let release;
  const wait=new Promise(resolve=>{release=resolve});
  const requests=await open("/mobile",true,{available:0,byokTodayUTC:{settled:0,pending:0},
    commercial:{active:true,name:"Plus",models:["fixture/text"],remaining:1000000,
      period:"p",end:Date.now()+10000,pending:0,allowance:10000000}},false,wait);
  const root=el("usageReview");
  const show=async()=>{
    el("usage").open=true;
    await vi.waitFor(()=>expect(root.querySelector("textarea")).toBeTruthy());
  };
  await show();
  choosePaidModel(root);
  root.querySelector("textarea").value="Thanks";
  root.querySelector("button").click();
  el("usage").open=false;
  await vi.waitFor(()=>expect(root.children).toHaveLength(0));
  if(early){
    await show();
    expect(root.querySelector("button").disabled).toBe(true);
    root.querySelector("button").click();
  }
  release();
  if(!early)await show();
  await vi.waitFor(()=>expect(root.textContent).toContain("example reply"));
  expect(requests).toHaveLength(1);
  expect(root.querySelector("textarea").value).toBe("Thanks");
});

it("requires the selected personal model and sends its quote without changing payer",async()=>{
  const sends = await open("/mobile",true);
  el("provider").value = "openrouter";
  el("provider").dispatchEvent(new Event("change"));
  await vi.waitFor(() => expect(el("personalModel").options.length).toBe(3));
  expect(el("personalModel").options[1].disabled).toBe(true);
  el("prompt").value = "hello";
  el("compose").dispatchEvent(new Event("submit",{cancelable:true}));
  await idle();
  expect(sends).toHaveLength(0);
  el("findModel").value = "ASTRA";
  el("findModel").dispatchEvent(new Event("input"));
  expect(el("personalModel").options.length).toBe(2);
  el("personalModel").value = "openai/gpt-6.3-astra";
  el("personalModel").dispatchEvent(new Event("change"));
  el("compose").dispatchEvent(new Event("submit",{cancelable:true}));
  await idle();
  expect(sends[0]).toMatchObject({provider:"openrouter",model:"openai/gpt-6.3-astra",modelQuote:"bound"});
});

it("uses the plan for two explicit chat steps across usage panel reopens",async()=>{
 const requests=await open("/mobile",true,{available:0,byokTodayUTC:{settled:0,pending:0},
    commercial:{active:true,name:"Plus",models:["fixture/text"],remaining:1000000,
      period:"p",end:Date.now()+10000,pending:0,allowance:10000000}});
 const send=async n=>{
    el("usage").open=true;
    await vi.waitFor(()=>expect(el("usageReview").querySelector("details textarea")).toBeTruthy());
    if (!n) choosePaidModel(el("usageReview"));
    else expect(el("usageReview").querySelector("select").value).toBe("fixture/text");
    const box=el("usageReview").querySelector("details");
    box.open=true;
    const text=box.querySelector("textarea");
    text.value="brief "+n;
    text.dispatchEvent(new Event("input"));
    box.querySelector("button").click();
    await vi.waitFor(()=>expect(box.textContent).toContain("turn-"+n));
 };
 await send(0);
 el("usage").open=false;
 await vi.waitFor(()=>expect(el("usageReview").children).toHaveLength(0));
 await send(1);
 expect(requests).toHaveLength(2);
 expect(requests[1]).toMatchObject({task:requests[0].task,step:1,kind:"chat",account:"fixture",period:"p",continuation:"next"});
});

it.each([true,false])("keeps same-period results readable after exhaustion (active %s) and rejects oversized UTF-8",async active=>{
 const commercial={active:true,name:"Plus",models:["fixture/text"],remaining:1000000,
      period:"p",end:Date.now()+10000,pending:0,allowance:10000000};
 const requests=await open("/mobile",true,{available:0,byokTodayUTC:{settled:0,pending:0},commercial});
 el("usage").open=true;
 const root=el("usageReview");
 await vi.waitFor(()=>expect(root.querySelector("details textarea")).toBeTruthy());
 choosePaidModel(root);
 const box=root.querySelector("details");
 const field=box.querySelector("textarea"),send=box.querySelector("button");
 box.open=true;
 field.value="ế".repeat(2001);
 field.dispatchEvent(new Event("input"));
 expect(send.disabled).toBe(true);
 expect(box.textContent).toContain("UTF-8");
 send.click();
 expect(requests).toHaveLength(0);
 field.value="ế".repeat(2000);
 field.dispatchEvent(new Event("input"));
 send.click();
 await vi.waitFor(()=>expect(box.textContent).toContain("turn-0"));
 commercial.remaining=0;
 commercial.active=active;
 el("usage").open=false;
 await vi.waitFor(()=>expect(root.children).toHaveLength(0));
 el("usage").open=true;
 await vi.waitFor(()=>expect(root.querySelector("details")?.textContent).toContain("turn-0"));
 expect(root.querySelector("details button").disabled).toBe(true);
 expect(root.querySelector("details button:last-of-type").hidden).toBe(false);
 expect(requests).toHaveLength(1);
});
it("shows the full grant separately and does not offer a new paid request at the customer limit",async()=>{
 const requests=await open("/mobile",true,{available:0,byokTodayUTC:{settled:0,pending:0},
    commercial:{active:true,name:"Plus",models:["fixture/text"],remaining:9900000,spendable:0,
      period:"p",end:Date.now()+10000,pending:0,allowance:10000000}});
 el("usage").open=true;
 const root=el("usageReview");
 await vi.waitFor(()=>expect(root.textContent).toContain("Available now"));
 expect(root.textContent).toContain("$9.90");
 expect(root.textContent).toContain("$0.00");
 expect(root.querySelector("textarea")).toBeNull();
 expect(requests).toHaveLength(0);
});

it("requires an explicit choice, shows both rolling limits and never falls back when Luna is removed", async () => {
  const luna = "openai/gpt-6-luna";
  const other = "fixture/other";
  const commercial = {
    active: true, name: "Plus", models: [other, luna], remaining: 1000000,
    period: "p", end: Date.now() + 100000, pending: 0, allowance: 10000000,
    windows: [
      { hours: 5, limit: 500000, remaining: 400000, nextAt: Date.now() + 10000 },
      { hours: 168, limit: 2500000, remaining: 2000000, nextAt: null },
    ],
  };
  const requests = await open("/mobile", true, { available: 0, byokTodayUTC: { settled: 0, pending: 0 }, commercial });
  el("usage").open = true;
  const root = el("usageReview");
  await vi.waitFor(() => expect(root.querySelector("details textarea")).toBeTruthy());
  expect(root.textContent).toContain("5 hours");
  expect(root.textContent).toContain("7 days");
  expect(root.textContent).toContain("Next partial reset");
  const select = root.querySelector("select");
  const draft = root.querySelector("button");
  const step = root.querySelector("details button");
  const text = root.querySelector("details textarea");
  text.value = "Prepare a draft";
  text.dispatchEvent(new Event("input"));
  root.querySelector("textarea").value = "Summarize";
  expect(select.value).toBe("");
  expect(draft.disabled).toBe(true);
  expect(step.disabled).toBe(true);
  choosePaidModel(root, luna);
  expect(step.disabled).toBe(false);
  commercial.models = [other];
  draft.click();
  await vi.waitFor(() => expect(root.textContent).toContain("example reply"));
  expect(requests[0].model).toBe(luna);
  expect(select.value).toBe("");
  expect(draft.disabled).toBe(true);
  expect(step.disabled).toBe(true);
  step.click();
  expect(requests).toHaveLength(1);
});

it.each([false, true])("keeps both replies when a late draft needs a refresh, failure %s", async (failRefresh) => {
  let finish;
  const wait = new Promise((resolve) => { finish = resolve; });
  const luna = "openai/gpt-6-luna";
  const commercial = {
    active: true, name: "Plus", models: [luna], remaining: 1000000,
    period: "p", end: Date.now() + 100000, pending: 0, allowance: 10000000,
    windows: [{ hours: 5, limit: 500000, remaining: 500000, nextAt: null }],
  };
  const requests = await open("/mobile", true, { available: 0, byokTodayUTC: { settled: 0, pending: 0 }, commercial }, failRefresh, wait);
  el("usage").open = true;
  const root = el("usageReview");
  await vi.waitFor(() => expect(root.querySelector("details textarea")).toBeTruthy());
  choosePaidModel(root, luna);
  root.querySelector("textarea").value = "Draft";
  root.querySelector("button").click();
  await vi.waitFor(() => expect(requests).toHaveLength(1));
  commercial.models = ["fixture/other"];
  commercial.windows = [{ hours: 5, limit: 500000, remaining: 10000, nextAt: null }];
  const text = root.querySelector("details textarea");
  text.value = "Work";
  text.dispatchEvent(new Event("input"));
  root.querySelector("details button").click();
  await vi.waitFor(() => expect(root.textContent).toContain("turn-0"));
  expect(root.querySelector("select").value).toBe("");
  finish();
  await vi.waitFor(() => expect(root.textContent).toContain("example reply"));
  expect(root.textContent).toContain("turn-0");
  if (failRefresh) {
    await vi.waitFor(() => expect(el("status").textContent).not.toBe(""));
    expect(root.textContent).not.toContain("$0.50");
    expect(root.querySelector("select")).toBeNull();
    expect(root.querySelectorAll("button")).toHaveLength(1);
    expect(root.querySelector("button").textContent).toBe(mobileCatalog("en").messages.commercialSave);
    expect(requests).toHaveLength(2);
    return;
  }
  await vi.waitFor(() => expect(root.textContent).toContain("$0.01 / $0.50"));
  expect(root.querySelector("button").disabled).toBe(true);
  expect(root.querySelector("select").value).toBe("");
  expect(requests).toHaveLength(2);
  commercial.models = [luna];
  el("usage").open = false;
  await vi.waitFor(() => expect(root.children).toHaveLength(0));
  el("usage").open = true;
  await vi.waitFor(() => expect(root.querySelector("select")?.value).toBe(""));
  expect(root.querySelector("button").disabled).toBe(true);
});

it.each([
  [5001, undefined, 49, ""], [5000, undefined, 50, "50%"], [2000, null, 80, "80%"],
  [500, undefined, 95, "95%"], [0, 0, 100, "entire allowance"],
  [4000, 25, 60, "25%"], [500, 0, 95, ""], [500, 97, 95, "95%"],
  [1, undefined, 99, "95%"],
])("shows the period warning with remaining %s and threshold %s even while temporarily limited", async (remaining, noticeAt, percent, warning) => {
  const commercial = { period:"p", name:"Plus", active:true, models:["fixture/text"], end:Date.now()+60000,
    allowance:10000, pending:100, remaining, spendable:0, noticeAt };
  const requests = await open("/mobile",true,{ available:0, byokTodayUTC:{settled:0,pending:0}, commercial });
  el("usage").open = true;
  const root = el("usageReview");
  await vi.waitFor(() => expect(root.textContent).toContain("Used or reserved " + percent + "%"));
  if (warning === "") expect(root.textContent).not.toContain("Usage alert");
  else if (remaining === 0) expect(root.textContent).toContain(warning);
  else expect(root.textContent).toContain("Usage alert · " + warning);
  expect(root.querySelector("textarea")).toBeNull();
  expect(requests).toHaveLength(0);
});

it("replaces a custom warning in place when a new usage snapshot arrives", async () => {
  installOption();
  const { commercialUsage } = await import("../../apps/ai-pilot/mobile-commercial-ui.js");
  const root = document.createElement("div");
  const session = {};
  const messages = mobileCatalog("vi").messages;
  const usage = { period:"p", name:"Plus", active:true, models:["fixture/text"], end:Date.now()+60000,
    allowance:10000, pending:100, remaining:2000, noticeAt:25 };
  const api = vi.fn();
  commercialUsage(root, usage, { t: key=>messages[key], usd:String, current:()=>true,
    authorized:()=>true, api, locale:"vi", session });
  expect(root.textContent).toContain("Cảnh báo hạn mức · 25%");
  session.render({...usage,noticeAt:70});
  expect(root.textContent).not.toContain("25%");
  expect(root.textContent).toContain("Cảnh báo hạn mức · 70%");
  session.render({...usage,noticeAt:0});
  expect(root.textContent).not.toContain("Cảnh báo hạn mức");
  expect(api).not.toHaveBeenCalled();
});

it("refreshes overlapping usage snapshots even if the second request finishes last", async () => {
  const { beginUsage } = await import("../../apps/ai-pilot/mobile-work.js");
  const session = { render: vi.fn(), refresh: vi.fn() };
  const work = beginUsage(session);
  const draft = beginUsage(session);
  work({ models: ["openai/gpt-6-luna"], spendable: 0 });
  draft({ models: ["openai/gpt-6-luna"], spendable: 100 });
  expect(session.completed.spendable).toBe(0);
  expect(session.refresh).toHaveBeenCalledOnce();
});
async function openPendingWork(kind, statusResponse) {
  const commercial = {active:true, name:"Plus", models:["fixture/text"], remaining:1000000,
    period:"p", end:Date.now()+600000, pending:100, allowance:10000000};
  const requests = await open("/mobile", true, {available:0, byokTodayUTC:{settled:0,pending:0}, commercial},
    false, undefined, data => {
      if (data.operation === "status")
        return statusResponse({task:data.task, steps:1, stopped:false, cost:4, pending:0, commercial});
      return Response.json({task:data.task, steps:data.step+1, reply:"turn-"+data.step, role:"assistant",
        continuation:"sealed", cost:0, pending:data.step ? 0 : 50, commercial});
    });
  el("usage").open = true;
  const root = el("usageReview");
  await vi.waitFor(() => expect(root.querySelector("details textarea")).toBeTruthy());
  choosePaidModel(root);
  const box = root.querySelector("details");
  box.open = true;
  const mode = box.querySelector("select"), text = box.querySelector("textarea");
  mode.value = kind;
  mode.dispatchEvent(new Event("change"));
  text.value = "12";
  text.dispatchEvent(new Event("input"));
  return {root, requests, box, text, commercial, send:box.querySelector("button")};
}

it.each(["team", "sheet", "chat"])("waits for the current %s step to settle before another explicit send", async kind => {
  let checks = 0;
  const {requests, box, text, send} = await openPendingWork(kind, result => {
    checks++;
    if (checks === 1) return Response.json({error:{code:"account_unavailable"}}, {status:503});
    if (checks === 2) return Response.json({...result, task:"different-task"});
    return Response.json({...result, pending:checks === 3 ? 50 : 0});
  });
  vi.useFakeTimers();
  try {
    await send.onclick();
    expect(box.textContent).toContain("turn-0");
    if (kind === "chat") {
      text.value = "follow up";
      text.dispatchEvent(new Event("input"));
    }
    expect(send.disabled).toBe(true);
    await send.onclick();
    expect(requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(18000);
    expect(checks).toBe(3);
    expect(send.disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(6000);
    expect(send.disabled).toBe(false);
    expect(requests.map(r => r.operation)).toEqual(["step", "status", "status", "status", "status"]);
    for (const status of requests.slice(1)) {
      expect(status).toMatchObject({task:requests[0].task, kind, budget:null, period:"p", account:"fixture"});
      expect(status).not.toHaveProperty("text");
      expect(status).not.toHaveProperty("continuation");
    }
    await send.onclick();
    expect(requests.at(-1)).toMatchObject({operation:"step", task:requests[0].task, step:1, continuation:"sealed",
      text:kind === "chat" ? "follow up" : "12"});
    expect(box.textContent).toContain("turn-1");
  } finally {
    vi.useRealTimers();
  }
});

it.each([true, false])("only restores paid controls on reopen after settlement releases funds (released %s)", async released => {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const { root, requests, send, commercial } = await openPendingWork("team", async result => {
    await waiting;
    return Response.json({ ...result, commercial: { ...result.commercial, spendable: released ? 750000 : 0, pending: 0 } });
  });
  await send.onclick();
  el("usage").open = false;
  await vi.waitFor(() => expect(root.children).toHaveLength(0));
  commercial.spendable = 0;
  el("usage").open = true;
  await vi.waitFor(() => expect(requests.map(r => r.operation)).toEqual(["step", "status"]));
  const next = root.querySelector("details button");
  expect(next.disabled).toBe(true);
  next.click();
  expect(requests).toHaveLength(2);
  release();
  await vi.waitFor(() => expect(root.querySelector("details [role=status]").textContent.endsWith("$0.00")).toBe(true));
  await vi.waitFor(() => expect(next.disabled).toBe(!released));
  expect(root.textContent).toContain("turn-0");
  if (released) {
    expect(root.textContent).toContain("$0.75");
    expect(next.hidden).toBe(false);
    expect(root.querySelector("details textarea").hidden).toBe(false);
    expect(root.querySelectorAll("details button")[1].hidden).toBe(false);
    expect(requests).toHaveLength(2);
    await next.onclick();
    expect(requests[2]).toMatchObject({ task: requests[0].task, operation: "step", step: 1, continuation: "sealed", model: "fixture/text" });
  } else {
    next.click();
    expect(requests).toHaveLength(2);
  }
});

it.each(["before reopening", "during settlement"])("requires a fresh selection when the model is withdrawn %s", async when => {
  const { root, requests, send, commercial } = await openPendingWork("team", result =>
    Response.json({ ...result, commercial: { ...result.commercial, spendable: 500000, models: ["fixture/new"] } }),
  );
  await send.onclick();
  el("usage").open = false;
  await vi.waitFor(() => expect(root.children).toHaveLength(0));
  commercial.spendable = 0;
  if (when === "before reopening") commercial.models = ["fixture/new"];
  el("usage").open = true;
  await vi.waitFor(() => expect(root.textContent).toContain("$0.50"));
  const next = root.querySelector("details button"), model = root.querySelector("select");
  expect(next.disabled).toBe(true);
  expect(model.value).toBe("");
  model.value = "fixture/new";
  model.dispatchEvent(new Event("change"));
  expect(next.disabled).toBe(false);
  expect(requests.map(r => r.operation)).toEqual(["step", "status"]);
  await next.onclick();
  expect(requests[2]).toMatchObject({model:"fixture/new", task:requests[0].task, step:1});
});

it("rechecks pending work on reopen and ignores a late status after starting over", async () => {
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const {root, requests, box} = await openPendingWork("team", async result => {
    await wait;
    return Response.json({...result, stopped:true});
  });
  await box.querySelector("button").onclick();
  el("usage").open = false;
  await vi.waitFor(() => expect(root.children).toHaveLength(0));
  el("usage").open = true;
  await vi.waitFor(() => expect(requests.map(r => r.operation)).toEqual(["step", "status"]));
  const [send, reset] = root.querySelectorAll("details button");
  expect(send.disabled).toBe(true);
  reset.click();
  const fresh = root.querySelector("details textarea");
  fresh.value = "new brief";
  fresh.dispatchEvent(new Event("input"));
  release();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(send.disabled).toBe(false);
  expect(root.textContent).not.toContain("turn-0");
  expect(fresh.value).toBe("new brief");
  expect(requests).toHaveLength(2);
});

it("rechecks settlement when returning to a saved task without losing the displaced draft", async () => {
  const commercial = {active:true, name:"Plus", models:["fixture/text"], remaining:1000000,
    period:"p", end:Date.now()+600000, pending:100, allowance:10000000};
  const job = {task:"saved-task", kind:"team", budget:50000, steps:1, stopped:false, cost:0, pending:100,
    expires:commercial.end};
  const requests = await open("/mobile", true, {available:0, byokTodayUTC:{settled:0,pending:0}, commercial},
    false, undefined, data => {
      if (data.operation === "recent") return Response.json({commercial,jobs:[job]});
      if (data.operation === "restore") return Response.json({...job,commercial,done:false,
        continuation:"sealed",log:[{question:"saved",role:"review",model:"fixture/text",reply:"ok"}]});
      if (data.operation === "status") return Response.json({...job,commercial,pending:0,cost:4});
      throw Error("Unexpected paid step");
    });
  el("usage").open = true;
  const root = el("usageReview");
  await vi.waitFor(() => expect(root.querySelector("details textarea")).toBeTruthy());
  choosePaidModel(root);
  const box = root.querySelector("details");
  box.open = true;
  const text = box.querySelector("textarea");
  const [send,,,back,recent] = box.querySelectorAll("button");
  const limit = box.querySelector('input[type="number"]');
  expect(limit.value).toBe("");
  limit.value = "0.125";
  limit.dispatchEvent(new Event("input"));
  text.value = "draft";
  text.dispatchEvent(new Event("input"));
  await recent.onclick();
  vi.useFakeTimers();
  try {
    await box.querySelector("section button").onclick();
    expect(send.disabled).toBe(true);
    back.click();
    expect(text.value).toBe("draft");
    expect(limit.value).toBe("0.125");
    expect(send.disabled).toBe(false);
    back.click();
    await vi.advanceTimersByTimeAsync(6100);
    expect(send.disabled).toBe(false);
    expect(requests.map(x => x.operation)).toEqual(["recent","restore","status"]);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps the mobile limit optional and never interprets invalid amounts as a blank", async () => {
  const { box, requests, send } = await openPendingWork("chat", result => Response.json(result));
  const limit = box.querySelector('input[type="number"]');
  expect(limit.value).toBe("");
  for (const value of ["0", "-1", "0.0005", "0.1234"]) {
    limit.value = value;
    limit.dispatchEvent(new Event("input"));
    expect(send.disabled).toBe(true);
  }
  limit.value = "1.25";
  limit.dispatchEvent(new Event("input"));
  expect(send.disabled).toBe(false);
  await send.onclick();
  expect(requests[0].budget).toBe(1250000);
  expect(limit.disabled).toBe(true);
});
