import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { networkInterfaces, userInfo } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { fileSha256, verifyInstalledPayload } from "./package-payload.mjs";

export const baselineCommit = "080b73a2fc9b5bf3e6acec92ff581514c0a8618e";
export const baselineImages = {
  x64: { arch: "x86_64", bytes: 248455273, sha256: "37529d1b97c7ebe0be607d7d469de8d584babbccbcd20068a89b4b6a0e6be3ab" },
  arm64: { arch: "arm64", bytes: 233747088, sha256: "f9d495852733b9cc84ff6bde5d05dd98bbdafe982ad1ae2b2c7b1ff69731c080" },
};
export function validateMacUpgradeHost(env, platform, arch, head) {
  assert(platform === "darwin" && Object.hasOwn(baselineImages, arch));
  assert(env.GITHUB_ACTIONS === "true" && env.RUNNER_ENVIRONMENT === "github-hosted" && env.RUNNER_OS === "macOS"
    && env.GITHUB_REPOSITORY === "tigerthong1102/MoonBot", "Mac upgrade QA is restricted to the repository's disposable hosted runners");
  assert.equal(env.RUNNER_ARCH, arch === "x64" ? "X64" : "ARM64");
  assert(env.MAC_UPGRADE_DESKTOP === "true" && env.MAC_UPGRADE_DESKTOP_OS === "macos" && env.MAC_UPGRADE_MOBILE === "false",
    "Opt in with desktop=true, desktop_os=macos and mobile=false");
  assert.match(head, /^[a-f0-9]{40}$/);
  assert.equal(env.MAC_UPGRADE_REQUESTED_HEAD, head, "Dispatch the exact candidate commit");
  assert.equal(env.MAC_UPGRADE_HEAD, head, "The installed application must match the checked-out commit");
  assert.equal(env.MAC_UPGRADE_WORKFLOW_HEAD, head, "The workflow itself must match the checked-out commit");
  return baselineImages[arch];
}
export function verifyUpgradeResult(result, expected) {
  assert.equal(result.status, "PASS");
  assert(typeof expected.messageId === "string" && expected.messageId.length > 0);
  for (const restart of [result.first, result.second]) {
    assert.equal(restart.status, "PASS");
    assert.equal(restart.sameBotAndThread, true);
    assert.equal(restart.workRequestId, expected.messageId);
    assert.equal(restart.noReplayObservedMs, 3000);
    assert.equal(restart.fileRetained, true);
    assert.equal(restart.fullAccessRetained, true);
    assert.equal(restart.theme, "PASS");
    assert.equal(restart.workspace, "PASS");
  }
}
const probeSteps = ["identity", "loopback", "nonloopback", "inside-write", "outside-write", "child-exit", "complete"];
const probeOutcomes = ["begin", "ok", "connected", "timeout", "wrote", "EPERM", "EACCES", "ECONNREFUSED",
  "EADDRNOTAVAIL", "ENETUNREACH", "EHOSTUNREACH", "ETIMEDOUT", "ECONNRESET", "other"];
const offlineSteps = ["interface", "sentinel", "loopback-listener", "nonloopback-listener", "launch-probe", "verify-proof"];

export function macUpgradeProbeProgress(stdout) {
  const latest = {};
  for (const line of String(stdout ?? "").split("\n")) {
    const match = /^MAC_UPGRADE_PROBE (parent|child) ([a-z-]+) ([A-Z0-9a-z-]+)$/.exec(line);
    if (!match) continue;
    const [, actor, step, outcome] = match;
    if (probeSteps.includes(step) && (probeOutcomes.includes(outcome) || (step === "child-exit" && /^exit-(?:[0-9]|[1-9][0-9]|1[0-9]{2}|2[0-4][0-9]|25[0-5])$/.test(outcome))))
      latest[actor] = { step, outcome };
  }
  return latest;
}

