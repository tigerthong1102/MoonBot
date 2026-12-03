import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createPersonalSessions, createRestoredPersonalSession } from "./personal.mjs";

const { Zalo, GroupMessage, UserMessage } = createRequire(import.meta.url)("zca-js");
const scope = [{ id: "20", type: "group" }, { id: "30", type: "direct" }];
const opts = { accountId: "10", conversations: scope };
function data(idTo, uidFrom) {
  return { msgId: "50", idTo, uidFrom, ts: "1795842000000", msgType: "webchat", content: "Báo giá căn hộ" };
}
function fixture(accountId = "10") {
  const listener = new EventEmitter();
  listener.start = (options) => { assert.deepEqual(options, { retryOnClose: false }); listener.emit("connected"); };
  listener.stop = () => listener.emit("closed");
  const states = [], messages = [], images = [];
  const callbacks = { onQr: (image) => images.push(image), onState: (s) => states.push(s), onMessage: (m) => messages.push(m) };
  const api = { getOwnId: () => accountId, listener };
  return { api, client: { loginQR: async () => api }, callbacks, messages, states, listener, images };
}

test("lab child has no network, write, subprocess, worker or addon permission", () => {
  for (const permission of ["net", "fs.write", "child", "worker", "addons"]) {
    assert.equal(process.permission.has(permission), false);
  }
  assert.equal(process.permission.has("fs.read", fileURLToPath(new URL("../../../package.json", import.meta.url))), false);
});

test("SDK QR flow uses offline transport; decline terminates without credentials, files or retry", async () => {
  const calls = [];
  const image = "iVBORw0KGgo=";
  const polyfill = async (url) => {
    const { hostname, pathname } = new URL(url);
    assert.equal(hostname, "id.zalo.me");
    calls.push(pathname);
    if (pathname === "/account") return new Response('https://stc-zlogin.zdn.vn/main-1.0.js');
    if (pathname.endsWith("/generate")) return Response.json({ data: { code: "fixture", token: "private-fixture", image } });
    if (pathname.endsWith("/waiting-scan")) return Response.json({ data: { avatar: "private-avatar", display_name: "private-name" } });
    if (pathname.endsWith("/waiting-confirm")) return Response.json({ error_code: -13 });
    if (pathname === "/account/logininfo" || pathname === "/account/verify-client") return Response.json({});
    throw new Error("Unexpected fixture request");
  };
  const client = new Zalo({ selfListen: true, logging: false, checkUpdate: false, polyfill });
  const f = fixture();
  const session = createPersonalSessions().begin({ ...opts, ...f.callbacks, client });
  await session.ready;
  assert.deepEqual(f.states, ["awaiting_qr", "awaiting_confirmation", "qr_declined"]);
  assert.deepEqual(f.images, [image]);
  assert.equal(calls.length, 6);
});

test("bound identity, explicit sender direction and conversation type gate each text", async () => {
  const f = fixture();
  const manager = createPersonalSessions();
  const session = manager.begin({ ...opts, ...f.callbacks, client: f.client });
  await session.ready;
  assert.throws(() => manager.begin({ ...opts, ...f.callbacks, client: f.client }), /listener_conflict/);
  const emit = (m) => f.listener.emit("message", m);
  emit(new GroupMessage("10", data("20", "30")));
  emit(new UserMessage("10", data("30", "0")));
  emit(new UserMessage("10", data("0", "30")));
  emit(new GroupMessage("10", data("30", "30")));
  emit(new UserMessage("10", data("0", "20")));
  emit(new GroupMessage("10", { ...data("20", "30"), content: { href: "x" } }));
  emit(new UserMessage("10", data("40", "30")));
  emit(new GroupMessage("10", { ...data("20", "30"), content: "x".repeat(8193) }));
  assert.equal(f.messages.length, 3);
  assert.deepEqual(f.messages[0], {
    adapter: "personal", accountId: "10", conversationId: "20", conversationType: "group",
    messageId: "50", senderId: "30", timestamp: 1795842000000, direction: "incoming", text: "Báo giá căn hộ",
  });
  assert.deepEqual(f.messages.map((m) => m.direction), ["incoming", "outgoing", "incoming"]);
  f.listener.emit("closed", 1006, "private fixture");
  emit(new GroupMessage("10", data("20", "30")));
  f.listener.emit("error", new Error("late fixture error"));
  assert.equal(f.listener.listenerCount("message"), 0);
  assert.equal(session.status(), "coverage_unknown");
  assert.equal(f.messages.length, 3);
});

