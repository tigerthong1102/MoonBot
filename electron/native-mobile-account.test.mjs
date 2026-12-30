import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startMobileFixture } from "../scripts/testing/mobile-chat-fixture.mjs";
import { accountOrigin, nativeAccount } from "./native-mobile-account.mjs";

const origin = "https://mobile.example.test";
let f, app, loseResponse, requests, notify, authorized, openBrowser, issuerResponse;
const email = "alice@example.test";
beforeEach(async () => {
  f = await startMobileFixture({mobileReminderEditing:true});
  f.grant("alice");
  loseResponse = false;
  issuerResponse = undefined;
  requests = [];
  notify = vi.fn();
  openBrowser = vi.fn();
  app = nativeAccount(origin, notify, async (url, init) => {
    const path = new URL(url).pathname;
    expect(new URL(url).origin).toBe(origin);
    expect(init.redirect).toBe("error");
    expect(init.credentials).toBe("omit");
    const body = init.body && JSON.parse(init.body);
    requests.push({ path, body });
    if (path.startsWith("/mobile/")) {
      if (!path.endsWith("/issuer")) expect(init.headers.authorization).toBeUndefined();
      expect(body.client).toBe("companion");
    } else {
      authorized = init.headers.authorization;
      expect(authorized).toMatch(/^Bearer sb_mobile_/);
    }
    if (path === "/mobile/device/issuer" && issuerResponse) return issuerResponse;
    const reply = await fetch(f.url + url.slice(origin.length), init);
    if (loseResponse && path.endsWith("/scoped-messages")) {
      loseResponse = false;
      await reply.text();
      throw Error("fixture response lost");
    }
    return reply;
  }, openBrowser, f.settings.accountOrigin);
});
afterEach(async () => {
  app.dispose();
  await f.close();
});
async function login() {
  expect(await app.run("code", { email })).toEqual({ ok: true });
  expect(await app.run("login", { otp: "12345678", save: true })).toEqual({ ok: true });
  return app.run("read");
}
function message(view, text = "A synthetic test") {
  return { viewId: view.viewId, threadId: view.id, consent: true, text };
}

it.each([401, 404, 429, 503])("checks browser support without starting sign-in on HTTP %i", async status => {
  const http = vi.fn(async () => new Response(null, { status }));
  const client = nativeAccount(origin, notify, http, openBrowser);
  expect(await client.run("browserAvailable")).toEqual({ available: status === 429 || status === 503 });
  expect(http).toHaveBeenCalledTimes(1);
  expect(http).toHaveBeenCalledWith(origin + "/mobile/device/issuer", expect.objectContaining({
    body: JSON.stringify({ client: "companion" }), credentials: "omit", redirect: "error",
  }));
  expect(openBrowser).not.toHaveBeenCalled();
  client.dispose();
});

it("keeps a new session when a public issuer check finishes with a late 401", async () => {
  let finish;
  issuerResponse = new Promise(resolve => { finish = resolve; });
  const checking = app.run("browserAvailable");
  expect((await login()).threads).toBeDefined();
  finish(new Response(null, { status: 401 }));
  expect(await checking).toEqual({ available: false });
  expect((await app.run("read")).threads).toBeDefined();
});

it.each([
  [403, "browser_required", "browserRequired"],
  [403, "not_invited", "browserRequired"],
  [403, "origin_denied", "denied"],
  [401, "browser_required", "code"],
  [429, "browser_required", "quota"],
])("distinguishes a browser requirement from refused delivery (%i, %s)", async (status, error, expected) => {
  const http = vi.fn(async () => Response.json({ error, message: "browser_required" }, { status }));
  const client = nativeAccount(origin, notify, http, openBrowser);
  expect(await client.run("code", { email })).toEqual({ error: expected });
  expect(http).toHaveBeenCalledTimes(1);
  expect(openBrowser).not.toHaveBeenCalled();
  client.dispose();
});

it("offers browser sign-in only for the configured issuer on a successful reply", async () => {
  expect(await app.run("browserAvailable")).toEqual({ available: true });
  const client = nativeAccount(origin, notify, async () => Response.json({ issuer: "https://other.invalid" }), openBrowser);
  expect(await client.run("browserAvailable")).toEqual({ available: false });
  expect(openBrowser).not.toHaveBeenCalled();
  client.dispose();
});

it("exchanges only approved device grants and never sends credentials to the desktop renderer", async () => {
  const code = "12AB34CD56", secret = "b".repeat(64), token = randomUUID();
  let pending = true;
  f.tokens.set(token, { id:"alice", email, emailVerified:true });
  f.behavior.device = (path, body, init) => {
    expect(init.redirect).toBe("error");
    if (path.endsWith("/start")) {
      expect(body).toEqual({email});
      return Response.json({ code, secret, issuer: "https://attacker.test" });
    }
    expect(body).toEqual({code, secret});
    return pending ? Response.json({}, { status: 202 })
      : Response.json({ token: "raw" }, { headers: { "set-auth-token": token } });
  };
  expect(await app.run("device", { email })).toEqual({ code });
  expect(await app.run("browser")).toEqual({ ok:true });
  expect(openBrowser).toHaveBeenCalledWith(f.settings.accountOrigin + "/account#code=" + code);
  expect(await app.run("login", { save:false })).toEqual({ error:"invalid" });
  expect(await app.run("login", { save:true })).toEqual({ error:"devicePending" });
  pending = false;
  expect(await app.run("login", { save:true })).toEqual({ ok:true });
  expect(await app.run("security")).toEqual({ ok:true });
  expect(openBrowser).toHaveBeenLastCalledWith(f.settings.accountOrigin + "/account");
  expect((await app.run("read")).threads).toBeDefined();
});

