import assert from "node:assert/strict";
import { test } from "node:test";
import { createSecureCredentialState } from "./secure-credential-state.mjs";
import { createZaloCredentialHandler, createZaloCredentialReceiver } from "./zalo-credential-store.mjs";

test("keeps the bot credential in the secure document, scoped to its exact grant", async () => {
  const persisted = [];
  const secure = createSecureCredentialState({ unrelated: "kept" }, async next => persisted.push(next));
  const handle = createZaloCredentialHandler({ read: secure.read, update: secure.update });
  const base = { type: "openmausbot:zalo-credential", requestId: "71ab96cd-b118-4055-9f3f-d8d1b66ee900", accountId: "bot", grantId: "71ab96cd-b118-4055-9f3f-d8d1b66ee901" };
  assert.equal((await handle({ ...base, action: "put", token: "1:private-token" })).ok, true);
  assert.equal(persisted.at(-1).unrelated, "kept");
  assert.equal((await handle({ ...base, action: "get" })).token, "1:private-token");
  const reopened = createSecureCredentialState(structuredClone(persisted.at(-1)), async () => {});
  const afterRestart = createZaloCredentialHandler({ read: reopened.read, update: reopened.update });
  assert.equal((await afterRestart({ ...base, action: "get" })).token, "1:private-token");
  assert.equal((await handle({ ...base, action: "get", grantId: "71ab96cd-b118-4055-9f3f-d8d1b66ee902" })).token, undefined);
  assert.equal((await handle({ ...base, action: "get", accountId: "other" })).token, undefined);
  assert.equal((await handle({ ...base, action: "delete" })).ok, true);
  assert.equal((await handle({ ...base, action: "get" })).token, undefined);
  assert.equal((await handle({ ...base, action: "put", token: "bad token" })).ok, false);
});

test("does not acknowledge a failed secure write or disclose its error", async () => {
  const handle = createZaloCredentialHandler({ read: () => ({}), update: async () => { throw Error("private credential"); } });
  const result = await handle({ type: "openmausbot:zalo-credential", requestId: "71ab96cd-b118-4055-9f3f-d8d1b66ee900", action: "put",
    accountId: "bot", grantId: "71ab96cd-b118-4055-9f3f-d8d1b66ee901", token: "1:private-token" });
  assert.equal(result.ok, false);
  assert.equal(JSON.stringify(result).includes("private"), false);
});

test("refuses an insecure Linux backend and never replies to an old server process", async () => {
  const messages = [], proc = { postMessage: value => messages.push(value) };
  let current = true, backend = "basic_text";
  const receiver = createZaloCredentialReceiver({ read: () => ({}), update: async () => {}, available: () => true,
    safeStorage: { getSelectedStorageBackend: () => backend }, current: () => current, platform: "linux" });
  const request = { type: "openmausbot:zalo-credential", requestId: "71ab96cd-b118-4055-9f3f-d8d1b66ee900", action: "put",
    accountId: "bot", grantId: "71ab96cd-b118-4055-9f3f-d8d1b66ee901", token: "1:private-token" };
  assert.equal(receiver(proc, request), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(messages[0].ok, false);
  backend = "gnome_libsecret"; current = false;
  receiver(proc, request);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(messages.length, 1);
});