test("wrong identity, cancellation and stale completions cannot attach a listener", async () => {
  const f = fixture("99");
  const manager = createPersonalSessions();
  const begin = (client) => manager.begin({ ...opts, ...f.callbacks, client });
  const wrong = begin(f.client);
  await wrong.ready;
  assert.equal(wrong.status(), "account_mismatch");
  const delayed = Promise.withResolvers();
  const stale = begin({ loginQR: () => delayed.promise });
  stale.stop();
  const current = fixture();
  const live = begin(current.client);
  delayed.resolve(f.api);
  await Promise.all([stale.ready, live.ready]);
  assert.equal(f.listener.listenerCount("message"), 0);
  assert.equal(live.status(), "listening");
  live.stop();
  assert.equal(live.status(), "disconnected");
});

test("same conversation and message IDs in two accounts retain distinct provenance", async () => {
  const manager = createPersonalSessions();
  const fixtures = ["10", "11"].map((accountId) => {
    const f = fixture(accountId);
    const session = manager.begin({ ...opts, accountId, ...f.callbacks, client: f.client });
    return { ...f, session, accountId };
  });
  for (const f of fixtures) {
    await f.session.ready;
    f.listener.emit("message", new GroupMessage(f.accountId, data("20", "30")));
    assert.deepEqual(f.messages.map((m) => m.accountId), [f.accountId]);
    f.session.stop();
  }
});

test("restored sessions reconnect with a lifetime limit and preserve revoked conversation scope", async () => {
  const jobs = [], delays = [], fixtures = [];
  const timer = {
    set(fn, delay) { const job = { fn, cancelled: false }; jobs.push(job); delays.push(delay); return job; },
    clear(job) { job.cancelled = true; },
  };
  const runNext = () => { const job = jobs.shift(); assert.ok(job && !job.cancelled); job.fn(); };
  const states = [], messages = [];
  const client = { login: async () => { const f = fixture(); fixtures.push(f); return f.api; } };
  let restores = 0;
  const handle = createRestoredPersonalSession(createPersonalSessions(), { ...opts, client,
    restoreCredentials: async () => { restores++; return { proof: "fixture" }; },
    onState: state => states.push(state), onQr: () => assert.fail("unexpected QR"), onMessage: event => messages.push(event),
  }, timer);
  await handle.ready();
  assert.equal(handle.status(), "listening");
  fixtures[0].listener.emit("closed");
  assert.equal(handle.status(), "reconnecting");
  handle.removeConversation("group", "20");
  runNext(); await handle.ready();
  fixtures[1].listener.emit("message", new GroupMessage("10", data("20", "30")));
  fixtures[1].listener.emit("message", new UserMessage("10", data("0", "30")));
  assert.deepEqual(messages.map(m => m.conversationType), ["direct"]);
  for (let i = 1; i <= 2; i++) {
    fixtures[i].listener.emit("closed");
    runNext(); await handle.ready();
  }
  fixtures[3].listener.emit("closed");
  assert.equal(handle.status(), "reconnect_exhausted");
  assert.deepEqual(delays, [1_000, 5_000, 30_000]);
  assert.equal(restores, 4);
  assert.equal(jobs.length, 0);
  assert.equal(states.filter(s => s === "coverage_unknown").length, 4);
  handle.stop();
});