it("keeps a temporary failure retryable and forgets terminal browser approvals", async () => {
  const code = "12AB34CD56", secret = "b".repeat(64);
  let status = 503;
  f.behavior.device = path => path.endsWith("/start") ? Response.json({ code, secret }) : new Response(null, {status});
  expect(await app.run("device", {email})).toEqual({ code });
  expect(await app.run("login", {save:true})).toEqual({ error:"unavailable" });
  expect(await app.run("browser")).toEqual({ ok:true });
  status = 410;
  expect(await app.run("login", {save:true})).toEqual({ error:"deviceExpired" });
  expect(await app.run("browser")).toEqual({ error:"invalid" });
  expect(await app.run("device", {email})).toEqual({ code });
});

it("rejects untrusted configuration and prevents sign-in without consent", async () => {
  for (const url of [
    "http://localhost",
    "https://user@host",
    "https://example.com/a",
    "https://a.openmausbot.com",
    "https://openmausbot.com.",
  ])
    expect(accountOrigin(url)).toBeNull();
  await app.run("code", { email });
  expect(await app.run("login", { otp: "12345678" })).toEqual({ error: "invalid" });
  expect(await app.run("send", {})).toEqual({ error: "invalid" });
  expect(requests.map((r) => r.path)).toEqual(["/mobile/code"]);
});

it("binds usage to authenticated history even before a thread is selected",async()=>{
  expect(await app.run("code", { email })).toEqual({ ok:true });
  expect(await app.run("login", { otp:"12345678", save:true })).toEqual({ ok:true });
  const first = await app.run("usage");
  expect(first.available).toBeGreaterThan(0);
  expect(requests.some(r => r.path === "/api/mobile-history")).toBe(true);
  expect(requests.some(r => r.path === "/api/bots")).toBe(false);
  const view = await app.run("read");
  expect(await app.run("usage", {viewId:view.viewId})).toEqual(first);
});

it("rejects another owner's totals on an account without threads",async()=>{
  const client = nativeAccount(origin, notify, async (url, init) => {
    if (url.endsWith("/api/account-usage")) return Response.json({
      account:"bob",unit:"microUSD",available:23,byokTodayUTC:{settled:0,pending:0},
    });
    return fetch(f.url + url.slice(origin.length), init);
  });
  try {
    await client.run("code", {email});
    expect(await client.run("login", {otp:"12345678",save:true})).toEqual({ok:true});
    expect(await client.run("usage", {account:"bob"})).toEqual({error:"invalid"});
  } finally {
    client.dispose();
  }
});

it("only returns the signed-in account's usage for a current desktop view",async()=>{
  expect((await app.run("usage",{})).error).toBeTruthy();
  const view = await login();
  expect((await app.run("usage",{viewId:randomUUID()})).error).toBeTruthy();
  const usage = await app.run("usage",{viewId:view.viewId,account:"another-owner"});
  expect(usage.breakdown).toMatchObject([{source:"wallet",models:[],tokens:0,cost:0}]);
  expect(usage.available).toBeGreaterThan(0);
  expect(usage).not.toHaveProperty("account");
  expect(JSON.stringify(usage)).not.toContain("sb_mobile_");
  expect(requests.filter(r=>r.path==="/api/account-usage")).toEqual([{path:"/api/account-usage",body:undefined}]);
  expect(f.generations).toEqual([]);
});

it("uses only account history and rejects unconfirmed, stale and concurrent sends", async () => {
  const view = await login();
  expect(view.messages).toEqual([]);
  expect(requests[1].body.desktopDrafts).toBe("deny");
  expect(JSON.stringify(view)).not.toMatch(/sb_mobile_|alice@|threadInstance/);
  for (const args of [{ consent: false }, { threadId: randomUUID() }, { viewId: randomUUID() }, { text: " " }])
    expect(await app.run("send", { ...message(view), ...args })).toEqual({ error: "invalid" });
  const operation = app.run("send", message(view));
  expect(await app.run("send", message(view))).toEqual({ error: "busy" });
  expect(await operation).toEqual({ ok: true });
  const current = await app.run("read", { threadId: view.id });
  expect(current.messages.map(m => m.text)).toEqual(["A synthetic test", "Xin chào"]);
  expect(current.messages[0].name).toBeUndefined();
  expect(current.messages[1].name).toBe("Ken");
  expect(current.threads.find(row => row.id === current.id)).toMatchObject({botName:"Ken",chief:true});
  expect(f.generations).toHaveLength(1);
});