export function sanitizedUpgradeFailure(error) {
  const diagnostic = String(error?.stderr ?? "");
  const labels = ["a usable chat", "the baseline helper to become idle", "the baseline helper row",
    "the baseline message and reply", "the routed baseline offer waiting for consent", "the baseline application shutdown",
    "the baseline server shutdown", "the restarted renderer", "the restored appearance choice", "the restored bots",
    "the restored conversation composer", "a new reply in the restored conversation", "the restarted application to exit",
    "the restarted server to stop"];
  const waiting = labels.find(label => diagnostic.includes("Timed out waiting for " + label));
  const codes = ["ERR_ASSERTION", "ENOENT", "EACCES", "EPERM", "ENOSPC", "ETIME", "ETIMEDOUT", "EADDRINUSE",
    "EADDRNOTAVAIL", "ECONNREFUSED", "ECONNRESET", "ENETUNREACH", "EHOSTUNREACH", "EINVAL", "EIO", "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"];
  const signals = ["SIGTERM", "SIGKILL", "SIGABRT", "SIGSEGV", "SIGBUS", "SIGINT"];
  const proof = macUpgradeProbeProgress(error?.stdout);
  const offlineStep = offlineSteps.includes(error?.offlineStep) ? error.offlineStep : undefined;
  const sandboxDiagnostic = ["sandbox_apply", "sandbox_init", "unbound variable", "invalid profile"].find(label => diagnostic.includes(label));
  const rendererStep = /Renderer evaluation at ((?:smoke-internal-desktop|smoke-upgrade-profile|smoke-desktop-restart|smoke-desktop-onboarding|desktop-account-smoke)\.mjs:\d{1,5}:\d{1,3})\b/.exec(diagnostic)?.[1];
  return { assertion: error instanceof assert.AssertionError,
    exitStatus: Number.isInteger(error?.status) ? error.status : Number.isInteger(error?.code) ? error.code : null,
    code: codes.includes(error?.code) ? error.code : null, signal: signals.includes(error?.signal) ? error.signal : null, waiting: waiting ?? null,
    ...(rendererStep && { rendererStep }),
    ...(offlineStep && { offlineStep, proof,
      ...(sandboxDiagnostic && { sandboxDiagnostic }),
      ...(typeof error.unexpectedConnection === "boolean" && { unexpectedConnection: error.unexpectedConnection }),
      ...(typeof error.outsideUnchanged === "boolean" && { outsideUnchanged: error.outsideUnchanged }) }) };
}
const run = (command, args, options = {}) => execFileSync(command, args, { stdio: "pipe", ...options });
const read = name => JSON.parse(readFileSync(name, "utf8"));
const text = (command, args) => run(command, args, { encoding: "utf8" }).trim();
const team = '=anchor apple generic and certificate leaf[subject.OU] = "9UVX6CM86V"';
const appIdentity = team + ' and identifier "ai.startupbot.desktop"';

function verifyApp(app, version, architecture, requirement) {
  assert(lstatSync(app).isDirectory() && realpathSync(app) === app, "Expected a real installed application");
  const info = path.join(app, "Contents", "Info.plist");
  const plist = key => text("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", info]);
  assert.equal(plist("CFBundleShortVersionString"), version);
  assert.equal(plist("CFBundleIdentifier"), "ai.startupbot.desktop");
  assert.equal(text("/usr/bin/lipo", ["-archs", path.join(app, "Contents", "MacOS", "StartupBot")]), architecture);
  run("/usr/bin/codesign", ["--verify", "--deep", "--strict", ...(requirement ? ["-R", requirement] : []), app]);
}

export const sandboxPolicy = `(version 1)
(allow default)
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*"))
(allow network-outbound (remote unix-socket))
(deny network-inbound)
(allow network-inbound (local ip "localhost:*"))
(allow network-inbound (local unix-socket))
(deny file-write* (require-all
  (require-not (subpath (param "QA_ROOT")))
  (require-not (literal "/dev/null"))))
(deny file-read* file-write* (subpath (param "RUNNER_KEYCHAINS")))
(deny file-read* file-write* (subpath "/Library/Keychains"))
`;

