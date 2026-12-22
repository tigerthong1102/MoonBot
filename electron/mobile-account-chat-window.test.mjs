import nativeText from "./native-text.cjs";
import languages from "../shared/app-language-names.json" with { type: "json" };
import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { createMobileAccountChatWindow } from "./mobile-account-chat-window.mjs";

const windows = vi.hoisted(() => []);
vi.mock("electron", () => ({
  BrowserWindow: class extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, send: vi.fn(), ipc: { handle: vi.fn() } });
    setBackgroundColor = vi.fn();
    show = vi.fn();
    focus = vi.fn();
    loadURL = vi.fn(async () => {});
    isDestroyed() { return this.closed; }
    destroy() { this.closed = true; this.emit("closed"); }
    constructor() { super(); windows.push(this); }
  },
  session: { fromPartition: () => ({
    on() {}, setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, async clearStorageData() {},
  }) },
}));
const origin = "https://company.example.test";
const env = { STARTUPBOT_ACCOUNT_CHAT_ORIGIN: origin, OMB_CONTROL_PLANE_URL: origin };
const user = { companionAccountToken: "fixture", companionAccountUserId: "alice", companionAccountEmail: "alice@example.test" };
afterEach(() => { windows.length = 0; vi.unstubAllGlobals(); });

it("never opens on boot, credential changes, close or reconnect", async () => {
  const fetch = vi.fn(async () => ({ status: 401 }));
  vi.stubGlobal("fetch", fetch);
  const chat = createMobileAccountChatWindow(env,vi.fn());
  chat.sync({});
  chat.sync(user);
  expect(windows).toHaveLength(0);
  expect(fetch).not.toHaveBeenCalled();
  chat.open(user);
  await vi.waitFor(() => expect(windows[0].loadURL).toHaveBeenCalledTimes(1));
  chat.sync({ ...user, unrelated: true });
  expect(windows[0].show).toHaveBeenCalledTimes(1);
  chat.open(user);
  expect(windows[0].focus).toHaveBeenCalledOnce();
  chat.sync({});
  expect(windows[0].closed).toBe(true);
  chat.open({});
  windows[1].destroy();
  chat.sync(user);
  expect(windows).toHaveLength(2);
});

it("does not reopen or steal focus after delayed sign-in or account replacement", async () => {
  const reply = Promise.withResolvers();
  vi.stubGlobal("fetch", () => reply.promise);
  const failed = vi.fn();
  const chat = createMobileAccountChatWindow(env,failed);
  chat.open(user);
  chat.sync({ ...user, companionAccountToken: "changed" });
  reply.resolve({status:401});
  await new Promise(resolve => setImmediate(resolve));
  expect(windows).toHaveLength(1);
  expect(windows[0].loadURL).not.toHaveBeenCalled();
  expect(windows[0].show).toHaveBeenCalledOnce();
  expect(failed).not.toHaveBeenCalled();
});

it("does not schedule a surprise window after an unreachable service",async () => {
  vi.stubGlobal("fetch",async () => { throw Error("offline"); });
  const failed = vi.fn();
  const chat = createMobileAccountChatWindow(env,failed);
  chat.open(user);
  await vi.waitFor(()=>expect(failed).toHaveBeenCalledOnce());
  expect(windows[0].closed).toBe(true);
  expect(createMobileAccountChatWindow({}).open).toBeUndefined();
});

it.each(Object.keys(languages))("uses the desktop choice %s for the account window", language => {
  const text = nativeText.createNativeText({ saved: language, system: () => "vi-VN" });
  const chat = createMobileAccountChatWindow(env, vi.fn());
  chat.open({}, text.language());
  expect(windows[0].loadURL).toHaveBeenCalledWith(origin + "/mobile?lang=" + language);
});

