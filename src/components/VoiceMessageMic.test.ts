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
