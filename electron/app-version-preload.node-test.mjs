import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const PRELOAD = readFileSync(new URL("./preload.cjs", import.meta.url), "utf8");
const MAIN = readFileSync(new URL("./main.mjs", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const LOCAL = "http://127.0.0.1:8799";

function loadBridge(origin, argv = [`--omb-local-origin=${LOCAL}`, "--omb-company-desktop=1", "--omb-app-version=0.1.127"]) {
  let bridge;
  let factor = 1;
  vm.runInNewContext(PRELOAD, {
    process: { platform: "darwin", argv },
    location: { origin }, navigator: { userActivation: { isActive: false } }, TextEncoder, localStorage: { getItem: () => null },
    require: () => ({ webUtils: {}, webFrame: { getZoomFactor: () => factor, setZoomFactor: value => { factor = value; } }, contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } },
      ipcRenderer: { on() {}, removeListener() {}, send() {}, sendSync: () => undefined, invoke: () => Promise.resolve() } }),
  });
  return bridge;
}

function app(origin, argv) {
  const bridge = loadBridge(origin, argv);
  return bridge.app ? { ...bridge.app } : undefined;
}

test("every page in the window learns this app's own version, and only this computer's page counts as this app's own", () => {
  assert.deepEqual(app(LOCAL), { version: "0.1.127", ownPage: true });
  assert.deepEqual(app("https://bots.example.test"), { version: "0.1.127", ownPage: false }, "a server added in the Server menu");
  assert.deepEqual(app("https://home-7f3k2.fly.dev"), { version: "0.1.127", ownPage: false }, "My Cloud");
  assert.equal(app(LOCAL, [`--omb-local-origin=${LOCAL}`]).version, "", "no version passed: About keeps the page's own");
});

test("main passes the app's version to the window it opens", () => {
  const start = MAIN.indexOf("additionalArguments: [");
  assert.ok(start >= 0);
  assert.ok(MAIN.slice(start, MAIN.indexOf("],\n", start)).includes("`--omb-app-version=${app.getVersion()}`"));
});

test("reading zoom stays local and accepts only the offered percentages", () => {
  const { appZoom } = loadBridge(LOCAL);
  assert.equal(appZoom(), 100);
  assert.equal(appZoom(150), 150);
  assert.equal(appZoom(0), 150);
  assert.equal(appZoom("100"), 150);
  assert.equal(appZoom(100), 100);
  assert.equal(loadBridge("https://bots.example.test").appZoom, undefined);
});

test("friend invitations require the local shared account, even when the personal inbox is enabled", () => {
  const inbox = ["--omb-local-origin=" + LOCAL, "--startupbot-personal-inbox"];
  const shared = [...inbox, "--startupbot-shared-account"];
  const account = loadBridge(LOCAL, shared).personalAccount;
  for (const method of ["friendCode", "inviteFriend", "discovery"]) {
    assert.equal(typeof account[method], "function");
    assert.equal(loadBridge(LOCAL, inbox).personalAccount[method], undefined);
    assert.equal(loadBridge("https://remote.example.test", shared).personalAccount?.[method], undefined);
  }
});
