import { extractFile, listPackage } from "@electron/asar";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { accountIssuer } from "../electron/account-sign-in.mjs";
import { desktopAccountMetadata, verifyDesktopAccountMetadata } from "./desktop-account-metadata.mjs";
import { desktopSmokeNetwork } from "./desktop-smoke-network.mjs";
import { fileSha256 } from "./package-payload.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const blockExternalHosts = "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost";
const read = file => JSON.parse(readFileSync(file, "utf8"));
export const archiveFor = app => process.platform === "darwin"
  ? path.join(app, "Contents", "Resources", "app.asar")
  : path.join(path.dirname(app), "resources", "app.asar");

export async function installedAccount(archive, env = process.env) {
  const metadata = JSON.parse(extractFile(archive, "package.json"));
  const configured = ["STARTUPBOT_PACKAGE_ACCOUNT_ORIGIN", "STARTUPBOT_PACKAGE_MOBILE_ORIGIN", "STARTUPBOT_INBOX_ORIGIN"]
    .some(key => Object.hasOwn(env, key));
  const expected = configured ? desktopAccountMetadata(env) : desktopAccountMetadata({}, metadata);
  verifyDesktopAccountMetadata(metadata, expected);
  const issuer = expected.startupbotAccountOrigin;
  return {
    mode: issuer ? "shared" : expected.startupbotInboxOrigin ? "inbox" : "offline",
    direct: issuer === accountIssuer,
    issuer,
    asarSha256: await fileSha256(archive),
  };
}

function chatStage() {
  if (!window.ogb?.getCapabilities) return "preload";
  if (document.readyState !== "complete") return "document";
  if (document.querySelector("[data-welcome]")) return "welcome";
  if (!document.querySelector("[data-startupbot-avatar]")) return "avatar";
  if (![...document.querySelectorAll("textarea")].some(input => input.getClientRects().length && !input.disabled)) return "composer";
  return document.fonts.status === "loaded" ? "ready" : "fonts";
}

const chatReadyExpression = "(" + chatStage.toString() + ")()";

export async function chatFrameReady(cdp, evaluate, stage = () => {}) {
  const ready = async phase => {
    stage(phase + " evaluation");
    const value = await evaluate(chatReadyExpression);
    stage(phase + " " + value);
    return value === "ready";
  };
  if (!await ready("before frame")) return false;
  stage("focus");
  await cdp("Page.bringToFront");
  stage("capture");
  await cdp("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: 1, height: 1, scale: 1 } });
  return ready("after frame");
}

export async function waitForChatFrame(until, cdp, evaluate, legacyWelcome = false) {
  if (legacyWelcome) return until(() => evaluate("Boolean(window.ogb?.getCapabilities && document.readyState === 'complete')"), "the preload bridge");
  let stage = "start";
  try {
    await until(() => chatFrameReady(cdp, evaluate, value => { stage = value; }), "a usable chat");
  } catch (error) {
    throw new Error(error.message + " (last stage: " + stage + ")", { cause: error });
  }
}

export async function checkAccountBridge(account, evaluate) {
  const shared = account.mode === "shared", inbox = account.mode === "inbox";
  const actual = await evaluate(`(() => {
    const { personalAccount: a, openPersonalInbox, personalInbox } = window.ogb;
    return {
      account: !!a, inbox: typeof openPersonalInbox === "function", inboxApi: !!personalInbox,
      browser: typeof a?.browser?.device === "function" && typeof a?.browser?.open === "function",
      direct: typeof a?.direct === "function"
    };
  })()`);
  assert.deepEqual(actual, { account: shared || inbox, inbox, inboxApi: inbox, browser: shared, direct: account.direct },
    "Installed account bridge does not match packaged sign-in metadata");
  const result = { mode: account.mode, asarSha256: account.asarSha256, bridge: actual };
  if (!shared) return result;
  const api = "window.ogb.personalAccount";
  assert(await evaluate(api + ".profile()") === null, "The isolated account must start signed out");
  assert.equal(await evaluate(api + ".browser.device('invalid')"), "invalid");
  assert.equal(await evaluate(api + ".sendCode('invalid')"), "invalid");
  if (account.direct) {
    const attempt = randomUUID();
    const direct = action => evaluate(api + ".direct(" + JSON.stringify({ action, attempt, email: "invalid" }) + ")");
    assert.equal(await direct("email"), "invalid");
    assert.equal(await direct("cancel"), "cancelled");
  }
  assert(await evaluate(api + ".state()") === null, "The account must remain signed out");
  return { ...result, invalidEmailRejected: true, ...(account.direct && { cancellation: "cancelled" }) };
}

export function checkSmokeNetwork(account, report, netLog, evidence, phase = "launch") {
  const log = read(netLog);
  const network = desktopSmokeNetwork(log);
  writeFileSync(path.join(evidence, phase === "restart" ? "chromium-restart-network.json" : "chromium-network.json"), JSON.stringify(network, null, 2) + "\n");
  if (process.platform === "darwin") assert.equal(network.faviconRequests, 0, "Service badges requested an external favicon");
  if (account?.issuer) {
    report.account.issuerRequests = log.events.filter(event =>
      event.type === log.constants.logEventTypes.URL_REQUEST_START_JOB &&
      event.params?.url && new URL(event.params.url).origin === account.issuer).length;
    assert.equal(report.account.issuerRequests, 0, "The signed-out smoke must not contact the account issuer");
  }
}

function fixturePaths(id, platform = process.platform, arch = process.arch) {
  assert.match(id, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/);
  assert(["darwin", "win32"].includes(platform) && ["arm64", "x64"].includes(arch), "Unsupported Inbox test host");
  const directory = path.join(process.env.RUNNER_TEMP || tmpdir(), "sb-inbox-" + id);
  const suffix = arch === "arm64" ? "-arm64" : "";
  const app = platform === "darwin"
    ? path.join(directory, "mac" + suffix, "StartupBot.app")
    : path.join(directory, "win" + suffix + "-unpacked", "StartupBot.exe");
  return { directory, app, productName: "StartupBot Pairing QA " + id };
}

const inertInbox = "https://127.0.0.1:1";

export function inboxBuild(id, platform = process.platform, arch = process.arch) {
  const paths = fixturePaths(id, platform, arch);
  return {
    ...paths,
    args: [createRequire(import.meta.url).resolve("electron-builder/cli.js"), "--config", "electron-builder.internal.yml",
      platform === "darwin" ? "--mac" : "--win", "dir", "--" + arch, "--publish", "never",
      "--config.directories.output=" + paths.directory, "--config.extraMetadata.productName=" + paths.productName],
    env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: "false", STARTUPBOT_INBOX_ORIGIN: inertInbox,
      STARTUPBOT_PACKAGE_ACCOUNT_ORIGIN: "", STARTUPBOT_PACKAGE_MOBILE_ORIGIN: "" },
  };
}

