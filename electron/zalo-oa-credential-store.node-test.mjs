import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createSecureCredentialState } from "./secure-credential-state.mjs";
import { createZaloOaCredentialReceiver } from "./zalo-oa-credential-store.mjs";

test("OA credentials are scoped and updates are fenced by revision", async () => {
  const state = createSecureCredentialState({}, async () => {});
  let live = true;
  const receive = createZaloOaCredentialReceiver({ read: state.read, update: state.update, available: () => true,
    safeStorage: {}, current: () => live, platform: "darwin" });
  const send = message => new Promise(resolve => {
    const proc = { postMessage: resolve };
    assert.equal(receive(proc, { type: "openmausbot:zalo-oa-credential", requestId: randomUUID(), appId: "1", accountId: "2", ...message }), true);
  });
  const value = { accessToken: "access", refreshToken: "refresh", appSecret: "app-secret", webhookSecret: "webhook-secret", expiresAt: 1800000000000 };
  const saved = await send({ action: "put", expectedRevision: null, value });
  assert.equal(saved.ok, true);
  const stored = await send({ action: "get" });
  assert.deepEqual(stored.credential.value, value);
  const listed = await send({ action: "list", appId: "0", accountId: "0" });
  assert.deepEqual(listed.connections, [{ appId: "1", accountId: "2", expiresAt: value.expiresAt }]);
  assert.equal(JSON.stringify(listed).includes("refresh"), false);
  assert.equal((await send({ action: "put", expectedRevision: null, value })).ok, false);
  assert.equal((await send({ action: "delete", expectedRevision: randomUUID() })).ok, false);
  assert.equal((await send({ action: "delete", expectedRevision: saved.revision })).ok, true);
  assert.equal((await send({ action: "get" })).credential, undefined);
  live = false;
});

test("OA credential storage refuses Linux basic text", async () => {
  let touched = false;
  const receive = createZaloOaCredentialReceiver({ read: () => { touched = true; }, update: () => { touched = true; }, available: () => true,
    safeStorage: { getSelectedStorageBackend: () => "basic_text" }, current: () => true, platform: "linux" });
  const result = await new Promise(resolve => receive({ postMessage: resolve }, { type: "openmausbot:zalo-oa-credential", requestId: randomUUID(),
    appId: "1", accountId: "2", action: "get" }));
  assert.equal(result.ok, false);
  assert.equal(touched, false);
});

test("an outdated utility process cannot commit a credential while persistence is pending", async () => {
  let live = true, persisted = 0;
  const state = createSecureCredentialState({}, async () => { if (++persisted === 1) live = false; });
  const receive = createZaloOaCredentialReceiver({ read: state.read, update: state.update, available: () => true,
    safeStorage: {}, current: () => live, platform: "darwin" });
  receive({ postMessage: () => { throw Error("stale process received credentials"); } }, {
    type: "openmausbot:zalo-oa-credential", requestId: randomUUID(), appId: "1", accountId: "2", action: "put", expectedRevision: null,
    value: { accessToken: "access", refreshToken: "refresh", appSecret: "app", webhookSecret: "webhook", expiresAt: 1800000000000 },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(persisted, 2);
  assert.deepEqual(state.read(), {});
});

test("credential fence waits for earlier writes to settle", async () => {
  let release, started;
  const gate = new Promise(resolve => { release = resolve; }), began = new Promise(resolve => { started = resolve; });
  let count = 0;
  const state = createSecureCredentialState({}, async () => { if (++count === 1) { started(); await gate; } });
  const receive = createZaloOaCredentialReceiver({ read: state.read, update: state.update, available: () => true,
    safeStorage: {}, current: () => true, platform: "darwin" });
  const send = message => new Promise(resolve => receive({ postMessage: resolve }, {
    type: "openmausbot:zalo-oa-credential", requestId: randomUUID(), appId: "1", accountId: "2", ...message,
  }));
  const writing = send({ action: "put", expectedRevision: null,
    value: { accessToken: "access", refreshToken: "refresh", appSecret: "app", webhookSecret: "webhook", expiresAt: 1800000000000 } });
  await began;
  let fenced = false;
  const fence = send({ action: "fence", appId: "0", accountId: "0" }).then(result => { fenced = true; return result; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fenced, false);
  release();
  assert.equal((await writing).ok, true);
  assert.equal((await fence).ok, true);
});