it("preserves an open draft and takes the current language on the next open", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => ({ status: 401 })));
  const text = nativeText.createNativeText({ system: () => "zh-Hant-TW" });
  const chat = createMobileAccountChatWindow(env, vi.fn());
  chat.open(user, text.language());
  await vi.waitFor(() => expect(windows[0].loadURL).toHaveBeenCalledWith(origin + "/mobile?lang=zh-tw"));
  text.set("ja");
  chat.open(user, text.language());
  expect(windows).toHaveLength(1);
  expect(windows[0].loadURL).toHaveBeenCalledTimes(1);
  windows[0].destroy();
  chat.open({}, text.language());
  expect(windows[1].loadURL).toHaveBeenCalledWith(origin + "/mobile?lang=ja");
});

it("uses gateway language negotiation when no desktop choice is supplied", () => {
  createMobileAccountChatWindow(env, vi.fn()).open({});
  expect(windows[0].loadURL).toHaveBeenCalledWith(origin + "/mobile");
});

it.each([undefined, "https://mobile.example.test"])("isolates only the active account window (%s)", packaged => {
  const chat = createMobileAccountChatWindow(env, vi.fn(), packaged);
  const desktop = {};
  expect(chat.owns(desktop)).toBe(false);
  chat.open({});
  const first = windows[0];
  expect(chat.owns(first)).toBe(true);
  expect(chat.owns(desktop)).toBe(false);
  first.destroy();
  expect(chat.owns(first)).toBe(false);
  chat.open({});
  expect(chat.owns(first)).toBe(false);
  expect(chat.owns(windows[1])).toBe(true);
  windows[1].destroy();
});

it.each(Object.keys(languages))("reads the packaged account labels from the %s desktop catalog", async language => {
  const chat = createMobileAccountChatWindow({}, vi.fn(), origin);
  chat.open({}, language);
  const win = windows[0];
  const senderFrame = win.webContents.mainFrame = { url: win.loadURL.mock.calls[0][0] };
  const [,handle] = win.webContents.ipc.handle.mock.calls[0];
  // Record the actual keys requested by the window. English fallback can otherwise
  // hide missing tool or accessibility labels behind a nonempty result.
  const requested = new Set();
  const create = nativeText.createNativeText;
  const spy = vi.spyOn(nativeText, "createNativeText").mockImplementation(options => {
    const text = create(options);
    return { ...text, t(key, params) {
      requested.add(key);
      return text.t(key, params);
    } };
  });
  let info;
  try {
    info = handle({ senderFrame }, "info");
  } finally {
    spy.mockRestore();
  }
  const { readFileSync } = await import("node:fs");
  const pack = JSON.parse(readFileSync(new URL(`../src/locales/${language}.json`, import.meta.url), "utf8"));
  expect(info.language.toLowerCase()).toBe(language);
  expect(requested.has("sidebar.tools")).toBe(true);
  for (const key of requested) {
    expect(pack[key]?.trim(), language + " " + key).toBeTruthy();
  }
  expect(info.settingsLabel).toBe(pack["native.menu.settings"]);
  expect(info.toolLabels.tools).toBe(pack["sidebar.tools"]);
  expect(info.toolLabels.stop).toBe(pack["kenGoal.stop"]);
  expect(info.toolLabels.nextTime).toBe(pack["mobileChat.nextTime"]);
  expect(info.toolLabels.nextTime.trim()).not.toBe("");
  expect(info.labels).toMatchObject({ terms: expect.any(String), confirm: expect.any(String), emailLabel: expect.any(String) });
  for (const [key, value] of Object.entries(info.labels)) {
    expect(value).toBe(pack["native.accountChat." + key]);
    expect(value.trim()).not.toBe("");
  }
  win.destroy();
});