it("rejects oversized UTF-8 before reserving a send and accepts an edit at the byte limit", async () => {
  const view = await login();
  const atLimit = "ế💡".repeat(1170) + "é";
  expect(Buffer.byteLength(atLimit)).toBe(8192);
  for (const text of ["é".repeat(4097), atLimit + "a", "a".repeat(8193)]) {
    expect(await app.run("send", message(view, text))).toEqual({ error: "tooLong" });
  }
  expect(requests.some((r) => r.path.endsWith("/scoped-messages"))).toBe(false);
  expect(f.generations).toHaveLength(0);
  expect(await app.run("send", message(view, atLimit))).toEqual({ ok: true });
  expect(f.generations).toHaveLength(1);
});

it("shows the same bare reply in a second native session without a second generation", async () => {
  const view = await login();
  const prompt = "What currency does that country use? One English word only.";
  Object.assign(f.behavior, { firstText: "Yen", lastText: "." });
  expect(await app.run("send", message(view, prompt))).toEqual({ ok: true });
  const current = await app.run("read", { threadId: view.id });
  expect(current.messages.map((m) => m.text)).toEqual([prompt, "Yen"]);
  app.dispose();
  const phone = nativeAccount(origin, notify, (url, init) => fetch(f.url + url.slice(origin.length), init));
  try {
    expect(await phone.run("code", { email })).toEqual({ ok: true });
    expect(await phone.run("login", { otp: "12345678", save: true })).toEqual({ ok: true });
    expect((await phone.run("read", { threadId: view.id })).messages).toEqual(current.messages);
    expect(f.generations).toHaveLength(1);
  } finally {
    phone.dispose();
  }
});

it("reuses the identical send ID after a lost receipt without a second generation", async () => {
  const view = await login();
  loseResponse = true;
  expect(await app.run("send", message(view))).toEqual({ error: "uncertain" });
  expect(await app.run("send", message(view, "different"))).toEqual({ error: "uncertain" });
  expect(await app.run("send", message(view))).toEqual({ ok: true });
  const sends = requests.filter((r) => r.path.endsWith("/scoped-messages"));
  expect(sends).toHaveLength(2);
  expect(sends[1].body).toEqual(sends[0].body);
  expect(f.generations).toHaveLength(1);
});

it("rejects a removed conversation and stops the client after revocation", async () => {
  const view = await login();
  const cookie = await f.login("alice");
  expect((await f.call("/delete", cookie, { account: "alice", thread: view.id })).ok).toBe(true);
  expect(await app.run("read", { threadId: view.id })).toEqual({ error: "removed" });
  expect(await app.run("send", message(view))).toEqual({ error: "invalid" });
  expect(f.generations).toHaveLength(0);
  const logout = await fetch(f.url + "/api/auth/logout", {
    method: "POST",
    headers: { authorization: authorized, "content-type": "application/json" },
    body: "{}",
  });
  expect(logout.ok).toBe(true);
  expect(await app.run("read")).toEqual({ error: "expired" });
  const count = requests.length;
  expect(await app.run("read")).toEqual({ error: "expired" });
  expect(requests).toHaveLength(count);
});

it("never authenticates against a mismatched native environment or retries on web", async () => {
  const http = vi.fn(async () =>
    Response.json({
      environment: { environmentId: "startupbot-mobile:https://other.test" },
      token: "sb_mobile_" + "a".repeat(43),
    }),
  );
  const client = nativeAccount(origin, notify, http);
  await client.run("code", { email });
  expect(await client.run("login", { otp: "12345678", save: true })).toEqual({ error: "invalid" });
  expect(await client.run("read")).toEqual({ error: "invalid" });
  expect(http).toHaveBeenCalledTimes(2);
  client.dispose();
});

it.each([
  ["managed_budget_exhausted", "budget"],
  ["The shared AI budget has reached its limit.", "budget"],
  ["This request would exceed the shared AI budget.", "budget"],
  ["account_rate_limit", "limit"],
  ["unknown limit", "quota"],
])("keeps the 429 meaning for %s", async (error, expected) => {
  const client = nativeAccount(origin, notify, async () => Response.json({ error }, { status: 429 }));
  try {
    expect(await client.run("code", { email })).toEqual({ error: expected });
  } finally {
    client.dispose();
  }
});

it("reports the shared allowance and rejects work before inference", async () => {
  const view = await login();
  f.config.managedLimits.dailyMicros = 1;
  f.save();
  expect(await app.run("send", message(view))).toEqual({ error: "budget" });
  expect(f.generations).toHaveLength(0);
  expect((await app.run("read")).messages).toEqual([]);
});

it("reconciles an ambiguous send from history without a resend", async () => {
  const view = await login();
  loseResponse = true;
  expect(await app.run("send", message(view))).toEqual({ error: "uncertain" });
  expect((await app.run("read")).delivered).toBe(true);
  expect((await app.run("read")).delivered).toBe(false);
  expect(f.generations).toHaveLength(1);
});

