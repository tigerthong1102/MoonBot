// Modified for StartupBot.
// Never launch the macOS GUI or log CLI output. Status can contain auth keys and private node names.
import { execFile } from "node:child_process";
import { Resolver } from "node:dns/promises";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { isNodeName, isTailnetName, parseTailscaleProfiles, readTailscaleNetworkJson, readTailscaleStatusJson, tailnetInterfaceAddresses, tailscaleEnvironment } from "./tailnet.mjs";

export { tailscaleEnvironment };

export function cliPaths(platform = process.platform, env = process.env) {
  if (platform === "win32") {
    const roots = [env.ProgramW6432, env.ProgramFiles, env["ProgramFiles(x86)"], "C:/Program Files", "C:/Program Files (x86)"];
    const files = roots.filter(root => typeof root === "string" && /^[A-Za-z]:[\\/]/.test(root))
      .map(root => path.win32.join(root, "Tailscale", "tailscale.exe"));
    const onPath = (env.PATH ?? "").split(";").filter(dir => /^[A-Za-z]:[\\/]/.test(dir))
      .map(dir => path.win32.join(dir, "tailscale.exe"));
    return [...new Set([...files, ...onPath])];
  }
  return ["/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale", "/usr/bin/tailscale", "/run/current-system/sw/bin/tailscale", "tailscale"];
}

export const TAILSCALE_CLI_PATHS = Object.freeze(cliPaths());

const macApps = (home) => ["/Applications/Tailscale.app", path.join(home, "Applications", "Tailscale.app")];

/** Looks for files only: nothing is run. "app-only" is the macOS app without its command-line tool. */
export function tailscaleInstall({ exists = fs.existsSync, env = process.env, home = os.homedir(), platform = process.platform } = {}) {
  const paths = platform === "win32" ? path.win32 : path.posix;
  const name = platform === "win32" ? "tailscale.exe" : "tailscale";
  const cli = cliPaths(platform, env).some(candidate => candidate === "tailscale"
    ? (env.PATH ?? "").split(paths.delimiter).some(dir => dir && exists(paths.join(dir, name)))
    : exists(candidate));
  if (cli) return "cli";
  return platform === "darwin" && macApps(home).some((app) => exists(app)) ? "app-only" : "none";
}

const runCli = (cli, args) =>
  new Promise((resolve) => {
    execFile(cli, args, { timeout: 5_000, killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024, env: tailscaleEnvironment(), windowsHide: true },
      (error, stdout, stderr) => resolve({ missing: error?.code === "ENOENT", stdout: String(stdout ?? ""), stderr: String(stderr ?? "") }));
  });

const runStatus = (cli) => runCli(cli, ["status", "--json"]);
const runSwitchList = (cli) => runCli(cli, ["switch", "--list"]);

/** What one `tailscale status --json` says, in the row's words: ready (with this computer's MagicDNS name, its tailnet
 * addresses and whether the tailnet hands out HTTPS certificates), connected but without a MagicDNS name, connected
 * under a name outside .ts.net (a Headscale tailnet's own suffix unless `allowCustomDomain` is opted in),
 * signed out, not running, waiting for the tailnet's admin to approve this computer, or not allowed to ask. */
export function readTailscaleStatus(stdout, stderr = "", { allowCustomDomain = false } = {}) {
  const read = readTailscaleStatusJson(stdout);
  if (!read) {
    if (/Tailscale backend is connecting/i.test(stdout) || /Tailscale backend is connecting/i.test(stderr)) return { state: "connecting" };
    const text = stderr.toLowerCase();
    if (/not logged in|logged out|needs login|please log in|key (?:has )?expired/.test(text)) return { state: "signed-out" };
    if (/needs machine auth|machine approval|awaiting approval/.test(text)) return { state: "needs-approval" };
    if (/access denied|permission denied|operator|not permitted/.test(text)) return { state: "needs-permission" };
    return { state: "not-running" };
  }
  if (read.state === "not-running" || read.state === "needs-approval") return { state: read.state };
  if (read.state !== "ready") return { state: "signed-out" };
  if (!read.name) return { state: "magicdns" };
  if (!isTailnetName(read.name) && !(allowCustomDomain && isNodeName(read.name))) return { state: "custom-name" };
  return { state: "ready", name: read.name, addresses: read.addresses, https: read.https };
}

