// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { deliverPrivate } from "../../cloudflare/control-plane/inbox/public/inbox-delivery.js";
import { connectMobileVoice, registerMobileInbox, saveOnAndroid } from "../../cloudflare/control-plane/inbox/public/mobile-inbox-voice.js";

vi.mock("../../cloudflare/control-plane/inbox/public/inbox-i18n.js", () => ({ t: key => key }));

afterEach(() => {
  localStorage.clear();
  registerMobileInbox(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const secure = { owner: "alice", code: "initial", envelope: { parts: ["one", "two"], packet: "sealed" } };
const key = "inbox:protected:alice:room";

it.each(["attempted", "restored"])("reconciles a completed %s transfer before checking a new device list", async flag => {
  localStorage.setItem(key, "changed");
  const api = vi.fn(async () => ({ sent: 1, uploaded: 2 }));
  await deliverPrivate(api, "room", { secure, nonce: "n", [flag]: true });
  expect(api.mock.calls.map(([path]) => path)).toEqual(["rooms/room/secure/progress?nonce=n"]);
});

it("never continues a partial upload with a changed device list", async () => {
  localStorage.setItem(key, "initial");
  const api = vi.fn(async () => {
    localStorage.setItem(key, "changed");
    return { sent: 0, uploaded: 1 };
  });
  await expect(deliverPrivate(api, "room", { secure, restored: true, nonce: "n" })).rejects.toThrow("devices_changed");
  expect(api).toHaveBeenCalledTimes(1);
  await expect(deliverPrivate(api, "room", { secure, nonce: "new" })).rejects.toThrow("devices_changed");
  expect(api).toHaveBeenCalledTimes(1);
});

it("only sends missing parts to the verified devices", async () => {
  localStorage.setItem(key, "initial");
  const api = vi.fn(async () => ({ sent: 0, uploaded: 1 }));
  await deliverPrivate(api, "room", { secure, nonce: "n", restored: true });
  expect(api.mock.calls.map(([, body]) => body)).toEqual([
    undefined, { index: 1, nonce: "n", packet: "two" }, { nonce: "n", packet: "sealed" },
  ]);
});

it("saves an Android attachment without push and clears pending downloads on sign-out", async () => {
  vi.stubGlobal("location", new URL("https://inbox.example.test/?mobile=android"));
  const messages = [];
  const port = { postMessage: raw => messages.push(JSON.parse(raw)) };
  registerMobileInbox("alice", false);
  connectMobileVoice(vi.fn(), vi.fn());
  window.dispatchEvent(new MessageEvent("message", { data: "startupbot-mobile-voice", ports: [port] }));
  expect(messages).toEqual([]);
  const event = { preventDefault: vi.fn() };
  vi.stubGlobal("fetch", vi.fn(async () => new Response("OK")));
  saveOnAndroid(event, "file.txt", "blob:private");
  expect(event.preventDefault).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(messages).toHaveLength(1));
  expect(messages[0]).toMatchObject({ action: "savePrivate", name: "file.txt", size: 2 });
  port.onmessage({ data: JSON.stringify({ action: "readPrivate", id: messages[0].id, offset: 0 }) });
  await vi.waitFor(() => expect(messages[1]).toMatchObject({ action: "slice", data: "T0s=" }));
  saveOnAndroid(event, "again.txt", "blob:another");
  await vi.waitFor(() => expect(messages).toHaveLength(3));
  registerMobileInbox(null);
  port.onmessage({ data: JSON.stringify({ action: "readPrivate", id: messages[2].id, offset: 0 }) });
  registerMobileInbox("bob", true);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(messages.slice(3)).toEqual([{ action: "inboxReady", user: "bob" }]);
});

it("accepts the Android channel only in a standalone HTTPS document from a native sender", () => {
  vi.stubGlobal("location", new URL("https://inbox.example.test/?mobile=android"));
  const available = vi.fn();
  const native = () => new MessageEvent("message", { data: "startupbot-mobile-voice", ports: [{ postMessage: vi.fn() }] });
  vi.stubGlobal("opener", {});
  connectMobileVoice(vi.fn(), available);
  window.dispatchEvent(native());
  expect(available).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.stubGlobal("location", new URL("https://inbox.example.test/?mobile=android"));
  connectMobileVoice(vi.fn(), available);
  for (const sender of [{ source: window }, { origin: "https://other.example.test" }]) {
    window.dispatchEvent(new MessageEvent("message", { ...sender, data: "startupbot-mobile-voice", ports: [{}] }));
  }
  expect(available).not.toHaveBeenCalled();
  window.dispatchEvent(native());
  expect(available).toHaveBeenCalledOnce();
  expect(available.mock.calls[0][0].caption).toBeUndefined();
});

it("only offers Android clip captions after the current native port confirms support", async () => {
  vi.stubGlobal("location", new URL("https://inbox.example.test/?mobile=android"));
  vi.stubGlobal("navigator", { language: "vi-VN" });
  const connect = () => {
    const port = { postMessage: vi.fn() };
    const available = vi.fn();
    connectMobileVoice(vi.fn(), available);
    const nonce = crypto.randomUUID();
    window.dispatchEvent(new CustomEvent("startupbot-android-voice", { detail: nonce }));
    window.dispatchEvent(new MessageEvent("message", { data: "startupbot-mobile-voice", origin: "null", ports: [port] }));
    expect(available.mock.calls[0][0].caption).toBeUndefined();
    return { port, available, nonce };
  };
  const stale = connect(), active = connect();
  const response = nonce => ({ data: JSON.stringify({ action: "voiceCapabilities", caption: true, nonce }) });
  stale.port.onmessage(response(stale.nonce));
  active.port.onmessage(response());
  active.port.onmessage(response(stale.nonce));
  expect(stale.available).toHaveBeenCalledOnce();
  expect(active.available).toHaveBeenCalledOnce();
  active.port.onmessage(response(active.nonce));
  active.port.onmessage(response(active.nonce));
  expect(active.available).toHaveBeenCalledTimes(2);
  const bridge = active.available.mock.calls[1][0];
  vi.stubGlobal("OfflineAudioContext", class {
    async decodeAudioData() {
      return { length: 2, duration: 2 / 16000, sampleRate: 16000, getChannelData: () => Float32Array.of(1, -1) };
    }
  });
  active.port.postMessage.mockClear();
  await bridge.caption(new Blob(["clip"]), "old", () => false);
  expect(active.port.postMessage).not.toHaveBeenCalled();
  await bridge.caption(new Blob(["clip"]), "current", () => true);
  expect(active.port.postMessage).toHaveBeenCalledOnce();
  expect(JSON.parse(active.port.postMessage.mock.calls[0][0])).toMatchObject({
    action: "caption", id: "current", language: "vi-VN", pcm: "/38BgA==",
  });
});

it("requires an active, trusted captured touch before granting a mobile hold", () => {
  vi.stubGlobal("location", new URL("https://inbox.example.test/?mobile=ios"));
  vi.stubGlobal("webkit", {messageHandlers:{startupbotVoice:{postMessage: vi.fn()}}});
  vi.stubGlobal("navigator", {userActivation: {isActive:false}});
  const bridge = connectMobileVoice(vi.fn(), vi.fn());
  const mic = document.createElement("button");
  mic.id = "dictate-voice";
  document.body.append(mic);
  try {
    const event = new PointerEvent("pointerdown", { pointerId:1, pointerType:"touch", isPrimary:true, button:0 });
    mic.hasPointerCapture = () => true;
    mic.dispatchEvent(event);
    expect(bridge.requestHeldMicrophone(event)).toBe(false);
    expect(bridge.requestHeldMicrophone({isTrusted:true})).toBe(false);
    expect(bridge.requestMicrophone()).toBe(false);
  } finally { mic.remove(); }
});

it("resumes out-of-order binary transfers without replaying accepted chunks", async () => {
  localStorage.setItem(key, "initial");
  const parts = Array.from({ length: 7 }, (_, i) => new Blob([String(i)], { type: "application/octet-stream" }));
  const posted = [];
  const api = async (path, data) => {
    if (path.includes("/progress")) return { uploaded: 2, received: [0, 2], sent: 0 };
    if (data instanceof Blob) {
      const index = Number(new URLSearchParams(path.split("?")[1]).get("index"));
      expect(await data.text()).toBe(String(index));
      posted.push(index);
    } else {
      expect(data).toEqual({ nonce: "n", packet: "sealed" });
      posted.push("done");
    }
  };
  const item = { secure: { ...secure, envelope: { parts, packet: "sealed" } }, nonce: "n", restored: true };
  await deliverPrivate(api, "room", item);
  expect(posted.pop()).toBe("done");
  expect(posted.sort()).toEqual([1, 3, 4, 5, 6]);
});
