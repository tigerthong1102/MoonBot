import test from "node:test";
import assert from "node:assert/strict";
import { phonePairingReadiness } from "./phone-pairing-readiness.mjs";
import { createMacKeychainQuit } from "./mac-keychain-quit.mjs";
import { credentialResult } from "./secure-credentials.mjs";

test("a timed-out Keychain operation cannot spawn more prompts and a later pairing can retry", async () => {
  const native = Promise.withResolvers();
  let attempts = 0, saved = false;
  const gate = createMacKeychainQuit({ platform: "darwin", storage: {
    encryptStringAsync: () => ++attempts === 1 ? native.promise : Promise.resolve(Buffer.from("fixture")),
  }, isClosing: () => false });
  const ready = phonePairingReadiness({ persisted: () => saved, waiting: gate.pending, provision: async () => {
    try {
      await credentialResult(gate.storage.encryptStringAsync("fixture"), 10);
      saved = true;
    } catch (error) { assert.match(error.message, /Timed out/); }
  } });
  assert.deepEqual(await Promise.all([ready(),ready()]),[false,false]);
  assert.equal(await ready(),false);
  assert.equal(attempts,1);
  native.resolve(Buffer.from("late"));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(saved,false);
  assert.equal(await ready(),true);
  assert.equal(await ready(),true);
  assert.equal(attempts,2);
});

test("concurrent requests share a single save and wait for persistence", async () => {
  const save = Promise.withResolvers();
  let calls = 0, saved = false;
  const ready = phonePairingReadiness({ persisted: () => saved, waiting: () => true,
    provision: async () => { calls++; await save.promise; saved = true; } });
  const both = Promise.all([ready(),ready()]);
  assert.equal(calls,1);
  save.resolve();
  assert.deepEqual(await both,[true,true]);
});

test("a second start joins an active retry even while Keychain is busy", async () => {
  const save = Promise.withResolvers();
  let calls = 0, saved = false;
  const ready = phonePairingReadiness({ persisted: () => saved, waiting: () => calls === 2,
    provision: async () => { if (++calls === 2) { await save.promise; saved = true; } } });
  assert.equal(await ready(),false);
  const retry = Promise.all([ready(),ready()]);
  save.resolve();
  assert.deepEqual(await retry,[true,true]);
  assert.equal(calls,2);
});
