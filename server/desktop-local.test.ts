import { createServer } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import type { InstanceConfigMap } from "./contracts.ts";
import type { SelectableInstance } from "./default-model-selection.ts";
import { recordEvents } from "./testing/events.ts";
import { localHosts } from "./drivers/local-inject.ts";
import { OpenAICompatDriver } from "./drivers/openai-compat.ts";
import { instanceConfigs, persistableInstanceConfigs, type AppConfig } from "./config.ts";
import { plainDesktopReply, addDesktopLocals, desktopModelChoices, DIRECT_OLLAMA, requestsPlainReply } from "./desktop-local.ts";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

function fleet(): InstanceConfigMap {
  return { codex: { driver: "codex" }, grok: { driver: "grokAgent" } };
}

it("offers local inference only for the desktop product fleet and respects custom connections", () => {
  const map = fleet();
  vi.stubEnv("OMB_DESKTOP_PARENT", "0");
  addDesktopLocals(map);
  expect(map).toEqual(fleet());
  vi.stubEnv("OMB_DESKTOP_PARENT", "1");
  const saved = { driver: "openai-compat", config: { url: "http://localhost:11434/v1" }, enabled: false };
  const existing = { ...map, custom: saved };
  addDesktopLocals(existing);
  expect(existing).not.toHaveProperty(DIRECT_OLLAMA);
  expect(existing.custom).toBe(saved);
  const withEndpoint: InstanceConfigMap = { ...fleet(), custom: { ...saved, enabled: true } };
  addDesktopLocals(withEndpoint);
  expect(withEndpoint[DIRECT_OLLAMA]?.driver).toBe("openai-compat");
  expect(withEndpoint.custom.config).toEqual(saved.config);
  addDesktopLocals(map);
  expect(map[DIRECT_OLLAMA].config).toMatchObject({ url: "http://127.0.0.1:11434/v1", key: "ollama" });
  map[DIRECT_OLLAMA] = saved;
  addDesktopLocals(map);
  expect(map[DIRECT_OLLAMA]).toBe(saved);
});