test("stop cancels a pending retry and missing or mismatched credentials do not retry", async () => {
  const jobs = [];
  const timer = { set(fn) { const job = { fn, cancelled: false }; jobs.push(job); return job; }, clear(job) { job.cancelled = true; } };
  const f = fixture(), callbacks = { ...f.callbacks, restoreCredentials: async () => ({ proof: "fixture" }) };
  const handle = createRestoredPersonalSession(createPersonalSessions(), { ...opts, ...callbacks, client: { login: async () => f.api } }, timer);
  await handle.ready();
  f.listener.emit("closed");
  handle.stop();
  assert.equal(jobs[0].cancelled, true);
  jobs[0].fn();
  assert.equal(handle.status(), "disconnected");
  const noCredentials = createRestoredPersonalSession(createPersonalSessions(), { ...opts, ...callbacks,
    restoreCredentials: async () => null, client: { login: async () => assert.fail("unexpected login") } }, timer);
  await noCredentials.ready();
  assert.equal(noCredentials.status(), "authentication_required");
  const wrong = fixture("99");
  const mismatch = createRestoredPersonalSession(createPersonalSessions(), { ...opts, ...callbacks, client: { login: async () => wrong.api } }, timer);
  await mismatch.ready();
  assert.equal(mismatch.status(), "account_mismatch");
  assert.equal(jobs.length, 1);
  noCredentials.stop(); mismatch.stop();
});

test("scope removed by a state callback during restart stays removed", async () => {
  const jobs = [], fixtures = [], messages = [];
  const timer = { set(fn) { jobs.push(fn); return fn; }, clear() {} };
  const client = { login: async () => { const f = fixture(); fixtures.push(f); return f.api; } };
  let handle, starting = false;
  handle = createRestoredPersonalSession(createPersonalSessions(), { ...opts, client, restoreCredentials: async () => ({ proof: "fixture" }),
    onState: state => { if (starting && state === "restoring") handle.removeConversation("group", "20"); },
    onQr: () => assert.fail("unexpected QR"), onMessage: event => messages.push(event),
  }, timer);
  await handle.ready();
  fixtures[0].listener.emit("closed");
  starting = true;
  jobs.shift()(); await handle.ready();
  fixtures[1].listener.emit("message", new GroupMessage("10", data("20", "30")));
  assert.deepEqual(messages, []);
  handle.stop();
});

test("a conflicting listener never retries and stopping while credentials load prevents login", async () => {
  const jobs = [], timer = { set(fn) { jobs.push(fn); return fn; }, clear() {} };
  const manager = createPersonalSessions(), f = fixture();
  const callbacks = { ...f.callbacks, restoreCredentials: async () => ({ proof: "fixture" }), client: { login: async () => f.api } };
  const first = createRestoredPersonalSession(manager, { ...opts, ...callbacks }, timer);
  await first.ready();
  const conflict = createRestoredPersonalSession(manager, { ...opts, ...callbacks }, timer);
  assert.equal(conflict.status(), "listener_conflict");
  assert.equal(jobs.length, 0);
  first.stop(); conflict.stop();
  const credentials = Promise.withResolvers();
  let logins = 0;
  const pending = createRestoredPersonalSession(manager, { ...opts, ...callbacks,
    restoreCredentials: () => credentials.promise, client: { login: async () => { logins++; return f.api; } },
  }, timer);
  const ready = pending.ready();
  pending.stop(); credentials.resolve({ proof: "fixture" });
  await ready;
  assert.equal(logins, 0);
  assert.equal(pending.status(), "disconnected");
});

