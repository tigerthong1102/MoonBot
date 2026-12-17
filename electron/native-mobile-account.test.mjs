import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startMobileFixture } from "../scripts/testing/mobile-chat-fixture.mjs";
import { accountOrigin, nativeAccount } from "./native-mobile-account.mjs";

const origin = "https://mobile.example.test";
let f, app, loseResponse, requests, notify, authorized, openBrowser;
const email = "alice@example.test";
beforeEach(async () => {
  f = await startMobileFixture();
  f.grant("alice");
  loseResponse = false;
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
  expect((await app.run("read", { threadId: view.id })).messages.map((m) => m.text)).toEqual([
    "A synthetic test",
    "Xin chào",
  ]);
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
