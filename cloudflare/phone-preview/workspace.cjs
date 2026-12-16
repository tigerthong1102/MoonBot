// Only scripts/smoke-phone-relay-auth.cjs supplies this disposable host and fake engine.
const { app, BrowserWindow } = require("electron");
const { spawn } = require("node:child_process");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const QRCode = require("qrcode-terminal/vendor/QRCode");
const level = require("qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel");

function qr(link) {
  const code = new QRCode(-1, level.M);
  code.addData(link);
  code.make();
  const size = code.getModuleCount();
  let path = "";
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) if (code.isDark(y, x)) path += "M" + x + " " + y + "h1v1h-1z";
  }
  return '<svg width="410" shape-rendering="crispEdges" viewBox="-4 -4 ' + (size + 8) + ' ' + (size + 8)
    + '"><path d="' + path + '"/></svg>';
}

async function seed(desktop) {
  const make = async name => {
    const { body } = await desktop("/api/bots", "POST", { name, modelSelection: { instanceId: "claude", model: "claude-sonnet-5" } });
    return body.bot.id;
  };
  const orbit = await make("Orbit");
  const aster = await make("Aster");
  const group = await desktop("/api/groups", "POST", { name: "Studio Atlas", memberIds: [orbit, aster] });
  if (group.status !== 201) throw Error("Fixture unavailable");
  const bot = "/api/bots/" + orbit;
  const task = async title => (await desktop(bot + "/tasks", "POST", { title })).body.task.threadId;
  const threadId = await task("Atlas research");
  const send = text => desktop(bot + "/messages", "POST", { threadId, text });
  await send("Desktop note");
  await task("Planning board");
  return { task, send, threadId };
}

exports.runPreview = async ({ home, root, target, alive, control, desktop }) => {
  const { verifyCloudflaredExecutable, targetForCurrentHost } = await import("../../scripts/prepare-cloudflared.mjs");
  const { createTunnelPreview } = await import("./tunnel.mjs");
  const platform = targetForCurrentHost();
  const binary = join(root, "dist-native", "cloudflared", platform, process.platform === "win32" ? "cloudflared.exe" : "cloudflared");
  verifyCloudflaredExecutable(binary, platform);
  const { task, send, threadId } = await seed(desktop);
  const tunnel = createTunnelPreview();
  const window = new BrowserWindow({ width: 540, height: 680, webPreferences: {
    sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false, partition: "phone-fixture",
  } });
  window.setContentProtection(true);
  const show = body => window.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">'
    + '<body style="text-align:center;font:18px system-ui;padding:12px"><b>StartupBot · QA</b>'
    + "<p>Temporary Cloudflare tunnel. Use synthetic data only. Close this window to revoke access.</p>" + body));
  let child, origin, ready = false, active = true;
  const stop = () => {
    if (!active) return;
    active = false;
    tunnel.stop();
    child?.kill();
  };
  app.on("window-all-closed", stop);
  window.once("closed", stop);
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await show("Preparing an isolated workspace…");
    const port = await tunnel.listen();
    if (!active) return;
    child = spawn(binary, ["tunnel", "--no-autoupdate", "--protocol", "http2", "--url", "http://127.0.0.1:" + port], {
      env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
      stdio: ["ignore", "ignore", "pipe"],
    });
    child.once("exit", stop);
    child.once("error", stop);
    child.stderr.on("data", data => {
      const text = data.toString();
      origin ||= text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/)?.[0];
      if (text.includes("Registered tunnel connection")) ready = true;
    });
    const deadline = Date.now() + 45000;
    while (active && (!origin || !ready) && Date.now() < deadline) await delay(250);
    if (!active || !origin || !ready) throw Error("Tunnel unavailable");
    const { body } = await control("/pairing/with-access", "POST", { cloudDesktopAccess: false, browserControlAccess: false });
    if (!body.pairing || body.devicesUnreadable || body.devices.length || body.e2e?.enabled !== false
        || body.directRoutes?.wifi !== false || body.directRoutes?.tailscale !== false) {
      throw Error("Expected an isolated host");
    }
    const stopAt = Date.now() + 900000;
    const invite = body.pairing.token;
    tunnel.activate({ origin, target, invite, stopAt, stillAllowed: () => active && alive() });
    await show(qr("startupbot://pair?address=" + encodeURIComponent(origin) + "&token=" + invite + "&name=Atlas"));
    let paired = false, replied = false;
    while (active && alive() && Date.now() < stopAt) {
      await delay(1500);
      if (!active) break;
      const state = (await control("/state")).body;
      if (!paired && !state.devices.length && Date.now() < body.pairing.expiresAt) continue;
      if (state.devices.length !== 1) break;
      if (!paired) {
        paired = true;
        await show("Open Orbit → Atlas research. Send a test message. Look for Live sprint.");
        await task("Live sprint");
      }
      if (replied) continue;
      const page = await desktop("/api/threads/" + threadId + "/messages?limit=50");
      if (page.body.messages.filter(m => m.role === "user").length > 1) {
        replied = true;
        await send("Desktop response");
        await show("Phone message received. Check for Desktop response, then close this window.");
      }
    }
  } finally {
    stop();
    if (!window.isDestroyed()) window.destroy();
    for (const device of (await control("/state")).body.devices) await control("/devices/" + device.id, "DELETE");
  }
};
