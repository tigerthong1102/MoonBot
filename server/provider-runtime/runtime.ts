import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { assertPrivateAncestors } from "./ownership.ts";
import { CLAUDE_TREE_DIGEST, runtimeTreeDigest } from "./tree-integrity.ts";
import { defaultDataDir } from "../data-dir.ts";
import { serverMayRunFrom } from "../bot-box/program-trust.ts";

export const runtimes = {
  claude: {
    name: "@anthropic-ai/claude-agent-sdk", version: "0.3.321", entry: "sdk.mjs",
    packageDigest: "a756d01de97437ada9acca505236feb45b12d78f0cf39cd840dc344e7ace0650",
    variable: "STARTUPBOT_CLAUDE_AGENT_SDK_DIR",
  },
  grok: {
    name: "@cursor/sdk", version: "1.5.4", entry: "dist/cjs/index.js",
    packageDigest: "411e741864597d568e3cd5fe16e86864322c0e809accd08f620a46bac3598543",
    variable: "STARTUPBOT_GROK_BUILD_SDK_DIR",
  },
} as const;
export type RuntimeId = keyof typeof runtimes;

export function providerRuntimeRoot(dataDir: string): string {
  return join(dataDir, "tools", "provider-sdks");
}

export function managedInstallation(id: RuntimeId, dataDir = defaultDataDir()): string {
  const { version } = runtimes[id];
  return join(providerRuntimeRoot(dataDir), [id, version, process.platform, process.arch].join("-"));
}

export function installSupported(): boolean {
  return ["linux", "darwin", "win32"].includes(process.platform) && ["arm64", "x64"].includes(process.arch)
    && process.getuid?.() !== 0 && process.env[runtimes.claude.variable] === undefined;
}

function readGeneration(base: string): string | undefined {
  const prefix = managedInstallation("claude", base);
  const pointer = prefix + ".current";
  const stat = lstatSync(pointer);
  if (!stat.isFile() || stat.size > 128 || realpathSync(pointer) !== pointer) return;
  const name = readFileSync(pointer, "utf8");
  if (!name.startsWith(basename(prefix) + "-") || !/^[0-9a-zA-Z]{6}$/.test(name.slice(basename(prefix).length + 1))) return;
  return join(providerRuntimeRoot(base), name);
}

export function managedClaudeDirectory(dataDir = defaultDataDir()): string | undefined {
  try {
    const base = realpathSync(dataDir);
    if (!ownedDirectory(dataDir) || !trustedSdkPath(base, base)) return;
    const installation = readGeneration(base);
    if (!installation) return;
    const path = join(installation, "node_modules", runtimes.claude.name);
    if (realpathSync(path) !== path) return;
    let ancestor = base;
    for (const name of relative(base, path).split(sep)) {
      ancestor = join(ancestor, name);
      if (!ownedDirectory(ancestor)) return;
    }
    assertPrivateAncestors(path);
    return runtimeTreeDigest(installation) === CLAUDE_TREE_DIGEST ? path : undefined;
  } catch { return; }
}

function inDirectory(parent: string, path: string): boolean {
  const child = relative(parent, path);
  return child === "" || (child !== ".." && !child.startsWith(".." + sep) && !isAbsolute(child));
}

export function trustedSdkPath(path: string, dataDir = defaultDataDir()): boolean {
  if (!isAbsolute(path) || !serverMayRunFrom(path)) return false;
  let root = resolve(dataDir);
  try { root = realpathSync(root); } catch {}
  return !["workspaces", "task-workspaces", "engine-homes", "team-files"].some((dir) =>
    inDirectory(join(root, dir), path) || inDirectory(join(resolve(dataDir), dir), path));
}

export function ownedDirectory(path: string): boolean {
  const info = lstatSync(path);
  const uid = process.getuid?.();
  return info.isDirectory() && (uid === undefined || ((info.uid === uid || info.uid === 0) && (info.mode & 0o022) === 0));
}

export function qualifiedEntry(id: RuntimeId, directory: string | undefined): string | undefined {
  if (!directory || !trustedSdkPath(directory)) return;
  try {
    const canonical = realpathSync(directory);
    if (!trustedSdkPath(canonical) || !ownedDirectory(canonical)) return;
    const spec = runtimes[id];
    assertPrivateAncestors(canonical);
    const path = join(canonical, spec.entry);
    if (realpathSync(path) !== path || realpathSync(join(canonical, "package.json")) !== join(canonical, "package.json")) return;
    const meta = JSON.parse(readFileSync(join(canonical, "package.json"), "utf8"));
    if (meta.name !== spec.name || meta.version !== spec.version) return;
    return runtimeTreeDigest(canonical, true) === spec.packageDigest ? path : undefined;
  } catch { return; }
}