it("keeps new chats distinct and rejects commands from the previous view", async () => {
  const view = await login();
  expect(await app.run("create", { viewId: randomUUID() })).toEqual({ error: "invalid" });
  const next = await app.run("create", { viewId: view.viewId });
  expect(next.id).toBeTruthy();
  const chat = await app.run("read", { threadId: next.id });
  expect(chat.id).not.toBe(view.id);
  expect(chat.viewId).not.toBe(view.viewId);
  expect(await app.run("send", message(view))).toEqual({ error: "invalid" });
  expect(f.generations).toHaveLength(0);
});

it("uses only issued cursors even when live updates arrive between earlier pages", async () => {
  const view = await login();
  const add = f.ledger.db.prepare(
    "INSERT INTO mobile_turns(owner,thread,id,prompt,answer,state,created) VALUES (?,?,?,?,?,'complete',?)",
  );
  for (let n = 0; n < 57; n++) add.run("alice",view.id,randomUUID(),"Question "+n,"Reply "+n,n+1);
  const recent = await app.run("read");
  expect(recent.messages).toHaveLength(50);
  const previous = await app.run("read",{threadId:view.id,before:recent.before});
  expect(previous.messages).toHaveLength(50);
  await app.run("read");
  expect(await app.run("read",{threadId:view.id,before:randomUUID()})).toEqual({error:"invalid"});
  const oldest = await app.run("read",{threadId:view.id,before:previous.before});
  expect(oldest.before).toBeUndefined();
  const messages = [...oldest.messages,...previous.messages,...recent.messages];
  expect(new Set(messages.map(m=>m.id)).size).toBe(114);
  expect(messages[0].text).toBe("Question 0");
  expect(messages.at(-1).text).toBe("Reply 56");
});

it("refuses an HTTPS lookalike supplied by a gateway before opening the browser", async () => {
  const client = nativeAccount(origin, notify, async () => Response.json({
    issuer: f.settings.accountOrigin + ".example.org", code: "12AB34CD56", secret: "a".repeat(64),
  }), openBrowser, f.settings.accountOrigin);
  try {
    expect(await client.run("device", {email})).not.toHaveProperty("code");
    expect(await client.run("browser")).not.toEqual({ok:true});
    expect(openBrowser).not.toHaveBeenCalled();
  } finally {
    client.dispose();
  }
});

function controlledFeed(greet) {
  vi.useFakeTimers();
  const connections = [];
  const client = nativeAccount(origin, notify, async (url, {signal}) => {
    const path = new URL(url).pathname;
    if (path === "/mobile/code") return Response.json({});
    if (path === "/mobile/login") return Response.json({
      token: "sb_mobile_" + "t".repeat(43),
      environment: { environmentId: "startupbot-mobile:" + origin },
    });
    if (path !== "/api/events") throw Error("Unexpected route");
    return new Response(new ReadableStream({
      start(controller) {
        signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
        const write = text => controller.enqueue(new TextEncoder().encode(text));
        connections.push({signal,write});
        if (greet) write('data: {"kind":"hello"}\n\n');
      },
    }), { headers: {"content-type":"text/event-stream"} });
  });
  return { client, connections };
}

it("keeps a healthy account feed alive past four minutes, then recovers from silence without sending a message", async () => {
  const { client, connections } = controlledFeed(true);
  try {
    expect(await client.run("code", { email })).toEqual({ok:true});
    expect(await client.run("login", {otp:"12345678",save:true})).toEqual({ok:true});
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(15_000);
      connections[0].write(": keepalive\n\n");
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(connections).toHaveLength(1);
    expect(notify.mock.calls).toEqual([["refresh"]]);
    await vi.advanceTimersByTimeAsync(65_000);
    expect(connections[0].signal.aborted).toBe(true);
    expect(connections).toHaveLength(2);
    expect(notify.mock.calls).toEqual([["refresh"],["refresh"]]);
    client.dispose();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(connections).toHaveLength(2);
    expect(connections[1].signal.aborted).toBe(true);
  } finally {
    client.dispose();
    vi.useRealTimers();
  }
});

it("requests only snapshots when HTTPS buffers the greeting and stops on a late hello", async () => {
  const { client, connections } = controlledFeed(false);
  try {
    await client.run("code", { email });
    await client.run("login", { otp: "12345678", save: true });
    await vi.advanceTimersByTimeAsync(3_999);
    expect(notify).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(8_001);
    expect(notify.mock.calls).toEqual([["refresh"], ["refresh"]]);
    connections[0].write('data: {"kind":"hello"}\n\n');
    await vi.advanceTimersByTimeAsync(35_000);
    expect(notify.mock.calls).toEqual([["refresh"], ["refresh"], ["refresh"]]);
    expect(connections).toHaveLength(1);
    client.dispose();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(notify).toHaveBeenCalledTimes(3);
  } finally {
    client.dispose();
    vi.useRealTimers();
  }
});

async function secondClient() {
  const client = nativeAccount(origin, notify, (url, init) => fetch(f.url + url.slice(origin.length), init));
  expect(await client.run("code", {email})).toEqual({ok:true});
  expect(await client.run("login", {otp:"12345678",save:true})).toEqual({ok:true});
  return client;
}

