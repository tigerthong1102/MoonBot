import nativeText from "./native-text.cjs";
import languages from "../shared/app-language-names.json" with { type: "json" };
import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { createMobileAccountChatWindow } from "./mobile-account-chat-window.mjs";

const windows = vi.hoisted(() => []);
vi.mock("electron", () => ({
  BrowserWindow: class extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {} });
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

it("opens account history without giving the mobile gateway the desktop identity", async () => {
  const fetch = vi.fn(async () => Response.json({ environmentId:"startupbot-mobile:"+origin }));
  vi.stubGlobal("fetch", fetch);
  const chat = createMobileAccountChatWindow(emailOnly,vi.fn());
  chat.sync(user);
  expect(fetch).not.toHaveBeenCalled();
  chat.open(user,"vi");
  await vi.waitFor(() => expect(windows[0].loadURL).toHaveBeenCalledWith(origin+"/mobile?lang=vi"));
  expect(fetch).toHaveBeenCalledExactlyOnceWith(origin+"/mobile/account-chat", {
    credentials:"omit", redirect:"error", signal:expect.any(AbortSignal),
  });
  chat.sync({});
  expect(windows[0].closed).toBe(true);
});

it("rejects an unsupported or mismatched gateway before presenting email sign-in", async () => {
  const failed = vi.fn();
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null,{status:404}))
    .mockResolvedValueOnce(Response.json({environmentId:"startupbot-mobile:https://other.example.test"}));
  vi.stubGlobal("fetch",fetch);
  const chat = createMobileAccountChatWindow(emailOnly,failed);
  for (let n=0;n<2;n++) {
    chat.open(user);
    await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(n+1));
    expect(windows[n].loadURL).not.toHaveBeenCalled();
    expect(windows[n].closed).toBe(true);
  }
});

it("discards a late gateway probe after switching accounts", async () => {
  const pending = Promise.withResolvers();
  vi.stubGlobal("fetch",() => pending.promise);
  const chat = createMobileAccountChatWindow(emailOnly,vi.fn());
  chat.open(user);
  chat.sync({});
  pending.resolve(Response.json({environmentId:"startupbot-mobile:"+origin}));
  await new Promise(resolve => setImmediate(resolve));
  expect(windows[0].loadURL).not.toHaveBeenCalled();
  expect(windows[0].closed).toBe(true);
});
