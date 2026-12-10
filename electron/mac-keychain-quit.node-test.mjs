import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setImmediate as nextTurn, setTimeout as sleep } from "node:timers/promises";
import test from "node:test";
import { createMacKeychainQuit, installQuitSignals } from "./mac-keychain-quit.mjs";
import { credentialResult } from "./secure-credentials.mjs";

function fixture(platform = "darwin") {
  const native = Promise.withResolvers();
  const parent = { isDestroyed: () => false, isVisible: () => true };
  const state = { parent, quits: 0, prevented: 0, sheets: [], calls: [], closing: false };
  const storage = {
    isAsyncEncryptionAvailable() { state.calls.push("probe"); return native.promise; },
    encryptStringAsync(value) { state.calls.push("encrypt"); return Promise.resolve(value); },
    decryptStringAsync(value) { state.calls.push("decrypt"); return Promise.resolve(value); },
  };
  const gate = createMacKeychainQuit({
    platform, storage, windowForDialog: () => state.parent, quit: () => state.quits++,
    t: key => key, isClosing: () => state.closing, promptDelay: 0,
    dialog: { showMessageBox(owner, options) {
      assert.equal(owner, parent);
      const result = Promise.withResolvers();
      options.signal.addEventListener("abort", () => result.resolve({ response: options.cancelId }));
      state.sheets.push({ options, ...result });
      return result.promise;
    } },
  });
  const requestQuit = committed => gate.deferQuit({ preventDefault: () => state.prevented++ }, committed);
  return { native, storage, parent, state, gate, requestQuit };
}

test("native work survives the application's timeout and repeated quit attempts", async () => {
  const { native, state, gate, requestQuit } = fixture();
  const nativeOperation = gate.storage.isAsyncEncryptionAvailable();
  await assert.rejects(credentialResult(nativeOperation, 1), /Timed out/);
  assert.equal(requestQuit(), true);
  await sleep(5);
  assert.equal(requestQuit(), true);
  assert.equal(state.prevented, 2);
  assert.equal(state.sheets.length, 1);
  state.sheets[0].resolve({ response: 0 });
  await nextTurn();
  assert.equal(state.quits, 0);
  native.reject(new Error("denied"));
  await assert.rejects(nativeOperation, /denied/);
  await nextTurn();
  assert.equal(state.quits, 1);
  assert.equal(requestQuit(), false);
});

test("cancel keeps the app open when Keychain answers later", async () => {
  const { native, state, gate, requestQuit } = fixture();
  const first = gate.storage.isAsyncEncryptionAvailable();
  requestQuit();
  await sleep(5);
  state.sheets[0].resolve({ response: 1 });
  await nextTurn();
  native.resolve(true);
  assert.equal(await first, true);
  await nextTurn();
  assert.equal(state.quits, 0);
  assert.equal(requestQuit(), false);
});

test("a new quit after cancellation waits again; updating makes the wait irrevocable", async () => {
  const { native, state, gate, requestQuit } = fixture();
  const operation = gate.storage.isAsyncEncryptionAvailable();
  requestQuit();
  await sleep(5);
  state.sheets[0].resolve({ response: 1 });
  await nextTurn();
  requestQuit();
  await sleep(5);
  assert.equal(state.sheets.length, 2);
  requestQuit(true);
  await sleep(5);
  assert.equal(state.sheets[1].options.signal.aborted, true);
  assert.equal(state.sheets[2].options.buttons.length, 1);
  requestQuit(true);
  assert.equal(state.sheets.length, 3);
  native.resolve(true);
  await operation;
  await nextTurn();
  assert.equal(state.quits, 1);
  assert.equal(state.sheets[2].options.signal.aborted, true);
});

test("headless quits never open a synchronous parentless dialog; a visible window can show it later", async () => {
  const { native, state, parent, gate, requestQuit } = fixture();
  state.parent = null;
  const operation = gate.storage.isAsyncEncryptionAvailable();
  requestQuit();
  await sleep(5);
  state.parent = { ...parent, isVisible: () => false };
  gate.showIfWaiting();
  assert.equal(state.sheets.length, 0);
  state.parent = parent;
  gate.showIfWaiting();
  gate.showIfWaiting();
  assert.equal(state.sheets.length, 1);
  native.resolve(true);
  await operation;
  await nextTurn();
  assert.equal(state.quits, 1);
});

test("fast encrypted writes settle before the queued quit; teardown rejects new native calls", async () => {
  const { native, state, gate, requestQuit } = fixture();
  const events = [];
  const write = gate.storage.isAsyncEncryptionAvailable().then(async () => {
    const encrypted = await gate.storage.encryptStringAsync("text");
    events.push(await gate.storage.decryptStringAsync(encrypted));
    assert.equal(state.quits, 0);
  });
  requestQuit();
  native.resolve(true);
  await write;
  await nextTurn();
  assert.deepEqual(events, ["text"]);
  assert.equal(state.quits, 1);
  state.closing = true;
  await assert.rejects(gate.storage.isAsyncEncryptionAvailable(), /closing/);
  assert.deepEqual(state.calls, ["probe", "encrypt", "decrypt"]);
});

test("a fresh explicit quit between promise completion and retry supersedes the queued retry", async () => {
  const { native, state, gate, requestQuit } = fixture();
  const operation = gate.storage.isAsyncEncryptionAvailable();
  requestQuit();
  native.resolve(true);
  await operation;
  assert.equal(requestQuit(), false);
  await nextTurn();
  assert.equal(state.quits, 0);
});

test("other platforms retain the original safeStorage object and shutdown flow", () => {
  for (const platform of ["win32", "linux"]) {
    const { storage, gate, requestQuit, state } = fixture(platform);
    assert.strictEqual(gate.storage, storage);
    assert.equal(requestQuit(), false);
    assert.equal(state.prevented, 0);
  }
});

test("a macOS quit can be requested again after cancellation; Linux keeps its one-shot signals", () => {
  for (const [platform, expected] of [["darwin", 3], ["linux", 1]]) {
    let count = 0;
    const signals = new EventEmitter();
    installQuitSignals(signals, platform, () => count++);
    for (const signal of ["SIGTERM", "SIGTERM", "SIGINT"]) signals.emit(signal);
    assert.equal(count, expected);
  }
});
