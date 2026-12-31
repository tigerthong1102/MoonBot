// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { VoiceMessageMic } from "./VoiceMessageMic";
import { t } from "@/lib/i18n";

let root: Root;
let container: HTMLDivElement;
const attach = vi.fn(), error = vi.fn(), toggle = vi.fn(), stop = vi.fn();
const stream = {getTracks: () => [{stop}]};
const acquire = vi.fn(async () => stream);
const sessions: Recorder[] = [];
const recorder = () => sessions.at(-1)!;
class Recorder {
  static isTypeSupported(type: string) { return type.startsWith("audio/webm"); }
  state = "inactive";
  ondataavailable!: (event: {data: Blob}) => void;
  onstop!: () => void;
  start() { sessions.push(this); this.state = "recording"; }
  stop() {
    this.state = "inactive";
    this.ondataavailable({ data: new Blob(["audio"]) });
    this.onstop();
  }
}
const mic = () => container.querySelector("button")!;
const pointer = (type: string) => flushSync(() =>
  mic().dispatchEvent(new PointerEvent(type, { bubbles:true, pointerId:1, isPrimary:true, button:0 })));
const click = () => flushSync(() => mic().dispatchEvent(new MouseEvent("click", { bubbles:true, detail:1 })));
const preview = () => document.querySelector("dialog");
const review = (label:string) => flushSync(() =>
  [...preview()!.querySelectorAll("button")].find(el => el.textContent === label)!.click());
