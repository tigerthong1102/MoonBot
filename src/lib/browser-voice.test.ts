// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import registry from "../../shared/localization/registry.json";
import { speechLanguage, startVoice } from "./browser-voice";

vi.mock("./i18n", () => ({ activeLocale: () => "vi" }));
vi.mock("./relay-server", () => ({ serverFetch: () => { throw Error("unexpected voice upload"); } }));

afterEach(() => { vi.unstubAllGlobals(); });

const shipping = {
  en: "en-US", de: "de-DE", es: "es-ES", fr: "fr-FR", hi: "hi-IN", ja: "ja-JP",
  "pt-br": "pt-BR", zh: "zh-CN", "zh-tw": "zh-TW", uk: "uk-UA", vi: "vi-VN", tr: "tr-TR",
  pl: "pl-PL", ru: "ru-RU", it: "it-IT", ko: "ko-KR", id: "id-ID", th: "th-TH", fa: "fa-IR",
};
it("covers the live catalog", () => {
  expect(registry.filter(row => row.shipping).map(row => row.id)).toEqual(Object.keys(shipping));
  expect(registry).toHaveLength(69);
  expect(speechLanguage("zh_TW", "en-US")).toBe("zh-TW");
  expect(speechLanguage("bad language", "vi")).toBe("vi-VN");
  expect(speechLanguage("de-AT", "vi")).toBe("de-AT");
});

class Speech {
  lang = "";
  continuous = false;
  interimResults = false;
  start = vi.fn();
  abort = vi.fn();
  stop = vi.fn();
  onresult!: (event: {results: {transcript:string}[][]}) => void;
  onerror!: (event: {error:string}) => void;
  onend!: () => void;
  hear(...words: string[]) { this.onresult({ results: words.map(transcript => [{transcript}]) }); }
}
async function listen(language: string) {
  const engines: Speech[] = [];
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("navigator", {language, languages: []});
  vi.stubGlobal("SpeechRecognition", class extends Speech {
    constructor() { super(); engines.push(this); }
  });
  const events = { status: vi.fn(), preview: vi.fn(), transcript: vi.fn(), error: vi.fn(), continuous: true };
  const action = startVoice("native", events);
  await Promise.resolve();
  return { engines, action, events };
}
it.each(registry)("uses device locale $tag with live replacements and final tail", async row => {
  const {engines, action, events} = await listen(row.tag);
  const [engine] = engines;
  try {
    expect(engine.start).toHaveBeenCalledOnce();
    if (row.shipping) expect(engine.lang).toBe(shipping[row.id as keyof typeof shipping]);
    const expected = new Intl.Locale(row.tag).maximize();
    const requested = new Intl.Locale(engine.lang).maximize();
    expect([requested.language, requested.region, requested.script]).toEqual([expected.language, expected.region, expected.script]);
    expect(speechLanguage(row.id)).toBe(engine.lang);
    expect(engine.interimResults && engine.continuous).toBe(true);
    engine.hear(row.native);
    engine.hear(row.native);
    engine.hear("");
    action.finish();
    action.finish();
    expect(engine.stop).toHaveBeenCalledOnce();
    expect(events.transcript).not.toHaveBeenCalled();
    engine.hear(row.native, "123");
    engine.onend();
    engine.onend();
    engine.hear("late");
    expect(events.preview.mock.calls).toEqual([[row.native], [row.native + " 123"]]);
    expect(events.transcript.mock.calls).toEqual([[row.native + " 123"]]);
    expect(events.error).not.toHaveBeenCalled();
  } finally { action.cancel(); }
});

it("falls back once only for unavailable device language and discards late callbacks", async () => {
  const {engines, action, events} = await listen("de-DE");
  engines[0].onerror({error: "language-not-supported"});
  expect(engines).toHaveLength(2);
  expect(engines[1].lang).toBe("vi-VN");
  engines[0].onend();
  engines[0].hear("stale");
  engines[1].hear("xin chào");
  action.cancel();
  engines[1].hear("late");
  engines[1].onend();
  expect(events.preview.mock.calls).toEqual([["xin chào"]]);
  expect(events.transcript).not.toHaveBeenCalled();
  expect(events.error).not.toHaveBeenCalled();
});

it("never retries a denied permission", async () => {
  const {engines, events} = await listen("ja-JP");
  engines[0].onerror({error: "not-allowed"});
  expect(engines).toHaveLength(1);
  expect(events.error.mock.calls).toEqual([["permission"]]);
});

it("does not insert withdrawn browser speech into the draft", async () => {
  const { engines: [engine], events } = await listen("vi-VN");
  engine.onresult({ results: [Object.assign([{ transcript: "nháp" }], { isFinal: false })] });
  expect(events.preview).toHaveBeenCalledWith("nháp");
  engine.onresult({ results: [] });
  engine.onend();
  expect(events.transcript).not.toHaveBeenCalled();
  expect(events.error).toHaveBeenCalledWith("empty");
});

it("keeps confirmed words without an unfinished tail when browser speech ends", async () => {
  const { engines: [engine], events, action } = await listen("vi-VN");
  const confirmed = Object.assign([{ transcript: "xin chào" }], { isFinal: true });
  const pending = Object.assign([{ transcript: "nháp" }], { isFinal: false });
  engine.onresult({ results: [confirmed, pending] });
  expect(events.preview).toHaveBeenCalledWith("xin chào nháp");
  action.finish();
  engine.onend();
  expect(events.transcript.mock.calls).toEqual([["xin chào"]]);
});

it("recognizes a final result even when its preview has not changed", async () => {
  const { engines: [engine], events } = await listen("vi-VN");
  for (const isFinal of [false, true]) {
    engine.onresult({ results: [Object.assign([{ transcript: "đồng ý" }], { isFinal })] });
  }
  engine.onend();
  expect(events.preview).toHaveBeenCalledOnce();
  expect(events.transcript.mock.calls).toEqual([["đồng ý"]]);
});