test("reconnect retains its original account and waits for the new listener", async () => {
  const jobs = [], fixtures = [];
  const timer = { set(fn) { jobs.push(fn); return fn; }, clear() {} };
  const delayed = Promise.withResolvers();
  let calls = 0, readyDuringRestore;
  let handle;
  const client = { login: async () => {
    const f = fixture(); fixtures.push(f);
    if (++calls === 2) {
      f.listener.start = () => {};
      await delayed.promise;
    }
    return f.api;
  } };
  const options = { ...opts, client, restoreCredentials: async () => ({ proof: "fixture" }), onQr: () => {}, onMessage: () => {},
    onState: state => { if (state === "restoring" && handle) readyDuringRestore = handle.ready(); } };
  handle = createRestoredPersonalSession(createPersonalSessions(), options, timer);
  await handle.ready();
  options.accountId = "11";
  options.client = { login: async () => assert.fail("replaced client") };
  fixtures[0].listener.emit("closed");
  let settled = false;
  const waiting = handle.ready().then(() => { settled = true; });
  await Promise.resolve();
  assert.equal(settled, false);
  jobs.shift()();
  assert.equal(readyDuringRestore, handle.ready());
  await Promise.resolve();
  assert.equal(settled, false);
  delayed.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(handle.status(), "connecting");
  assert.equal(settled, false);
  fixtures[1].listener.emit("connected");
  await waiting;
  assert.equal(handle.status(), "listening");
  assert.equal(calls, 2);
  handle.stop();
});

test("stopping during reconnect settles all readiness waiters", async () => {
  const jobs = [], f = fixture();
  const timer = { set(fn) { jobs.push(fn); return fn; }, clear() {} };
  const handle = createRestoredPersonalSession(createPersonalSessions(), { ...opts, ...f.callbacks,
    client: { login: async () => f.api }, restoreCredentials: async () => ({ proof: "fixture" }),
  }, timer);
  await handle.ready();
  f.listener.emit("closed");
  const waiting = handle.ready();
  handle.stop();
  await waiting;
  assert.equal(handle.status(), "disconnected");
});


test("shutdown failure still releases callers waiting for readiness", async () => {
  const f = fixture();
  f.listener.start = () => {};
  f.listener.stop = () => { throw new Error("fixture shutdown failed"); };
  const handle = createRestoredPersonalSession(createPersonalSessions(), { ...opts, ...f.callbacks,
    client: { login: async () => f.api }, restoreCredentials: async () => ({ proof: "fixture" }),
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(handle.status(), "connecting");
  const waiting = handle.ready();
  assert.throws(() => handle.stop(), /fixture shutdown failed/);
  await waiting;
  assert.equal(handle.status(), "disconnected");
});


test("failed retry setup settles readiness and terminates the handle", async () => {
  for (const fail of ["callback", "timer"]) {
    const f = fixture();
    const timer = { set() { throw new Error("fixture timer failed"); }, clear() {} };
    const handle = createRestoredPersonalSession(createPersonalSessions(), { ...opts, ...f.callbacks,
      onState: state => { if (fail === "callback" && state === "reconnecting") throw new Error("fixture callback failed"); },
      client: { login: async () => f.api }, restoreCredentials: async () => ({ proof: "fixture" }),
    }, timer);
    await handle.ready();
    f.listener.emit("closed");
    await handle.ready();
    assert.equal(handle.status(), "connector_error");
    assert.equal(f.listener.listenerCount("message"), 0);
  }
});

test("a failing initial state callback does not load credentials or retain the listener lease", async () => {
  const manager = createPersonalSessions(), f = fixture();
  let reads = 0;
  const handle = createRestoredPersonalSession(manager, { ...opts, ...f.callbacks,
    onState: state => { if (state === "restoring") throw new Error("fixture callback failed"); },
    client: { login: async () => f.api }, restoreCredentials: async () => { reads++; return { proof: "fixture" }; },
  });
  await handle.ready();
  assert.equal(handle.status(), "connector_error");
  assert.equal(reads, 0);
  const retry = manager.begin({ ...opts, ...f.callbacks, client: { login: async () => f.api },
    restoreCredentials: async () => ({ proof: "fixture" }) });
  await retry.ready;
  assert.equal(retry.status(), "listening");
  retry.stop();
});

test("synchronous credential and error callback failures do not reject readiness", async () => {
  const f = fixture();
  const handle = createRestoredPersonalSession(createPersonalSessions(), { ...opts, ...f.callbacks,
    onState: state => { if (state === "connector_error") throw new Error("fixture callback failed"); },
    client: { login: async () => f.api }, restoreCredentials: () => { throw new Error("fixture credentials failed"); },
  });
  await handle.ready();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(handle.status(), "connector_error");
});
