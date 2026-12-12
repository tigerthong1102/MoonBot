import { createHash } from "node:crypto";
import { createWriteStream, mkdirSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { writeFileAtomic } from "../atomic.ts";
import { defaultDataDir } from "../data-dir.ts";
import { safeArchivePath } from "../zip-archive.ts";
import { CLAUDE_TREE_DIGEST, runtimeTreeDigest } from "./tree-integrity.ts";
import { assertPrivateAncestors } from "./ownership.ts";
import pins from "./pins.json" with { type: "json" };
import { installSupported, managedInstallation, managedClaudeDirectory, ownedDirectory, providerRuntimeRoot, qualifiedEntry, runtimes, trustedSdkPath } from "./runtime.ts";

const active = new Map<string, { controller: AbortController; run: Promise<void> }>();
const ARCHIVE_LIMIT = 32 * 1024 * 1024;

function prepareRoot(dataDir: string): string {
  if (!isAbsolute(dataDir) || !trustedSdkPath(dataDir) || !ownedDirectory(dataDir)) throw new Error("The StartupBot data directory is not trusted.");
  const canonical = realpathSync(dataDir);
  assertPrivateAncestors(canonical, true);
  const root = providerRuntimeRoot(canonical);
  for (const path of [dirname(root), root]) {
    try { mkdirSync(path, { mode: 0o700 }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    if (!ownedDirectory(path) || realpathSync(path) !== path) throw new Error("The SDK installation directory is not trusted.");
  }
  assertPrivateAncestors(root, true);
  return root;
}

async function installArchive(stage: string, pin: string[], fetchImpl: typeof fetch, signal: AbortSignal): Promise<void> {
  const [dependencyPath, version, integrity] = pin;
  const name = dependencyPath.split("/node_modules/").at(-1)!;
  const archive = join(stage, "download.tgz");
  const destination = join(stage, "node_modules", dependencyPath);
  const url = `https://registry.npmjs.org/${name}/-/${basename(name)}-${version}.tgz`;
  const response = await fetchImpl(url, { redirect: "error", credentials: "omit", signal });
  if (!response.ok || !response.body) throw new Error("The npm registry could not supply the required SDK release.");
  const hash = createHash("sha512");
  let received = 0;
  await pipeline(response.body as unknown as AsyncIterable<Uint8Array>, async function* (chunks) {
    for await (const chunk of chunks) {
      received += chunk.byteLength;
      if (received > ARCHIVE_LIMIT) throw new Error("The package exceeds the download limit.");
      hash.update(chunk);
      yield chunk;
    }
  }, createWriteStream(archive, { flags: "wx", mode: 0o600 }), { signal });
  if ("sha512-" + hash.digest("base64") !== integrity) throw new Error("The downloaded package failed its integrity check.");

  await mkdir(destination, { recursive: true, mode: 0o700 });
  const { x } = await import("tar");
  let invalid = false;
  await x({ file: archive, cwd: destination, strip: 1, strict: true, preserveOwner: false, umask: 0o077,
    filter(path, entry) {
      const name = path.replace(/\/$/u, "");
      const type = "type" in entry && entry.type;
      if (!name.startsWith("package/") || !safeArchivePath(name) || name.split("/").includes("node_modules")
        || (type !== "File" && type !== "Directory")) { invalid = true; return false; }
      return true;
    },
  });
  if (invalid) throw new Error("The package contains an unsupported archive entry.");
  const manifest = JSON.parse(await readFile(join(destination, "package.json"), "utf8"));
  if (manifest.name !== name || manifest.version !== version) throw new Error("The package identity did not match the qualified release.");
  await rm(archive);
}

export function cancelClaudeSdkInstall(dataDir = defaultDataDir()): void {
  active.get(managedInstallation("claude", dataDir))?.controller.abort();
}

export function installClaudeSdk(dataDir = defaultDataDir(), fetchImpl = fetch): Promise<void> {
  if (!installSupported()) return Promise.reject(new Error("A local user installation is unavailable for this host configuration."));
  const target = managedInstallation("claude", dataDir);
  const existing = active.get(target);
  if (existing) return existing.run;
  const controller = new AbortController();
  const run = (async () => {
    const root = prepareRoot(dataDir);
    const spec = runtimes.claude;
    const packageAt = (base: string) => join(base, "node_modules", spec.name);
    if (managedClaudeDirectory(dataDir)) return;
    const stage = await mkdtemp(join(root, basename(target) + "-"));
    let published = false;
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10 * 60_000)]);
      for (const pin of pins.claude) await installArchive(stage, pin, fetchImpl, signal);
      if (runtimeTreeDigest(stage) !== CLAUDE_TREE_DIGEST || !qualifiedEntry("claude", packageAt(stage))) throw new Error("The installed SDK did not pass verification.");
      signal.throwIfAborted();
      writeFileAtomic(target + ".current", basename(stage), { mode: 0o600 });
      published = true;
    } finally { if (!published) await rm(stage, { recursive: true, force: true }); }
  })().finally(() => active.delete(target));
  active.set(target, { controller, run });
  return run;
}
