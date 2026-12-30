import { afterEach, describe, expect, it } from "vitest";

import { engineDisplayName } from "./engine-name";
import { setLocale } from "./i18n";

afterEach(() => setLocale("en"));

describe("engineDisplayName", () => {
  it("keeps the ChatGPT Plan brand on current and legacy accounts without renaming user accounts", () => {
    setLocale("vi");
    for (const displayName of ["ChatGPT plan", "ChatGPT Plan", "Gói ChatGPT", "Kế hoạch ChatGPT"]) {
      expect(engineDisplayName({ instanceId: "chatgpt", displayName })).toBe("ChatGPT Plan");
    }
    for (const instanceId of ["cloud:chatgpt", "s01efab23:chatgpt", "chatgpt-team"]) {
      expect(engineDisplayName({ instanceId, displayName: "ChatGPT plan" })).toBe("ChatGPT Plan");
    }
    expect(engineDisplayName({ instanceId: "private:chatgpt", displayName: "ChatGPT plan" })).toBe("ChatGPT plan");
    expect(engineDisplayName({ instanceId: "chatgpt-work", displayName: "Studio" })).toBe("Studio");
    expect(engineDisplayName({ instanceId: "chatgpt", displayName: "My plan" })).toBe("My plan");
  });

  it("translates only the server's own default names", () => {
    setLocale("pt-br");
    expect(engineDisplayName({ instanceId: "claudeApi", displayName: "Claude (API key)" })).toBe("Claude (chave de API)");
    expect(engineDisplayName({ instanceId: "chatgpt", displayName: "ChatGPT plan" })).toBe("ChatGPT Plan");
    expect(engineDisplayName({ instanceId: "openaiCompat", displayName: "Other (OpenAI-compatible)" })).toBe("Outro (compatível com OpenAI)");
    expect(engineDisplayName({ instanceId: "claudeApi", displayName: "Work key" })).toBe("Work key");
    expect(engineDisplayName({ instanceId: "codex", displayName: "ChatGPT plan" })).toBe("ChatGPT plan");
    setLocale("en");
    expect(engineDisplayName({ instanceId: "claudeApi", displayName: "Claude (API key)" })).toBe("Claude (API key)");
  });
});
