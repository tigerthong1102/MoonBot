import { afterEach, describe, expect, it, vi } from "vitest";

import { CALL_MODE_KEY, CALL_MODES, callModeHint, effectiveCallMode, liveDisclosure, liveKeyFormKey, parseCallMode } from "./call-mode";
import { cacheDesktopCapabilities, initialDesktopCapabilities } from "./desktop";
import { t } from "./i18n";
import { localeChoices, locales } from "@/locales";
import type { ConfigStatus } from "@/state/store";

describe("call mode", () => {
  afterEach(() => {
    cacheDesktopCapabilities(initialDesktopCapabilities());
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("reads only a mode the person picked, and nothing as no pick", () => {
    expect(parseCallMode(null)).toBeNull();
    expect(parseCallMode("live")).toBe("live");
    expect(parseCallMode("turns")).toBe("turns");
    expect(parseCallMode("LIVE")).toBeNull();
    expect(CALL_MODES.map((mode) => t(mode.label))).toEqual(["Take turns", "Live"]);
  });

  it("says, where Live is chosen, what a Live call sends to OpenAI", () => {
    const live = callModeHint("live");
    expect(live).toContain("Your computer sends your API key to OpenAI to authenticate. Live calls send your voice and may share recent messages, bot replies and approval request details with the same service.");
    expect(callModeHint("turns")).toBe(t("call.mode.turnsHint"));
  });

  it("says the voice leaves this computer in Take turns once the person picked ElevenLabs to hear them", () => {
    const chosen = { tts: { hearWith: "elevenlabs" }, savedKeys: { ttsKey: { configured: true } } } as unknown as ConfigStatus;
    const dictation = { available: true, engine: "apple-speech", onDevice: true } as const;
    cacheDesktopCapabilities({ ...initialDesktopCapabilities(), dictation });
    expect(callModeHint("turns", { config: chosen })).toBe("You talk, then the bot answers in its own voice. ElevenLabs turns what you say into text, so your voice goes there.");
    expect(callModeHint("turns", { config: { tts: {} } as unknown as ConfigStatus })).toBe(t("call.mode.turnsHintMac"));
    cacheDesktopCapabilities({ ...initialDesktopCapabilities(), dictation: { ...dictation, available: false } });
    expect(callModeHint("turns", { config: chosen })).toBe(t("call.mode.turnsHint"));
  });

  it("distinguishes Windows speech from transcription with a saved Fish Audio key", () => {
    const dictation = { available: true, engine: "windows-speech", onDevice: true } as const;
    cacheDesktopCapabilities({ ...initialDesktopCapabilities(), dictation });
    expect(callModeHint("turns", { config: null })).toBe(t("call.mode.turnsHintWindows"));
    const savedFish = { savedKeys: { fishAudioKey: { configured: true } } } as unknown as ConfigStatus;
    expect(callModeHint("turns", { config: savedFish })).toBe(t("call.mode.turnsHintFish"));
  });

  it("distinguishes explicit Scribe from DeepSeek, Fish Audio and personal or included voices", () => {
    const dictation = { available: true, engine: "fish-audio", onDevice: false } as const;
    cacheDesktopCapabilities({ ...initialDesktopCapabilities(), dictation });
    const config = (tts: object, fish: boolean, included = false) => ({
      tts: { ...tts, included }, savedKeys: { ttsKey: { configured: true }, fishAudioKey: { configured: fish } },
    }) as unknown as ConfigStatus;
    expect(callModeHint("turns", { config: config({}, false) })).toBe(t("call.mode.turnsHintEleven"));
    expect(callModeHint("turns", { config: config({}, true) })).toBe(t("call.mode.turnsHintFish"));
    expect(callModeHint("turns", { config: config({}, false, true) })).toBe(t("call.mode.turnsHint"));
    const deep = { provider: "deepseek", hearWith: "elevenlabs" };
    expect(callModeHint("turns", { config: config(deep, true) })).toBe(t("call.mode.turnsHintEleven"));
    expect(callModeHint("turns", { config: config(deep, true, true) })).toBe(t("call.mode.turnsHintDeepSeek"));
  });

  it("names the effective Live provider and key location, including a bot override", () => {
    const config = (provider: string, cloudHome: boolean) => ({ live: { provider }, cloudHome }) as unknown as ConfigStatus;
    for (const cloudHome of [false, true]) {
      for (const provider of ["openai", "fish", "gemini", "elevenlabs", "azure", "custom", "codex"]) {
        const where = { config: config(provider, cloudHome) };
        const expected = provider === "codex" ? t("call.live.disclosureCodex") : liveDisclosure({ cloudHome, [provider]: true });
        expect(callModeHint("live", where)).toContain(expected);
        expect(callModeHint("live", { ...where, liveOverride: "openai" })).toContain(liveDisclosure({ cloudHome }));
        expect(callModeHint("live", { ...where, liveOverride: "fish" })).toContain(liveDisclosure({ cloudHome, fish: true }));
      }
    }
  });

  it("names the recipient of the API key and distinguishes it from the call credential", () => {
    const recipients = {
      openai: "OpenAI", azure: "your Azure OpenAI resource", custom: "your custom endpoint",
      fish: "Fish Audio", gemini: "Google’s Gemini API", elevenlabs: "ElevenLabs",
    };
    for (const [provider, recipient] of Object.entries(recipients)) {
      for (const cloudHome of [false, true]) {
        const text = liveDisclosure({ cloudHome, [provider]: true });
        const host = cloudHome ? "The Cloud" : "Your computer";
        expect(text).toContain(`${host} sends your API key to ${recipient} to authenticate.`);
        expect(text).toContain("recent messages, bot replies and approval request details");
        if (provider === "gemini") {
          expect(text).toContain("only when it answers directly");
          expect(text).toContain("short-lived token");
        } else {
          expect(text).toContain("may share");
        }
        if (provider === "fish") expect(text).toContain("single-use token");
        if (provider === "elevenlabs") expect(text).toContain("short-lived signed link");
      }
    }
  });

  it("identifies Cloud as the host that authenticates with OpenAI", () => {
    const live = callModeHint("live", { cloudHome: true });
    expect(live).toContain("The Cloud sends your API key to OpenAI to authenticate. Live calls send your voice and may share recent messages, bot replies and approval request details with the same service.");
    expect(live).not.toContain("your computer");
    expect(liveDisclosure({ cloudHome: true })).toBe(t("call.live.disclosureCloud"));
    expect(liveDisclosure({ cloudHome: false })).toBe(t("call.live.disclosure"));
  });

  it("writes both disclosures in the same language in every pack", () => {
    for (const { code } of localeChoices) {
      const pack = locales[code];
      expect(Object.hasOwn(pack, "call.live.disclosureCloud"), code).toBe(Object.hasOwn(pack, "call.live.disclosure"));
    }
  });

  it("keeps the person's pick everywhere, and takes turns by default wherever this computer can listen", () => {
    for (const chosen of ["turns", "live"] as const) {
      for (const turnsCanRun of [true, false]) {
        for (const canLive of [true, false]) expect(effectiveCallMode(chosen, { turnsCanRun, canLive }), `${chosen} ${turnsCanRun} ${canLive}`).toBe(chosen);
      }
    }
    expect(effectiveCallMode(null, { turnsCanRun: true, canLive: true })).toBe("turns");
    expect(effectiveCallMode(null, { turnsCanRun: false, canLive: false })).toBe("turns");
    expect(effectiveCallMode(null, { turnsCanRun: false, canLive: true })).toBe("live");
  });

  it("remembers the choice and survives storage that refuses writes", async () => {
    const stored = new Map<string, string>([[CALL_MODE_KEY, "live"]]);
    vi.stubGlobal("localStorage", { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) });
    const mode = await import("./call-mode");
    expect(mode.callMode()).toBe("live");
    mode.setCallMode("turns");
    expect(stored.get(CALL_MODE_KEY)).toBe("turns");

    vi.resetModules();
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } });
    const blocked = await import("./call-mode");
    expect(blocked.callMode()).toBeNull();
    blocked.setCallMode("live");
    expect(blocked.callMode()).toBe("live");
  });
  it("ties a Live key form to the provider and, for Azure or a custom endpoint, to its address", () => {
    expect(liveKeyFormKey(undefined)).toBe("openai");
    expect(liveKeyFormKey({ provider: "fish" })).toBe("fish");
    expect(liveKeyFormKey({ provider: "custom", customEndpoint: "https://a.example.com/v1" })).toBe("custom|https://a.example.com/v1");
    expect(liveKeyFormKey({ provider: "azure", azureEndpoint: "https://r.openai.azure.com", customEndpoint: "https://a.example.com/v1" })).toBe("azure|https://r.openai.azure.com");
    expect(liveKeyFormKey({ provider: "custom" })).toBe("custom");
  });
});
