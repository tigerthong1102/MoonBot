// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startVoice, voiceOptions } from "./browser-voice";
import { tinyLanguageKey } from "./tiny-dictation";

vi.mock("./i18n", () => ({ activeLocale: () => "vi" }));
const upload = vi.hoisted(() => vi.fn());
vi.mock("./relay-server", () => ({ serverFetch: upload }));

class Decoder {
  static current: Decoder;
  terminate = vi.fn();
  postMessage = vi.fn();
  onmessage!: (event: { data: object }) => Promise<void>;
  constructor(readonly url: string) { Decoder.current = this; }
  receive(data: object) { return this.onmessage({ data }); }
}
const previous = vi.fn();
const stop = vi.fn();
const stream = { getTracks: () => [{ stop }] };
const getUserMedia = vi.fn();
const callbacks = () => ({ status: vi.fn(), error: vi.fn(), preview: vi.fn(), transcript: vi.fn() });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("VITE_STARTUPBOT_BROWSER_APP", "1");
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("DecompressionStream", class {});
  vi.stubGlobal("navigator", { language: "en-US", mediaDevices: { getUserMedia } });
  vi.stubGlobal("SpeechRecognition", class { start = previous; abort = vi.fn(); });
  vi.stubGlobal("Worker", Decoder);
  vi.stubGlobal("AudioContext", class {
    createScriptProcessor() { return { connect() {}, disconnect() {} }; }
    createMediaStreamSource() { return { connect() {} }; }
    async resume() {}
    async close() {}
  });
  getUserMedia.mockResolvedValue(stream);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  localStorage.removeItem(tinyLanguageKey);
  expect(upload).not.toHaveBeenCalled();
});

it("offers local speech without browser recognition only in a secure hosted workspace", () => {
  vi.stubGlobal("SpeechRecognition", undefined);
  expect(voiceOptions().tiny).toBe(true);
  vi.stubEnv("VITE_STARTUPBOT_BROWSER_APP", "");
  expect(voiceOptions().tiny).toBe(false);
  vi.stubEnv("VITE_STARTUPBOT_BROWSER_APP", "1");
  vi.stubGlobal("isSecureContext", false);
  expect(voiceOptions().tiny).toBe(false);
});

it("pins the displayed choice, waits for a verified model and commits the final correction once", async () => {
  const events = callbacks();
  const task = startVoice("tiny", { ...events, spoken: "zh-tw" });
  try {
    localStorage.setItem(tinyLanguageKey, "de");
    await Promise.resolve();
    const worker = Decoder.current;
    expect(worker.url).toBe("/tinyasr/worker.js");
    expect(worker.postMessage).toHaveBeenCalledWith({ tag: "zh-tw" });
    expect(getUserMedia).not.toHaveBeenCalled();
    await worker.receive({ ready: true });
    await worker.receive({ text: "啟動" });
    expect(events.preview).toHaveBeenCalledWith("啟動");
    expect(events.transcript).not.toHaveBeenCalled();
    task.finish();
    task.finish();
    expect(stop).toHaveBeenCalledTimes(1);
    await worker.receive({ final: true, text: "啟動 StartupBot" });
    await worker.receive({ final: true, text: "late" });
    expect(events.transcript.mock.calls).toEqual([["啟動 StartupBot"]]);
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(previous).not.toHaveBeenCalled();
  } finally { task.cancel(); }
});

it("offers a separate browser choice on unavailable models and never silently changes provider", async () => {
  const events = callbacks();
  const task = startVoice("tiny", events);
  await Promise.resolve();
  expect(Decoder.current.postMessage).toHaveBeenCalledWith({ tag: "vi" });
  await Decoder.current.receive({ failed: true });
  expect(events.error).toHaveBeenCalledOnce();
  expect(getUserMedia).not.toHaveBeenCalled();
  expect(previous).not.toHaveBeenCalled();
  task.cancel();
  const fallback = startVoice("native", { ...callbacks(), spoken: "ca" });
  await Promise.resolve();
  expect(previous).toHaveBeenCalledOnce();
  expect(previous.mock.contexts[0]).toMatchObject({ lang: "ca-ES" });
  fallback.cancel();
});