it("shares conversation actions and model usage across two independent account sessions", async () => {
  f.config.mobileModels = [{model:"fixture/alternate",maxOutput:37,maxPromptUsdPerMillion:0.5,maxOutputUsdPerMillion:2}];
  f.save();
  Object.assign(f.behavior,{firstText:"Ott", lastText:"awa"});
  const initial = await login();
  const phone = await secondClient();
  try {
    const created = await app.run("create",{viewId:initial.viewId});
    const view = await app.run("read",{threadId:created.id});
    const task = (action, fields = {}) => app.run("task",{action,viewId:view.viewId,threadId:view.id,...fields});
    const model = "fixture/alternate";
    expect((await task("models")).models).toContain(model);
    expect(await task("model",{model})).toEqual({ok:true});
    expect(await task("pin",{pinned:true})).toEqual({ok:true});
    expect(await task("rename",{title:"Shared notes"})).toEqual({ok:true});
    const other = await phone.run("read");
    expect(other.id).toBe(view.id);
    expect(other.threads.find(t=>t.id===view.id)).toMatchObject({title:"Shared notes",model,pinned:true});
    expect(await phone.run("send",{...message(other,"Capital of Canada?"),model})).toEqual({ok:true});
    const synced = await app.run("read",{threadId:view.id});
    expect(synced.messages.at(-1).text).toBe("Ottawa");
    expect((await task("search",{query:"Canada"})).hits[0].threadId).toBe(view.id);
    expect((await task("transcript")).messages.map(m=>m.text)).toEqual(["Capital of Canada?","Ottawa"]);
    expect(await app.run("send",{...message(synced),model:"unlisted"})).toEqual({error:"invalid"});
    expect(await task("archive",{archived:true})).toEqual({ok:true});
    expect((await phone.run("read")).threads.find(t=>t.id===view.id)).toMatchObject({pinned:true,archived:true});
    expect(await task("select",{target:initial.id})).toEqual({id:initial.id});
    expect((await phone.run("read")).id).toBe(initial.id);
    expect(await task("remove",{confirm:true})).toEqual({id:initial.id});
    expect(await task("rename",{title:"Wrong target"})).toEqual({error:"invalid"});
    expect((await phone.run("read")).threads.map(t=>t.id)).toEqual([initial.id]);
    expect(f.generations).toHaveLength(1);
  } finally { phone.dispose(); }
});

it("requires a live conversation and exact operation before any mutation",async () => {
  const v = await login();
  const before = requests.length;
  for (const attempt of [
    {action:"remove",confirm:true}, {action:"remove"}, {action:"select",target:randomUUID()},
    {action:"stop",turnId:randomUUID()}, {action:"pin",pinned:1}, {action:"archive",archived:"yes"},
    {action:"rename",title:"wrong",viewId:randomUUID()}, {action:"rename",title:"stale",threadId:randomUUID()},
    {action:"model",model:""}, {action:"rename",title:" "}, {action:"unknown"},
  ]) expect(await app.run("task",{threadId:v.id,viewId:v.viewId,...attempt})).toEqual({error:"invalid"});
  expect(requests).toHaveLength(before);
});

it("updates the same reminder, rejects stale edits and enforces the account and schedule quote",async () => {
  await login();
  const phone = await secondClient();
  const plan = (op,body) => app.run("planner",{op,body});
  try {
    const id=randomUUID(), input={title:"Daily checklist",time:"08:45",timeZone:"UTC",id};
    const initial=await plan("reminders");
    expect(initial.canEdit).toBe(true);
    expect(await plan("reminders/create",{...input,revision:initial.revision,account:"wrong"}))
      .toMatchObject({reminders:[{id,title:input.title}]});
    const saved=await phone.run("planner",{op:"reminders"});
    expect(saved.reminders[0].id).toBe(id);
    const updated=await plan("reminders/update",{...input,title:"Updated",revision:saved.revision});
    expect(updated.reminders[0]).toMatchObject({id,title:"Updated",timeZone:"UTC"});
    expect(await phone.run("planner",{op:"reminders/update",body:{...input,title:"Late",revision:saved.revision}}))
      .toEqual({error:"reminders_changed"});
    expect((await plan("reminders/remove",{id,revision:updated.revision})).reminders).toEqual([]);
    expect(await plan("today",{since:Date.now()-60000})).toHaveProperty("lines");
    expect(await plan("account-deletion/start",{})).toEqual({error:"invalid"});
    const schedule={prompt:"Review these test notes",time:"12:45",timeZone:"UTC",runs:1};
    expect(await plan("ai-routines/quote",schedule)).toEqual({error:"invalid"});
    const quote=await plan("ai-routines/quote",{...schedule,afterLogout:true});
    expect(quote.model).toBe(f.config.model);
    const activation={...schedule,...quote,id:randomUUID()};
    expect(await plan("ai-routines/enable",activation)).toEqual({error:"invalid"});
    activation.consent="schedule-managed-ai-account";
    expect(await plan("ai-routines/enable",{...activation,totalMicros:quote.totalMicros+1})).toHaveProperty("error");
    expect((await plan("ai-routines/list")).schedules).toEqual([]);
    expect(await plan("ai-routines/enable",activation)).not.toHaveProperty("error");
    expect((await plan("ai-routines/receipt",{id:activation.id})).schedule.id).toBe(activation.id);
    const {schedules:[row]}=await phone.run("planner",{op:"ai-routines/list"});
    expect(row.prompt).toBe(schedule.prompt);
    expect(await plan("ai-routines/revoke",{id:row.id,version:row.version})).not.toHaveProperty("error");
    expect((await phone.run("planner",{op:"ai-routines/list"})).schedules.some(s=>s.active)).toBe(false);
    expect(f.generations).toHaveLength(0);
  } finally { phone.dispose(); }
});