it("shares validated desktop skins with the local account frame only", () => {
  const chat = createMobileAccountChatWindow({}, vi.fn(), origin);
  chat.applySkin("lagoon");
  chat.open({});
  const win = windows[0];
  const senderFrame = win.webContents.mainFrame = { url: win.loadURL.mock.calls[0][0] };
  const [,handle] = win.webContents.ipc.handle.mock.calls[0];
  const info = handle({ senderFrame }, "info");
  expect(info.skin).toBe("lagoon");
  expect(info.styles).toContain(':root[data-skin="lagoon"]');
  expect(info.styles).toContain("--color-focus:");
  chat.applySkin("bad-skin");
  expect(win.webContents.send).not.toHaveBeenCalled();
  chat.applySkin("graphite");
  expect(win.webContents.send).toHaveBeenCalledWith("account-update", { skin:"graphite" });
  win.destroy();
  chat.applySkin("daylight");
  expect(win.webContents.send).toHaveBeenCalledOnce();
  const sso = createMobileAccountChatWindow(env, vi.fn());
  sso.open({});
  sso.applySkin("daylight");
  expect(windows[1].webContents.send).not.toHaveBeenCalled();
  windows[1].destroy();
});

it("pins the packaged host, refuses subframes and never supplies desktop credentials", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const chat = createMobileAccountChatWindow(env, vi.fn(), "https://mobile.example.test");
  chat.open(user, "vi");
  const win = windows[0];
  const page = win.loadURL.mock.calls[0][0];
  expect(page).toMatch(/^file:.*mobile-chat\/index\.html$/);
  const frame = win.webContents.mainFrame = { url:page };
  const [,handle] = win.webContents.ipc.handle.mock.calls[0];
  expect(handle({senderFrame:{url:page}}, "info")).toEqual({error:"denied"});
  expect(handle({senderFrame:frame}, "info")).toMatchObject({language:"vi",host:"mobile.example.test",labels:{send:"Gửi"}});
  frame.url = origin;
  expect(handle({senderFrame:frame}, "info")).toEqual({error:"denied"});
  expect(fetch).not.toHaveBeenCalled();
  frame.url = page;
  chat.sync({});
  expect(win.closed).toBe(true);
  expect(handle({senderFrame:frame}, "info")).toEqual({error:"denied"});
});
const emailOnly = { STARTUPBOT_ACCOUNT_CHAT_ORIGIN: origin, STARTUPBOT_ACCOUNT_CHAT_SIGN_IN: "email" };

it("keeps desktop SSO pinned and requires explicit email mode for a standalone gateway", () => {
  for (const config of [
    { STARTUPBOT_ACCOUNT_CHAT_ORIGIN:origin },
    { ...env, OMB_CONTROL_PLANE_URL:"https://other.example.test" },
    { ...env, STARTUPBOT_ACCOUNT_CHAT_SIGN_IN:"emali" },
    { ...emailOnly, STARTUPBOT_ACCOUNT_CHAT_ORIGIN:"http://company.example.test" },
    { ...emailOnly, STARTUPBOT_ACCOUNT_CHAT_ORIGIN:origin+"/elsewhere" },
  ]) expect(() => createMobileAccountChatWindow(config,vi.fn())).toThrow();
});

it("aborts a late native request on desktop account change and closes on reload", async () => {
  const pending = Promise.withResolvers();
  const fetch = vi.fn(() => pending.promise);
  vi.stubGlobal("fetch",fetch);
  const chat = createMobileAccountChatWindow(emailOnly, vi.fn());
  chat.open(user, "vi");
  const win = windows[0];
  const frame = win.webContents.mainFrame = {url:win.loadURL.mock.calls[0][0]};
  const [,handle] = win.webContents.ipc.handle.mock.calls[0];
  const reply = handle({senderFrame:frame}, "code", {email:"alice@example.test"});
  expect(fetch.mock.calls[0][0]).toBe(origin+"/mobile/code");
  const init = fetch.mock.calls[0][1];
  expect(init.headers.authorization).toBeUndefined();
  expect(init.body).not.toContain("fixture");
  chat.sync({});
  expect(init.signal.aborted).toBe(true);
  pending.resolve(Response.json({ok:true}));
  expect(await reply).toEqual({error:"expired"});
  chat.open(user);
  const next = windows[1];
  next.webContents.emit("did-finish-load");
  next.webContents.emit("did-start-navigation");
  expect(next.closed).toBe(true);
});