it("never retries a denied microphone permission", async () => {
  getUserMedia.mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"));
  const events = callbacks();
  const task = startVoice("tiny", events);
  await Promise.resolve();
  await Decoder.current.receive({ ready: true });
  expect(events.error.mock.calls).toEqual([["permission"]]);
  expect(previous).not.toHaveBeenCalled();
  task.cancel();
});

it("releases a delayed microphone after sign-out or dismissal and ignores late results", async () => {
  let allow!: (stream: unknown) => void;
  getUserMedia.mockReturnValueOnce(new Promise(resolve => { allow = resolve; }));
  const events = callbacks();
  const task = startVoice("tiny", events);
  await Promise.resolve();
  const pending = Decoder.current.receive({ ready: true });
  task.cancel();
  allow(stream);
  await pending;
  await Decoder.current.receive({ text: "late", final: true });
  expect(stop).toHaveBeenCalledOnce();
  expect(events.preview).not.toHaveBeenCalled();
  expect(events.transcript).not.toHaveBeenCalled();
  expect(previous).not.toHaveBeenCalled();
});

it.each([["", "vi-VN"], ["ca", "ca-ES"], ["ar-x-gulf", "ar-AE"], ["ja-kana", "ja-JP"]])(
  "uses the displayed language %s and never retries in another language", async (spoken, lang) => {
    const events = callbacks();
    const task = startVoice("native", { ...events, spoken });
    await Promise.resolve();
    const engine = previous.mock.contexts[0] as { lang: string; onerror(event: { error: string }): void };
    expect(engine.lang).toBe(lang);
    engine.onerror({ error: "language-not-supported" });
    expect(previous).toHaveBeenCalledOnce();
    expect(events.error).toHaveBeenCalledOnce();
    task.cancel();
  },
);

it.each([["", "vi"], ["ja-kana", "ja"], ["ar-x-gulf", "ar"]])(
  "passes %s to an explicitly requested OpenAI clip only", async (spoken, expected) => {
    vi.stubGlobal("MediaRecorder", class {
      static isTypeSupported() { return true; }
      state = "inactive";
      ondataavailable!: (event: { data: Blob }) => void;
      onstop!: () => void;
      start() { this.state = "recording"; }
      stop() {
        this.state = "inactive";
        this.ondataavailable({ data: new Blob(["fixture"]) });
        this.onstop();
      }
    });
    getUserMedia.mockResolvedValueOnce({ ...stream, getAudioTracks: () => [{}] });
    upload.mockResolvedValueOnce(Response.json({ text: "fixture" }));
    const events = callbacks();
    const task = startVoice("clip", { ...events, spoken });
    try {
      await vi.waitFor(() => expect(events.status).toHaveBeenCalledWith("listening"));
      task.finish();
      await vi.waitFor(() => expect(events.transcript).toHaveBeenCalledWith("fixture"));
      expect(upload).toHaveBeenCalledExactlyOnceWith("/api/web/transcribe", expect.objectContaining({
        headers: { "x-voice-confirm": "openai", "x-voice-language": expected },
      }));
    } finally { task.cancel(); upload.mockClear(); }
  },
);

it("discards interim words when the engine commits no speech", async () => {
  const events = callbacks();
  const task = startVoice("tiny", events);
  await Promise.resolve();
  await Decoder.current.receive({ ready: true });
  await Decoder.current.receive({ text: "Mở" });
  task.finish();
  await Decoder.current.receive({ text: "", final: true });
  expect(events.error).toHaveBeenCalledWith("empty");
  expect(events.transcript).not.toHaveBeenCalled();
  expect(stop).toHaveBeenCalledOnce();
});