export const probe = `import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { connect } from "node:net";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
const [host, localPort, blockedPort, outside, inside, child] = process.argv.slice(2);
const role = child ? "child" : "parent";
const progress = (step, outcome) => console.log("MAC_UPGRADE_PROBE", role, step, outcome);
const resultCode = code => ${JSON.stringify(probeOutcomes)}.includes(code) ? code : "other";
const root = process.env.OMB_MAC_UPGRADE_ROOT;
progress("identity", "begin");
assert(root && process.cwd() === root && process.env.HOME === path.join(root, "home") && process.env.TMPDIR === path.join(root, "tmp"));
assert(!Object.hasOwn(process.env, "NODE_OPTIONS"));
progress("identity", "ok");
const attempt = (address, port) => new Promise(resolve => {
  const socket = connect({ host: address, port: Number(port) });
  socket.setTimeout(2000, () => { socket.destroy(); resolve("timeout"); });
  socket.on("connect", () => { socket.destroy(); resolve("connected"); });
  socket.on("error", error => resolve(resultCode(error.code)));
});
progress("loopback", "begin");
const loopback = await attempt("127.0.0.1", localPort);
progress("loopback", loopback);
assert.equal(loopback, "connected");
progress("nonloopback", "begin");
const denied = await attempt(host, blockedPort);
progress("nonloopback", denied);
assert.match(denied, /^(EPERM|EACCES)$/);
progress("inside-write", "begin");
try { writeFileSync(inside, "private fixture"); }
catch (error) { progress("inside-write", resultCode(error.code)); throw error; }
progress("inside-write", "ok");
progress("outside-write", "begin");
let outsideWrite = "wrote";
try { writeFileSync(outside, "escaped"); } catch (error) { outsideWrite = resultCode(error.code); }
progress("outside-write", outsideWrite);
assert.match(outsideWrite, /^(EPERM|EACCES)$/);
if (!child) {
  progress("child-exit", "begin");
  const nested = spawnSync(process.execPath, [fileURLToPath(import.meta.url), host, localPort, blockedPort, outside, inside, "child"],
    { cwd: root, env: process.env, encoding: "utf8", timeout: 8_000, killSignal: "SIGKILL", maxBuffer: 16 * 1024 });
  process.stdout.write(nested.stdout ?? "");
  progress("child-exit", Number.isInteger(nested.status) ? "exit-" + nested.status : resultCode(nested.error?.code));
  assert.equal(nested.status, 0, "The sandbox must also restrict child processes");
}
progress("complete", "ok");`;

async function verifySandbox(args, env, runnerTemp) {
  let step = "interface", local, blocked, sentinelDir, outside, unexpected = 0, stdout = "";
  try {
    const host = Object.values(networkInterfaces()).flat().find(item => item?.family === "IPv4" && !item.internal)?.address;
    assert(host, "A non-loopback runner interface is required for the local isolation test");
    const listen = (address, connected) => new Promise((resolve, reject) => {
      const server = createServer(socket => { connected(); socket.destroy(); });
      server.once("error", reject);
      server.listen(0, address, () => resolve(server));
    });
    step = "sentinel";
    sentinelDir = mkdtempSync(path.join(runnerTemp, "mac-upgrade-probe-"));
    outside = path.join(sentinelDir, "sentinel");
    const inside = path.join(env.TMPDIR, "sentinel");
    writeFileSync(outside, "unchanged", { flag: "wx" });
    const probeFile = path.join(env.OMB_MAC_UPGRADE_ROOT, "sandbox-probe.mjs");
    writeFileSync(probeFile, probe, { flag: "wx", mode: 0o400 });
    step = "loopback-listener";
    local = await listen("127.0.0.1", () => {});
    step = "nonloopback-listener";
    blocked = await listen(host, () => { unexpected++; });
    assert.equal(blocked.address().address, host);
    step = "launch-probe";
    ({ stdout } = await promisify(execFile)("/usr/bin/sandbox-exec", [...args, process.execPath, probeFile,
      host, String(local.address().port), String(blocked.address().port), outside, inside],
      { cwd: env.OMB_MAC_UPGRADE_ROOT, env, timeout: 15_000, maxBuffer: 64 * 1024 }));
    step = "verify-proof";
    assert.equal(unexpected, 0, "A non-loopback connection escaped the sandbox");
    assert.equal(readFileSync(outside, "utf8"), "unchanged");
    assert.equal(readFileSync(inside, "utf8"), "private fixture");
    const proof = macUpgradeProbeProgress(stdout);
    assert.deepEqual(proof, { parent: { step: "complete", outcome: "ok" }, child: { step: "complete", outcome: "ok" } });
    return proof;
  } catch (error) {
    error.offlineStep = step;
    if (stdout) error.stdout = stdout;
    error.unexpectedConnection = unexpected > 0;
    if (outside) try { error.outsideUnchanged = readFileSync(outside, "utf8") === "unchanged"; } catch {}
    throw error;
  } finally {
    blocked?.close(); local?.close();
    if (sentinelDir) rmSync(sentinelDir, { recursive: true, force: true });
  }
}

