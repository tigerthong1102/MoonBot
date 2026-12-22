import { execFile, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import linuxDriver from "../electron/cua-linux.cjs";
import linuxRuntime from "../electron/cua-linux-runtime.cjs";
import { slimResponse } from "../server/saved-steps/driver-wire.ts";
import { buildRecipe } from "../server/saved-steps/rules.ts";
import { recordedWindowsDestination } from "../server/saved-steps/windows-destination.ts";
import { RecipeStore } from "../server/saved-steps/store.ts";
import { runSteps } from "../server/saved-steps/replay.ts";
import { qualifyLinuxChat } from "./testing/cua-linux-chat-smoke.mjs";

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const driver = path.join(root, "dist-native", "cua-linux-x64", "cua-driver");
if (process.platform !== "linux") throw new Error("the X11 input smoke is Linux-only");
if (!process.env.DISPLAY) throw new Error("the X11 input smoke needs an active DISPLAY");
if (!existsSync(driver)) throw new Error(`missing staged Cua Driver: ${driver}`);

const prefix = "omb-cua-x11-input-";
const sandbox = mkdtempSync(path.join(tmpdir(), prefix));
if (path.dirname(sandbox) !== path.resolve(tmpdir()) || !path.basename(sandbox).startsWith(prefix)) {
  throw new Error(`unexpected smoke directory: ${sandbox}`);
}
const runtime = path.join(sandbox, "runtime");
const home = path.join(sandbox, "home");
const socketPath = path.join(runtime, "driver.sock");
const pidFile = path.join(runtime, "driver.pid");
mkdirSync(runtime, { mode: 0o700 });
mkdirSync(home, { mode: 0o700 });
chmodSync(runtime, 0o700);
chmodSync(home, 0o700);

// A real Xorg desktop always runs a window manager, and Cua Driver 0.41 sends foreground input only to the window the
// manager reports active (_NET_ACTIVE_WINDOW). A bare Xvfb has none, so start a small EWMH one first.
const windowManager = spawn("openbox", ["--sm-disable"], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
let windowManagerOutput = "";
for (const stream of [windowManager.stdout, windowManager.stderr]) {
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    windowManagerOutput += chunk;
  });
}
windowManager.once("error", (error) => {
  console.error(`[smoke-cua-x11-input] openbox could not start (install it): ${error.message}`);
  process.exit(1);
});
{
  // openbox claims the screen before it loads its theme and fonts, and a window mapped in between can go unmanaged;
  // _OB_THEME is set once that startup is done. A fresh runner can spend many seconds building the font cache.
  const deadline = Date.now() + 90_000;
  for (;;) {
    const { stdout } = await execFileAsync("xprop", ["-root", "_NET_SUPPORTING_WM_CHECK", "_OB_THEME"]).catch(() => ({ stdout: "" }));
    if (/window id #/.test(stdout) && /_OB_THEME\(UTF8_STRING\) =/.test(stdout)) break;
    if (windowManager.exitCode !== null || Date.now() > deadline) {
      throw new Error(`the window manager did not start on this display: ${stdout}\n${windowManagerOutput}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const title = `OpenMausBot CUA input safety ${process.pid}`;
const xev = spawn(
  "xev",
  ["-name", title, "-geometry", "320x180+40+40"],
  { env: process.env, stdio: ["ignore", "pipe", "pipe"] },
);
let xevOutput = "";
for (const stream of [xev.stdout, xev.stderr]) {
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    xevOutput += chunk;
  });
}

const driverProcess = spawn(
  driver,
  [
    "serve",
    "--embedded",
    "--no-overlay",
    "--socket",
    socketPath,
    "--pid-file",
    pidFile,
    "--permission-mode",
    "standard",
  ],
  {
    env: {
      ...process.env,
      HOME: home,
      XDG_RUNTIME_DIR: runtime,
      XDG_SESSION_TYPE: "x11",
      CUA_DRIVER_EMBEDDED: "1",
      CUA_DRIVER_PARENT_LIVENESS_STDIN: "1",
      CUA_DRIVER_RS_TELEMETRY_ENABLED: "false",
      CUA_DRIVER_RS_UPDATE_CHECK: "false",
    },
    stdio: ["pipe", "ignore", "pipe"],
  },
);
let driverError = "";
driverProcess.stderr.setEncoding("utf8");
driverProcess.stderr.on("data", (chunk) => {
  driverError += chunk;
});
let proxy;
let proxyError = "";

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
async function until(probe, description, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await probe().catch(() => null);
    if (value) return value;
    if (driverProcess.exitCode !== null || driverProcess.signalCode !== null) {
      throw new Error(
        `Cua Driver exited before ${description}: ${driverProcess.exitCode ?? driverProcess.signalCode}\n${driverError}`,
      );
    }
    await delay(25);
  }
  const x11 = async (command, args) => (await execFileAsync(command, args).catch((error) => ({ stdout: String(error) }))).stdout;
  throw new Error(`timed out waiting for ${description}\n${driverError}\n${xevOutput}\nopenbox:\n${windowManagerOutput}\n` +
    `${await x11("xprop", ["-root"])}\n${await x11("xwininfo", ["-root", "-tree"])}`);
}

function driverRequest(method) {
  return new Promise((resolve, reject) => {
    const client = net.createConnection(socketPath);
    let response = "";
    client.setEncoding("utf8");
    client.once("connect", () => client.write(`${JSON.stringify({ method })}\n`));
    client.on("data", (chunk) => {
      response += chunk;
      const newline = response.indexOf("\n");
      if (newline === -1) return;
      client.end();
      try {
        resolve(JSON.parse(response.slice(0, newline)));
      } catch (error) {
        reject(error);
      }
    });
    client.once("error", reject);
  });
}

function createMcpClient() {
  proxy = spawn(driver, ["mcp", "--socket", socketPath], {
    env: {
      ...process.env,
      HOME: home,
      XDG_RUNTIME_DIR: runtime,
      XDG_SESSION_TYPE: "x11",
      CUA_DRIVER_EMBEDDED: "1",
      CUA_DRIVER_RS_TELEMETRY_ENABLED: "false",
      CUA_DRIVER_RS_UPDATE_CHECK: "false",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const pending = new Map();
  let buffer = "";
  let nextId = 1;
  proxy.stderr.setEncoding("utf8");
  proxy.stderr.on("data", (chunk) => {
    proxyError += chunk;
  });
  proxy.stdout.setEncoding("utf8");
  proxy.stdout.on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (!line.trim()) continue;
      const message = JSON.parse(line);
      const settle = pending.get(message.id);
      if (settle) {
        pending.delete(message.id);
        settle(message);
      }
    }
  });
  return (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} timed out${proxyError ? `: ${proxyError.trim()}` : ""}`));
      }, 20_000);
      pending.set(id, (message) => {
        clearTimeout(timer);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      });
      proxy.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
}

