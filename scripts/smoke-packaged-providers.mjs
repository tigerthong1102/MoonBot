// Exercises an extracted dist-server with real, separately installed SDKs.
// Only a synthetic Claude CLI receives a prompt. Cursor performs a local ACP handshake.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { freePortBlock } from "../server/testing/ports.ts";
import { verifyEnginePayload } from "./verify-engine-payload.mjs";

const { values } = parseArgs({ options: { dist: { type: "string" }, "claude-sdk": { type: "string" }, "cursor-sdk": { type: "string" } } });
for (const key of ["dist", "claude-sdk", "cursor-sdk"]) assert(values[key], `Missing --${key}`);
const dist = resolve(values.dist);
const root = fileURLToPath(new URL("..", import.meta.url));
const home = mkdtempSync(join(tmpdir(), "startupbot-packaged-providers-"));
const cli = join(root, "server/testing/fake-claude-cli.ts");
const token = randomBytes(32).toString("base64url");
const offline = "data:text/javascript," + encodeURIComponent('globalThis.fetch = async () => new Response("offline fixture", { status: 503 })');
const env = {
  HOME: home, USERPROFILE: home, APPDATA: join(home, "roaming"), LOCALAPPDATA: join(home, "local"), PATH: dirname(process.execPath),
  ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
  OMB_TEST_SEALED_PATH: "1", OMB_DISABLE_MODEL_MANIFEST_FETCH: "1", OMB_DISABLE_ANNOUNCEMENTS: "1",
};

async function checkClaude(sdk) {
  const port = await freePortBlock([0, 1]);
  const data = join(home, sdk ? "configured" : "absent");
  mkdirSync(data);
  writeFileSync(join(data, "config.json"), JSON.stringify({ instances: {
    claude: { driver: "claudeAgent", displayName: "Claude", config: { cli }, environment: { ANTHROPIC_API_KEY: "sk-ant-synthetic-packaging" } },
  } }));
  const child = spawn(process.execPath, ["--import", offline, "--import", join(root, "server/testing/desktop-parent.mjs"), join(dist, "index.js")], {
    cwd: home, env: { ...env, OMB_DATA_DIR: data, OMB_TEST_DESKTOP_OWNER_TOKEN: token, OMB_DESKTOP_PARENT: "1",
      OMB_PORT: String(port), OMB_WEBHOOK_PORT: String(port + 1), ...(sdk ? { STARTUPBOT_CLAUDE_AGENT_SDK_DIR: sdk } : {}) },
    stdio: ["ignore", "ignore", "pipe"],
  });
  const exited = once(child, "close");
  let errors = "";
  child.stderr.on("data", bytes => { errors = (errors + bytes).slice(-4000); });
  async function api(path, body) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method: body ? "POST" : "GET",
      headers: { "x-openmausbot-desktop-owner": token, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(7000) });
    assert(response.ok, `${path} returned ${response.status}: ${response.ok ? "" : await response.text()}`);
    return response.json();
  }
  async function until(read, message) {
    const deadline = Date.now() + 45_000;
    let last;
    do {
      if (child.exitCode !== null) throw Error(`Packaged server exited: ${errors}`);
      try { const result = await read(); if (result) return result; } catch (error) { last = error; }
      await delay(100);
    } while (Date.now() < deadline);
    throw Error(`${message}: ${last ?? errors}`);
  }
  try {
    const provider = await until(async () => {
      const { instances } = await api("/api/instances");
      const claude = instances.find(item => item.instanceId === "claude");
      return (sdk ? claude?.snapshot.state === "available" : claude?.snapshot.reason?.includes("STARTUPBOT_CLAUDE_AGENT_SDK_DIR")) && claude;
    }, "Claude did not report its expected SDK state");
    if (!sdk) return;
    assert.equal(provider.snapshot.billing, "metered");
    const { bot } = await api("/api/bots", { name: "Packaging fixture", modelSelection: { instanceId: "claude", model: provider.models.default } });
    await api(`/api/bots/${bot.id}/messages`, { text: "Packaging fixture", threadId: bot.mainThreadId });
    await until(async () => (await api(`/api/threads/${bot.mainThreadId}/messages?limit=100`)).messages
      .some(message => message.role === "bot" && message.text?.includes("hello from fake claude")), "Missing synthetic SDK reply");
  } finally {
    child.kill("SIGTERM");
    const kill = setTimeout(() => child.kill("SIGKILL"), 3000);
    try { await exited; } finally { clearTimeout(kill); }
  }
}

function checkCursor(sdk) {
  const args = ["--import", offline, join(dist, "drivers/grok-build/bridge.js"), ...(sdk ? ["--sdk-dir", sdk] : [])];
  const run = spawnSync(process.execPath, args, { cwd: home, env, input: '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\n', encoding: "utf8", timeout: 20_000 });
  if (!sdk) {
    assert.equal(run.status, 1);
    assert.match(run.stderr, /STARTUPBOT_GROK_BUILD_SDK_DIR/);
    return;
  }
  assert.equal(run.status, 0, String(run.error ?? run.stderr));
  const init = JSON.parse(run.stdout.trim()).result;
  assert.equal(init.protocolVersion, 1);
  assert.equal(init.authMethods[0].name, "StartupBot");
}

try {
  verifyEnginePayload(dist);
  checkCursor();
  checkCursor(resolve(values["cursor-sdk"]));
  await checkClaude();
  await checkClaude(resolve(values["claude-sdk"]));
  console.log(JSON.stringify({ absentClaude: "setup-required", absentCursor: "setup-required", cursor: "ACP initialize", claude: "metered SDK turn with synthetic CLI" }));
} finally {
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
}