it("hides duplicate CLI choices only when the direct model is available, without rewriting saved catalogs", () => {
  vi.stubEnv("OMB_DESKTOP_PARENT", "1");
  const map = fleet();
  addDesktopLocals(map);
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

it("shares the platform catalog, persists only edited hosts and keeps CLI picks on failed discovery", () => {
  vi.stubEnv("OMB_DESKTOP_PARENT", "1");
  const cfg = { instances: fleet() } as AppConfig;
  const map = instanceConfigs(cfg);
  const automatic = Object.keys(map).filter(id => id.startsWith("desktop"));
  expect(automatic.map(id => map[id].displayName)).toEqual(localHosts().map(h => h.label));
  expect(localHosts("win32").some(h => h.id === "rapid_mlx")).toBe(false);
  expect(localHosts("darwin").filter(h => h.id === "rapid_mlx")).toHaveLength(1);
  const saved = persistableInstanceConfigs(cfg, "desktopLmstudio");
  expect(automatic.filter(id => saved[id])).toEqual(["desktopLmstudio"]);
  expect(saved.desktopLmstudio.config).toEqual(map.desktopLmstudio.config);
  const row = (instanceId: string, ...ids: string[]): SelectableInstance => ({
    instanceId, driverKind: map[instanceId].driver,
    snapshot: { state: "available", authenticated: true },
    models: { default: ids[0], options: ids.map(id => ({ id, label: id, custom: true })) },
  });
  const cli = row("codex", "unsloth_api::a", "lmstudio::a", "exo::a", "omlx::a", "lmstudio::b");
  const offline = { ...row("desktopExo", "a"), snapshot: { state: "unavailable" as const, reason: "offline" } };
  const choices = desktopModelChoices([cli, row("desktopLmstudio", "a"), row("desktopUnsloth", "a"), offline], map);
  expect(choices.map(row => row.models.options.map(o => o.id))).toEqual([["exo::a", "omlx::a", "lmstudio::b"], ["a"], ["a"]]);
  expect(cli.models.options).toHaveLength(5);
});

it.each(localHosts().filter(h => h.id !== "ollama"))("uses the direct $label chat endpoint and removes stale choices", async host => {
  vi.stubEnv("OMB_DESKTOP_PARENT", "1");
  const map = fleet();
  addDesktopLocals(map);
  const [instanceId, entry] = Object.entries(map).find(([, entry]) => entry.displayName === host.label)!;
  const calls: string[] = [];
  const environment: Record<string, string> = { OPENAI_COMPAT_API_KEY: "unrelated" };
  if (host.apiKeyEnv) {
    environment[host.apiKeyEnv] = "fixture";
    expect(entry.config).not.toHaveProperty("key");
  }
  let online = true;
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url, init) => {
    calls.push(String(url));
    if (!online) return new Response(null, { status: 503 });
    if (String(url).endsWith("/health")) return Response.json({ ready: true, model_loaded: true, engine_type: "mlx", model_lifecycle: {} });
    const auth = new Headers(init?.headers).get("authorization");
    if (host.apiKeyEnv && auth !== "Bearer fixture") return new Response(null, { status: 401 });
    if (auth === "Bearer unrelated") return new Response(null, { status: 403 });
    if (String(url).endsWith("/api/v1/models")) return Response.json({ models: [
      { type: "llm", key: "qwen", loaded_instances: [{ config: { context_length: 24576 } }] },
      { type: "embedding", key: "embedding" },
    ] });
    if (String(url).endsWith("/models")) return Response.json({ data: [
      { id: "qwen", owned_by: "rapid-mlx", capabilities: ["text"], max_model_len: 24576 },
      { id: "embedding", owned_by: "rapid-mlx", capabilities: ["embedding"] },
    ] });
    bodies.push(JSON.parse(String(init.body)));
    const delta = { choices: [{ delta: { content: "Seven" }, finish_reason: "stop" }] };
    return new Response("data: " + JSON.stringify(delta) + "\n\ndata: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  }));
  const instance = await OpenAICompatDriver.create({
    instanceId, displayName: host.label, enabled: true,
    config: OpenAICompatDriver.decodeConfig(entry.config), environment,
  });
  const recorder = recordEvents(instance.adapter);
  try {
    expect(instance.models.options).toMatchObject([{ id: "qwen", contextWindow: 24576 }]);
    expect(plainDesktopReply(instance, "No tools. Add three and four")).toBe(true);
    expect(plainDesktopReply(instance, "Read my spreadsheet")).toBe(false);
    await instance.adapter.sendTurn({ threadId: "local", model: "qwen", text: "Add three and four", noTools: true });
    expect(await recorder.until(e => e.type === "turn.completed")).toMatchObject({ ok: true });
    expect(bodies).toMatchObject([{ model: "qwen" }]);
    expect(bodies[0]).not.toHaveProperty("tools");
    expect(calls.at(-1)).toBe(host.baseUrl + "/chat/completions");
    expect(calls.some(url => url.includes("/api/create") || url.includes("/api/version"))).toBe(false);
    online = false;
    await instance.refreshModels!();
    expect(instance.models.options).toEqual([]);
    expect(await instance.snapshot()).toMatchObject({ state: "unavailable" });
  } finally {
    recorder.stop();
    await instance.dispose();
  }
});

it.each(["llamacpp", "vllm"])("uses the serving window and actual model ID at a custom %s address", async provider => {
  const posted: Record<string, unknown>[] = [];
  const server = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [
      { id: "deepseek", owned_by: provider, max_model_len: 65536 },
    ] }));
    if (req.url?.startsWith("/props?")) return res.end(JSON.stringify({ default_generation_settings: { n_ctx: 16384 } }));
    if (req.url !== "/v1/chat/completions") return res.writeHead(404).end();
    let raw = "";
    for await (const chunk of req) raw += chunk;
    posted.push(JSON.parse(raw));
    res.setHeader("content-type", "text/event-stream");
    res.end('data: {"choices":[{"delta":{"content":"Seven"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a local port");
    const url = "http://127.0.0.1:" + address.port + "/v1";
    const instance = await OpenAICompatDriver.create({
      instanceId: "openai-compat-custom", displayName: provider, enabled: true,
      config: OpenAICompatDriver.decodeConfig({ url, key: "local" }), environment: {},
    });
    const recorder = recordEvents(instance.adapter);
    try {
      await instance.refreshModels!();
      expect(instance.models.options).toMatchObject([{ id: "deepseek", contextWindow: provider === "llamacpp" ? 16384 : 65536 }]);
      const noTools = plainDesktopReply(instance, "Không dùng công cụ. Tính 4 + 3");
      expect(noTools).toBe(true);
      await instance.adapter.sendTurn({ threadId: provider, model: "deepseek", text: "4 + 3", noTools });
      expect(await recorder.until(e => e.type === "turn.completed")).toMatchObject({ ok: true });
      expect(posted).toMatchObject([{ model: "deepseek" }]);
      expect(posted[0]).not.toHaveProperty("tools");
    } finally {
      recorder.stop();
      await instance.dispose();
    }
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