/** This computer's MagicDNS name, asked of Tailscale's own resolver (100.100.100.100) for its tailnet address: how a Mac
 * with only the Tailscale app, and no command-line tool, still learns it. Null when MagicDNS doesn't say. */
export async function magicDnsName(address, { resolver = new Resolver({ timeout: 2_000, tries: 1 }) } = {}) {
  if (!address) return null;
  try {
    resolver.setServers(["100.100.100.100"]);
    const names = await resolver.reverse(address);
    const name = names.map((found) => String(found).toLowerCase().replace(/\.$/, "")).find(isTailnetName);
    return name ?? null;
  } catch {
    return null;
  }
}

export function awaitingMacApproval(output) {
  return output.split(/\r?\n/).some(line =>
    /\sio\.tailscale\.ipn\.macsys\.network-extension\s/.test(line) && /\[activated waiting for user\]\s*$/.test(line));
}

function macApprovalPending() {
  if (process.platform !== "darwin") return false;
  return new Promise(resolve => {
    execFile("/usr/bin/systemextensionsctl", ["list"], { windowsHide: true, timeout: 1500, maxBuffer: 256 * 1024, killSignal: "SIGKILL" },
      (error, output) => resolve(!error && awaitingMacApproval(output)));
  });
}

/** `cli` is the command-line tool that answered, for `tailscale serve`; null when the name came from MagicDNS. */
export async function checkTailscale({ run = runStatus, install = () => tailscaleInstall(), candidates = TAILSCALE_CLI_PATHS, interfaces = () => os.networkInterfaces(), reverse = magicDnsName, approvalPending = macApprovalPending, allowCustomDomain = false } = {}) {
  const found = install();
  if (found === "none") return { state: "not-installed" };
  if (found === "app-only") {
    const addresses = tailnetInterfaceAddresses(interfaces());
    const name = await reverse(addresses.find((address) => !address.includes(":")));
    if (!name && !addresses.length && await approvalPending()) return { state: "mac-approval" };
    return name ? { state: "ready", name, addresses, https: false, cli: null } : { state: addresses.length ? "no-cli" : "not-running" };
  }
  let last = { state: "not-installed" };
  for (const cli of candidates) {
    const result = await run(cli);
    if (result.missing) continue;
    last = readTailscaleStatus(result.stdout, result.stderr, { allowCustomDomain });
    if (last.state === "ready") return { ...last, cli };
    break;
  }
  if (last.state === "not-running" && await approvalPending()) return { state: "mac-approval" };
  return last;
}

/** Reads the active tailnet identity and known peers from `tailscale status --json` without launching the GUI app. */
export async function listTailscalePeers({ run = runStatus, install = () => tailscaleInstall(), candidates = TAILSCALE_CLI_PATHS } = {}) {
  if (install() !== "cli") return { tailnet: null, peers: [], cli: null };
  for (const cli of candidates) {
    const result = await run(cli);
    if (result.missing) continue;
    const network = readTailscaleNetworkJson(result.stdout);
    if (network?.state !== "ready") break;
    const suffix = network.tailnet.magicDnsSuffix;
    const seen = new Set([network.name, ...network.addresses]);
    const peers = network.peers.filter(peer => {
      // Automatic probes are limited to this profile. Explicit connections undergo their own server checks.
      if (peer.dnsName && (!suffix || peer.tailnet !== suffix || !isTailnetName(peer.dnsName))) return false;
      const names = peer.dnsName ? [peer.dnsName, ...peer.addresses] : peer.addresses;
      if (!peer.addresses.length || names.some(value => seen.has(value))) return false;
      names.forEach(value => seen.add(value));
      return true;
    });
    return { tailnet: network.tailnet, peers, cli };
  }
  return { tailnet: null, peers: [], cli: null };
}

/** Lists Tailscale profiles (`tailscale switch --list`) on this computer so multi-tailnet users can spot account switches. */
export async function listTailscaleProfiles({ run = runSwitchList, install = () => tailscaleInstall(), candidates = TAILSCALE_CLI_PATHS } = {}) {
  if (install() !== "cli") return [];
  for (const cli of candidates) {
    const result = await run(cli);
    if (result.missing) continue;
    return parseTailscaleProfiles(result.stdout);
  }
  return [];
}
