#!/usr/bin/env node
// Modified for StartupBot.
// The desktop's "Add a server" install, end to end, against a throwaway Linux container running sshd and systemd:
// the real ssh client, install, service, tunnel and pairing code, with a key made here under a throwaway HOME.
// Uses the candidate package assembled by node scripts/build-npm-package.mjs. Docker, outbound Node and dependency
// downloads are needed for the SSH run. OMB_SSH_INSTALL_E2E=1 node deploy/e2e/ssh-install.mjs starts it.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareVersions } from "../../electron/server-install-plan.mjs";
import { createServerInstall } from "../../electron/server-install.mjs";
import { freeLoopbackPort } from "../../electron/server-install-main.mjs";
import { createSshClient } from "../../electron/ssh-client.mjs";
import { createSshTunnels } from "../../electron/ssh-tunnels.mjs";
import { ARCHIVES_DIR, prepareArchives, withLocalArchives } from "./ssh-install-archives.mjs";
import { startBox } from "./ssh-box.mjs";

if (process.env.OMB_SSH_INSTALL_E2E !== "1") {
  console.log("Set OMB_SSH_INSTALL_E2E=1 to run this against a throwaway Docker container.");
  process.exit(0);
}
const version = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;
const ladder = ["0.0.1", "0.0.2", "0.0.3", version];
assert.equal(compareVersions(version, ladder[2]), 1);
const from = ladder[0];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const home = mkdtempSync(join(tmpdir(), "omb-ssh-e2e-"));
let tunnels = null;
let box = null;

