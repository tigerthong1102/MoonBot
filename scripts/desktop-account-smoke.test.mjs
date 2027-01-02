import { createPackage } from "@electron/asar";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { finished } from "node:stream/promises";
import vm from "node:vm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { accountGateway, accountIssuer } from "../electron/account-sign-in.mjs";
import { sharedAccount } from "../electron/shared-account.mjs";
import { baselineBrowser } from "./smoke-desktop-onboarding.mjs";
import { fileSha256 } from "./package-payload.mjs";
import {
  chatFrameReady, waitForChatFrame, checkAccountBridge, checkSmokeNetwork, compareInboxRuntime, inboxBuild,
  installedAccount, requireInstalledSmoke, selectInboxApp,
} from "./desktop-account-smoke.mjs";

const paired = { startupbotAccountOrigin: accountIssuer, startupbotMobileOrigin: accountGateway };
const source = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
let scratch;
beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), "sb-account-test-"));
  for (const key of ["STARTUPBOT_INBOX_ORIGIN", "STARTUPBOT_PACKAGE_ACCOUNT_ORIGIN", "STARTUPBOT_PACKAGE_MOBILE_ORIGIN"]) {
    vi.stubEnv(key, undefined);
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(scratch, { recursive: true, force: true });
});

async function archive(metadata, override = {}) {
  const base = mkdtempSync(path.join(scratch, "app-"));
  const files = path.join(base, "source");
  const mac = process.platform === "darwin";
  const app = path.join(base, mac ? "StartupBot.app" : "StartupBot.exe");
  const resources = mac ? path.join(app, "Contents", "Resources") : path.join(base, "resources");
  mkdirSync(resources, { recursive: true });
  mkdirSync(path.join(files, "electron"), { recursive: true });
  writeFileSync(path.join(files, "package.json"), JSON.stringify({ version: "1.2.3", ...metadata }));
  for (const name of ["main.mjs", "preload.cjs", "personal-inbox-view.mjs", "shared-account.mjs"]) {
    writeFileSync(path.join(files, "electron", name), override[name] ?? "module-" + name);
  }
  const file = path.join(resources, "app.asar");
  await finished(await createPackage(files, file));
  return { file, app };
}

function renderer(flags, account) {
  const origin = "http://127.0.0.1:10000";
  const window = {};
  const invoke = (event, ...args) => {
    switch (event) {
      case "personal-account:state": return account.profile().then(profile => profile?.email ?? null);
      case "personal-account:profile": return account.profile();
      case "personal-account:send-code": return account.auth(...args);
      case "personal-account:device": return account.device(...args);
      case "personal-account:direct": return account.direct(args[0], { check: () => { throw Error("Unexpected challenge"); } });
      default: throw Error("Unexpected IPC " + event);
    }
  };
  vm.runInNewContext(source("electron/preload.cjs"), {
    process: { platform: process.platform, argv: ["--omb-local-origin=" + origin, ...flags] },
    location: { origin }, navigator: { userActivation: { isActive: false } }, TextEncoder, localStorage: { getItem: () => null },
    require: () => ({ webUtils: {}, webFrame: { getZoomFactor: () => 1, setZoomFactor() {} },
      contextBridge: { exposeInMainWorld: (name, value) => { window[name] = value; } },
      ipcRenderer: { on() {}, removeListener() {}, send() {}, sendSync() {}, invoke } }),
  });
  return async expression => structuredClone(await vm.runInNewContext(expression, { window }));
}

