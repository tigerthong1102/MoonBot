// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "./i18n";

const fixture = vi.hoisted(() => ({
  engine: "fish-audio",
  config: { savedKeys: { fishAudioKey: { configured: true } } } as unknown,
}));
const fish = vi.hoisted(() => {
  const listeners = { line: undefined as undefined | ((line: unknown) => void), end: undefined as undefined | ((info: unknown) => void) };
  return {
    listeners,
    speechStart: vi.fn(async () => {}),
    speechStop: vi.fn(async () => {}),
    speechFinish: vi.fn(async () => {}),
    onSpeechTranscript: (cb: (line: unknown) => void) => { listeners.line = cb; return () => {}; },
    onSpeechEnd: (cb: (info: unknown) => void) => { listeners.end = cb; return () => {}; },
  };
});
vi.mock("./fish-speech", () => ({ fishSpeech: fish }));
vi.mock("@/state/store", () => ({ useStore: () => ({ state: { config: fixture.config } }) }));
vi.mock("@/components/DesktopCapabilities", async () => {
  const { initialDesktopCapabilities } = await import("./desktop");
  const capabilities = { ...initialDesktopCapabilities(), dictation: { available: true, get engine() { return fixture.engine; }, onDevice: false } };
  return { useDesktopCapabilities: () => ({ capabilities, ready: true }) };
});

import { cacheDesktopCapabilities, initialDesktopCapabilities } from "./desktop";
import { useComposerDictation } from "./use-composer-dictation";
import { stopListening } from "./speech";

type Dictation = ReturnType<typeof useComposerDictation>;

