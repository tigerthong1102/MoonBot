// Modified for StartupBot.
// Real server, fake Claude CLI that logs each status probe: an engine's CLI is probed once per answer, not once per reader.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { runControlOmb, verificationServerEnvironment } from "../scripts/control-omb.ts";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { freePortBlock } from "./testing/ports.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FAKE_CLI = join(ROOT, "server/testing/fake-claude-cli.ts");

const homes: string[] = [];
const children: ChildProcess[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) await waitForExit(child, { signal: "SIGTERM" });
  for (const home of homes.splice(0)) await removeTempDir(home);
});

function freshHome(extra: Record<string, unknown> = {}): string {
  const home = mkdtempSync(join(tmpdir(), "omb-engine-status-"));
  homes.push(home);
  mkdirSync(join(home, "tmp"), { recursive: true });
  writeFileSync(join(home, "config.json"), JSON.stringify({
    anthropic: { key: "sk-ant-fixture-status" },
    instances: { claude: { driver: "claudeAgent", displayName: "Verification fixture", config: { cli: FAKE_CLI } }, ...extra },
  }));
  return home;
}

async function boot(home: string, knobs: Record<string, string> = {}) {
  // The SDK child gets an allowlisted environment. Put fake CLI instrumentation on the fixture instances themselves.
  const configFile = join(home, "config.json");
  const config = JSON.parse(readFileSync(configFile, "utf8"));
  for (const instance of Object.values(config.instances) as Array<{ driver: string; environment?: Record<string, string> }>) {
    if (instance.driver === "claudeAgent") instance.environment = knobs;
  }
  writeFileSync(configFile, JSON.stringify(config));
  const port = await freePortBlock([0, 1]);
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["--experimental-strip-types", join(ROOT, "server/index.ts")], {
    cwd: ROOT,
    env: verificationServerEnvironment({ ...process.env, ...knobs }, home, port),
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  let output = "";
  const capture = (chunk: Buffer) => { output += chunk; };
  child.stdout!.on("data", capture);
  child.stderr!.on("data", capture);
  await expect.poll(async () => {
    if (child.exitCode !== null) throw new Error(`server exited during boot:\n${output}`);
    try { return (await fetch(base + "/api/health")).ok; } catch { return false; }
  }, { timeout: 20_000, interval: 50 }).toBe(true);
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(base + path, {
      method, headers: { origin: base, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    expect(response.status, `${method} ${path}`).toBe(200);
    return response.json() as Promise<any>;
  };
  const stop = () => waitForExit(child, { signal: "SIGTERM" });
  return { call, control: (...args: string[]) => runControlOmb([...args, "--url", base]) as Promise<any>, stop, output: () => output };
}

const probeCount = (log: string, probe: "version" | "help" | "auth") =>
  existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((line) => line.startsWith(`${probe} `)).length : 0;
/** For a count that is off: each probe in order (a re-read repeats version and auth; a reloaded engine repeats help too),
 * and the server's own log. */
const probeEvidence = (log: string, output: string) => `probes:\n${existsSync(log) ? readFileSync(log, "utf8") : "(none)"}\nserver:\n${output.slice(-6_000)}`;
const claudeStatus = (body: { instances: Array<{ instanceId: string; snapshot: Record<string, unknown> }> }) =>
  body.instances.find((instance) => instance.instanceId === "claude")!.snapshot;

it.each(["slow", "empty-once"])("detects a %s CLI across concurrent status reads and continues a saved chat", async (mode) => {
  const home = freshHome();
  const probes = join(home, "probes.log");
  const server = await boot(home, {
    FAKE_CLAUDE_PROBE_LOG: probes,
    ...(mode === "slow" ? { FAKE_CLAUDE_VERSION_DELAY_MS: "9000" } : { FAKE_CLAUDE_EMPTY_VERSION_ONCE: join(home, "empty-version-returned") }),
  });
  const lists = await Promise.all([server.call("GET", "/api/instances"), server.call("GET", "/api/instances"), server.call("GET", "/api/instances")]);
  for (const list of lists) expect(claudeStatus(list)).toMatchObject({ state: "available", authenticated: true, version: expect.stringContaining("Claude Code") });
  expect(probeCount(probes, "version"), probeEvidence(probes, server.output())).toBe(mode === "slow" ? 1 : 2);
  const { bot } = await server.control("new-bot", "--name", "Detection fixture");
  const read = async () => (await server.call("GET", "/api/bots?messages=0")).bots.find((item: { id: string }) => item.id === bot.id);
  const selection = (await read()).modelSelection;
  const replies = (messages: Array<{ role: string; kind: string }>) => messages.filter((message) => message.role === "bot" && message.kind === "text");
  const initial = await server.control("messages", "--bot", bot.id);
  const turns = [];
  for (const text of ["First fixture turn", "Continue with the saved model"]) {
    await server.control("send", "--bot", bot.id, "--text", text);
    const settled = await server.control("wait", "--bot", bot.id, "--timeout", "30");
    turns.push({ text, settled });
    expect(settled).toMatchObject({ status: "settled" });
  }
  const transcript = await server.control("messages", "--bot", bot.id);
  expect(replies(transcript.messages)).toHaveLength(replies(initial.messages).length + 2);
  expect((await read()).modelSelection).toEqual(selection);
}, 90_000);

it("probes the engine's CLI once on a later start while the model lists arrive and the engine list is read", async () => {
  const home = freshHome();
  await (await boot(home)).stop();

  const probes = join(home, "probes.log");
  const server = await boot(home, { FAKE_CLAUDE_PROBE_LOG: probes, FAKE_CLAUDE_VERSION_DELAY_MS: "2500" });
  await expect.poll(() => probeCount(probes, "version"), { timeout: 10_000 }).toBe(1);
  // Like the page: its first engine list, and one more on each model list's config frame.
  const lists = [server.call("GET", "/api/instances"), server.call("GET", "/api/instances"), server.call("GET", "/api/instances")];
  // Every startup model list has answered by now, each asking for the new-bot default again.
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  expect(probeCount(probes, "version")).toBe(1);

  for (const list of await Promise.all(lists)) expect(claudeStatus(list)).toMatchObject({ state: "available", authenticated: true });
  expect(claudeStatus(await server.call("GET", "/api/instances"))).toMatchObject({ state: "available", authenticated: true });
  await expect.poll(() => probeCount(probes, "help"), { timeout: 10_000 }).toBe(1);
  expect(probeCount(probes, "version")).toBe(1);
  expect(probeCount(probes, "auth")).toBe(0);
}, 60_000);

it("reuses a payer snapshot, invalidates it on refresh and key changes, and never adopts a terminal login", async () => {
  const home = freshHome();
  mkdirSync(join(home, ".claude"), { recursive: true });
  writeFileSync(join(home, ".claude", "fake-auth.json"), JSON.stringify({ email: "fixture@example.test" }));
  const probes = join(home, "probes.log");
  const server = await boot(home, { FAKE_CLAUDE_AUTH: "file", FAKE_CLAUDE_PROBE_LOG: probes });
  const read = async () => claudeStatus(await server.call("GET", "/api/instances"));
  expect(await read()).toMatchObject({ authenticated: true, account: { method: "api-key" } });
  const first = probeCount(probes, "version");
  await read();
  expect(probeCount(probes, "version")).toBe(first);
  expect(claudeStatus(await server.call("POST", "/api/instances/claude/refresh-models", {}))).toMatchObject({ authenticated: true });
  expect(probeCount(probes, "version")).toBe(first + 1);

  await server.call("PUT", "/api/config", { anthropic: { key: "" } });
  expect(await read()).toMatchObject({ state: "unavailable" });
  await server.call("PUT", "/api/config", { anthropic: { key: "sk-ant-fixture-status-replaced" } });
  expect(await read()).toMatchObject({ state: "available", authenticated: true, account: { method: "api-key" } });
  const beforeUpdate = probeCount(probes, "version");
  expect(await server.call("POST", "/api/instances/claude/claude-update", {})).toMatchObject({ ok: true });
  // The updater reads the installed version, then the next engine list refreshes its cached snapshot once.
  expect(probeCount(probes, "version")).toBe(beforeUpdate + 1);
  await read();
  expect(probeCount(probes, "version")).toBe(beforeUpdate + 2);
  expect(probeCount(probes, "auth")).toBe(0);
}, 60_000);

it("hides and shows a provider without reloading its engine, and a read after a global invalidation still probes each engine once", async () => {
  const home = freshHome({ claude2: { driver: "claudeAgent", displayName: "Second fixture", config: { cli: FAKE_CLI } } });
  const probes = join(home, "probes.log");
  const server = await boot(home, { FAKE_CLAUDE_PROBE_LOG: probes });
  const ids = (body: { instances: Array<{ instanceId: string }> }) => body.instances.map((instance) => instance.instanceId);
  const counts = () => ({ version: probeCount(probes, "version"), auth: probeCount(probes, "auth") });
  const patch = (hidden: boolean) => server.call("PATCH", "/api/instances/claude2", { hidden });

  expect(ids(await server.call("GET", "/api/instances"))).toEqual(expect.arrayContaining(["claude", "claude2"]));
  const warm = counts();

  expect(ids(await patch(true))).not.toContain("claude2");
  expect(counts()).toEqual(warm);
  expect(ids(await patch(false))).toContain("claude2");
  expect(counts()).toEqual(warm);

  expect(await server.call("POST", "/api/instances/claude/claude-update", {})).toMatchObject({ ok: true });
  const invalidated = counts();
  expect(ids(await patch(true))).not.toContain("claude2");
  expect(counts().version).toBe(invalidated.version + 2);
  expect(counts().auth).toBe(0);
  await server.call("GET", "/api/instances");
  expect(counts().version).toBe(invalidated.version + 2);
  expect(counts().auth).toBe(0);
}, 60_000);

it("removing a built-in API-key instance disposes its engine though the saved fleet adds it back", async () => {
  const server = await boot(freshHome());
  const ids = (body: { instances: Array<{ instanceId: string }> }) => body.instances.map((instance) => instance.instanceId);
  expect(ids(await server.call("GET", "/api/instances"))).toContain("claudeApi");
  expect(ids(await server.call("DELETE", "/api/instances/claudeApi"))).not.toContain("claudeApi");
}, 60_000);
