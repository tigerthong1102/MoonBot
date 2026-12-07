import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createSecureCredentialState } from "./secure-credential-state.mjs";
import { createZaloPersonalCredentialHandler, createZaloPersonalCredentialReceiver } from "./zalo-personal-credential-store.mjs";

const secret = JSON.stringify({ imei: "fixture-device", userAgent: "fixture-agent", cookie: [{ key: "fixture", value: "secret" }] });
const message = (action, extra = {}) => ({ type: "openmausbot:zalo-personal-credential", requestId: randomUUID(), accountId: "1", action,
  ...(["put", "delete"].includes(action) ? { expiresAt: Date.now() + 14000 } : {}), ...(action === "put" ? { newRevision: randomUUID() } : {}), ...extra });

test("personal credentials use the shared sealed store and reject stale updates", async () => {
  let written;
  const state = createSecureCredentialState({ unrelated: "keep" }, async next => { written = next; });
  const handler = createZaloPersonalCredentialHandler({ read: state.read, update: state.update });
  const saved = await handler(message("put", { expectedRevision: null, credential: secret }));
  assert.equal(saved.ok, true); assert.ok(saved.revision);
  const found = await handler(message("get"));
  assert.equal(found.credential, secret); assert.equal(found.revision, saved.revision);
  const listed = await handler({ ...message("list"), accountId: "0" });
  assert.deepEqual(listed.accounts, ["1"]); assert.equal(JSON.stringify(listed).includes(secret), false);
  assert.equal((await handler(message("put", { expectedRevision: null, credential: secret }))).ok, false);
  assert.equal((await handler(message("delete", { expectedRevision: randomUUID() }))).ok, false);
  assert.equal((await handler(message("delete", { expectedRevision: saved.revision }))).ok, true);
  assert.equal((await handler(message("get"))).credential, undefined);
  assert.equal(written.unrelated, "keep");
});

test("rejects malformed or oversized credentials and unsealed Linux storage", async () => {
  const state = createSecureCredentialState({}, async () => {});
  const handler = createZaloPersonalCredentialHandler({ read: state.read, update: state.update });
  for (const credential of ["{}", "x".repeat(65537), JSON.stringify({ imei: "x", userAgent: "y", cookie: [], extra: "x" })]) {
    assert.equal((await handler(message("put", { expectedRevision: null, credential }))).ok, false);
  }
  const result = await new Promise(resolve => {
    const receiver = createZaloPersonalCredentialReceiver({ read: state.read, update: state.update, available: () => true,
      safeStorage: { getSelectedStorageBackend: () => "basic_text" }, current: () => true, platform: "linux" });
    receiver({ postMessage: resolve }, message("put", { expectedRevision: null, credential: secret }));
  });
  assert.equal(result.ok, false);
});

test("rejects unreadable saved rows instead of treating them as absent", async () => {
  const handler = createZaloPersonalCredentialHandler({ read: () => ({ zaloPersonalCredentials: [{ accountId: "1", revision: "broken", credential: secret }] }), update: async () => {} });
  assert.equal((await handler(message("get"))).ok, false);
});

test("concurrent saves from the same revision cannot overwrite each other", async () => {
  const state = createSecureCredentialState({}, async () => {});
  const handler = createZaloPersonalCredentialHandler({ read: state.read, update: state.update });
  const first = await handler(message("put", { expectedRevision: null, credential: secret }));
  const results = await Promise.all([
    handler(message("put", { expectedRevision: first.revision, credential: secret })),
    handler(message("put", { expectedRevision: first.revision, credential: secret })),
  ]);
  assert.deepEqual(results.map(result => result.ok).sort(), [false, true]);
});

test("rolls back an encrypted write that completes after its request expires", async () => {
  let time = 1000, written, calls = 0;
  const state = createSecureCredentialState({ unrelated: "keep" }, async next => { written = next; if (++calls === 1) time = 3000; });
  const handler = createZaloPersonalCredentialHandler({ read: state.read, update: state.update, now: () => time });
  const saved = await handler(message("put", { expectedRevision: null, credential: secret, expiresAt: 2000 }));
  assert.equal(saved.ok, false); assert.deepEqual(state.read(), { unrelated: "keep" });
  assert.deepEqual(written, { unrelated: "keep" }); assert.equal(calls, 2);
});
