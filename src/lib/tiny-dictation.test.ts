// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stopListening } from "./speech";
import { startTinyDictation, tinyEnabled, tinyLanguageKey, tinyPreference, tinySystemTag } from "./tiny-dictation";

class FakeWorker {
  static current: FakeWorker;
  constructor() { FakeWorker.current = this; }
  terminate = vi.fn();
  postMessage = vi.fn();
  onmessage!: (event: {data: unknown}) => Promise<void>;
}

describe("offline composer dictation", () => {
  const open = vi.fn();
  const stop = vi.fn();
  const callbacks = { update: vi.fn(), end: vi.fn(), ready: vi.fn(), fallback: vi.fn() };
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("Worker", FakeWorker);
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: open } });
    vi.stubGlobal("AudioContext", class {
      destination = {};
      createScriptProcessor() { return { disconnect() {}, connect() {} }; }
      createMediaStreamSource() { return { connect() {} }; }
      async resume() {}
      async close() {}
    });
    open.mockResolvedValue({ getTracks: () => [{ stop }] });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.removeItem(tinyPreference);
    localStorage.removeItem(tinyLanguageKey);
    delete window.ogb;
  });
  it.each(["darwin", "win32", "linux"])("selects the desktop default on %s", platform => {
    window.ogb = { platform } as NonNullable<Window["ogb"]>;
    expect(tinyEnabled()).toBe(platform !== "linux");
    localStorage.setItem(tinyPreference, "off");
    expect(tinyEnabled()).toBe(false);
  });
  it.each([["ar-x-levant", "ar-LB"], ["ar-x-gulf", "ar-AE"], ["uz-x-ru", "uz-UZ"], ["ja-hira", "ja-JP"], ["zh-tw", "zh-tw"]])(
    "uses a suitable device locale for %s", (id, expected) => expect(tinySystemTag(id)).toBe(expected),
  );
  it("chooses a decoder independently of the interface and can restore the default", () => {
    localStorage.setItem(tinyLanguageKey, "sr-latn");
    const first = startTinyDictation("vi", callbacks);
    expect(FakeWorker.current.postMessage).toHaveBeenCalledWith({ tag: "sr-latn" });
    first.cancel();
    localStorage.setItem(tinyLanguageKey, "");
    const second = startTinyDictation("vi", callbacks);
    expect(FakeWorker.current.postMessage).toHaveBeenCalledWith({ tag: "vi" });
    second.cancel();
  });
  it("keeps a remote workspace on its existing speech path", () => {
    window.ogb = { platform: "darwin", app: { version: "test", ownPage: false } } as NonNullable<Window["ogb"]>;
    expect(tinyEnabled()).toBe(false);
  });
  it("clears ownership and the timer if the first worker message throws", () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal("Worker", class extends FakeWorker {
        override postMessage = vi.fn(() => { throw new Error("closed"); });
      });
      expect(() => startTinyDictation("vi", callbacks)).toThrow("closed");
      expect(FakeWorker.current.terminate).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(101_000);
      expect(callbacks.fallback).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it("falls back before capture, never after cancel", async () => {
    startTinyDictation("fil", callbacks);
    await FakeWorker.current.onmessage({ data: { failed: true } });
    expect(callbacks.fallback).toHaveBeenCalledOnce();
    startTinyDictation("vi", callbacks).cancel();
    await FakeWorker.current.onmessage({ data: { ready: true } });
    expect(open).not.toHaveBeenCalled();
  });
  it("releases the local mic on call takeover and drops late frames", async () => {
    startTinyDictation("vi", callbacks);
    const worker = FakeWorker.current;
    await worker.onmessage({ data: { ready: true } });
    stopListening();
    expect(stop).toHaveBeenCalledOnce();
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(callbacks.end).toHaveBeenCalledWith(false);
    await worker.onmessage({ data: { text: "stale" } });
    expect(callbacks.update).not.toHaveBeenCalled();
  });
  it("stops the microphone before draining the final result", async () => {
    const task = startTinyDictation("vi", callbacks);
    const worker = FakeWorker.current;
    await worker.onmessage({ data: { ready: true } });
    await worker.onmessage({ data: { text: "mở" } });
    task.finish();
    expect(stop).toHaveBeenCalledOnce();
    expect(worker.postMessage).toHaveBeenLastCalledWith({ finish: true });
    await worker.onmessage({ data: { text: "Mở StartupBot", final: true } });
    expect(callbacks.update).toHaveBeenLastCalledWith("Mở StartupBot");
    expect(callbacks.end).toHaveBeenCalledWith(false);
    expect(worker.terminate).toHaveBeenCalledOnce();
  });
  it("does not retry captured speech or a refused permission with a provider", async () => {
    open.mockRejectedValueOnce(new Error("denied"));
    startTinyDictation("vi", callbacks);
    await FakeWorker.current.onmessage({ data: { ready: true } });
    expect(callbacks.fallback).not.toHaveBeenCalled();
    expect(callbacks.end).toHaveBeenCalledWith(true);
  });
});

describe("recorded Inbox audio", () => {
  it("limits clip size, never opens a second microphone, and cancels before a late result", async () => {
    const { captionInboxSamples } = await import("./voice-caption");
    vi.stubGlobal("ogb", {platform:"win32"});
    const controller = new AbortController();
    expect(() => captionInboxSamples("AA==", controller.signal)).toThrow();
    expect(() => captionInboxSamples("AAAA".repeat(661335), controller.signal)).toThrow();
    const terminate = vi.fn();
    const post = vi.fn();
    let reply!: (message: object) => void;
    vi.stubGlobal("Worker", class {
      onmessage!: (event: { data: object }) => void;
      terminate = terminate;
      postMessage = post;
      constructor() { reply = data => this.onmessage({ data }); }
    });
    const getUserMedia = vi.fn();
    vi.stubGlobal("navigator", {mediaDevices:{getUserMedia}});
    localStorage.setItem(tinyLanguageKey, "vi");
    try {
      const result = captionInboxSamples("AEAAwA==", controller.signal);
      expect(post.mock.calls[0][0]).toEqual({tag:"vi"});
      reply({ready:true});
      expect(Array.from(post.mock.calls[1][0] as Float32Array)).toEqual([0.5, -0.5]);
      controller.abort();
      reply({final:true, text:"late"});
      await expect(result).rejects.toThrow();
      expect(post).toHaveBeenCalledTimes(2);
      expect(terminate).toHaveBeenCalledOnce();
      const second = captionInboxSamples("AEAAwA==", new AbortController().signal);
      reply({ ready: true });
      reply({ text: "Mở GitHub" });
      reply({ final: true, text: "" });
      await expect(second).resolves.toBe("Mở GitHub");
      expect(getUserMedia).not.toHaveBeenCalled();
    } finally {
      localStorage.removeItem(tinyLanguageKey);
      vi.unstubAllGlobals();
    }
  });
});