it("stops the observed phone turn from desktop without affecting the next turn",async () => {
  const view=await login();
  const phone=await secondClient();
  const scope={viewId:view.viewId,threadId:view.id,action:"stop"};
  f.behavior.delay=5000;
  f.behavior.firstText="Processing";
  try {
    const pending=phone.run("send",message(await phone.run("read")));
    let active;
    await vi.waitFor(async()=>{
      active=(await app.run("read")).threads.find(r=>r.id===view.id);
      expect(active?.busy).toBe(true);
    },{timeout:3000});
    expect(await app.run("task",{...scope,turnId:randomUUID()})).toEqual({error:"invalid"});
    expect(await app.run("task",{...scope,turnId:active.turnId})).toEqual({ok:true});
    expect(await pending).toEqual({ok:true});
    expect((await app.run("read")).threads.find(t=>t.id===view.id).busy).toBe(false);
    expect(await app.run("task",{...scope,turnId:active.turnId})).toEqual({error:"invalid"});
    expect(f.generations).toHaveLength(1);
  } finally { phone.dispose(); }
});

it("lets a sending window stop its own turn and rejects a late interrupt on the next one", async () => {
  const view = await login();
  f.behavior.delay = 8000;
  f.behavior.firstText = "Processing";
  const scope = {viewId:view.viewId,threadId:view.id};
  const progress = async () => {
    let observed;
    await vi.waitFor(async () => {
      observed = await app.run("progress",scope);
      expect(observed.turnId).toBeTruthy();
    },{timeout:3000});
    return observed.turnId;
  };
  const stop = turnId => app.run("task",{...scope,action:"stop",turnId});
  const first = app.run("send",message(view,"First slow reply"));
  expect(await app.run("progress",{...scope,threadId:randomUUID()})).toEqual({error:"invalid"});
  const handle = await progress();
  expect(handle).not.toBe(requests.find(r=>r.path.endsWith("/scoped-messages")).body.sendId);
  expect(await app.run("create",scope)).toEqual({error:"busy"});
  expect(await stop(handle)).toEqual({ok:true});
  expect(await first).toEqual({ok:true});
  await app.run("read");
  const second = app.run("send",message(view,"Next slow reply"));
  const next = await progress();
  expect(next).not.toBe(handle);
  expect(await stop(handle)).toEqual({error:"invalid"});
  expect(await stop(next)).toEqual({ok:true});
  expect(await second).toEqual({ok:true});
  expect(requests.filter(r=>r.path.endsWith("/interrupt")).map(r=>r.body.turnId))
    .toEqual(requests.filter(r=>r.path.endsWith("/scoped-messages")).map(r=>r.body.sendId));
  expect(f.generations).toHaveLength(2);
});

it("requires native confirmation, binds history erasure to the viewed generation and does not replay it", async () => {
  const desktop = await login();
  const approve = vi.fn(async()=>false);
  let erased = 0;
  const client = nativeAccount(origin,notify,async (url,init)=>{
    const result = await fetch(f.url+url.slice(origin.length),init);
    if (url.endsWith("/api/mobile-history/erase")) {
      erased++;
      expect(JSON.parse(init.body).account).toBe("alice");
      expect(result.ok).toBe(true);
      await result.json();
      throw Error("Lost receipt");
    }
    return result;
  },openBrowser,f.settings.accountOrigin,approve);
  try {
    await client.run("code",{email});
    expect(await client.run("login",{otp:"12345678",save:true})).toEqual({ok:true});
    const view=await client.run("read");
    const args={viewId:view.viewId,threadId:view.id,confirm:true,account:"bob"};
    expect(await app.run("eraseHistory",{...args,viewId:desktop.viewId})).toEqual({error:"invalid"});
    expect(await client.run("eraseHistory",{...args,threadId:randomUUID()})).toEqual({error:"invalid"});
    expect(approve).not.toHaveBeenCalled();
    expect(await client.run("eraseHistory",args)).toEqual({cancelled:true});
    expect(erased).toBe(0);
    expect((await app.run("read")).id).toBe(desktop.id);
    approve.mockResolvedValue(true);
    expect(await client.run("eraseHistory",args)).toEqual({unconfirmed:true});
    const fresh=await client.run("read");
    expect(fresh.id).not.toBe(view.id);
    expect(fresh.viewId).not.toBe(view.viewId);
    expect(await client.run("eraseHistory",args)).toEqual({error:"invalid"});
    expect(await app.run("send",message(desktop))).toHaveProperty("error");
    expect(approve).toHaveBeenCalledTimes(2);
    expect(erased).toBe(1);
    expect(f.generations).toHaveLength(0);
  } finally {client.dispose();}
});