const hold = async () => {
  pointer("pointerdown");
  await vi.advanceTimersByTimeAsync(400);
  flushSync(() => {});
};
beforeEach(() => {
  vi.useFakeTimers();
  attach.mockResolvedValue(true);
  vi.stubGlobal("ogb", {});
  vi.stubGlobal("MediaRecorder", Recorder);
  vi.stubGlobal("navigator", {mediaDevices:{ getUserMedia:acquire }});
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype,"pause").mockImplementation(() => {});
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  flushSync(() => root.render(createElement(VoiceMessageMic, {className:"",dictating:false,attach,error,toggle})));
});
afterEach(() => {
  sessions.length = 0;
  flushSync(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("reserves a short click for dictation and only attaches confirmed recordings", async () => {
  pointer("pointerdown");
  await vi.advanceTimersByTimeAsync(399);
  pointer("pointerup");
  click();
  expect(toggle).toHaveBeenCalledOnce();
  expect(acquire).not.toHaveBeenCalled();
  await hold();
  expect(recorder().state).toBe("recording");
  pointer("pointerup");
  click();
  expect(toggle).toHaveBeenCalledOnce();
  expect(stop).toHaveBeenCalledOnce();
  expect(preview()?.querySelector("audio")?.controls).toBe(true);
  expect(attach).not.toHaveBeenCalled();
  review(t("common.cancel"));
  expect(attach).not.toHaveBeenCalled();
  expect(URL.revokeObjectURL).toHaveBeenCalledOnce();
  await hold();
  pointer("pointerup");
  review(t("personalInbox.attach"));
  expect(attach).toHaveBeenCalledOnce();
  expect(attach.mock.calls[0][0]).toMatchObject({name:"startupbot-voice.weba", type:"audio/webm", size:5});
  await vi.advanceTimersByTimeAsync(0);
  flushSync(() => {});
  expect(preview()).toBeNull();
  expect(error).not.toHaveBeenCalled();
});
it("exposes recording as the primary action when dictation is unavailable", async () => {
  flushSync(() => root.render(createElement(VoiceMessageMic, {className:"",dictating:false,attach,error})));
  expect(mic().getAttribute("aria-label")).toBe(t("personalInbox.recordVoice"));
  expect(mic().title).toContain(t("personalInbox.recordVoice"));
  expect(mic().title).not.toContain("Ctrl+D");
  flushSync(() => mic().click());
  await vi.advanceTimersByTimeAsync(0);
  expect(recorder().state).toBe("recording");
  expect(mic().getAttribute("aria-label")).toBe(t("personalInbox.stopRecording"));
  click();
  expect(stop).toHaveBeenCalledOnce();
  expect(preview()?.querySelector("audio")?.controls).toBe(true);
  expect(attach).not.toHaveBeenCalled();
  review(t("personalInbox.attach"));
  expect(attach).toHaveBeenCalledOnce();
  expect(error).not.toHaveBeenCalled();
});
it("never starts after release during a permission prompt", async () => {
  const pending = Promise.withResolvers<typeof stream>();
  acquire.mockReturnValueOnce(pending.promise);
  await hold();
  pointer("pointerup");
  click();
  pending.resolve(stream);
  await vi.advanceTimersByTimeAsync(1);
  expect(stop).toHaveBeenCalledOnce();
  expect(toggle).not.toHaveBeenCalled();
  expect(attach).not.toHaveBeenCalled();
  expect(preview()).toBeNull();
});
it("cancels on pointer loss, hides stale callbacks and rejects oversize recordings", async () => {
  await hold();
  pointer("pointercancel");
  recorder().onstop();
  expect(stop).toHaveBeenCalledOnce();
  expect(preview()).toBeNull();
  await hold();
  flushSync(() => recorder().ondataavailable({data:new Blob([new ArrayBuffer(4*1024*1024+1)])}));
  expect(error).toHaveBeenCalledOnce();
  expect(attach).not.toHaveBeenCalled();
  expect(preview()).toBeNull();
});
it.each(["Cancel", "Attach", "Escape"])("returns keyboard focus to the microphone after %s", async action => {
  const opener = mic();
  opener.focus();
  const record = () => flushSync(() => opener.dispatchEvent(
    new KeyboardEvent("keydown", {key:"Enter", shiftKey:true, bubbles:true, cancelable:true}),
  ));
  record();
  await vi.advanceTimersByTimeAsync(0);
  record();
  const dialog = preview()!;
  const [cancel, confirm] = dialog.querySelectorAll("button");
  const control = action === "Attach" ? confirm! : cancel!;
  control.focus();
  expect(document.activeElement).toBe(control);
  flushSync(() => {
    if (action === "Escape") control.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true, cancelable:true}));
    else control.click();
  });
  await vi.advanceTimersByTimeAsync(0);
  flushSync(() => {});
  expect(preview()).toBeNull();
  expect(document.activeElement).toBe(opener);
  expect(attach).toHaveBeenCalledTimes(action === "Attach" ? 1 : 0);
  expect(URL.revokeObjectURL).toHaveBeenCalledOnce();
});
it("supports keyboard recording and stops automatically at sixty seconds", async () => {
  flushSync(() => mic().dispatchEvent(new KeyboardEvent("keydown", {key:"Enter", shiftKey:true, bubbles:true})));
  await vi.advanceTimersByTimeAsync(0);
  expect(recorder().state).toBe("recording");
  flushSync(() => vi.advanceTimersByTime(60000));
  expect(preview()).not.toBeNull();
  const player = preview()!.querySelector("audio")!;
  const confirm = preview()!.querySelector("button:last-child")!;
  player.focus();
  player.dispatchEvent(new KeyboardEvent("keydown", {key:"Tab", shiftKey:true, bubbles:true, cancelable:true}));
  expect(document.activeElement).toBe(confirm);
  confirm.dispatchEvent(new KeyboardEvent("keydown", {key:"Tab", bubbles:true, cancelable:true}));
  expect(document.activeElement).toBe(player);
  expect(stop).toHaveBeenCalledOnce();
  expect(attach).not.toHaveBeenCalled();
});