it.each([accountIssuer, "https://issuer.example.test"])("checks the packaged shared bridge with no network for %s", async issuer => {
  const pinned = issuer === accountIssuer;
  const { file, app } = await archive(pinned ? paired : { startupbotAccountOrigin: issuer });
  const installed = await installedAccount(file, pinned
    ? { STARTUPBOT_PACKAGE_MOBILE_ORIGIN: accountGateway } : { STARTUPBOT_PACKAGE_ACCOUNT_ORIGIN: issuer });
  const fetch = vi.fn(() => { throw Error("Unexpected account request"); });
  const shared = sharedAccount(issuer, () => ({ cookies: { get: async () => [] }, fetch }));
  const flags = ["--startupbot-shared-account", ...(pinned ? ["--startupbot-direct-account"] : [])];
  const account = await checkAccountBridge(installed, renderer(flags, shared));
  expect(fetch).not.toHaveBeenCalled();
  expect(account.bridge).toEqual({ account: true, browser: true, direct: pinned, inbox: false, inboxApi: false });
  expect(account.cancellation).toBe(pinned ? "cancelled" : undefined);
  await expect(checkAccountBridge(installed, renderer([...flags, "--startupbot-personal-inbox"], shared))).rejects.toThrow(/bridge/);
  const report = { status: "PASS", app, platform: process.platform, arch: process.arch, account };
  const netLog = path.join(scratch, "net.json");
  const log = urls => writeFileSync(netLog, JSON.stringify({ constants: { logEventTypes: { URL_REQUEST_START_JOB: 1 } },
    events: ["http://127.0.0.1:10101/", ...urls].map(url => ({ type: 1, params: { url } })) }));
  log([]);
  checkSmokeNetwork(installed, report, netLog, scratch);
  requireInstalledSmoke(report, app, installed);
  expect(() => requireInstalledSmoke({ ...report, status: "FAIL" }, app, installed)).toThrow(/must pass/);
  expect(() => requireInstalledSmoke(report, app, { ...installed, asarSha256: "other" })).toThrow(/changed/);
  log([issuer + "/api/auth/get-session"]);
  expect(() => checkSmokeNetwork(installed, report, netLog, scratch)).toThrow(/issuer/);
  expect(() => requireInstalledSmoke(report, app, installed)).toThrow();
});

it.each(["/v1/connections/zalo", "/v1/device/start", "/unknown?test=private"])(
  "rejects even a blocked issuer request to %s without retaining paths", route => {
    const netLog = path.join(scratch, "net.json");
    writeFileSync(netLog, JSON.stringify({ constants: { logEventTypes: { URL_REQUEST_START_JOB: 1 } },
      events: [
        { type: 1, params: { url: "http://127.0.0.1:10101/" } },
        { type: 1, phase: 1, source: { id: 2 }, params: { url: accountIssuer + route, method: "POST" } },
        { type: 1, phase: 2, source: { id: 2 }, params: { net_error: -105 } },
      ] }));
    const report = { account: {} };
    expect(() => checkSmokeNetwork({ issuer: accountIssuer }, report, netLog, scratch)).toThrow(/issuer/);
    expect(report.account.issuerRequests).toBe(1);
    const first = readFileSync(path.join(scratch, "chromium-network.json"), "utf8");
    writeFileSync(path.join(scratch, "chromium-network.json"), "initial");
    expect(() => checkSmokeNetwork({ issuer: accountIssuer }, report, netLog, scratch, "restart")).toThrow(/issuer/);
    expect(readFileSync(path.join(scratch, "chromium-restart-network.json"), "utf8")).toBe(first);
    expect(readFileSync(path.join(scratch, "chromium-network.json"), "utf8")).toBe("initial");
    expect(first).not.toContain(route);
  },
);

it("rejects a missing issuer, a different configured issuer and a missing installed smoke receipt", async () => {
  const incomplete = await archive({ startupbotMobileOrigin: accountGateway });
  await expect(installedAccount(incomplete.file)).rejects.toThrow(/startupbotAccountOrigin/);
  const selected = await archive(paired);
  await expect(installedAccount(selected.file, { STARTUPBOT_PACKAGE_ACCOUNT_ORIGIN: "https://other.test",
    STARTUPBOT_PACKAGE_MOBILE_ORIGIN: accountGateway })).rejects.toThrow(/Unexpected issuer/);
  await expect(selectInboxApp(selected.app, scratch)).rejects.toThrow(/desktop-smoke.json/);
});