describe("composer dictation through Fish Audio", () => {
  let root: Root;
  let container: HTMLDivElement;
  let dictation: Dictation;
  let typed: string[];

  beforeEach(() => {
    cacheDesktopCapabilities({ ...initialDesktopCapabilities(), dictation: { available: true, engine: "fish-audio", onDevice: false } });
    fixture.config = { savedKeys: { fishAudioKey: { configured: true } } };
    typed = [];
    vi.clearAllMocks();
    const onText = (text: string) => typed.push(text);
    const Probe = () => { dictation = useComposerDictation({ draftId: "d", text: "", onText }); return null; };
    container = document.createElement("div");
    root = createRoot(container);
    flushSync(() => root.render(createElement(Probe)));
  });

  afterEach(() => {
    flushSync(() => root.unmount());
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    fixture.engine = "fish-audio";
    localStorage.removeItem("startupbot.dictation.tiny.language");
    delete window.ogb;
    cacheDesktopCapabilities(initialDesktopCapabilities());
  });

  const toggle = () => flushSync(() => dictation.toggle());

  it("finishes and transcribes when the mic is clicked off, keeping the session until its end arrives", () => {
    toggle();
    expect(fish.speechStart).toHaveBeenCalledOnce();
    toggle();
    expect(fish.speechFinish).toHaveBeenCalledOnce();
    expect(fish.speechStop).not.toHaveBeenCalled();
    expect(dictation.recording).toBe(true);
    flushSync(() => fish.listeners.line!({ partial: false, text: "hello" }));
    flushSync(() => fish.listeners.end!({ code: 0, reason: "completed" }));
    expect(typed).toEqual(["hello"]);
    expect(dictation.recording).toBe(false);
    expect(fish.speechStop).not.toHaveBeenCalled();
  });

  it("discards the clip when dictation is stopped some other way", () => {
    toggle();
    flushSync(() => dictation.stop());
    expect(fish.speechStop).toHaveBeenCalledOnce();
    expect(fish.speechFinish).not.toHaveBeenCalled();
    expect(dictation.recording).toBe(false);
  });

  it("shows the message a failed end carries", () => {
    toggle();
    flushSync(() => fish.listeners.end!({ code: 1, reason: "microphone-blocked", message: t("call.live.micBlocked") }));
    expect(dictation.speechError).toBe(t("call.live.micBlocked"));
  });

  it("discards the next call's transcript when a call takes over the fallback", () => {
    window.ogb = { platform: "darwin" } as NonNullable<Window["ogb"]>;
    vi.stubGlobal("Worker", class { constructor() { throw new Error("unavailable"); } });
    toggle();
    expect(fish.speechStart).toHaveBeenCalledOnce();
    flushSync(() => {
      stopListening();
      fish.listeners.line!({ text: "call" });
    });
    expect(typed).toEqual([]);
    expect(dictation.recording).toBe(false);
    expect(fish.speechStop).toHaveBeenCalledOnce();
  });

  it("can start locally without a provider key and refuses an unconfigured fallback", () => {
    fixture.config = null;
    window.ogb = { platform: "win32" } as NonNullable<Window["ogb"]>;
    let fail!: () => void;
    vi.stubGlobal("Worker", class {
      onerror!: () => void;
      postMessage() { fail = () => this.onerror(); }
      terminate() {}
    });
    flushSync(() => root.render(createElement(() => {
      dictation = useComposerDictation({ draftId: "d", text: "", onText: () => {} });
      return null;
    })));
    expect(dictation.ready).toBe(true);
    toggle();
    flushSync(fail);
    expect(dictation.recording).toBe(false);
    expect(dictation.speechError).toBe(t("composer.dictation.unavailable"));
    expect(fish.speechStart).not.toHaveBeenCalled();
  });

  it.each(["win32", "darwin"])("requires a new tap when %s changes to a server provider during preparation", platform => {
    const engine = platform === "win32" ? "windows-speech" : "apple-speech";
    fixture.engine = engine;
    cacheDesktopCapabilities({ ...initialDesktopCapabilities(), dictation: { available: true, engine, onDevice: true } });
    fixture.config = null;
    const speechStart = vi.fn();
    window.ogb = { platform, speechStart } as unknown as NonNullable<Window["ogb"]>;
    let fail!: () => void;
    vi.stubGlobal("Worker", class {
      onerror!: () => void;
      postMessage() { fail = () => this.onerror(); }
      terminate() {}
    });
    const onText = vi.fn();
    function Probe() {
      dictation = useComposerDictation({ draftId: "d", text: "", onText });
      return null;
    }
    flushSync(() => root.render(createElement(Probe)));
    toggle();
    fixture.config = { tts: { provider: "deepseek" }, deepseek: { configured: true } };
    flushSync(() => root.render(createElement(Probe)));
    flushSync(fail);
    expect(dictation.recording).toBe(false);
    expect(dictation.speechError).toBe(t("composer.dictation.unavailable"));
    expect(speechStart).not.toHaveBeenCalled();
    expect(fish.speechStart).not.toHaveBeenCalled();

    // The same provider is available when selected before a fresh tap.
    toggle();
    flushSync(fail);
    expect(fish.speechStart).toHaveBeenCalledOnce();
    expect(speechStart).not.toHaveBeenCalled();
    flushSync(() => dictation.stop());
  });

  it.each(["win32", "darwin"])("keeps a manual language on the %s system helper despite provider settings", platform => {
    const engine = platform === "win32" ? "windows-speech" : "apple-speech";
    fixture.engine = engine;
    cacheDesktopCapabilities({ ...initialDesktopCapabilities(), dictation: { available: true, engine, onDevice: true } });
    if (platform === "darwin") fixture.config = { tts: { provider: "deepseek" } };
    const speechStart = vi.fn(async () => {});
    const speechStop = vi.fn(async () => {});
    window.ogb = {
      platform, speechStart, speechStop,
      onSpeechTranscript: fish.onSpeechTranscript, onSpeechEnd: fish.onSpeechEnd,
    } as unknown as NonNullable<Window["ogb"]>;
    localStorage.setItem("startupbot.dictation.tiny.language", "ca");
    vi.stubGlobal("Worker", class { constructor() { throw new Error("Worker unavailable"); } });
    toggle();
    expect(speechStart).toHaveBeenCalledWith({ fallbackLanguage: "ca-ES", explicitLanguage: true });
    expect(fish.speechStart).not.toHaveBeenCalled();
    const late = fish.listeners.line!;
    if (platform === "darwin") {
      vi.spyOn(document, "hidden", "get").mockReturnValue(true);
      flushSync(() => document.dispatchEvent(new Event("visibilitychange")));
    } else {
      flushSync(() => window.dispatchEvent(new Event("pagehide")));
    }
    expect(speechStop).toHaveBeenCalledOnce();
    expect(dictation.recording).toBe(false);
    flushSync(() => late({ text: "late" }));
    expect(typed).toEqual([]);
  });

  it("does not start a worker or a fallback for a hidden window", () => {
    window.ogb = { platform: "darwin" } as NonNullable<Window["ogb"]>;
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const Worker = vi.fn(class { constructor() { throw new Error("disabled"); } });
    vi.stubGlobal("Worker", Worker);
    toggle();
    expect(Worker).not.toHaveBeenCalled();
    expect(fish.speechStart).not.toHaveBeenCalled();
    expect(dictation.recording).toBe(false);
  });

  it("is not ready without a saved Fish Audio key", () => {
    expect(dictation.ready).toBe(true);
    fixture.config = null;
    flushSync(() => root.render(createElement(() => { dictation = useComposerDictation({ draftId: "d", text: "", onText: () => {} }); return null; })));
    expect(dictation.ready).toBe(false);
  });
});