try {
  const archives = prepareArchives(home, ladder);
  box = await startBox(home);
  const { docker } = box;
  const NAME = box.name;

  docker("cp", archives, `${NAME}:${ARCHIVES_DIR}`);
  const client = withLocalArchives(createSshClient({ dir: join(home, "app-data", "ssh-servers"), home }));
  const hosts = await client.hosts();
  assert.deepEqual(hosts.map((host) => host.name), ["e2e-box"], "the git host is left out");
  const saved = [];
  const net = { calls: [] };
  const cookieJar = new Map();
  const cookies = () => ({
    get: async ({ name }) => [...cookieJar].filter(([key]) => !name || key === name).map(([key, value]) => ({ name: key, value })),
    remove: async (_origin, name) => { cookieJar.delete(name); },
  });
  const sessionFetch = async (url, init = {}) => {
    assert.equal(new URL(url).hostname, "127.0.0.1");
    const headers = new Headers(init.headers);
    if (cookieJar.size) headers.set("cookie", [...cookieJar].map(([name, value]) => name + "=" + value).join("; "));
    const response = await fetch(url, { ...init, headers });
    const header = response.headers.get("set-cookie") ?? "";
    net.calls.push(header);
    const match = /^(omb_session_[^=]+)=([^;]+)/.exec(header);
    if (match) cookieJar.set(match[1], match[2]);
    return response;
  };
  tunnels = createSshTunnels({ client, log: (line) => console.log(line) });
  const installer = (at) => createServerInstall({
    client, tunnels, version: at, deviceLabel: "e2e laptop", freePort: () => freeLoopbackPort(), newId: () => "e2e-id",
    environments: () => saved, save: (entry) => { saved.splice(0, saved.length, entry); return entry.id; },
    fetch, cookies, sessionFetch,
    onChange: (view) => console.log(`  ${view.status} ${Object.entries(view.steps).map(([step, state]) => `${step}:${state}`).join(" ")}${view.detail ? ` (${view.detail})` : ""}`),
  });
  let install = installer(from);
  const run = async (input) => {
    install.start(input);
    const started = Date.now();
    while (install.view().status === "running") { assert.ok(Date.now() - started < 600_000, "install took over ten minutes"); await sleep(500); }
    return install.view();
  };

  console.log(`1. first install of ${from}`);
  let started = Date.now();
  let view = await run({ target: "e2e-box", name: "E2E box" });
  assert.equal(view.status, "done", JSON.stringify(view.failure));
  console.log(`   done in ${Math.round((Date.now() - started) / 1000)} s: ${JSON.stringify(view.result)} notes=${view.notes}`);
  assert.equal(saved[0].ssh.target, "e2e-box");
  assert.match(net.calls[0], /^omb_session_\d+_[0-9a-f]+=omb_sess_/, "paired with a session cookie");
  const origin = saved[0].origin;
  assert.deepEqual(await (await fetch(origin + "/api/health")).json(), { app: "openmausbot" }, "unpaired tunnel has public reachability only");
  const health = await (await sessionFetch(`${origin}/api/health`)).json();
  assert.equal(health.app, "openmausbot");
  assert.equal(docker("exec", "-u", "maus", NAME, "sh", "-c", "XDG_RUNTIME_DIR=/run/user/$(id -u) systemctl --user is-enabled openmausbot-server").trim(), "enabled");

  const ROOT = "/home/maus/.startupbot-server";
  const versionsThere = () => docker("exec", "-u", "maus", NAME, "ls", `${ROOT}/app`).trim().split("\n").filter(Boolean).sort((a, b) => compareVersions(a, b));
  const installId = () => docker("exec", "-u", "maus", NAME, "cat", `${ROOT}/install-id`).trim();
  const firstId = installId();
  assert.match(firstId, /^[0-9a-f]{32}$/);
  for (const [index, next] of ladder.slice(1).entries()) {
    console.log(`1b. update ${index + 1}: ${ladder[index]} to ${next}`);
    install = installer(next);
    view = await run({ target: "e2e-box" });
    assert.equal(view.status, "done", JSON.stringify(view.failure));
    assert.equal((await (await sessionFetch(`${origin}/api/health`)).json()).version, next);
    assert.equal(docker("exec", "-u", "maus", NAME, "readlink", `${ROOT}/previous`).trim(), `app/${ladder[index]}`);
    // Only the version running and the one before it stay; the npm cache the install used goes, ~/.npm is never used.
    assert.deepEqual(versionsThere(), [ladder[index], next]);
  }
  assert.equal(docker("exec", "-u", "maus", NAME, "sh", "-c", `ls -A ${ROOT}; test -e ~/.npm && echo has-npm-cache || true`).split("\n").some((line) => line === "npm-cache" || line === "has-npm-cache"), false);

  assert.equal(installId(), firstId, "the install's id is kept across updates");

  console.log("1c. the same install typed as user@address is the entry already saved");
  appendFileSync(join(home, ".ssh", "config"), ["", "Host 127.0.0.1", ...readFileSync(join(home, ".ssh", "config"), "utf8").split("\n").filter((line) => /^\s+(IdentityFile|IdentitiesOnly|IdentityAgent|UserKnownHostsFile)/.test(line)), ""].join("\n"));
  const sshPort = Number(/^\s+Port (\d+)/m.exec(readFileSync(join(home, ".ssh", "config"), "utf8"))[1]);
  const byAddress = createServerInstall({
    client, tunnels, version, deviceLabel: "e2e laptop", freePort: () => freeLoopbackPort(), newId: () => "e2e-other",
    environments: () => saved, save: (entry) => { saved.splice(0, saved.length, entry); return entry.id; }, fetch, sessionFetch, cookies,
  });
  byAddress.start({ target: "maus@127.0.0.1", sshPort });
  while (byAddress.view().status === "running") await sleep(500);
  assert.equal(byAddress.view().status, "done", JSON.stringify(byAddress.view().failure));
  assert.deepEqual([saved[0].id, saved[0].origin, saved[0].ssh.target], ["e2e-id", origin, "maus@127.0.0.1"]);
  assert.match(saved[0].ssh.install ?? "", /^[0-9a-f]{32}$/);
  assert.equal(tunnels.view()["e2e-other"], undefined, "no second tunnel");

  console.log("2. again: repairs in place, same entry and port");
  started = Date.now();
  view = await run({ target: "e2e-box" });
  assert.equal(view.status, "done", JSON.stringify(view.failure));
  assert.equal(saved[0].origin, origin);
  console.log(`   done in ${Math.round((Date.now() - started) / 1000)} s`);

  console.log("2b. an update whose new version doesn't start goes back to the one before");
  const brokenManifest = JSON.stringify({ name: "openmausbot", version: "9.9.9", bin: { openmausbot: "cli.js" }, repository: { url: "https://github.com/tigerthong1102/MoonBot.git" } });
  docker("exec", "-u", "maus", NAME, "sh", "-c", `d=~/.startupbot-server/app/9.9.9/node_modules/openmausbot && mkdir -p "$d/dist-server" && echo 'process.exit(3)' >"$d/dist-server/openmausbot.js" && printf '%s' '${brokenManifest}' >"$d/package.json"`);
  const broken = createServerInstall({
    client, tunnels, version: "9.9.9", deviceLabel: "e2e laptop", freePort: () => freeLoopbackPort(), newId: () => "e2e-id",
    environments: () => saved, save: (entry) => entry.id, fetch, sessionFetch, cookies,
  });
  broken.start({ target: "e2e-box" });
  while (broken.view().status === "running") await sleep(500);
  assert.deepEqual([broken.view().failure?.step, broken.view().failure?.code], ["start", "rolledBack"]);
  assert.equal(docker("exec", "-u", "maus", NAME, "readlink", "/home/maus/.startupbot-server/current").trim(), `app/${version}`);
  assert.equal((await (await sessionFetch(`${origin}/api/health`)).json()).version, version);

  console.log("3. the service restarts there: the tunnel keeps answering");
  docker("exec", "-u", "maus", NAME, "sh", "-c", "XDG_RUNTIME_DIR=/run/user/$(id -u) systemctl --user restart openmausbot-server");
  tunnels.sync(saved.map((entry) => ({ id: entry.id, ssh: entry.ssh })));
  for (let i = 0; i < 60 && tunnels.view()["e2e-id"]?.state !== "up"; i++) await sleep(1000);
  assert.equal(tunnels.view()["e2e-id"]?.state, "up");

  console.log("4. the ssh connection is cut: the tunnel drops and comes back by itself");
  docker("exec", NAME, "sh", "-c", "pkill -f '^sshd: maus' || true");
  for (let i = 0; i < 10 && tunnels.view()["e2e-id"]?.state === "up"; i++) await sleep(500);
  for (let i = 0; i < 90 && tunnels.view()["e2e-id"]?.state !== "up"; i++) await sleep(1000);
  assert.equal(tunnels.view()["e2e-id"]?.state, "up");

  console.log("4b. a missing release leaves the installed candidate running");
  install = installer("9.8.7");
  view = await run({ target: "e2e-box" });
  assert.equal(view.failure?.code, "package", JSON.stringify(view));
  assert.equal(docker("exec", "-u", "maus", NAME, "readlink", `${ROOT}/current`).trim(), `app/${version}`);
  assert.equal((await (await sessionFetch(`${origin}/api/health`)).json()).version, version);

  console.log("4c. an older app keeps the newer server there: no downgrade");
  const older = createServerInstall({
    client, tunnels, version: from, deviceLabel: "e2e laptop", freePort: () => freeLoopbackPort(), newId: () => "e2e-id",
    environments: () => saved, save: (entry) => { saved.splice(0, saved.length, entry); return entry.id; }, fetch, sessionFetch, cookies,
  });
  const before = docker("exec", "-u", "maus", NAME, "sh", "-c", `readlink ${ROOT}/current; readlink ${ROOT}/previous`);
  // Repair removes the unfinished directory from the deliberate missing-archive failure.
  const keptThere = versionsThere().filter((name) => name !== "9.8.7.partial");
  older.start({ target: "e2e-box" });
  while (older.view().status === "running") await sleep(500);
  assert.equal(older.view().status, "done", JSON.stringify(older.view().failure));
  assert.ok(older.view().notes.includes("kept"));
  assert.equal(older.view().machine.installed, version);
  assert.equal(docker("exec", "-u", "maus", NAME, "sh", "-c", `readlink ${ROOT}/current; readlink ${ROOT}/previous`), before);
  assert.equal((await (await sessionFetch(`${saved[0].origin}/api/health`)).json()).version, version);
  assert.deepEqual(versionsThere(), keptThere);

  console.log("4d. the ssh connection is cut partway through the install: it says the connection dropped");
  // The install step stands still on the machine (a sleep in place of npm) while its ssh sessions are killed there.
  const slow = { ...client, run: (target, text, options) => client.run(target, /npm install/.test(text) ? "printf '@@step package\\n'; sleep 120\n" : text, options) };
  const cut = createServerInstall({
    client: slow, tunnels, version, deviceLabel: "e2e laptop", freePort: () => freeLoopbackPort(), newId: () => "e2e-id",
    environments: () => saved, save: (entry) => entry.id, fetch, sessionFetch, cookies,
  });
  cut.start({ target: "e2e-box" });
  for (let i = 0; i < 120 && cut.view().detail !== "package"; i++) await sleep(250);
  assert.equal(cut.view().detail, "package");
  docker("exec", NAME, "sh", "-c", "pkill -f '^sshd: maus' || true");
  while (cut.view().status === "running") await sleep(250);
  console.log(`   ${JSON.stringify(cut.view().failure)}`);
  assert.deepEqual([cut.view().failure?.step, cut.view().failure?.code], ["install", "ssh-dropped"]);

  console.log("4e. another setup still running there: this one waits, then says so; once that one is gone, it goes ahead");
  docker("exec", "-u", "maus", NAME, "sh", "-c", `mkdir ${ROOT}/.lock && { nohup sleep 300 >/dev/null 2>&1 & echo $! >${ROOT}/.lock/pid; }`);
  install = installer(version);
  view = await run({ target: "e2e-box" });
  assert.deepEqual([view.failure?.step, view.failure?.code], ["install", "busy"]);
  const holder = docker("exec", "-u", "maus", NAME, "cat", `${ROOT}/.lock/pid`).trim();
  assert.match(holder, /^\d+$/);
  docker("exec", "-u", "maus", NAME, "kill", holder);
  view = await run({ target: "e2e-box" });
  assert.equal(view.status, "done", JSON.stringify(view.failure));
  assert.equal(docker("exec", "-u", "maus", NAME, "sh", "-c", `test -e ${ROOT}/.lock && echo held || echo free`).trim(), "free");

  console.log("5. uninstall keeps the data");
  assert.ok(cookieJar.size > 0, "the real server issued a session");
  const removed = await install.uninstall("e2e-id");
  assert.equal(cookieJar.size, 0, "removed the verified SSH session");
  assert.deepEqual(removed, { ok: true });
  const left = docker("exec", "-u", "maus", NAME, "sh", "-c", "ls -A ~/.startupbot-server; ls ~/.config/systemd/user/ 2>/dev/null || true").trim().split("\n");
  assert.deepEqual(left.filter((line) => line && line !== "default.target.wants"), ["data", "logs"]);
  console.log("ssh install e2e: passed");
} finally {
  tunnels?.stopAll();
  box?.stop();
  rmSync(home, { recursive: true, force: true });
}
