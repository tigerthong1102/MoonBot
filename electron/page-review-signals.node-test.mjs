import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const localOrigin = "http://127.0.0.1:48993";
const source = readFileSync(new URL("./preload.cjs", import.meta.url), "utf8");

function loadBridge(origin) {
  let bridge;
  const ipcRenderer = new EventEmitter();
  vm.runInNewContext(source, {
    process: { platform: "darwin", argv: [
      `--omb-local-origin=${localOrigin}`, "--omb-company-desktop=1", "--startupbot-shared-account",
    ] },
    location: { origin },
    require: () => ({
      ipcRenderer,
      contextBridge: { exposeInMainWorld: (_name, api) => { bridge = api; } },
    }),
  });
  return { bridge, ipcRenderer };
}

test("only the local page can listen for page review invalidations", () => {
  const { bridge } = loadBridge("https://workspace.example.test");
  assert.equal("onPageReviewInvalidated" in bridge, false);
});

test("signal subscriptions discard the event and payload and detach only their own listener", () => {
  const { bridge, ipcRenderer } = loadBridge(localOrigin);
  for (const [channel, subscribe] of [
    ["page-review:invalidated", bridge.onPageReviewInvalidated],
    ["personal-account:changed", bridge.personalAccount.onChange],
    ["place-move:changed", bridge.placeMove.onChanged],
    ["places-together:changed", bridge.placesTogether.onChanged],
    ["two-places:changed", bridge.twoPlaces.onChanged],
    ["accounts:changed", bridge.accounts.onChanged],
    ["accounts:open-sheet", bridge.accounts.onOpenSheet],
  ]) {
    const count = ipcRenderer.listenerCount(channel);
    const calls = [];
    const receive = (...args) => calls.push(args);
    const first = subscribe(receive);
    const second = subscribe(receive);
    assert.equal(ipcRenderer.listenerCount(channel), count + 2, channel);
    ipcRenderer.emit(channel, { sender: "main" }, "private");
    assert.equal(first(), undefined, channel);
    assert.equal(first(), undefined, channel);
    ipcRenderer.emit(channel, { sender: "main" }, "private");
    assert.equal(second(), undefined, channel);
    assert.equal(ipcRenderer.listenerCount(channel), count, channel);
    assert.deepEqual(calls, [[], [], []], channel);
  }
});