export function compareInboxRuntime(installed, fixture, productName) {
  const metadata = JSON.parse(extractFile(fixture, "package.json"));
  verifyDesktopAccountMetadata(metadata, { startupbotInboxOrigin: inertInbox });
  assert.equal(metadata.productName, productName, "Expected the isolated Inbox QA application");
  assert.equal(metadata.version, JSON.parse(extractFile(installed, "package.json")).version);
  const modules = archive => listPackage(archive).filter(name => /\.[cm]?js$/i.test(name))
    .map(name => name.replace(/^[/\\]+/, "")).sort();
  const expected = modules(installed);
  for (const entry of ["main.mjs", "preload.cjs", "personal-inbox-view.mjs", "shared-account.mjs"]) {
    assert(expected.includes(path.join("electron", entry)), "Missing installed Electron module " + entry);
  }
  assert.deepEqual(modules(fixture), expected, "Inbox QA module inventory differs from installed app");
  for (const name of expected) {
    assert(extractFile(installed, name).equals(extractFile(fixture, name)), "Inbox QA code differs from installed app: " + name);
  }
  return expected.length;
}

export function requireInstalledSmoke(report, app, account) {
  assert.equal(report.status, "PASS", "Installed desktop smoke must pass before Inbox QA");
  assert.equal(report.app, path.resolve(app));
  assert.equal(report.platform, process.platform);
  assert.equal(report.arch, process.arch);
  assert.equal(report.account?.asarSha256, account.asarSha256, "Installed package changed after smoke");
  assert.equal(report.account.mode, account.mode);
  if (account.mode === "shared") {
    assert.equal(report.account.bridge.browser, true);
    assert.equal(report.account.bridge.direct, account.direct);
    assert.equal(report.account.bridge.inbox, false);
    assert.equal(report.account.invalidEmailRejected, true);
    assert.equal(report.account.issuerRequests, 0);
    if (account.direct) assert.equal(report.account.cancellation, "cancelled");
  }
}

const cleanup = directory => rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });

async function prepareInbox(evidence) {
  const report = read(path.join(evidence, "desktop-smoke.json"));
  const account = await installedAccount(archiveFor(report.app));
  requireInstalledSmoke(report, report.app, account);
  if (account.mode !== "shared") return;
  const id = randomUUID();
  const build = inboxBuild(id);
  mkdirSync(build.directory);
  try {
    execFileSync(process.execPath, build.args, { cwd: root, env: build.env, stdio: "inherit" });
    const receipt = { id, installedSha256: account.asarSha256, fixtureSha256: await fileSha256(archiveFor(build.app)) };
    writeFileSync(path.join(evidence, "inbox-fixture.json"), JSON.stringify(receipt) + "\n");
  } catch (error) {
    cleanup(build.directory);
    throw error;
  }
}

export async function selectInboxApp(app, evidence) {
  const archive = archiveFor(app);
  const account = await installedAccount(archive);
  const coverage = { installedMode: account.mode, installedAsarSha256: account.asarSha256 };
  if (account.mode !== "shared") return { app, coverage: { ...coverage, invitationTarget: "installed" } };
  requireInstalledSmoke(read(path.join(evidence, "desktop-smoke.json")), app, account);
  const receipt = read(path.join(evidence, "inbox-fixture.json"));
  const fixture = fixturePaths(receipt.id);
  const candidate = archiveFor(fixture.app);
  assert.equal(receipt.installedSha256, account.asarSha256);
  assert.equal(receipt.fixtureSha256, await fileSha256(candidate));
  try {
    const matchedScripts = compareInboxRuntime(archive, candidate, fixture.productName);
    return {
      app: fixture.app,
      cleanup: () => cleanup(fixture.directory),
      coverage: { ...coverage, invitationTarget: "isolated Inbox package", matchedScripts, fixtureAsarSha256: receipt.fixtureSha256 },
    };
  } catch (error) {
    cleanup(fixture.directory);
    throw error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.equal(process.argv[2], "--prepare-inbox");
  await prepareInbox(path.resolve(process.argv[3]));
}