it.each(["offline", "inbox"])("keeps invitation testing on the installed %s app", async mode => {
  const inbox = mode === "inbox";
  const { app, file } = await archive(inbox ? { startupbotInboxOrigin: "https://inbox.example.test" } : {});
  const installed = await installedAccount(file);
  const result = await checkAccountBridge(installed, renderer(inbox ? ["--startupbot-personal-inbox"] : []));
  expect(result.mode).toBe(mode);
  expect(await selectInboxApp(app, scratch)).toMatchObject({ app, coverage: { installedMode: mode, invitationTarget: "installed" } });
});

it("compares real ASAR entries and rejects fixture code drift or mixed authentication", async () => {
  const installed = await archive(paired);
  const build = inboxBuild(randomUUID(), "darwin", "arm64");
  const metadata = { productName: build.productName, startupbotInboxOrigin: build.env.STARTUPBOT_INBOX_ORIGIN };
  const fixture = await archive(metadata);
  expect(compareInboxRuntime(installed.file, fixture.file, build.productName)).toBe(4);
  const drift = await archive(metadata, { "preload.cjs": "changed" });
  expect(() => compareInboxRuntime(installed.file, drift.file, build.productName)).toThrow(/preload.cjs/);
  const conflict = await archive({ ...metadata, ...paired });
  expect(() => compareInboxRuntime(installed.file, conflict.file, build.productName)).toThrow(/differs from configuration/);
});

it.runIf(["darwin", "win32"].includes(process.platform))("selects and cleans only the disposable native Inbox package", async () => {
  vi.stubEnv("RUNNER_TEMP", scratch);
  const { app, file } = await archive(paired);
  const installed = await installedAccount(file);
  const shared = sharedAccount(accountIssuer, () => ({ cookies: { get: async () => [] } }));
  const account = await checkAccountBridge(installed, renderer(["--startupbot-shared-account", "--startupbot-direct-account"], shared));
  const report = { status: "PASS", app, platform: process.platform, arch: process.arch,
    account: { ...account, issuerRequests: 0 } };
  writeFileSync(path.join(scratch, "desktop-smoke.json"), JSON.stringify(report));
  const id = randomUUID(), build = inboxBuild(id);
  const metadata = { productName: build.productName, startupbotInboxOrigin: build.env.STARTUPBOT_INBOX_ORIGIN };
  const fixture = await archive(metadata);
  const resources = process.platform === "darwin" ? path.join(build.app, "Contents", "Resources")
    : path.join(path.dirname(build.app), "resources");
  mkdirSync(resources, { recursive: true });
  copyFileSync(fixture.file, path.join(resources, "app.asar"));
  const receipt = { id, installedSha256: installed.asarSha256, fixtureSha256: await fileSha256(fixture.file) };
  writeFileSync(path.join(scratch, "inbox-fixture.json"), JSON.stringify(receipt));
  const target = await selectInboxApp(app, scratch);
  expect(target.app).toBe(build.app);
  expect(target.coverage).toMatchObject({ installedMode: "shared", invitationTarget: "isolated Inbox package", matchedScripts: 4 });
  target.cleanup();
  expect(existsSync(build.directory)).toBe(false);
  expect(await fileSha256(file)).toBe(installed.asarSha256);
});

