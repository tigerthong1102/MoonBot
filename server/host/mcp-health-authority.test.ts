import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import type { AppConfig } from "../config.ts";
import * as probes from "../mcp-probe.ts";
import { createMcpHealth } from "../mcp-health.ts";
import { deferred } from "../testing/deferred.ts";
import { VaultStore } from "../vault-store.ts";
import { createMcpKeys } from "../vault/mcp-keys.ts";
import { createMcpServersHost, type McpServersHostDeps } from "./mcp-servers-host.ts";

const iris = { id: "iris", name: "Iris" }, paul = { id: "paul", name: "Paul" };
const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), "mcp-health-authority-"));
  dirs.push(dataDir);
  const vault = new VaultStore({ dataDir });
  const secret = vault.saveSecret({ name: "test key", value: "fixture-value", bots: [iris.id], source: "card" });
  const token = `vault:${secret.id}`;
  vault.grantMcpKeys("fixture", [secret.id]);
  const cfg = { mcpServers: { fixture: { enabled: true, command: "fixture-command", args: [], env: { TOKEN: token } } } } as AppConfig;
  const keys = createMcpKeys({ store: vault, linked: { byId: () => null, fresh: async () => {} } });
  const told = vi.fn();
  const deps: McpServersHostDeps = {
    dataDir, keys, cfg: () => cfg, persist: () => {}, bots: () => [paul, iris], policy: servers => servers,
    boxed: () => false, startsServers: () => true, tell: told,
  };
  return { cfg, secret, vault, token, keys, deps, told };
}

it("schedules shared command health under a bot allowed to use its Vault key", async () => {
  const { deps, told } = fixture();
  const probe = vi.spyOn(probes, "probeMcpServer").mockResolvedValue({ ok: true, tools: [] });
  const host = createMcpServersHost(deps);
  await host.prepare(paul);
  host.health.engineFailed(paul.id, ["fixture"]);
  await host.health.settled();
  expect(probe).not.toHaveBeenCalled();
  expect(host.off(paul)).toEqual([{ name: "fixture", key: true, error: expect.stringContaining("kept to other bots") }]);
  host.boot();
  await host.health.settled();
  expect(probe).toHaveBeenCalledTimes(1);
  expect(probe.mock.calls[0]?.[0]).toMatchObject({ env: { TOKEN: "fixture-value" } });
  expect(probe.mock.calls[0]?.[3]?.asBot?.id).toBe(iris.id);
  expect(host.mounted(iris)).toHaveProperty("fixture");
  expect(told).not.toHaveBeenCalled();
});

it("reads a cold linked key only for an eligible bot and omits servers outside that bot's tool selection", async () => {
  const { cfg, deps, vault } = fixture();
  const id = "linked-" + "a".repeat(32);
  const read = vi.fn(async (_botId?: string) => "fixture-linked");
  const keys = createMcpKeys({ store: vault, linked: { fresh: async () => {}, byId: item => item === id ? { bots: [iris.id], read } : null } });
  vault.grantMcpKeys("fixture", [id]);
  cfg.mcpServers!.fixture = { command: "fixture-command", env: { TOKEN: `vault:${id}` }, enabled: true };
  const probe = vi.spyOn(probes, "probeMcpServer").mockResolvedValue({ ok: true, tools: [] });
  let bots: { id: string; name: string; toolScope?: unknown }[] = [paul, { ...iris, toolScope: { allow: ["mcp:other:*"] } }];
  const host = createMcpServersHost({ ...deps, keys, bots: () => bots });
  await host.prepare(paul);
  await host.prepare(bots[1]!);
  expect(read).not.toHaveBeenCalled();
  expect(probe).not.toHaveBeenCalled();
  bots = [paul, iris];
  await host.prepare(iris);
  expect(read).toHaveBeenCalledExactlyOnceWith(iris.id);
  expect(probe.mock.calls[0]?.[0]).toMatchObject({ env: { TOKEN: "fixture-linked" } });
});

it.each(["key scope", "server replacement", "bot deletion", "policy"] as const)("drops a command check if %s changes while warming", async change => {
  const { cfg, keys, deps, vault, secret, told } = fixture();
  let bots = [iris, paul], blocked = false;
  const ready = deferred(), release = deferred();
  vi.spyOn(keys, "warm").mockImplementationOnce(async () => { ready.resolve(); await release.promise; });
  const probe = vi.spyOn(probes, "probeMcpServer").mockResolvedValue({ ok: true, tools: [] });
  const host = createMcpServersHost({ ...deps, bots: () => bots, policy: servers => blocked ? {} : servers });
  host.health.engineFailed(iris.id, ["fixture"]);
  await ready.promise;
  switch (change) {
    case "key scope": vault.updateSecret(secret.id, { bots: [paul.id] }); break;
    case "server replacement": cfg.mcpServers!.fixture = { command: "different", enabled: true, args: [] }; break;
    case "bot deletion": bots = [paul]; break;
    case "policy": blocked = true; break;
  }
  release.resolve();
  await host.health.settled();
  expect(probe).not.toHaveBeenCalled();
  expect(told).not.toHaveBeenCalled();
});

it("uses the OAuth key's scope for mounts and URL health, including a later transport request", async () => {
  const { cfg, deps, token, vault, secret } = fixture();
  cfg.mcpServers!.fixture = {
    type: "http", url: "https://example.test/mcp", headers: {}, enabled: true,
    oauth: { clientId: "fixture-client", clientSecret: token },
  };
  const transport = vi.fn(async () => new Response("fixture"));
  vi.stubGlobal("fetch", transport);
  const probe: NonNullable<McpServersHostDeps["probeUrl"]> = vi.fn(async (server, options) => {
    await options!.fetch!(server.url);
    vault.updateSecret(secret.id, { bots: [paul.id] });
    await expect(async () => options!.fetch!(server.url)).rejects.toThrow("MCP key access changed");
    return { ok: true };
  });
  const host = createMcpServersHost({ ...deps, probeUrl: probe });
  expect(host.mounted(paul)).not.toHaveProperty("fixture");
  expect(host.mounted(iris)).toHaveProperty("fixture");
  host.health.engineFailed(paul.id, ["fixture"]);
  await host.health.settled();
  expect(probe).not.toHaveBeenCalled();
  host.boot();
  await host.health.settled();
  expect(probe).toHaveBeenCalledTimes(1);
  expect(transport).toHaveBeenCalledTimes(1);
  expect(host.mounted(paul)).toHaveProperty("fixture");
  expect(host.mounted(iris)).not.toHaveProperty("fixture");
});

it("checks a queued command's current generation before dispatching it", async () => {
  const { deps } = fixture();
  const command = { command: "fixture", env: {}, args: [] };
  const servers = { first: command, second: command, queued: command };
  const release = deferred();
  const launched: string[] = [];
  const health = createMcpHealth({
    file: join(deps.dataDir, "health.json"), users: () => [iris], servers: () => servers, tell: vi.fn(),
    start: async (name, spec) => {
      launched.push(`${name}:${spec.command}`);
      if (name !== "queued") await release.promise;
      return { ok: true };
    },
  });
  const before = health.prepare(iris.id, ["first", "second", "queued"]);
  servers.queued = { ...command, command: "new-fixture" };
  health.changed("queued");
  release.resolve();
  await before;
  await health.settled();
  expect(launched).toEqual(["first:fixture", "second:fixture", "queued:new-fixture"]);
});