it("previews the unchanged clip and attaches only the caption the user approved", async () => {
  Object.assign(window.ogb!, { platform: "darwin" });
  const decode = vi.fn(async () => ({
    length: 2, sampleRate: 16000, getChannelData: () => Float32Array.of(0.5, -0.5),
  }));
  vi.stubGlobal("OfflineAudioContext", class { decodeAudioData = decode; });
  const terminate = vi.fn();
  vi.stubGlobal("Worker", class {
    onmessage!: (event: { data: object }) => void;
    terminate = terminate;
    postMessage(data: { tag?: string; finish?: boolean }) {
      this.onmessage({ data: data.tag ? { ready: true } : data.finish
        ? { final: true, text: "Xin chào Telegram" } : { text: "Xin" } });
    }
  });
  await hold();
  pointer("pointerup");
  expect(decode).not.toHaveBeenCalled();
  expect(attach).not.toHaveBeenCalled();
  review("TinyASR · " + t("chat.voiceNote.transcript"));
  await vi.advanceTimersByTimeAsync(20);
  flushSync(() => {});
  const caption = preview()!.querySelector("textarea")!;
  expect(caption.value).toBe("Xin chào Telegram");
  expect(terminate).toHaveBeenCalledOnce();
  expect(acquire).toHaveBeenCalledOnce();
  expect(attach).not.toHaveBeenCalled();
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  setter.call(caption, "Chào Telegram!");
  flushSync(() => { caption.dispatchEvent(new Event("input", { bubbles: true })); });
  review(t("personalInbox.attach"));
  expect(attach).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    name: "startupbot-voice.weba", size: 5,
  }), "Chào Telegram!", expect.any(AbortSignal));
  expect(await (attach.mock.calls[0][0] as File).text()).toBe("audio");
});

it("keeps the recording available for attachment when TinyASR cannot load", async () => {
  Object.assign(window.ogb!, { platform: "darwin" });
  vi.stubGlobal("OfflineAudioContext", class {
    async decodeAudioData() {
      return { length: 1, sampleRate: 16000, getChannelData: () => Float32Array.of(0.5) };
    }
  });
  const terminate = vi.fn();
  vi.stubGlobal("Worker", class {
    onmessage!: (event: { data: object }) => void;
    terminate = terminate;
    postMessage() { this.onmessage({ data: { failed: true } }); }
  });
  await hold();
  pointer("pointerup");
  review("TinyASR · " + t("chat.voiceNote.transcript"));
  await vi.advanceTimersByTimeAsync(20);
  flushSync(() => {});
  expect(terminate).toHaveBeenCalledOnce();
  expect(attach).not.toHaveBeenCalled();
  expect(preview()!.querySelector("audio")).toBeTruthy();
  review(t("personalInbox.attach"));
  expect(attach).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ size: 5 }), "", expect.any(AbortSignal));
  expect(await (attach.mock.calls[0][0] as File).text()).toBe("audio");
});

it("retains the preview on upload failure and retries the same file without recording again", async () => {
  attach.mockResolvedValueOnce(false);
  await hold();
  pointer("pointerup");
  const player = preview()!.querySelector("audio")!;
  review(t("personalInbox.attach"));
  await vi.advanceTimersByTimeAsync(10);
  flushSync(() => {});
  expect(preview()!.querySelector("audio")).toBe(player);
  expect(preview()!.querySelector('[role="alert"]')?.textContent).toBe(t("attach.saveFailed"));
  expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  review(t("personalInbox.attach"));
  await vi.advanceTimersByTimeAsync(10);
  flushSync(() => {});
  expect(attach).toHaveBeenCalledTimes(2);
  expect(attach.mock.calls[1][0]).toBe(attach.mock.calls[0][0]);
  expect(acquire).toHaveBeenCalledOnce();
  expect(preview()).toBeNull();
});

it("withdraws approval if the preview closes before intake completes", async () => {
  const pending = Promise.withResolvers<boolean>();
  attach.mockReturnValueOnce(pending.promise);
  await hold();
  pointer("pointerup");
  review(t("personalInbox.attach"));
  expect(attach.mock.calls[0][2].aborted).toBe(false);
  review(t("common.cancel"));
  expect(attach.mock.calls[0][2].aborted).toBe(true);
  pending.resolve(false);
  await vi.advanceTimersByTimeAsync(10);
  expect(preview()).toBeNull();
});

it("labels the upload to a paired desktop before any file leaves the preview", async () => {
  Object.assign(window.ogb!, { remoteClient: { active: true } });
  await hold();
  pointer("pointerup");
  expect(preview()!.textContent).toContain(t("teamFiles.upload") + " → " + t("personalInbox.twinDesktop"));
  expect(attach).not.toHaveBeenCalled();
  review(t("common.cancel"));
  expect(attach).not.toHaveBeenCalled();
});