it.each(["win32", "darwin"])("prepares a native temporary directory before the timed %s invitation test", platform => {
  vi.stubEnv("STARTUPBOT_PACKAGE_MOBILE_ORIGIN", accountGateway);
  vi.stubEnv("STARTUPBOT_PACKAGE_ACCOUNT_ORIGIN", accountIssuer);
  vi.stubEnv("RUNNER_TEMP", scratch);
  const mac = platform === "darwin";
  for (const arch of ["x64", "arm64"]) {
    const build = inboxBuild(randomUUID(), platform, arch);
    expect(path.dirname(build.directory)).toBe(scratch);
    expect(build.env).toMatchObject({ STARTUPBOT_PACKAGE_ACCOUNT_ORIGIN: "", STARTUPBOT_PACKAGE_MOBILE_ORIGIN: "",
      STARTUPBOT_INBOX_ORIGIN: "https://127.0.0.1:1", CSC_IDENTITY_AUTO_DISCOVERY: "false" });
    expect(build.args.slice(3, 8)).toEqual([mac ? "--mac" : "--win", "dir", "--" + arch, "--publish", "never"]);
    expect(build.args).toContain("--config.directories.output=" + build.directory);
    const folder = mac ? (arch === "arm64" ? "mac-arm64" : "mac") : (arch === "arm64" ? "win-arm64-unpacked" : "win-unpacked");
    expect(build.app).toBe(path.join(build.directory, folder, mac ? "StartupBot.app" : "StartupBot.exe"));
  }
  const steps = parse(source(".github/workflows/package-linux.yml")).jobs[mac ? "macos" : "windows"].steps;
  const index = name => steps.findIndex(step => step.run?.includes(name));
  const prepare = index("desktop-account-smoke.mjs --prepare-inbox");
  const invite = index("smoke-packaged-inbox-identity.mjs");
  expect(index("smoke-internal-desktop.mjs")).toBeLessThan(prepare);
  expect(prepare).toBeLessThan(invite);
  expect(steps[invite]["timeout-minutes"]).toBe(5);
  expect(steps[invite]["continue-on-error"]).toBeUndefined();
  expect(steps[invite].if).toBeUndefined();
});

it("requires a visible enabled chat across a compositor frame even when page callbacks are suspended", async () => {
  const editor = { disabled: false, getClientRects: () => [1] };
  const document = {
    readyState: "complete", fonts: { status: "loading" },
    querySelector: name => name === "[data-startupbot-avatar]" ? {} : null,
    querySelectorAll: name => name === "textarea" ? [editor] : [],
  };
  const evaluate = expression => vm.runInNewContext(expression, { window: { ogb: { getCapabilities() {} } }, document });
  const calls = [];
  const cdp = async method => { calls.push(method); };
  expect(await chatFrameReady(cdp, evaluate)).toBe(false);
  document.fonts.status = "loaded";
  editor.disabled = true;
  expect(await chatFrameReady(cdp, evaluate)).toBe(false);
  expect(calls).toEqual([]);
  editor.disabled = false;
  expect(await chatFrameReady(async method => {
    if (method === "Page.captureScreenshot") editor.disabled = true;
  }, evaluate)).toBe(false);
  editor.disabled = false;
  expect(await chatFrameReady(cdp, evaluate)).toBe(true);
  expect(calls).toEqual(["Page.bringToFront", "Page.captureScreenshot"]);
});

it("checks the pinned baseline browser recipe without guessing from the installed files", () => {
  const recipe = names => writeFileSync(path.join(scratch, "electron-builder.yml"),
    JSON.stringify({ win: { extraResources: names.map(to => ({ to })) } }));
  for (const name of ["browser-engine", "browser-automation"]) {
    recipe(["other", name]);
    expect(baselineBrowser(scratch)).toBe(name);
  }
  recipe([]);
  expect(() => baselineBrowser(scratch)).toThrow(/exactly one/);
  recipe(["browser-engine", "browser-automation"]);
  expect(() => baselineBrowser(scratch)).toThrow(/exactly one/);
});

it("reports the last unready chat stage on a failed reload without accepting a partial frame", async () => {
  const until = async read => { if (!await read()) throw new Error("timeout"); };
  const cdp = vi.fn();
  const evaluate = vi.fn().mockResolvedValueOnce("ready").mockResolvedValueOnce("composer");
  await expect(waitForChatFrame(until, cdp, evaluate)).rejects.toThrow(/after frame composer/);
  expect(cdp.mock.calls.map(([method]) => method)).toEqual(["Page.bringToFront", "Page.captureScreenshot"]);
  await expect(waitForChatFrame(until, cdp, async () => { throw new Error("CDP timeout"); }))
    .rejects.toThrow(/CDP timeout.*before frame evaluation/);
});
