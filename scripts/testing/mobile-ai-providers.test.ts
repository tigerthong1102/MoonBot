// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { BUILT_IN_DRIVERS } from "../../server/drivers/builtIn.ts";
import { DEFAULT_FLEET } from "../../server/instance-fleets.ts";
import mobile from "../../shared/mobile-ai-providers.json" with { type: "json" };
import models from "../../shared/direct-models.json" with { type: "json" };
import { ProviderGrid } from "@/components/onboarding/ProviderGrid";
import type { InstanceInfo } from "@/state/store";

it("bundles the shared AI directory unchanged in the Android application", () => {
  expect(JSON.parse(readFileSync("android/app/src/main/assets/mobile-ai-providers.json", "utf8"))).toEqual(mobile);
});

const desktop = Object.entries(DEFAULT_FLEET).map(([instanceId, entry]): InstanceInfo => {
  const driver = BUILT_IN_DRIVERS.find(candidate => candidate.driverKind === entry.driver);
  if (!driver) throw new Error(`Missing desktop driver for ${instanceId}`);
  return {
    instanceId, driverKind: driver.driverKind, displayName: entry.displayName ?? driver.metadata.displayName,
    access: entry.access ?? driver.metadata.access ?? "subscription",
    install: driver.install && { docsUrl: driver.install.docsUrl },
    authentication: entry.driver === "codex"
      ? { method: instanceId === "chatgpt" ? "browser-pkce" : "device-code" } : undefined,
    snapshot: { state: "unavailable" }, models: { default: "", options: [] },
  };
});

it("matches every default desktop instance in order, including separate plans and API keys", () => {
  expect(mobile.providers.map(({ id, name, driverKind, access }) => ({ id, name, driverKind, access }))).toEqual(
    desktop.map(({ instanceId: id, displayName: name, driverKind, access }) => ({ id, name, driverKind, access })),
  );
});

it("matches the labels and setup destinations of the desktop Connect AI shortcuts", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const selected: { preferredId?: string }[] = [];
  try {
    flushSync(() => root.render(createElement(ProviderGrid, { instances: desktop, onChoose: choice => selected.push(choice) })));
    const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>("[data-provider-grid] button"));
    expect(buttons).toHaveLength(6);
    for (const button of buttons) button.click();
    expect(selected).toEqual(mobile.featured.map(({ id }) => ({ preferredId: id })));
    expect(buttons.map(button => button.textContent)).toEqual(mobile.featured.map(({ name }) => name));
  } finally {
    flushSync(() => root.unmount());
  }
});

it("only routes supported providers to native API key setup", () => {
  const direct = mobile.providers.flatMap(({ id, direct }) => direct === undefined ? [] : [[id, direct] as const]);
  expect(Object.fromEntries(direct)).toEqual({
    grok: "Grok", kimi: "Kimi", claude: "Claude", antigravity: "Gemini", mistral: "Mistral",
    minimax: "MiniMax", groq: "Groq", deepseek: "DeepSeek", openai: "OpenAI", claudeApi: "Claude",
    xaiApi: "Grok", openrouter: "OpenRouter", qwen: "Qwen",
  });
  const catalogs = direct.map(([, name]) => name === "Claude" ? "anthropic" : name.toLowerCase());
  expect(new Set(catalogs)).toEqual(new Set(Object.keys(models).filter(id => id !== "glm")));
});

it("ships the same chat defaults and complete catalogs on both phones", () => {
  const android = readFileSync("android/app/src/main/assets/direct-models.json", "utf8");
  expect(android).toBe(readFileSync("shared/direct-models.json", "utf8"));
  expect(Object.fromEntries(Object.entries(models).map(([provider, ids]) => [provider, ids[0]]))).toEqual({
    openai: "gpt-6.3-astra", anthropic: "claude-opus-5-6", gemini: "gemini-4-carbon", deepseek: "deepseek-v4-pro",
    openrouter: "openai/gpt-6.3-astra", grok: "grok-4.7", mistral: "mistral-large-latest", qwen: "qwen4-max",
    kimi: "kimi-k3.1-pro", minimax: "MiniMax-M4", groq: "qwen/qwen3.8-27b", glm: "glm-5.4",
  });
});