it("cancels scoped erasure if the window closes during confirmation", async () => {
  let release;
  const confirm = vi.fn(()=>new Promise(resolve=>{release=resolve;}));
  const client = nativeAccount(origin,notify,(url,init)=>fetch(f.url+url.slice(origin.length),init),openBrowser,f.settings.accountOrigin,confirm);
  const view=await login();
  await client.run("code",{email});
  await client.run("login",{otp:"12345678",save:true});
  const selected=await client.run("read");
  const deleting=client.run("eraseHistory",{viewId:selected.viewId,threadId:selected.id});
  await vi.waitFor(()=>expect(confirm).toHaveBeenCalledOnce());
  client.dispose();
  release(true);
  expect(await deleting).toEqual({error:"expired"});
  expect((await app.run("read")).id).toBe(view.id);
});

it("retires lost receipts on a confirmed history change and preserves current pending sends",async()=>{
  const confirm = vi.fn(async()=>true);
  let lost = true;
  const client = nativeAccount(origin,notify,async (url,init)=>{
    const response = await fetch(f.url+url.slice(origin.length),init);
    if (lost && url.endsWith("/scoped-messages")) {
      lost=false;
      expect(response.ok).toBe(true);
      await response.text();
      throw Error("Lost reply");
    }
    return response;
  },openBrowser,f.settings.accountOrigin,confirm);
  const erase = view => client.run("eraseHistory",{viewId:view.viewId,threadId:view.id});
  try {
    await client.run("code",{email});
    await client.run("login",{otp:"12345678",save:true});
    const original = await client.run("read");
    expect(await client.run("send",message(original))).toEqual({error:"uncertain"});
    const another = await client.run("create",{viewId:original.viewId});
    const sibling = await client.run("read",{threadId:another.id});
    expect(await erase(sibling)).toEqual({error:"conflict"});
    expect(confirm).not.toHaveBeenCalled();
    const cookie = await f.login("alice");
    const response = await f.call("/history/erase",cookie,{account:"alice",historyGeneration:0,confirm:"erase-standalone-history"});
    expect(response.status).toBe(200);
    expect(await client.run("read",{threadId:sibling.id})).toEqual({error:"removed"});
    const fresh = await client.run("read");
    expect(fresh.id).not.toBe(sibling.id);
    expect(await client.run("send",message(original))).toEqual({error:"invalid"});
    expect(await erase(fresh)).toEqual({erased:true});
    expect(confirm).toHaveBeenCalledOnce();
    expect(f.generations).toHaveLength(1);
    expect(fresh.validViews).toEqual([fresh.viewId]);
    expect(sibling.validViews).toContain(original.viewId);
  } finally {client.dispose();}
});

it.each([401, 404])("a device start failure (%i) is neither a bad OTP nor a removed chat", async status => {
  const http = vi.fn(async () => new Response(null, {status}));
  const client = nativeAccount(origin, notify, http, openBrowser);
  expect(await client.run("device", {email})).toEqual({error:"unavailable"});
  expect(http).toHaveBeenCalledTimes(1);
  expect(openBrowser).not.toHaveBeenCalled();
  client.dispose();
});

it("shows pending personal usage without exposing billing evidence to the renderer", async () => {
  const view = await login();
  const insert = f.ledger.db.prepare(`INSERT INTO mobile_byok_usage
    (owner,id,created,model,keyHash,reserved,provider,streamEvidence) VALUES (?,?,?,?,?,?,?,?)`);
  const evidence = JSON.stringify({schema:"openai-unverified-v3",project:"private",usage:{input:12,output:4}});
  for (const owner of ["alice","bob"]) {
    insert.run(owner,randomUUID(),0,"gpt-4o-mini","private",20122,"openai-direct",evidence);
  }
  const report = await app.run("usage",{viewId:view.viewId,account:"bob"});
  expect(report.openaiPending).toEqual([{model:"gpt-4o-mini",reserved:20122,input:12,output:4,tokens:16}]);
  expect(report.breakdown).toMatchObject([{source:"wallet",cost:0}]);
  expect(JSON.stringify(report)).not.toContain("private");
  expect(f.generations).toEqual([]);
});

it("reads history only while the same verified account is active", async () => {
  const { mobileTranscript } = await import("../apps/ai-pilot/account-transcript.mjs");
  const view = await login();
  expect(await app.run("send", message(view, "Mac history"))).toEqual({ ok: true });
  expect(mobileTranscript(f.ledger.db, "alice", {thread:view.id}).messages[0].text).toBe("Mac history");
  expect(mobileTranscript(f.ledger.db, "bob", {thread:view.id})).toBeNull();
  expect(mobileTranscript(f.ledger.db, "bob", {})).toEqual({threads:[]});
  f.settings.browserTranscripts = {read: vi.fn((owner, query) => {
    expect(owner).toBe("alice");
    expect(query).toEqual({});
    return {threads:[]};
  })};
  expect(await app.run("transcript", {})).toEqual({threads:[]});
  f.settings.browserTranscripts.read = () => {
    f.tokens.clear();
    return {threads:[{id:randomUUID(),title:"private",updated:1}]};
  };
  expect(await app.run("transcript", {})).toHaveProperty("error");
});

