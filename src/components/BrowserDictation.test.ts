// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { loadLocale, setLocale } from "@/lib/i18n";
import { localePacks } from "@/locales";
import { tinyLanguageKey } from "@/lib/tiny-dictation";
import { BrowserVoiceDialog } from "./BrowserVoice";

const { request, start } = vi.hoisted(() => ({ request: vi.fn(), start: vi.fn() }));
vi.mock("@/lib/relay-server", () => ({ serverFetch: request }));
vi.mock("@/lib/tts", () => ({ speaker: { stop() {} } }));
vi.mock("@/lib/browser-voice", () => ({
  voiceOptions: () => ({ tiny: true, native: true, mime: "audio/webm", call: false }),
  startVoice: start,
}));
vi.mock("@/state/store-select", () => ({
  useStoreSelector: () => [{ instanceId: "openai" }],
}));
const menu = {
  routes: { en: { label: "English", model: "a" }, vi: { label: "Tiếng Việt", model: "b" } },
  models: { a: { bytes: 1000 }, b: { bytes: 2000 } },
  system: { ca: "Català" },
};
const mount = () => {
  const root = createRoot(document.createElement("div"));
  flushSync(() => root.render(createElement(BrowserVoiceDialog, {
    mode: "dictation", close: vi.fn(), insert: vi.fn(), startInline: vi.fn(),
  })));
  return () => flushSync(() => root.unmount());
};
const button = (name: string) => document.querySelector<HTMLButtonElement>("[data-voice-" + name + "]");

afterEach(() => {
  localStorage.removeItem(tinyLanguageKey);
  vi.clearAllMocks();
  vi.useRealTimers();
});

it.each([["device", "native"], ["openai", "clip"], ["tiny", "tiny"]])(
  "waits for the saved language before enabling %s", async (selector, service) => {
    localStorage.setItem(tinyLanguageKey, "vi");
    let resolve!: (response: Response) => void;
    request.mockReturnValueOnce(new Promise(ready => { resolve = ready; }));
    const unmount = mount();
    try {
      expect(button("device")?.disabled).toBe(true);
      expect(button("openai")?.disabled).toBe(true);
      expect(start).not.toHaveBeenCalled();
      resolve(Response.json(menu));
      await vi.waitFor(() => expect(button("tiny")).not.toBeNull());
      expect(document.querySelector("select")?.value).toBe("vi");
      flushSync(() => button(selector)!.click());
      expect(start).toHaveBeenCalledExactlyOnceWith(service, expect.objectContaining({ spoken: "vi", continuous: true }));
    } finally { unmount(); }
  },
);

it("drops an obsolete preference and exposes the browser option for a system language", async () => {
  localStorage.setItem(tinyLanguageKey, "retired");
  request.mockResolvedValueOnce(Response.json(menu));
  const unmount = mount();
  try {
    await vi.waitFor(() => expect(button("tiny")).not.toBeNull());
    const select = document.querySelector("select")!;
    expect(select.value).toBe("");
    flushSync(() => button("tiny")!.click());
    expect(start).toHaveBeenCalledWith("tiny", expect.objectContaining({ spoken: "en" }));
    flushSync(() => { select.value = "ca"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(button("tiny")).toBeNull();
    flushSync(() => button("device")!.click());
    expect(start).toHaveBeenLastCalledWith("native", expect.objectContaining({ spoken: "ca" }));
  } finally { unmount(); }
});

it("releases fallback controls on a stuck catalog without opening the microphone", async () => {
  vi.useFakeTimers();
  request.mockReturnValueOnce(new Promise(() => {}));
  const unmount = mount();
  try {
    flushSync(() => vi.advanceTimersByTime(8100));
    expect(button("device")?.disabled).toBe(false);
    expect(button("tiny")).toBeNull();
    expect(start).not.toHaveBeenCalled();
  } finally { unmount(); }
});

it.each(Object.keys(localePacks).filter(alias => alias !== localePacks[alias]))(
  "resolves the app language alias %s before showing and starting speech", async alias => {
    const pack = localePacks[alias];
    expect(await loadLocale(alias)).toBe(alias);
    request.mockResolvedValueOnce(Response.json({
      ...menu, routes: { [pack]: { label: "Test language", model: "a" } },
    }));
    const unmount = mount();
    try {
      await vi.waitFor(() => expect(button("tiny")).not.toBeNull());
      expect(document.querySelector("option")?.textContent).toContain("Test language");
      flushSync(() => button("tiny")!.click());
      expect(start).toHaveBeenCalledWith("tiny", expect.objectContaining({ spoken: pack }));
    } finally {
      unmount();
      setLocale("en");
    }
  },
);
