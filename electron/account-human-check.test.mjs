import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { humanCheck } from "./account-human-check.mjs";
import { accountIssuer } from "./account-sign-in.mjs";

const windows = vi.hoisted(() => []);
vi.mock("electron", () => ({
  BrowserWindow: class extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      windows.push(this);
    }
    webContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler:vi.fn(), getURL:()=>this.url, executeJavaScript:vi.fn(async () => "fixture"),
    });
    isDestroyed() { return !!this.closed; }
    show = vi.fn();
    destroy() { this.closed = true; this.emit("closed"); }
    async loadURL(url) { this.url = url; }
  },
  session:{fromPartition:id=>Object.assign(new EventEmitter(), {
    id, webRequest:{onBeforeRequest:vi.fn()}, clearStorageData:vi.fn(async()=>{}),
    setPermissionCheckHandler:vi.fn(),setPermissionRequestHandler:vi.fn(),
  })},
}));
afterEach(()=>{ windows.length = 0; });

it("uses disposable, isolated, credential-free human verification and denies navigation",async () => {
  const page = accountIssuer + "/account/mobile-check";
  const controller = new AbortController();
  const parent = {};
  const result = humanCheck(parent,controller.signal,"Sign in");
  const child = windows[0];
  const prefs = child.options.webPreferences;
  expect(prefs).toMatchObject({sandbox:true,contextIsolation:true,nodeIntegration:false,devTools:false});
  expect(prefs.preload).toBeUndefined();
  expect(prefs.session.id.startsWith("persist:")).toBe(false);
  expect(child.options.parent).toBe(parent);
  expect(child.url).toBe(page);
  expect(child.webContents.setWindowOpenHandler.mock.calls[0][0]()).toEqual({action:"deny"});
  const filter = prefs.session.webRequest.onBeforeRequest.mock.calls[0][0];
  const cancelled = (url,resourceType) => {
    const cb = vi.fn();
    filter({url,resourceType},cb);
    return cb.mock.calls[0][0].cancel;
  };
  expect(cancelled(page,"mainFrame")).toBe(false);
  expect(cancelled(page+"/other","mainFrame")).toBe(true);
  expect(cancelled("https://challenges.cloudflare.com/turnstile/v0/api.js","script")).toBe(false);
  expect(cancelled("https://challenges.cloudflare.com/","mainFrame")).toBe(true);
  expect(cancelled(accountIssuer+"/api/auth/mobile/password","xhr")).toBe(true);
  expect(await result).toBe("fixture");
  expect(child.closed).toBe(true);
  expect(prefs.session.clearStorageData).toHaveBeenCalledTimes(1);
});

it("stops immediately on cancellation and ignores late widget results", async () => {
  const controller = new AbortController();
  const result = humanCheck({},controller.signal,"Sign in");
  controller.abort();
  await expect(result).rejects.toThrow("verification");
  expect(windows[0].closed).toBe(true);
  expect(windows[0].webContents.executeJavaScript).not.toHaveBeenCalled();
});

it("never shows a sheet or treats a widget failure as a proof", async () => {
  const pending = humanCheck({}, new AbortController().signal, "Sign in");
  const child = windows[0];
  child.webContents.executeJavaScript.mockResolvedValue(false);
  expect(child.options.show).toBe(false);
  expect(child.options.modal).toBeFalsy();
  await expect(pending).rejects.toThrow("verification");
  expect(child.show).not.toHaveBeenCalled();
  expect(child.closed).toBe(true);
  expect(child.options.webPreferences.session.clearStorageData).toHaveBeenCalledOnce();
});

it("closes a stalled background check after 25 seconds", async () => {
  vi.useFakeTimers();
  try {
    const pending = humanCheck({}, new AbortController().signal, "Sign in");
    const child = windows[0];
    child.webContents.executeJavaScript.mockResolvedValue("");
    const failed = expect(pending).rejects.toThrow("verification");
    await vi.advanceTimersByTimeAsync(25000);
    await failed;
    expect(child.closed).toBe(true);
  } finally { vi.useRealTimers(); }
});
