// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { voiceComposer } from "../cloudflare/control-plane/inbox/public/inbox-voice.js";

afterEach(() => vi.unstubAllGlobals());

it("prepares an editable AI Twin caption only for a new recording, without overwriting drafts or accepting late results", async () => {
  let receive, request, staged;
  let allowed = true;
  const cancel = vi.fn(async () => true);
  const caption = vi.fn(async (file, id, current) => { request = { file, id, current }; });
  vi.stubGlobal("startupbotInboxVoice", {
    onDictation: fn => { receive = fn; }, requestMicrophone: async () => true, dictate: cancel, caption,
  });
  const acquired = vi.fn(async () => ({ getTracks: () => [] }));
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: acquired } });
  vi.stubGlobal("MediaRecorder", class {
    static isTypeSupported() { return true; }
    start() { this.state = "recording"; }
    stop() {
      this.state = "inactive";
      this.ondataavailable({ data: new Blob(["voice"]) });
      this.onstop();
    }
  });
  const button = () => document.createElement("button");
  const recordButton = button(), cancelButton = button(), draft = document.createElement("textarea");
  const error = vi.fn();
  draft.maxLength = 2000;
  const voice = voiceComposer({
    recordButton, cancelButton, draft, dictateButton: button(), status: document.createElement("span"),
    desktop: false, eligible: () => true, maxBytes: () => 1024, stage: file => { staged = file; },
    captionTarget: file => allowed && file === staged, changed: () => {}, error, t: key => key,
  });
  const record = async () => {
    recordButton.click();
    await vi.waitFor(() => expect(acquired).toHaveBeenCalledOnce());
    acquired.mockClear();
    recordButton.click();
  };
  try {
    await record();
    expect(request.file).toBe(staged);
    expect(voice.active).toBe(true);
    expect(request.current()).toBe(true);
    receive({ id: request.id, text: "When is the demo?" });
    expect(voice.active).toBe(false);
    expect(draft.value).toBe("When is the demo?");
    await record();
    expect(caption).toHaveBeenCalledOnce();
    draft.value = "";
    allowed = false;
    await record();
    expect(caption).toHaveBeenCalledOnce();
    allowed = true;
    await record();
    cancelButton.click();
    expect(cancel).toHaveBeenCalledWith("cancel", request.id);
    expect(request.current()).toBe(false);
    const old = request;
    await record();
    receive({ id: old.id, text: "old conversation" });
    expect(draft.value).toBe("");
    voice.removed(staged);
    receive({ id: request.id, text: "removed file" });
    expect(draft.value).toBe("");
    await record();
    draft.value = "Typed instead";
    draft.dispatchEvent(new Event("input"));
    receive({ id: request.id, text: "late" });
    expect(draft.value).toBe("Typed instead");
    draft.value = "";
    await record();
    receive({ id: request.id, text: "a".repeat(1001) });
    expect(draft.value).toBe("");
    expect(error).toHaveBeenLastCalledWith("dictation_failed");
    await record();
    receive({ id: request.id, status: "unavailable" });
    expect(error).toHaveBeenLastCalledWith("dictation_unavailable");
    expect(voice.active).toBe(false);
    expect(staged.size).toBeGreaterThan(0);
  } finally {
    voice.discard();
  }
});

it("keeps the microphone open when an advertised encoder fails and ignores its late events", async () => {
  const recorders = [];
  class Recorder {
    static isTypeSupported() { return true; }
    constructor(stream, { mimeType }) {
      this.stream = stream;
      this.mimeType = mimeType;
      this.state = "inactive";
      recorders.push(this);
    }
    start() { this.state = "recording"; }
    stop() {
      this.state = "inactive";
      this.ondataavailable({ data: new Blob(["audio"]) });
      this.onstop();
    }
  }
  const track = { readyState: "live", stop: vi.fn() };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const getUserMedia = vi.fn().mockResolvedValue(stream);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  vi.stubGlobal("MediaRecorder", Recorder);
  const recordButton = document.createElement("button");
  const stage = vi.fn(), error = vi.fn();
  const voice = voiceComposer({
    recordButton, dictateButton: document.createElement("button"), cancelButton: document.createElement("button"),
    status: document.createElement("span"), draft: document.createElement("textarea"), desktop: false,
    eligible: () => true, maxBytes: () => 1024, stage, changed: () => {}, error, t: key => key,
  });
  try {
    recordButton.click();
    await vi.waitFor(() => expect(recorders).toHaveLength(1));
    const [aac] = recorders;
    expect(aac.mimeType).toBe("audio/mp4;codecs=mp4a.40.2");
    aac.onerror({ error: { name: "EncodingError" } });
    aac.ondataavailable({ data: new Blob(["failed recording"]) });
    aac.onstop();
    expect(recorders.map(r => r.mimeType)).toEqual(["audio/mp4;codecs=mp4a.40.2", "audio/webm;codecs=opus"]);
    expect(recorders[1].stream).toBe(stream);
    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(track.stop).not.toHaveBeenCalled();
    expect(stage).not.toHaveBeenCalled();
    recordButton.click();
    expect(stage).toHaveBeenCalledOnce();
    const [[file]] = stage.mock.calls;
    expect([file.name, file.type, file.size]).toEqual(["startupbot-voice.webm", "audio/webm;codecs=opus", 5]);
    expect(error).not.toHaveBeenCalled();
  } finally {
    voice.discard();
  }
});

it("restores the original draft on cancellation, ignoring stale speech and keeping manual edits", async () => {
  let receive, id;
  const dictate = vi.fn(async (action, session) => { if (action === "start") id = session; return true; });
  vi.stubGlobal("startupbotInboxVoice", { dictate, onDictation: fn => { receive = fn; } });
  const draft = document.createElement("textarea");
  draft.maxLength = 100;
  draft.value = "Plan";
  const button = () => document.createElement("button");
  const dictateButton = button(), cancelButton = button();
  const voice = voiceComposer({
    recordButton: button(), dictateButton, cancelButton, status: document.createElement("span"),
    draft, desktop: true, eligible: () => true, maxBytes: () => 1024, stage: vi.fn(),
    changed: () => {}, error: vi.fn(), t: key => key,
  });
  try {
    dictateButton.click();
    voice.update();
    expect(cancelButton.getAttribute("aria-label")).toBe("common.cancel");
    receive({ id, text: "tomorrow" });
    expect(draft.value).toBe("Plan tomorrow");
    cancelButton.click();
    expect(draft.value).toBe("Plan");
    expect(dictate).toHaveBeenLastCalledWith("cancel", id);
    const old = id;
    dictateButton.click();
    receive({ id: old, text: "late result" });
    expect(draft.value).toBe("Plan");
    receive({ id, text: "Friday" });
    draft.value = "Plan Saturday";
    draft.dispatchEvent(new Event("input"));
    receive({ id, text: "Sunday" });
    expect(draft.value).toBe("Plan Saturday");
    expect(voice.active).toBe(false);
    dictateButton.click();
    receive({ id, text: "at noon" });
    dictateButton.click();
    receive({ id, status: "done" });
    expect(draft.value).toBe("Plan Saturday at noon");
    expect(voice.active).toBe(false);
  } finally {
    voice.discard();
  }
});
