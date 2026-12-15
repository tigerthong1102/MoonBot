import { afterEach, expect, it, vi } from "vitest";
import type { InstanceConfigMap } from "./contracts.ts";
import type { SelectableInstance } from "./default-model-selection.ts";
import { addDesktopOllama, desktopModelChoices, DIRECT_OLLAMA, requestsPlainReply } from "./desktop-ollama.ts";

afterEach(() => vi.unstubAllEnvs());

function fleet(): InstanceConfigMap {
  return { codex: { driver: "codex" }, grok: { driver: "grokAgent" } };
}

it("offers local inference only for the desktop product fleet and respects custom connections", () => {
  const map = fleet();
  vi.stubEnv("OMB_DESKTOP_PARENT", "0");
  addDesktopOllama(map);
  expect(map).toEqual(fleet());
  vi.stubEnv("OMB_DESKTOP_PARENT", "1");
  const saved = { driver: "openai-compat", config: { url: "http://localhost:11434/v1" }, enabled: false };
  const existing = { ...map, custom: saved };
  addDesktopOllama(existing);
  expect(existing).toEqual({ ...fleet(), custom: saved });
  const withEndpoint: InstanceConfigMap = { ...fleet(), custom: { ...saved, enabled: true } };
  addDesktopOllama(withEndpoint);
  expect(withEndpoint[DIRECT_OLLAMA]?.driver).toBe("openai-compat");
  expect(withEndpoint.custom.config).toEqual(saved.config);
  addDesktopOllama(map);
  expect(map[DIRECT_OLLAMA].config).toMatchObject({ url: "http://127.0.0.1:11434/v1", key: "ollama" });
  map[DIRECT_OLLAMA] = saved;
  addDesktopOllama(map);
  expect(map[DIRECT_OLLAMA]).toBe(saved);
});

it("hides duplicate CLI choices only when the direct model is available, without rewriting saved catalogs", () => {
  vi.stubEnv("OMB_DESKTOP_PARENT", "1");
  const map = fleet();
  addDesktopOllama(map);
  const row = (instanceId: string, ...ids: string[]): SelectableInstance => ({
    instanceId, driverKind: map[instanceId].driver,
    snapshot: { state: "available", authenticated: true },
    models: { default: ids[0], options: ids.map(id => ({ id, label: id, custom: true })) },
  });
  const local = row(DIRECT_OLLAMA, "qwen");
  const grok = row("grok", "ollama::qwen", "grok", "ollama::other");
  const codex = row("codex", "local_ollama::qwen", "lmstudio::qwen");
  const choices = desktopModelChoices([grok, codex, local], map);
  expect(choices.map(r => r.models.options.map(o => o.id))).toEqual([["grok", "ollama::other"], ["lmstudio::qwen"], ["qwen"]]);
  expect(choices[0].models.default).toBe("grok");
  expect(grok.models.options).toHaveLength(3);
  expect(desktopModelChoices([grok, { ...local, enabled: false }], map)).toEqual([grok]);
});

it("keeps tools enabled unless the person explicitly requests a plain response", () => {
  expect(requestsPlainReply("No tools. Explain this")).toBe(true);
  expect(requestsPlainReply("Không dùng công cụ. Tính tổng")).toBe(true);
  expect(requestsPlainReply("Explain why there are no tools")).toBe(false);
  expect(requestsPlainReply("Find today's news")).toBe(false);
});
