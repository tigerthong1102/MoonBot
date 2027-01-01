// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadLocale, setLocale } from "@/lib/i18n";
import { localePacks } from "@/locales";
import { tinyLanguageKey } from "@/lib/tiny-dictation";
import catalog from "../../public/tinyasr/tinyasr-catalog.json";
import { dictationService } from "./BrowserDictation";
import { BrowserVoiceDialog } from "./BrowserVoice";

const { request, start, capabilities } = vi.hoisted(() => ({
  request: vi.fn(), start: vi.fn(), capabilities: { tiny: true, native: true, mime: "audio/webm", call: false },
}));
vi.mock("@/lib/relay-server", () => ({ serverFetch: request }));
vi.mock("@/lib/tts", () => ({ speaker: { stop() {} } }));
vi.mock("@/lib/browser-voice", () => ({
  voiceOptions: () => capabilities,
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
const mount = (mode: "dictation" | "turns" | "live" = "dictation") => {
  const root = createRoot(document.createElement("div"));
  flushSync(() => root.render(createElement(BrowserVoiceDialog, {
    mode, close: vi.fn(), insert: vi.fn(), startInline: vi.fn(),
  })));
  return () => flushSync(() => root.unmount());
};
const button = (name: string) => document.querySelector<HTMLButtonElement>("[data-voice-" + name + "]");

const cancel = vi.fn();
beforeEach(() => {
  start.mockReturnValue({ cancel, finish: vi.fn() });
});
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
    const unmount = mount("turns");
    try {
      expect(button("device")?.disabled).toBe(true);
      expect(button("openai")?.disabled).toBe(true);
      expect(start).not.toHaveBeenCalled();
      resolve(Response.json(menu));
      await vi.waitFor(() => expect(button("tiny")).not.toBeNull());
      expect(document.querySelector("select")?.value).toBe("vi");
      flushSync(() => button(selector)!.click());
      expect(start).toHaveBeenCalledExactlyOnceWith(service, expect.objectContaining({ spoken: "vi", continuous: false }));
    } finally { unmount(); }
  },
);

it("drops an obsolete preference and exposes the browser option for a system language", async () => {
  localStorage.setItem(tinyLanguageKey, "retired");
  request.mockResolvedValueOnce(Response.json(menu));
  const unmount = mount();
  try {
    await vi.waitFor(() => expect(start).toHaveBeenCalledExactlyOnceWith("tiny", expect.objectContaining({ spoken: "en" })));
    await vi.waitFor(() => expect(button("options")).not.toBeNull());
    flushSync(() => button("options")!.click());
    expect(cancel).toHaveBeenCalledOnce();
    const select = document.querySelector("select")!;
    expect(select.value).toBe("");
    flushSync(() => { select.value = "ca"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(button("tiny")).toBeNull();
    expect(start).toHaveBeenCalledTimes(1);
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
  "resolves the app language alias %s before starting speech", async alias => {
    const pack = localePacks[alias];
    expect(await loadLocale(alias)).toBe(alias);
    request.mockResolvedValueOnce(Response.json({
      ...menu, routes: { [pack]: { label: "Test language", model: "a" } },
    }));
    const unmount = mount();
    try {
      await vi.waitFor(() => expect(start).toHaveBeenCalledExactlyOnceWith("tiny", expect.objectContaining({ spoken: pack })));
      await vi.waitFor(() => expect(button("options")).not.toBeNull());
      flushSync(() => button("options")!.click());
      expect(document.querySelector("option")?.textContent).toContain("Test language");
    } finally {
      unmount();
      setLocale("en");
    }
  },
);

it("routes every packaged language without an implicit paid fallback", () => {
  for (const id of Object.keys(catalog.routes)) {
    expect(dictationService(catalog, id, true)).toBe("tiny");
    expect(dictationService(catalog, id, false)).toBe("tiny");
  }
  for (const id of Object.keys(catalog.system)) {
    expect(dictationService(catalog, id, true)).toBe("native");
    expect(dictationService(catalog, id, false)).toBeUndefined();
  }
  expect(dictationService({ ...menu, models: {} }, "vi", true)).toBeUndefined();
  expect(dictationService(menu, "constructor", true)).toBeUndefined();
});

it.each([["vi", "tiny"], ["ca", "native"]])("starts %s once without a picker and leaves retries manual", async (id, service) => {
  localStorage.setItem(tinyLanguageKey, id);
  request.mockResolvedValueOnce(Response.json(menu));
  const unmount = mount();
  try {
    await vi.waitFor(() => expect(start).toHaveBeenCalledExactlyOnceWith(service, expect.objectContaining({ spoken: id, continuous: true })));
    await vi.waitFor(() => expect(button("options")).not.toBeNull());
    expect(document.querySelector("select")).toBeNull();
    flushSync(() => start.mock.calls[0][1].error("permission"));
    expect(document.querySelector("[role=alert]")).toBeTruthy();
    expect(button("device")).toBeTruthy();
    expect(start).toHaveBeenCalledOnce();
  } finally { unmount(); }
});

it("never starts a late session after leaving the draft", async () => {
  let resolve!: (response: Response) => void;
  request.mockReturnValueOnce(new Promise(ready => { resolve = ready; }));
  const unmount = mount();
  expect(start).not.toHaveBeenCalled();
  unmount();
  resolve(Response.json(menu));
  await new Promise(ready => setTimeout(ready, 0));
  expect(start).not.toHaveBeenCalled();
});

it("does not switch to online speech on a catalog failure", async () => {
  request.mockResolvedValueOnce(Response.json(menu, { status: 503 }));
  const unmount = mount();
  try {
    await vi.waitFor(() => expect(button("device")?.disabled).toBe(false));
    expect(start).not.toHaveBeenCalled();
  } finally { unmount(); }
});

it.each(["no browser recognition", "unavailable model"])(
  "keeps manual language selection silent after %s", async reason => {
    capabilities.native = reason !== "no browser recognition";
    localStorage.setItem(tinyLanguageKey, capabilities.native ? "en" : "ca");
    request.mockResolvedValueOnce(Response.json({ ...menu, models: { b: menu.models.b } }));
    const unmount = mount();
    try {
      await vi.waitFor(() => expect(document.querySelector("select")).not.toBeNull());
      const select = document.querySelector("select")!;
      const next = capabilities.native ? "ca" : "vi";
      flushSync(() => { select.value = next; select.dispatchEvent(new Event("change", { bubbles: true })); });
      expect(start).not.toHaveBeenCalled();
      expect(button("openai")).not.toBeNull();
      flushSync(() => button(capabilities.native ? "device" : "tiny")!.click());
      expect(start).toHaveBeenCalledExactlyOnceWith(capabilities.native ? "native" : "tiny", expect.objectContaining({ spoken: next }));
    } finally {
      capabilities.native = true;
      unmount();
    }
  },
);

it("keeps the app language when manually using browser speech after catalog failure", async () => {
  expect(await loadLocale("vi")).toBe("vi");
  request.mockRejectedValueOnce(new Error("offline"));
  const unmount = mount();
  try {
    await vi.waitFor(() => expect(button("device")?.disabled).toBe(false));
    expect(start).not.toHaveBeenCalled();
    flushSync(() => button("device")!.click());
    expect(start).toHaveBeenCalledExactlyOnceWith("native", expect.objectContaining({ spoken: "vi" }));
  } finally {
    unmount();
    setLocale("en");
  }
});
