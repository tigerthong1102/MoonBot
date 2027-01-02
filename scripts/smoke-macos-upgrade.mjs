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
export function sanitizedUpgradeFailure(error) {
  const diagnostic = String(error?.stderr ?? "");
  const labels = ["a usable chat", "the baseline message and reply", "the routed baseline offer waiting for consent",
    "the baseline application shutdown", "the restarted renderer", "the restored appearance choice",
    "a new reply in the restored conversation", "the restarted server to stop"];
  const waiting = labels.find(label => diagnostic.includes("Timed out waiting for " + label));
  const code = value => typeof value === "string" && /^[A-Z0-9_]{1,40}$/.test(value) ? value : null;
  return { assertion: error instanceof assert.AssertionError, exitStatus: Number.isInteger(error?.status) ? error.status : null,
    code: code(error?.code), signal: code(error?.signal), waiting: waiting ?? null };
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
const [host, localPort, blockedPort, outside, inside, child] = process.argv.slice(1);
const attempt = (address, port) => new Promise((resolve, reject) => {
  const socket = connect({ host: address, port: Number(port) });
  socket.setTimeout(2000, () => { socket.destroy(); reject(new Error("Connection timed out")); });
  socket.on("connect", () => { socket.destroy(); resolve("connected"); });
  socket.on("error", error => resolve(error.code));
});
assert.equal(await attempt("127.0.0.1", localPort), "connected");
assert.match(await attempt(host, blockedPort), /^(EPERM|EACCES)$/);
writeFileSync(inside, "private fixture");
assert.throws(() => writeFileSync(outside, "escaped"), error => ["EPERM", "EACCES"].includes(error.code));
if (!child) {
  const nested = spawnSync(process.execPath, ["--input-type=module", "-e", process.env.MAC_UPGRADE_PROBE, host, localPort, blockedPort, outside, inside, "child"]);
  assert.equal(nested.status, 0, "The sandbox must also restrict child processes");
}`;

async function verifySandbox(args, env, runnerTemp) {
  const host = Object.values(networkInterfaces()).flat().find(item => item?.family === "IPv4" && !item.internal)?.address;
  assert(host, "A non-loopback runner interface is required for the local isolation test");
  let unexpected = 0;
  const listen = (address, connected) => new Promise((resolve, reject) => {
    const server = createServer(socket => { connected(); socket.destroy(); });
    server.once("error", reject);
    server.listen(0, address, () => resolve(server));
  });
  const sentinelDir = mkdtempSync(path.join(runnerTemp, "mac-upgrade-probe-"));
  const outside = path.join(sentinelDir, "sentinel"), inside = path.join(env.TMPDIR, "sentinel");
  writeFileSync(outside, "unchanged", { flag: "wx" });
  const local = await listen("127.0.0.1", () => {});
  try {
    const blocked = await listen(host, () => { unexpected++; });
    try {
      await promisify(execFile)("/usr/bin/sandbox-exec", [...args, process.execPath, "--input-type=module", "-e", probe,
        host, String(local.address().port), String(blocked.address().port), outside, inside], { env: { ...env, MAC_UPGRADE_PROBE: probe }, timeout: 15_000 });
      assert.equal(unexpected, 0, "A non-loopback connection escaped the sandbox");
      assert.equal(readFileSync(outside, "utf8"), "unchanged");
      assert.equal(readFileSync(inside, "utf8"), "private fixture");
    } finally { blocked.close(); }
  } finally { local.close(); rmSync(sentinelDir, { recursive: true, force: true }); }
}

async function main() {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const gitHead = directory => text("/usr/bin/git", ["-C", directory, "rev-parse", "HEAD"]);
  const head = gitHead(repo);
  const image = validateMacUpgradeHost(process.env, process.platform, process.arch, head);
  assert.equal(text("/usr/bin/uname", ["-m"]), image.arch);
  assert.equal(realpathSync(process.env.GITHUB_WORKSPACE), repo);
  const source = path.join(repo, ".mac-upgrade-baseline");
  assert.equal(realpathSync(source), source);
  assert.equal(gitHead(source), baselineCommit);
  assert.equal(read(path.join(source, "package.json")).version, "1.0.2");
  const runnerTemp = realpathSync(process.env.RUNNER_TEMP);
  const candidate = path.join(runnerTemp, "StartupBotInstalled", "StartupBot.app");
  const version = read(path.join(repo, "package.json")).version;
  const destination = path.join(repo, "release/internal/smoke/macos-upgrade.json");
  assert.equal(realpathSync(path.dirname(destination)), path.dirname(destination));
  const previous = read(path.join(repo, "release/internal/smoke/payload-integrity.json"));
  const unpacked = path.join(repo, "release/internal", process.arch === "x64" ? "mac" : "mac-arm64", "StartupBot.app");
  const work = mkdtempSync(path.join(realpathSync(userInfo().homedir), ".startupbot-mac-upgrade-"));
  const home = path.join(work, "home"), tmp = path.join(work, "tmp"), mounted = path.join(work, "mount");
  const baseline = path.join(work, "StartupBot.app"), fixture = path.join(work, "fixture");
  const before = path.join(work, "baseline-evidence"), after = path.join(work, "candidate-evidence");
  for (const dir of [home, tmp, mounted, before, after]) mkdirSync(dir, { mode: 0o700 });
  const env = { HOME: home, TMPDIR: tmp, PATH: path.dirname(process.execPath) + ":/usr/bin:/bin:/usr/sbin:/sbin",
    GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted", CI: "true", OMB_MAC_UPGRADE_QA: "1", OMB_MAC_UPGRADE_ROOT: work };
  for (const key of ["STARTUPBOT_PACKAGE_ACCOUNT_ORIGIN", "STARTUPBOT_PACKAGE_MOBILE_ORIGIN", "STARTUPBOT_INBOX_ORIGIN"]) {
    if (Object.hasOwn(process.env, key)) env[key] = process.env[key];
  }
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
    const policy = path.join(work, "offline.sb");
    writeFileSync(policy, sandboxPolicy, { mode: 0o600 });
    const sandbox = ["-D", `QA_ROOT=${work}`, "-D", `RUNNER_KEYCHAINS=${path.join(userInfo().homedir, "Library/Keychains")}`, "-f", policy];
    await verifySandbox(sandbox, env, runnerTemp);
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