it("resumes web threads using only a validated reference, never a session or message", async () => {
  const thread=randomUUID();
  expect(await app.run("resumeTranscript",{thread})).toHaveProperty("error");
  await login();
  expect(await app.run("resumeTranscript",{thread:thread+"&next=other"})).toHaveProperty("error");
  expect(openBrowser).not.toHaveBeenCalled();
  expect(await app.run("resumeTranscript",{thread})).toEqual({ok:true});
  expect(openBrowser).toHaveBeenCalledWith("https://app.startupbot.ai/#conversation="+thread);
});

it("continues on the original native thread, once, under the same account and cursor", async () => {
  const {replyAccountTranscript}=await import("../apps/ai-pilot/account-reply.mjs");
  const {mobileTranscript}=await import("../apps/ai-pilot/account-transcript.mjs");
  const view=await login();
  expect(await app.run("send",message(view,"Mac history"))).toEqual({ok:true});
  const rows=()=>mobileTranscript(f.ledger.db,"alice",{thread:view.id}).messages;
  const sessions=()=>f.ledger.db.prepare("SELECT count(*) AS n FROM mobile_sessions").get().n;
  const before=sessions();
  f.settings.mobileAccountChat=true;
  const token=randomUUID();
  f.tokens.set(token,{id:"alice",email,emailVerified:true});
  const identity={account:"alice",email,token};
  const input={thread:view.id,id:randomUUID(),last:rows()[0].id,prompt:"Continue in browser",consent:true};
  const local=vi.fn(async r=>fetch(f.url+new URL(r.url).pathname,{method:r.method,headers:r.headers,body:await r.text()}));
  const send=(payload=input,who=identity)=>replyAccountTranscript(f.ledger,origin,local,who,payload);
  expect(await send({...input,consent:false})).toEqual({status:400});
  expect(await send(input,{...identity,account:"bob"})).toEqual({status:409});
  expect(local).not.toHaveBeenCalled();
  const generations=f.generations.length;
  let release;
  f.behavior.chatGate=new Promise(resolve=>{release=resolve;});
  const started=vi.fn();
  f.behavior.onProviderStream=started;
  const first=send();
  try {
    await vi.waitFor(()=>expect(started).toHaveBeenCalledOnce());
    expect(await send()).toEqual({status:503});
    expect(await send({...input,prompt:"changed"})).toEqual({status:409});
  } finally {
    release();
    expect(await first).toEqual({status:200});
  }
  expect(await send({...input,last:input.id})).toEqual({status:200});
  expect(f.generations).toHaveLength(generations+1);
  expect(rows().filter(r=>r.text===input.prompt)).toHaveLength(1);
  expect(await send()).toEqual({status:200});
  expect(await send({...input,id:randomUUID()})).toEqual({status:409});
  expect(await send({...input,prompt:"changed"})).toEqual({status:409});
  expect(local).toHaveBeenCalledTimes(2);
  expect(sessions()).toBe(before);
  expect((await app.run("read")).id).toBe(view.id);
});

it("acknowledges computer notices once and checks the last turn even during account login",async()=>{
  const {replyAccountTranscript}=await import("../apps/ai-pilot/account-reply.mjs");
  const view=await login();
  await app.run("send",message(view,"Native start"));
  f.settings.mobileAccountChat=true;
  const token=randomUUID();
  f.tokens.set(token,{id:"alice",email,emailVerified:true});
  const turns=()=>f.ledger.db.prepare("SELECT id,state FROM mobile_turns WHERE owner=? AND thread=? ORDER BY created,id").all("alice",view.id);
  const input={thread:view.id,id:randomUUID(),last:turns().at(-1).id,prompt:"Open Excel on my computer",consent:true};
  const send=(args=input,advance)=>replyAccountTranscript(f.ledger,origin,async r=>{
    expect(r.redirect).toBe("manual");
    const path=new URL(r.url).pathname;
    const response=await fetch(f.url+path,{method:r.method,headers:r.headers,body:await r.text()});
    if (path==="/mobile/login" && advance) await advance();
    return response;
  },{account:"alice",email,token},args);
  expect(await send()).toEqual({status:200});
  expect(await send()).toEqual({status:200});
  expect(turns().at(-1)).toEqual({id:input.id,state:"computer_needed"});
  const stale={...input,id:randomUUID(),last:input.id};
  expect(await send(stale,async()=>{
    expect(await send({...stale,id:randomUUID(),prompt:"From another device"})).toEqual({status:200});
  })).toEqual({status:409});
  expect(turns()).toHaveLength(3);
});
