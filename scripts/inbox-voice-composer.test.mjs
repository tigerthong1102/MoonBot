// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { browserSpeechLanguage, voiceComposer } from "../cloudflare/control-plane/inbox/public/inbox-voice.js";
import registry from "../shared/localization/registry.json" with {type:"json"};

afterEach(() => vi.unstubAllGlobals());

it("keeps Inbox recognition compatible with the 19 live and 50 future language tags", () => {
  expect(registry).toHaveLength(69);
  for (const {id, tag} of registry) {
    const expected = new Intl.Locale(tag).maximize();
    expect(new Intl.Locale(browserSpeechLanguage(tag)).maximize().baseName).toBe(expected.baseName);
    expect(browserSpeechLanguage(id)).toBe(browserSpeechLanguage(tag));
  }
});

it("prepares an optional editable caption only for a new recording, without overwriting drafts or accepting late results", async () => {
  let receive, request, staged;
  let allowed = true;
  const cancel = vi.fn(async () => true);
  const caption = vi.fn(async (file, id, current) => { request = { file, id, current }; });
  vi.stubGlobal("OfflineAudioContext", class {});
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
    const calls = caption.mock.calls.length;
    recordButton.click();
    expect(caption).toHaveBeenCalledTimes(calls);
    expect(voice.active).toBe(false);
    expect(voice.canCaption(staged)).toBe(true);
    await voice.caption(staged);
  };
  try {
    await voice.caption(new File(["unrelated"], "startupbot-voice.m4a"));
    expect(caption).not.toHaveBeenCalled();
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
    await record();
    voice.changingSender(undefined, undefined);
    expect(request.current()).toBe(true);
    voice.changingSender(undefined, { id: "bot" });
    voice.changingSender({ id: "bot" }, undefined);
    expect(request.current()).toBe(false);
    expect(cancel).toHaveBeenCalledWith("cancel", request.id);
    receive({ id: request.id, text: "late after switching back" });
    expect(draft.value).toBe("");
    expect(voice.canCaption(staged)).toBe(true);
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

function micHarness() {
  const button = () => document.createElement("button");
  const recordButton = button(), dictateButton = button(), cancelButton = button(), draft = document.createElement("textarea");
  draft.value = "Plan";
  draft.maxLength = 100;
  const stage = vi.fn(), error = vi.fn(), status = document.createElement("span");
  const voice = voiceComposer({
    recordButton, dictateButton, cancelButton, draft, status,
    desktop: false, eligible: () => true, maxBytes: () => 1024, stage,
    changed: () => voice.update(), error, t: key => key,
  });
  voice.update();
  const pointer = (type, id = 1) => dictateButton["onpointer" + type]({ pointerId: id, isPrimary: true, button: 0 });
  return { voice, recordButton, dictateButton, cancelButton, draft, error, stage, pointer, status };
}

it.each(["ready", "timeout", "stop", "legacy"])("handles Inbox microphone preparation and a bounded capture (%s)", mode => {
  vi.useFakeTimers();
  let id, receive;
  const dictate = vi.fn(async (action, token) => { if (action === "start") id = token; return true; });
  vi.stubGlobal("startupbotInboxVoice", { dictate, onDictation: fn => { receive = fn; } });
  const { voice, dictateButton, draft, status, error } = micHarness();
  try {
    dictateButton.click();
    if (mode === "legacy") {
      receive({ phaseFor: "previous-session", phase: "preparing" });
      expect(status.textContent).toBe("personalInbox.dictatingVoice");
      expect(draft.value).toBe("Plan");
      vi.advanceTimersByTime(60000);
      expect(dictate).toHaveBeenLastCalledWith("finish", id);
      return;
    }
    receive({ phaseFor: id, phase: "preparing" });
    receive({ phaseFor: "previous-session", phase: "listening" });
    expect(status.textContent).toBe("personalInbox.startingVoice");
    vi.advanceTimersByTime(75000);
    expect(dictate).toHaveBeenCalledTimes(1);
    expect(draft.value).toBe("Plan");
    if (mode === "timeout") {
      receive({ phaseFor: id, phase: "preparing" });
      vi.advanceTimersByTime(45000);
      expect(dictate).toHaveBeenLastCalledWith("cancel", id);
      expect(error).toHaveBeenCalledWith("dictation_failed");
    } else if (mode === "stop") {
      dictateButton.click();
      receive({ phaseFor: id, phase: "listening" });
      expect(dictate).toHaveBeenLastCalledWith("finish", id);
      receive({ id, status: "done" });
    } else {
      receive({ phaseFor: id, phase: "listening" });
      expect(status.textContent).toBe("personalInbox.dictatingVoice");
      vi.advanceTimersByTime(59999);
      receive({ phaseFor: id, phase: "listening" });
      receive({ phaseFor: id, phase: "preparing" });
      expect(dictate).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1);
      expect(dictate).toHaveBeenLastCalledWith("finish", id);
      receive({ id, text: "mở StartupBot" });
      receive({ id, status: "done" });
      expect(draft.value).toBe("Plan mở StartupBot");
      expect(error).not.toHaveBeenCalled();
    }
    expect(voice.active).toBe(false);
  } finally {
    voice.discard();
    vi.useRealTimers();
  }
});

it("asks again for browser dictation when the account changes and ignores the old session", () => {
  const engines = [];
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("confirm", vi.fn().mockReturnValueOnce(true).mockReturnValue(false));
  vi.stubGlobal("SpeechRecognition", class {
    start() { engines.push(this); }
    abort = vi.fn();
  });
  const { voice, dictateButton, draft } = micHarness();
  try {
    dictateButton.click();
    engines[0].onend();
    dictateButton.click();
    expect(window.confirm).toHaveBeenCalledTimes(1);
    voice.resetAccount();
    expect(engines[1].abort).toHaveBeenCalledOnce();
    draft.value = "Second account";
    dictateButton.click();
    expect(window.confirm).toHaveBeenCalledTimes(2);
    expect(engines).toHaveLength(2);
    engines[1].onresult({ results: [[{ transcript: "late text" }]] });
    expect(draft.value).toBe("Second account");
    expect(voice.active).toBe(false);
  } finally { voice.discard(); }
});

it("keeps browser recognition in the draft and waits for the final tail on stop", async () => {
  const engines = [];
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("navigator", { language: "vi-VN" });
  vi.stubGlobal("confirm", vi.fn(() => true));
  vi.stubGlobal("SpeechRecognition", class {
    start() { engines.push(this); }
    stop = vi.fn();
    abort = vi.fn();
  });
  const {voice, dictateButton, draft, error, stage} = micHarness();
  const result = (engine, ...words) => engine.onresult({ results: words.map(transcript => [{transcript}]) });
  try {
    expect(dictateButton.hidden).toBe(false);
    dictateButton.click();
    const [engine] = engines;
    expect(engine.lang).toBe("vi-VN");
    expect(engine.interimResults && engine.continuous).toBe(true);
    result(engine, "xin");
    result(engine, "xin chào");
    expect(draft.value).toBe("Plan xin chào");
    dictateButton.click();
    expect(engine.stop).toHaveBeenCalledOnce();
    expect(voice.active).toBe(true);
    result(engine, "xin chào", "bạn");
    result(engine, "xin chào", "bạn");
    engine.onend();
    expect(voice.active).toBe(false);
    expect(draft.value).toBe("Plan xin chào bạn");
    dictateButton.click();
    result(engines[1], "thử");
    draft.value = "Manual edit";
    draft.dispatchEvent(new Event("input"));
    result(engines[1], "late");
    expect(draft.value).toBe("Manual edit");
    expect(engines[1].abort).toHaveBeenCalledOnce();
    dictateButton.click();
    engines[2].onerror({error:"language-not-supported"});
    expect(engines[3].lang).toBe("en-US");
    result(engines[2], "stale");
    result(engines[3], "new words");
    engines[3].onend();
    expect(draft.value).toBe("Manual edit new words");
    expect(stage).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  } finally { voice.discard(); }
});

it("a hold stages exactly one bounded recording without turning the release into dictation", async () => {
  vi.useFakeTimers();
  const dictate = vi.fn(async () => true);
  vi.stubGlobal("startupbotInboxVoice", { onDictation: () => {}, requestMicrophone: async () => true, dictate });
  const stop = vi.fn();
  const getUserMedia = vi.fn(async () => ({getTracks: () => [{stop}]}));
  vi.stubGlobal("navigator", { mediaDevices: {getUserMedia} });
  vi.stubGlobal("MediaRecorder", class {
    static isTypeSupported(type) { return type.includes("webm"); }
    start() { this.state = "recording"; }
    stop() {
      this.state = "inactive";
      this.ondataavailable({ data: new Blob(["audio"]) });
      this.onstop();
    }
  });
  const {voice, dictateButton, draft, error, stage, pointer} = micHarness();
  try {
    pointer("down");
    await vi.advanceTimersByTimeAsync(399);
    expect(getUserMedia).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(dictateButton.disabled).toBe(false);
    pointer("up", 2);
    expect(stage).not.toHaveBeenCalled();
    pointer("up");
    dictateButton.dispatchEvent(new MouseEvent("click", {detail:1}));
    expect(draft.value).toBe("Plan");
    expect(stage).toHaveBeenCalledOnce();
    expect(stage.mock.calls[0][0].name).toBe("startupbot-voice.webm");
    expect(stop).toHaveBeenCalledOnce();
    expect(dictate).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    pointer("down");
    await vi.advanceTimersByTimeAsync(400);
    pointer("cancel");
    expect(stage).toHaveBeenCalledOnce();
    expect(voice.active).toBe(false);
    pointer("down");
    await vi.advanceTimersByTimeAsync(60400);
    expect(stage).toHaveBeenCalledTimes(2);
    expect(voice.active).toBe(false);
  } finally {
    voice.discard();
    vi.useRealTimers();
  }
});

it.each(["visible", "cancelled", "detached"])("waits for the iOS recording prompt and the owning page (%s)", async outcome => {
  const start = vi.fn(), end = vi.fn(), stop = vi.fn();
  if (outcome === "detached") end.mockImplementation(() => { throw Error("no handler"); });
  const prompt = Promise.withResolvers();
  const track = { enabled: true, stop };
  const acquired = vi.fn(() => prompt.promise);
  vi.stubGlobal("startupbotInboxVoice", {
    onDictation: vi.fn(), requestMicrophone: () => true, recordingPrompt: () => end,
  });
  vi.stubGlobal("startupbotInboxCovered", false);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: acquired } });
  vi.stubGlobal("MediaRecorder", class {
    static isTypeSupported() { return true; }
    start() { start(); this.state = "recording"; }
    stop() { this.state = "inactive"; }
  });
  const recordButton = document.createElement("button"), stage = vi.fn();
  const voice = voiceComposer({
    recordButton, cancelButton: document.createElement("button"), draft: document.createElement("textarea"),
    dictateButton: document.createElement("button"), status: document.createElement("span"),
    desktop: false, eligible: () => !window.startupbotInboxCovered, maxBytes: () => 1024, stage,
    changed: () => {}, error: vi.fn(), t: key => key,
  });
  try {
    recordButton.click();
    await vi.waitFor(() => expect(acquired).toHaveBeenCalledOnce());
    window.startupbotInboxCovered = true;
    prompt.resolve({ getTracks: () => [track] });
    await vi.waitFor(() => expect(track.enabled).toBe(false));
    expect(start).not.toHaveBeenCalled();
    if (outcome === "cancelled") voice.discard();
    window.startupbotInboxCovered = false;
    window.dispatchEvent(new Event("startupbot-inbox-visibility"));
    await vi.waitFor(() => expect(end).toHaveBeenCalledOnce());
    expect(start).toHaveBeenCalledTimes(outcome === "visible" ? 1 : 0);
    expect(stage).not.toHaveBeenCalled();
  } finally { voice.discard(); }
  expect(stop).toHaveBeenCalledOnce();
});
