// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bot } from "@/state/store";
import { restoreComposerDraft } from "@/lib/drafts";
import { t } from "@/lib/i18n";
import { tinyLanguageKey } from "@/lib/tiny-dictation";
import { composerListening, stopListening } from "@/lib/speech";
import { isMacPlatform } from "@/lib/keyboard-shortcuts";

const fixture = vi.hoisted(() => ({ dispatch: vi.fn() }));
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return { ...original, useStore: () => ({
    state: { ...original.initialState, bots: [bot], instances: [{
      instanceId: "fake", driverKind: "claude", displayName: "Fake", capabilities: {}, models: { options: [] },
    }] },
    dispatch: fixture.dispatch,
  }) };
});
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
// The model picker in Advanced mode's footer reads a store this file does not build.
vi.mock("./ModelPicker", () => ({ ModelPicker: () => null }));
vi.mock("@/lib/use-slash-skills", () => ({ useSlashSkills: () => [] }));
vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => false }));
vi.mock("./CallView", () => ({ CallButton: () => null }));
// A whole capabilities object: Advanced mode (on whenever a saved draft exists) renders the place chip, which reads
// host.platform.
vi.mock("./DesktopCapabilities", async () => {
  const { initialDesktopCapabilities } = await import("@/lib/desktop");
  const capabilities = { ...initialDesktopCapabilities(), dictation: { available: true, engine: "apple-speech", onDevice: true } };
  return { useDesktopCapabilities: () => ({ capabilities, ready: true }) };
});

import { Composer } from "./Composer";
import { usePaidTranscript } from "./paid-transcript";

const bot: Bot = {
  id: "dictation-bot", threadId: "dictation-thread", name: "Fixture", title: "", description: "",
  color: "blue", notifications: false, unread: false, busy: false, messages: [],
  modelSelection: { instanceId: "fake", model: "fake" },
};
const draftId = `bot:${bot.id}:${bot.threadId}`;
type Transcript = { partial?: boolean; text?: string; error?: string };