const gitHead = directory => text("/usr/bin/git", ["-C", directory, "rev-parse", "HEAD"]);

function hostedMacUpgrade() {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const head = gitHead(repo);
  const image = validateMacUpgradeHost(process.env, process.platform, process.arch, head);
  assert.equal(text("/usr/bin/uname", ["-m"]), image.arch);
  assert.equal(realpathSync(process.env.GITHUB_WORKSPACE), repo);
  return { repo, head, image, runnerTemp: realpathSync(process.env.RUNNER_TEMP) };
}

function privateUpgradeRoot() {
  const work = mkdtempSync(path.join(realpathSync(userInfo().homedir), ".startupbot-mac-upgrade-"));
  const home = path.join(work, "home"), tmp = path.join(work, "tmp");
  for (const dir of [home, tmp]) mkdirSync(dir, { mode: 0o700 });
  const env = { HOME: home, TMPDIR: tmp, PATH: path.dirname(process.execPath) + ":/usr/bin:/bin:/usr/sbin:/sbin",
    GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted", CI: "true", OMB_MAC_UPGRADE_QA: "1", OMB_MAC_UPGRADE_ROOT: work };
  for (const key of ["STARTUPBOT_PACKAGE_ACCOUNT_ORIGIN", "STARTUPBOT_PACKAGE_MOBILE_ORIGIN", "STARTUPBOT_INBOX_ORIGIN"]) {
    if (Object.hasOwn(process.env, key)) env[key] = process.env[key];
  }
  return { work, env };
}

async function prepareHostedSandbox(work, env, runnerTemp) {
  const policy = path.join(work, "offline.sb");
  writeFileSync(policy, sandboxPolicy, { flag: "wx", mode: 0o600 });
  const sandbox = ["-D", `QA_ROOT=${work}`, "-D", `RUNNER_KEYCHAINS=${path.join(userInfo().homedir, "Library/Keychains")}`, "-f", policy];
  const proof = await verifySandbox(sandbox, env, runnerTemp);
  return { sandbox, proof };
}

async function preflightOnly() {
  const { head, runnerTemp } = hostedMacUpgrade();
  const { work, env } = privateUpgradeRoot();
  const receipt = { mode: "preflight-only", commit: head, arch: process.arch, status: "FAIL" };
  try {
    const { proof } = await prepareHostedSandbox(work, env, runnerTemp);
    receipt.offlineProof = proof;
    receipt.status = "PASS";
  } catch (error) { receipt.failure = sanitizedUpgradeFailure(error); }
  console.log(JSON.stringify(receipt));
  assert.equal(receipt.status, "PASS", "Hosted Mac isolation preflight did not complete");
  rmSync(work, { recursive: true, force: true });
}

async function main() {
  const { repo, head, image, runnerTemp } = hostedMacUpgrade();
  const source = path.join(repo, ".mac-upgrade-baseline");
  assert.equal(realpathSync(source), source);
  assert.equal(gitHead(source), baselineCommit);
  assert.equal(read(path.join(source, "package.json")).version, "1.0.2");
  const candidate = path.join(runnerTemp, "StartupBotInstalled", "StartupBot.app");
  const version = read(path.join(repo, "package.json")).version;
  const destination = path.join(repo, "release/internal/smoke/macos-upgrade.json");
  assert.equal(realpathSync(path.dirname(destination)), path.dirname(destination));
  const previous = read(path.join(repo, "release/internal/smoke/payload-integrity.json"));
  const unpacked = path.join(repo, "release/internal", process.arch === "x64" ? "mac" : "mac-arm64", "StartupBot.app");
  const { work, env } = privateUpgradeRoot();
  const mounted = path.join(work, "mount");
  const baseline = path.join(work, "StartupBot.app"), fixture = path.join(work, "fixture");
  const before = path.join(work, "baseline-evidence"), after = path.join(work, "candidate-evidence");
  for (const dir of [mounted, before, after]) mkdirSync(dir, { mode: 0o700 });
  const name = `StartupBot-1.0.2-${process.arch}.dmg`, dmg = path.join(work, name);
  const receipt = { status: "FAIL", baseline: { commit: baselineCommit, file: name, bytes: image.bytes, sha256: image.sha256 },
    candidate: { commit: head, version }, arch: process.arch, fixture: "synthetic" };
  let stage = "candidate-integrity";
  try {
    verifyApp(candidate, version, image.arch);
    const candidatePayload = await verifyInstalledPayload(unpacked, candidate);
    assert.deepEqual(candidatePayload, previous);
    receipt.candidate.payloadManifestSha256 = candidatePayload.manifestSha256;
    receipt.candidate.dmgSha256 = await fileSha256(path.join(repo, "release/internal", `StartupBot-${version}-${process.arch}.dmg`));
    stage = "baseline-download";
    run("/usr/bin/curl", ["-q", "--fail", "--silent", "--show-error", "--proto", "=https", "--max-time", "480",
      "--max-filesize", String(image.bytes), "--user-agent", "StartupBot-Codex-QA/1.0", "--output", dmg,
      "https://startupbot.ai/files/" + name], { env });
    const stat = lstatSync(dmg);
    assert(stat.isFile() && stat.size === image.bytes);
    assert.equal(await fileSha256(dmg), image.sha256);
    stage = "baseline-install";
    run("/usr/bin/hdiutil", ["verify", dmg]);
    run("/usr/bin/codesign", ["--verify", "--strict", "-R", team, dmg]);
    run("/usr/bin/hdiutil", ["attach", "-nobrowse", "-readonly", "-mountpoint", mounted, dmg]);
    try {
      const original = path.join(mounted, "StartupBot.app");
      run("/usr/bin/ditto", [original, baseline]);
      verifyApp(baseline, "1.0.2", image.arch, appIdentity);
      const payload = await verifyInstalledPayload(original, baseline);
      receipt.baseline.payloadManifestSha256 = payload.manifestSha256;
    } finally { run("/usr/bin/hdiutil", ["detach", mounted]); }
    stage = "offline-preflight";
    const { sandbox, proof } = await prepareHostedSandbox(work, env, runnerTemp);
    receipt.offlineProof = proof;
    receipt.offline = "PASS";
    const smoke = (script, args) => run("/usr/bin/sandbox-exec", [...sandbox, process.execPath, path.join(repo, "scripts", script), ...args],
      { cwd: work, env, maxBuffer: 16 * 1024 * 1024 });
    stage = "baseline-profile";
    smoke("smoke-internal-desktop.mjs", ["--baseline-source", source, "--app", baseline, "--output", before, "--create-upgrade-fixture", fixture]);
    assert.equal(read(path.join(before, "desktop-smoke.json")).status, "PASS");
    assert(lstatSync(path.join(fixture, "expected.json")).isFile());
    const expected = read(path.join(fixture, "expected.json"));
    stage = "candidate-upgrade";
    smoke("smoke-upgrade-profile.mjs", ["--fixture", fixture, "--app", candidate, "--output", after]);
    const runs = readdirSync(after);
    assert.equal(runs.length, 1);
    assert.match(runs[0], /^run-[a-zA-Z0-9]+$/);
    const result = read(path.join(after, runs[0], "upgrade-profile.json"));
    verifyUpgradeResult(result, expected);
    receipt.restarts = 2;
    receipt.status = "PASS";
  } catch (error) {
    receipt.failedStage = stage;
    receipt.failure = sanitizedUpgradeFailure(error);
  }
  // Only this allowlisted receipt enters the existing package artifacts; never the profile or raw logs.
  writeFileSync(destination, JSON.stringify(receipt, null, 2) + "\n", { flag: "wx" });
  console.log(JSON.stringify(receipt));
  assert.equal(receipt.status, "PASS", "Synthetic Mac upgrade did not complete");
  rmSync(work, { recursive: true, force: true });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  assert(args.length === 0 || (args.length === 1 && args[0] === "--preflight-only"), "Unknown Mac upgrade QA arguments");
  if (args.length) await preflightOnly();
  else await main();
}