function assertToolResult(result, name) {
  if (result?.isError) throw new Error(result.content?.[0]?.text || `${name} failed`);
  return result;
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.stdin?.end();
  const deadline = Date.now() + 2_000;
  while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
    await delay(25);
  }
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
}

try {
  let remappedAt = Date.now();
  const windowId = await until(async () => {
    if (xev.exitCode !== null || xev.signalCode !== null) {
      throw new Error(`xev exited before its test window appeared:\n${xevOutput}`);
    }
    if (windowManager.exitCode !== null || windowManager.signalCode !== null) {
      throw new Error(`openbox exited before the test window appeared: ${windowManager.exitCode ?? windowManager.signalCode}`);
    }
    const { stdout } = await execFileAsync("xdotool", ["search", "--name", `^${title}$`]);
    const id = stdout.trim().split(/\s+/)[0];
    if (!id) return null;
    const { stdout: info } = await execFileAsync("xwininfo", ["-id", id]);
    if (/Map State:\s+IsViewable/.test(info)) return id;
    if (Date.now() - remappedAt >= 2_000) {
      remappedAt = Date.now();
      await execFileAsync("xdotool", ["windowmap", id]);
    }
    return null;
  }, "the unrelated X11 test window", 20_000);
  if (!windowId) throw new Error("xev test window did not appear");

  const metadata = await until(
    async () => {
      if (!existsSync(socketPath)) return null;
      const response = await driverRequest("metadata");
      return response?.ok === true ? response.result : null;
    },
    "the overlay-free driver handshake",
  );
  if (
    metadata.driver_version !== linuxDriver.CERTIFIED_DRIVER_VERSION ||
    metadata.contract_version !== linuxRuntime.CERTIFIED_CONTRACT_VERSION ||
    metadata.embedded !== true
  ) {
    throw new Error(`unexpected driver metadata: ${JSON.stringify(metadata)}`);
  }

  const { stdout: tree } = await execFileAsync("xwininfo", ["-root", "-tree"]);
  if (tree.includes("Cua.AgentCursorOverlay")) {
    throw new Error("Cua created its full-screen cursor overlay despite --no-overlay");
  }

  const rpc = createMcpClient();
  await rpc("initialize", {
    protocolVersion: linuxRuntime.CERTIFIED_MCP_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: "openmausbot-x11-input-smoke", version: "1" },
  });
  proxy.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  const listed = await rpc("tools/list");
  const toolNames = new Set(listed.tools.map(({ name }) => name));
  for (const required of ["start_session", "get_window_state", "click", "type_text"]) {
    if (!toolNames.has(required)) throw new Error(`Cua MCP did not expose ${required}`);
  }

  const session = `openmausbot-x11-smoke-${process.pid}`;
  assertToolResult(
    await rpc("tools/call", {
      name: "start_session",
      arguments: { session },
    }),
    "start_session",
  );
  xevOutput = "";
  const fixtureTitle = `StartupBot Linux saved steps ${process.pid}`;
  const python = `import ctypes\nctypes.CDLL(None).prctl(15,b"omb-gtk-test",0,0,0)\nimport gi\ngi.require_version("Gtk", "3.0")\nfrom gi.repository import Gtk\nw=Gtk.Window(title=${JSON.stringify(fixtureTitle)})\nw.set_default_size(360,180)\nb=Gtk.Button(label="Open report")\nb.connect("clicked", lambda *_: w.set_title("StartupBot Linux destination"))\nw.add(b)\nw.connect("destroy", Gtk.main_quit)\nw.show_all()\nGtk.main()`;
  const startFixture = () => spawn("python3", ["-u", "-c", python], {env:{...process.env,NO_AT_BRIDGE:"0",GTK_MODULES:"gail:atk-bridge"},stdio:["ignore","ignore","pipe"]});
  const pythonMulti = `import ctypes\nctypes.CDLL(None).prctl(15,b"omb-gtk-test",0,0,0)\nimport gi\ngi.require_version("Gtk", "3.0")\nfrom gi.repository import Gtk\nw=Gtk.Window(title=${JSON.stringify(fixtureTitle)})\nw.set_default_size(360,180)\nb=Gtk.Button(label="Reports")\ndef clicked(button):\n if button.get_label()=="Reports":\n  w.set_title("Reports screen")\n  button.set_label("Open report")\n else:\n  w.set_title("StartupBot Linux destination")\nb.connect("clicked", clicked)\nw.add(b)\nw.connect("destroy", Gtk.main_quit)\nw.show_all()\nGtk.main()`;
  const startMultiFixture = () => spawn("python3", ["-u", "-c", pythonMulti], {env:{...process.env,NO_AT_BRIDGE:"0",GTK_MODULES:"gail:atk-bridge"},stdio:["ignore","ignore","pipe"]});
  let fixture = startFixture();
  try {
    const fixtureWindow=await until(async()=>{const {stdout}=await execFileAsync("xdotool",["search","--name",`^${fixtureTitle}$`]);return stdout.trim().split(/\s+/)[0]},"GTK fixture",20000);
    await delay(1000);
    const read = { session, pid: fixture.pid, window_id: Number(fixtureWindow), tree_format: "elements", include_screenshot: false };
    const entries = [];
    const observe = async (name, args) => {
      const result = assertToolResult(await rpc("tools/call", { name, arguments: args }), name);
      entries.push({ tool: name, arguments: args, result: slimResponse({ result }, "linux"), generation: "g" });
      return result.structuredContent;
    };
    const apps = await observe("list_apps", { session });
    assert.equal(apps.apps.filter((app) => app.name === "omb-gtk-test").length, 1);
    await observe("list_windows", { session, pid: fixture.pid, on_screen_only: false });
    const before = await observe("get_window_state", read);
    const button = before.elements.find((element) => element.label === "Open report");
    if (!button?.element_token) throw new Error("GTK button has no token");
    await observe("click", { session, pid: fixture.pid, window_id: Number(fixtureWindow), element_token: button.element_token, delivery_mode: "background" });
    const after = await observe("get_window_state", read);
    assert.equal(after.window_title, "StartupBot Linux destination");
    const request = 'Navigate using button "Open report" and verify window title "StartupBot Linux destination"';
    const journal = { calls: entries, complete: true, tainted: false };
    const built = buildRecipe({ request, journal, id: "linux-smoke", now: Date.now(), platform: "linux" });
    assert.equal(built.ok, true, built.reason);
    assert.equal(recordedWindowsDestination(built.recipe, journal), true);
    const folder = path.join(sandbox, "recipes");
    const store = new RecipeStore({ folder: () => folder });
    assert.equal(store.save("fixture", built.recipe), true);
    const firstPid = fixture.pid;
    await stop(fixture);
    await until(async () => fixture.exitCode !== null || fixture.signalCode !== null, "GTK fixture to exit", 5000);
    fixture = startFixture();
    assert.notEqual(fixture.pid, firstPid);
    await until(async () => {
      const result = await rpc("tools/call", { name: "list_windows", arguments: { session, pid: fixture.pid } });
      return result.structuredContent?.windows?.some((window) => window.title === fixtureTitle);
    }, "restarted GTK fixture", 20_000);
    await delay(500);
    const saved = new RecipeStore({ folder: () => folder }).find("fixture", built.recipe.key);
    assert.ok(saved);
    let verified = false;
    const caller = { async call(name, args) {
      const result = await rpc("tools/call", { name, arguments: { ...args, session } });
      return result.isError || result.structuredContent?.refusal
        ? { ok: false, error: "CUA refused " + name }
        : { ok: true, structured: result.structuredContent };
    } };
    const outcome = await runSteps(saved, { threadId: "t", turnId: "r", provider: "fixture", providerInstanceId: "fixture" }, {
      caller, approval: { ask: async () => true }, publish: () => {}, signal: AbortSignal.timeout(60000),
      windowsAttempt: { begin: () => true, verified: () => { verified = true; } },
    });
    assert.deepEqual(outcome, { kind: "done" });
    assert.equal(verified, true);
    const final = await rpc("tools/call", { name: "list_windows", arguments: { session, pid: fixture.pid } });
    assert.ok(final.structuredContent.windows.some((window) => window.title === "StartupBot Linux destination"));
    console.log("LINUX_SAVED_STEPS_PASS", JSON.stringify({ recorded: true, saved: true, restarted: true, replayed: true }));
    await stop(fixture);
    await until(async () => fixture.exitCode !== null || fixture.signalCode !== null, "GTK fixture to exit before chat", 5000);
    await qualifyLinuxChat({ driver, driverProcess, socketPath, sandbox, fixtureTitle, startFixture, rpc, session, stop, until });
    await qualifyLinuxChat({ driver, driverProcess, socketPath, sandbox, fixtureTitle, startFixture: startMultiFixture, rpc, session, stop, until, multi: true });
  } finally { fixture.kill("SIGTERM"); }
  const target = {
    session,
    pid: xev.pid,
    window_id: Number(windowId),
    x: 80,
    y: 80,
    scope: "window",
    delivery_mode: "foreground",
  };
  // Window coordinates require a matching action capture in the same Cua session.
  const state = assertToolResult(
    await rpc("tools/call", {
      name: "get_window_state",
      arguments: { session, pid: target.pid, window_id: target.window_id, include_screenshot: true },
    }),
    "get_window_state",
  );
  if (!state?.content?.some((item) => item.type === "image" && item.data?.length)) {
    throw new Error("Cua did not return a screenshot of the X11 test window");
  }
  assertToolResult(
    await rpc("tools/call", { name: "click", arguments: target }),
    "click",
  );
  assertToolResult(
    await rpc("tools/call", { name: "type_text", arguments: { ...target, text: "a" } }),
    "type_text",
  );
  await until(
    async () => /ButtonPress event/.test(xevOutput) && /KeyPress event/.test(xevOutput),
    "an unrelated X11 window to receive pointer and keyboard input",
  );
  console.log(
    "[smoke-cua-x11-input] OK: no full-screen Cua overlay; Cua click and type_text reached an unrelated window",
  );
} finally {
  if (proxy) await stop(proxy);
  await stop(driverProcess);
  if (xev.exitCode === null && xev.signalCode === null) xev.kill("SIGTERM");
  if (windowManager.exitCode === null && windowManager.signalCode === null) windowManager.kill("SIGTERM");
  rmSync(sandbox, { recursive: true, force: true });
}