describe("native dictation in the real composer", () => {
  let root: Root;
  let container: HTMLDivElement;
  let transcript: (line: Transcript) => void;
  let end: (info: { code: number; reason?: string }) => void;
  let speechStop: ReturnType<typeof vi.fn>;
  let speechStart: ReturnType<typeof vi.fn>;

  const input = () => container.querySelector("textarea")!;
  const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const click = (label: string) => flushSync(() => button(label)!.click());
  const hear = (text: string) => flushSync(() => transcript({ text, partial: true }));

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", {status:404})));
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
    speechStop = vi.fn().mockResolvedValue(undefined);
    speechStart = vi.fn().mockResolvedValue(undefined);
    window.ogb = {
      speechStart, speechStop,
      onSpeechTranscript: (cb: typeof transcript) => { transcript = cb; return vi.fn(); },
      onSpeechEnd: (cb: typeof end) => { end = cb; return vi.fn(); },
    } as unknown as typeof window.ogb;
    restoreComposerDraft(draftId, { text: "", attachments: [] });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    flushSync(() => root.render(createElement(Composer, { bot })));
    click(t("composer.dictation.start"));
    expect(speechStart).toHaveBeenCalledOnce();
  });

  afterEach(() => {
    flushSync(() => root.unmount());
    container.remove();
    restoreComposerDraft(draftId, { text: "", attachments: [] });
    restoreComposerDraft(`bot:${bot.id}:other-thread`, { text: "", attachments: [] });
    localStorage.removeItem(tinyLanguageKey);
    delete window.ogb;
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("stops dictation before sending a paid file alone and ignores late words in the next draft", async () => {
    flushSync(() => end({code:0}));
    const profile = {...bot, threadId:"paid-dictation"};
    function Chat() {
      const {transcript} = usePaidTranscript(profile);
      return createElement(Composer, {bot:profile, paidTranscript:transcript});
    }
    const start = vi.fn(async (request:{accountId:string; streamId:string}) => request);
    Object.assign(window.ogb!, {paidPlanChat:{
      status:async () => ({ready:true, accountId:"buyer", sessionScope:"local", plan:"plus", ends:Date.now()+86400000,
        remaining:80, models:["openrouter/auto"], attachments:true}),
      start, prepare:async () => ({prepared:true}), onStream:() => () => {}, cancel:async () => true,
    }});
    flushSync(() => root.render(createElement(Chat)));
    await vi.waitFor(() => expect(container.querySelector("[data-paid-plan-picker] button")?.textContent).toContain("Smart Auto"));
    const file = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    click(t("composer.attachFiles"));
    Object.defineProperty(file, "files", {value:[new File(["Test"], "voice.txt", {type:"text/plain"})]});
    flushSync(() => file.dispatchEvent(new Event("change", {bubbles:true})));
    await vi.waitFor(() => expect(container.textContent).toContain("voice.txt"), {timeout:5000});
    click(t("composer.dictation.start"));
    expect(speechStart).toHaveBeenCalledTimes(2);
    flushSync(() => container.querySelector<HTMLButtonElement>("[data-composer-send]")!.click());
    expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      text:t("chat.file.summary"), attachments:{documents:["voice.txt\nTest"], images:[]},
    }));
    hear("Late speech");
    expect(input().value).toBe("");
    expect(speechStop).toHaveBeenCalledBefore(start);
    expect(fixture.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({type:"send"}));
  });

  it.each(["darwin", "win32"])("tries TinyASR first on %s and keeps the draft on fallback", platform => {
    hear("Draft");
    flushSync(() => end({ code: 0 }));
    Object.assign(window.ogb!, { platform });
    localStorage.setItem(tinyLanguageKey, "vi");
    const workers: { onmessage: (message: { data: unknown }) => void }[] = [];
    vi.stubGlobal("Worker", class {
      onmessage!: (message: { data: unknown }) => void;
      constructor() { workers.push(this); }
      postMessage() {}
      terminate() {}
    });
    click(t("composer.dictation.start"));
    expect(workers).toHaveLength(1);
    expect(speechStart).toHaveBeenCalledOnce();
    flushSync(() => workers[0].onmessage({ data: { failed: true } }));
    expect(speechStart).toHaveBeenLastCalledWith({ fallbackLanguage: "vi-VN", explicitLanguage: true });
    expect(speechStart).toHaveBeenCalledTimes(2);
    hear("xin chào");
    expect(input().value).toBe("Draft xin chào");
    flushSync(() => workers[0].onmessage({ data: { text: "late", final: true } }));
    expect(input().value).toBe("Draft xin chào");
    flushSync(() => end({ code: 1, reason: "speech-language-missing" }));
    expect(container.textContent).toContain(t("browserVoice.unavailable"));
    expect(container.textContent).not.toContain(t("composer.dictation.languageMissing"));
    expect(input().value).toBe("Draft xin chào");
  });

  it.each([true, false])("gates a paired desktop voice attachment on the local renderer (ownPage %s)", ownPage => {
    flushSync(() => end({ code: 0 }));
    const getUserMedia = vi.fn();
    vi.stubGlobal("navigator", { ...navigator, mediaDevices: { getUserMedia } });
    vi.stubGlobal("MediaRecorder", class { static isTypeSupported() { return true; } });
    Object.assign(window.ogb!, { remoteClient: { active: true }, app: { ownPage } });
    flushSync(() => root.render(createElement(Composer, { bot: { ...bot } })));
    const mic = container.querySelector('[data-composer-end="mic"]');
    expect(mic).toBeTruthy();
    expect(mic?.getAttribute("aria-keyshortcuts")).toBe(ownPage ? "Shift+Enter" : null);
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("keeps the draft when a call takes over without an end event from the helper", () => {
    hear("Draft");
    const staleTranscript = transcript;
    const staleEnd = end;
    expect(composerListening()).toBe(true);
    flushSync(() => stopListening());
    expect(composerListening()).toBe(false);
    expect(speechStop).toHaveBeenCalledOnce();
    expect(button(t("composer.dictation.start"))).toBeTruthy();
    click(t("composer.dictation.start"));
    flushSync(() => {
      staleTranscript({ text: "Late", partial: false });
      staleEnd({ code: 1 });
    });
    expect(composerListening()).toBe(true);
    expect(input().value).toBe("Draft");
    hear("continued");
    expect(input().value).toBe("Draft continued");
  });

  it("cancels an initializing mic on hide without starting a fallback", () => {
    flushSync(() => end({ code: 0 }));
    Object.assign(window.ogb!, { platform: "win32" });
    const terminate = vi.fn();
    let late!: () => void;
    vi.stubGlobal("Worker", class {
      onmessage!: (message: { data: unknown }) => void;
      postMessage() { late = () => this.onmessage({ data: { failed: true } }); }
      terminate = terminate;
    });
    click(t("composer.dictation.start"));
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    flushSync(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(terminate).toHaveBeenCalledOnce();
    flushSync(late);
    expect(speechStart).toHaveBeenCalledOnce();
    expect(container.textContent).not.toContain("TinyASR");
  });

  it("places TinyASR corrections in the draft and never sends them automatically", () => {
    flushSync(() => end({ code: 0 }));
    Object.assign(window.ogb!, { platform: "darwin" });
    let deliver!: (data: { text: string; final?: boolean }) => void;
    vi.stubGlobal("Worker", class {
      onmessage!: (message: { data: unknown }) => void;
      postMessage() { deliver = data => this.onmessage({ data }); }
      terminate() {}
    });
    click(t("composer.dictation.start"));
    flushSync(() => deliver({ text: "Mở" }));
    expect(input().value).toBe("Mở");
    flushSync(() => deliver({ text: "Mở GitHub", final: true }));
    expect(input().value).toBe("Mở GitHub");
    expect(fixture.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "send" }));
    expect(speechStart).toHaveBeenCalledOnce();
  });

  it("finishes once on mic stop, accepts the final correction, and waits for explicit Send", () => {
    flushSync(() => end({ code: 0 }));
    const speechFinish = vi.fn(async () => {});
    window.ogb!.speechFinish = speechFinish;
    click(t("composer.dictation.start"));
    expect(speechStart).toHaveBeenLastCalledWith({ fallbackLanguage: "en-US" });
    hear("xin");
    click(t("composer.dictation.stop"));
    click(t("composer.dictation.stop"));
    expect(speechFinish).toHaveBeenCalledOnce();
    expect(speechStop).not.toHaveBeenCalled();
    hear("xin chào");
    flushSync(() => transcript({text:"xin chào", partial:false}));
    flushSync(() => end({code:0}));
    expect(input().value).toBe("xin chào");
    expect(fixture.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({type:"send"}));
    click(t("composer.send.message"));
    expect(fixture.dispatch).toHaveBeenCalledWith(expect.objectContaining({type:"send", text:"xin chào"}));
  });

  it.each(["pagehide", "logout", "network", "network after final", "manual edit"] as const)(
    "discards unconfirmed inline browser speech on %s without losing the draft", async reason => {
      hear("Existing");
      flushSync(() => end({code:0}));
      vi.stubEnv("VITE_STARTUPBOT_BROWSER_APP", "1");
      vi.stubGlobal("isSecureContext", true);
      class Engine {
        onresult!: (event: unknown) => void;
        onerror!: (event: {error:string}) => void;
        onend!: () => void;
        start() { engines.push(this); }
        abort = vi.fn();
      }
      const engines: Engine[] = [];
      vi.stubGlobal("SpeechRecognition", Engine);
      flushSync(() => root.render(createElement(Composer, {bot})));
      click(t("composer.dictation.start"));
      flushSync(() => document.querySelector<HTMLButtonElement>("[data-voice-device]")!.click());
      await Promise.resolve();
      const engine = engines[0];
      const partial = Object.assign([{transcript:"unconfirmed"}], {isFinal:false});
      const final = Object.assign([{transcript:"confirmed"}], {isFinal:true});
      const results = reason === "network after final" ? [final, partial] : [partial];
      flushSync(() => engine.onresult({results}));
      expect(input().value).toBe(reason === "network after final" ? "Existing confirmed unconfirmed" : "Existing unconfirmed");
      if (reason === "manual edit") {
        const change = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
        flushSync(() => {
          change.call(input(), "Edited");
          input().dispatchEvent(new Event("input", {bubbles:true}));
        });
      }
      const expected = reason === "manual edit" ? "Edited" : reason === "network after final" ? "Existing confirmed" : "Existing";
      flushSync(() => {
        if (reason.startsWith("network")) engine.onerror({error:"network"});
        else if (reason === "logout") window.dispatchEvent(new StorageEvent("storage", {key:"startupbot.web.session"}));
        else window.dispatchEvent(new Event("pagehide"));
      });
      expect(input().value).toBe(expected);
      flushSync(() => engine.onend());
      expect(input().value).toBe(expected);
      expect(fixture.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({type:"send"}));
    },
  );

  it("dictates browser speech into an existing draft after disclosure and never sends on its own", async () => {
    hear("Existing");
    flushSync(() => end({code:0}));
    vi.stubEnv("VITE_STARTUPBOT_BROWSER_APP", "1");
    vi.stubGlobal("isSecureContext", true);
    const engines: {onresult(e: unknown): void; onend(): void}[] = [];
    const finish = vi.fn();
    vi.stubGlobal("SpeechRecognition", class {
      onresult!: (event: unknown) => void;
      onend!: () => void;
      start() { engines.push(this); }
      stop = finish;
      abort = vi.fn();
    });
    flushSync(() => root.render(createElement(Composer, {bot})));
    click(t("composer.dictation.start"));
    expect(engines).toHaveLength(0);
    const optIn = document.querySelector<HTMLButtonElement>("[data-voice-device]");
    expect(optIn).not.toBeNull();
    flushSync(() => optIn!.click());
    await Promise.resolve();
    const say = (transcript: string) => flushSync(() => engines.at(-1)!.onresult({results:[[{transcript}]]}));
    say("new");
    expect(input().value).toBe("Existing new");
    click(t("composer.dictation.stop"));
    expect(finish).toHaveBeenCalledOnce();
    say("new words");
    flushSync(() => engines.at(-1)!.onend());
    expect(input().value).toBe("Existing new words");
    expect(fixture.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({type:"send"}));
    click(t("composer.dictation.start"));
    await Promise.resolve();
    expect(document.querySelector("[data-voice-device]")).toBeNull();
    const interim = Object.assign([{transcript:"unconfirmed"}], {isFinal:false});
    flushSync(() => engines.at(-1)!.onresult({results:[interim]}));
    expect(input().value).toBe("Existing new words unconfirmed");
    flushSync(() => engines.at(-1)!.onresult({results:[]}));
    expect(input().value).toBe("Existing new words");
    flushSync(() => engines.at(-1)!.onresult({results:[interim]}));
    flushSync(() => engines.at(-1)!.onend());
    expect(input().value).toBe("Existing new words");
    click(t("composer.dictation.start"));
    await Promise.resolve();
    say("more");
    expect(input().value).toBe("Existing new words more");
    const change = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    flushSync(() => {
      change.call(input(), "Edited by hand");
      input().dispatchEvent(new Event("input", {bubbles:true}));
    });
    say("late");
    expect(input().value).toBe("Edited by hand");
    expect(fixture.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({type:"send"}));
    click(t("composer.send.message"));
    expect(fixture.dispatch).toHaveBeenCalledWith(expect.objectContaining({type:"send", text:"Edited by hand"}));
  });

  it("does not erase dictated text on empty partial/final callbacks", () => {
    hear("ここまで入力した文章。");
    hear("");
    expect(input().value).toBe("ここまで入力した文章。");
    flushSync(() => transcript({ text: "", partial: false }));
    expect(input().value).toBe("ここまで入力した文章。");
  });

  it("stops synchronously on Send and rejects both late speech and end events", () => {
    hear("送信する文章。");
    click(t("composer.send.message"));
    expect(speechStop).toHaveBeenCalled();
    expect(fixture.dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "send", text: "送信する文章。" }));
    expect(input().value).toBe("");
    hear("送信する文章。");
    hear("送った後の独り言。");
    flushSync(() => end({ code: 1, reason: "recognition-error" }));
    expect(input().value).toBe("");
    expect(button(t("composer.dictation.start"))).not.toBeNull();
    expect(container.textContent).not.toContain(t("composer.dictation.failed"));
  });

  it("also stops on keyboard Send", () => {
    hear("Enterで送信。");
    flushSync(() => input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(speechStop).toHaveBeenCalled();
    hear("遅れた結果。");
    expect(input().value).toBe("");
  });

  it("stops and starts again with the dictation shortcut in the text field", () => {
    const press = () => {
      const event = new KeyboardEvent("keydown", { key: "d", code: "KeyD", bubbles: true, cancelable: true, ...(isMacPlatform() ? { metaKey: true } : { ctrlKey: true }) });
      flushSync(() => input().dispatchEvent(event));
      return event;
    };
    expect(press().defaultPrevented).toBe(true);
    expect(speechStop).toHaveBeenCalledOnce();
    expect(button(t("composer.dictation.start"))).not.toBeNull();
    press();
    expect(speechStart).toHaveBeenCalledTimes(2);
    expect(button(t("composer.dictation.stop"))).not.toBeNull();
  });

  it("ignores the repeats of a held dictation shortcut", () => {
    const press = (repeat: boolean) => {
      const event = new KeyboardEvent("keydown", { key: "d", code: "KeyD", repeat, bubbles: true, cancelable: true, ...(isMacPlatform() ? { metaKey: true } : { ctrlKey: true }) });
      flushSync(() => input().dispatchEvent(event));
      return event;
    };
    press(false);
    expect(speechStop).toHaveBeenCalledOnce();
    expect(press(true).defaultPrevented).toBe(true);
    expect(press(true).defaultPrevented).toBe(true);
    expect(speechStart).toHaveBeenCalledOnce();
    expect(button(t("composer.dictation.start"))).not.toBeNull();
  });

  it("accepts multiple recognition results before React paints", () => {
    flushSync(() => {
      transcript({ text: "一", partial: true });
      transcript({ text: "一度に届いた文章。", partial: true });
    });
    expect(input().value).toBe("一度に届いた文章。");
    expect(speechStop).not.toHaveBeenCalled();
  });

  it("keeps the Stop button available after the first transcript and can resume", () => {
    hear("最初の文章。");
    expect(button(t("composer.dictation.stop"))).not.toBeNull();
    click(t("composer.dictation.stop"));
    const late = transcript;
    click(t("composer.dictation.start"));
    flushSync(() => late({ text: "古いセッション", partial: true }));
    expect(input().value).toBe("最初の文章。");
    hear("追加の文章。");
    expect(input().value).toBe("最初の文章。 追加の文章。");
  });

  it("does not overwrite a manual draft edit", () => {
    hear("音声の文章。");
    flushSync(() => restoreComposerDraft(draftId, { text: "手で訂正した文章。", attachments: [] }));
    hear("音声の文章。古い追記。");
    expect(input().value).toBe("手で訂正した文章。");
    expect(speechStop).toHaveBeenCalled();
  });

  it("does not start recognition or copy old transcripts into another thread", async () => {
    hear("元スレッドの文章。");
    const previous = transcript;
    flushSync(() => root.render(createElement(Composer, { bot: { ...bot, threadId: "other-thread" } })));
    await expect.poll(() => input().value).toBe("");
    flushSync(() => previous({ text: "元スレッドの遅い結果。", partial: true }));
    expect(input().value).toBe("");
    expect(speechStart).toHaveBeenCalledOnce();
    flushSync(() => root.render(createElement(Composer, { bot })));
    await expect.poll(() => input().value).toBe("元スレッドの文章。");
  });

  it("says Windows has no recognizer for the language instead of asking to try again", () => {
    Object.assign(window.ogb!, { platform: "win32" });
    flushSync(() => end({ code: 1, reason: "speech-language-missing" }));
    expect(container.textContent).toContain(t("composer.dictation.languageMissing"));
    expect(container.textContent).not.toContain(t("composer.dictation.failed"));
  });

  it("still asks to try again for other helper failures", () => {
    flushSync(() => end({ code: 1, reason: "helper-start-failed" }));
    expect(container.textContent).toContain(t("composer.dictation.failed"));
  });

  it("retains text when recognition ends in an error", () => {
    hear("失敗しても残す文章。");
    flushSync(() => end({ code: 1, reason: "recognition-error" }));
    hear("");
    expect(input().value).toBe("失敗しても残す文章。");
  });
});
