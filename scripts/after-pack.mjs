// Modified for StartupBot.
import { chmod, mkdir, lstat, readFile, readdir } from "node:fs/promises";
import { stageWindowsTeamHelper } from "./package-windows-team-helper.mjs";
import { verifyDesktopRuntime } from "./verify-desktop-runtime.mjs";
import { extractFile, listPackage } from "@electron/asar";
import { desktopAccountMetadata, verifyDesktopAccountMetadata } from "./desktop-account-metadata.mjs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { LICENSE_FILES } from "./cua-linux-release.mjs";
import {
  executableTarget,
  verifyCloudflaredExecutable,
} from "./prepare-cloudflared.mjs";
import { fileURLToPath } from "node:url";
import { bundledBrowserTarget } from "../server/browser-bundle-release.ts";
import { verifyBrowserBundle } from "./prepare-browser.mjs";
import { verifyEngineEntry, verifyEnginePayload } from "./verify-engine-payload.mjs";
import { pinnedDuckdbVersion, pinnedOnePasswordVersion, pinnedResvgVersion, verifyDuckdbTree } from "./prepare-duckdb.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

async function requireRealDirectory(directory, mode = 0o755) {
  const details = await lstat(directory);
  if (!details.isDirectory() || details.isSymbolicLink()) {
    throw new Error(`Package resource must be a real directory: ${directory}`);
  }
  if (mode !== undefined) await chmod(directory, mode);
}

async function requireRegularFile(file, mode) {
  const details = await lstat(file);
  if (!details.isFile() || details.isSymbolicLink()) {
    throw new Error(`Package resource must be a regular file: ${file}`);
  }
  if (mode !== undefined) await chmod(file, mode);
}

async function validateCloudflared(resources, platform, required) {
  const root = path.join(resources, "cloudflared");
  try {
    await lstat(root);
  } catch (error) {
    // Unit fixtures for the older CUA-only hook do not carry every packaged
    // resource. A real electron-builder context must fail closed because its
    // copier only warns when an extraResources `from` path is missing.
    if (error?.code === "ENOENT" && !required) return;
    throw error;
  }

  const unixMode = platform === "win32" ? undefined : 0o755;
  await requireRealDirectory(root, unixMode);
  const executable = path.join(root, platform === "win32" ? "cloudflared.exe" : "cloudflared");
  if (JSON.stringify(await readdir(root)) !== JSON.stringify([path.basename(executable)])) {
    throw new Error(`Unexpected entries in packaged cloudflared resource: ${root}`);
  }
  await requireRegularFile(executable, unixMode);
  const target = executableTarget(await readFile(executable));
  const allowed = {
    darwin: new Set(["darwin-arm64", "darwin-x64"]),
    linux: new Set(["linux-x64"]),
    win32: new Set(["win32-x64"]),
  }[platform];
  if (!allowed?.has(target)) {
    throw new Error(`Packaged ${platform} app contains the wrong cloudflared target: ${target}`);
  }
  // A freshly copied binary can miss the 10 s version check while macOS assesses
  // it for the first time. One long-timeout run here absorbs that delay; the
  // real check below stays unchanged.
  if (target === `${process.platform}-${process.arch}`) {
    spawnSync(executable, ["version"], { timeout: 30_000, stdio: "ignore" });
  }
  verifyCloudflaredExecutable(executable, target);

  const licenses = path.join(resources, "licenses");
  await requireRealDirectory(licenses, unixMode);
  await requireRegularFile(
    path.join(licenses, "cloudflared-LICENSE.txt"),
    platform === "win32" ? undefined : 0o644,
  );
  await requireRegularFile(
    path.join(licenses, "cloudflared-README.md"),
    platform === "win32" ? undefined : 0o644,
  );
}

// The DuckDB binding the server requires at runtime (server/data/engine.ts):
// the pinned packages, the native binding beside its library, and on macOS
// only this app's slice, so an Intel Mac never gets an arm64-only dylib.
async function validateDuckdb(resources, platform, arch, required) {
  const duckdb = path.join(resources, "duckdb");
  const present = await lstat(duckdb).then(() => true, (error) => {
    if (error?.code === "ENOENT") return false;
    throw error;
  });
  // Unit fixtures carry only the resources they test; a real build fails
  // closed because electron-builder only warns about a missing `from`.
  if (!present && !required) return;
  if (!arch) throw new Error(`Unsupported DuckDB package architecture: ${arch}`);
  await requireRealDirectory(duckdb, platform === "win32" ? undefined : 0o755);
  await verifyDuckdbTree(duckdb, platform, arch, pinnedDuckdbVersion(root), pinnedResvgVersion(root), pinnedOnePasswordVersion(root));
}

// electron-builder normalizes copied resource directories to 0775. That is
// unsafe for a root-owned executable path after DEB/AppImage installation, so
// repair and revalidate the exact tree after resources are copied and before
// either artifact target is assembled.
export default async function afterPack(context) {
  const resources = context.packager?.getResourcesDir?.(context.appOutDir) ?? (
    context.electronPlatformName === "darwin"
      ? path.join(context.appOutDir, "StartupBot.app", "Contents", "Resources")
      : path.join(context.appOutDir, "resources")
  );
  // Older build directories can still contain the complete Google SDK distribution.
  const sdk = path.join(resources, "android-platform-tools");
  if (await lstat(sdk).catch(error => { if (error.code !== "ENOENT") throw error; })) {
    throw new Error("Android Platform Tools must be installed separately from the desktop package");
  }
  if (context.packager) {
    if (context.electronPlatformName === "win32") {
      const server = path.join(resources, "server");
      const builtOnWindows = await lstat(path.join(server, "team-directory-pin.cjs")).then(() => true, error => {
        if (error.code === "ENOENT") return false;
        throw error;
      });
      if (process.platform === "win32" || builtOnWindows) {
        await stageWindowsTeamHelper(path.join(root, "dist-server"), server, async file => {
          const signed = await context.packager.signIf(file);
          if (!signed && context.packager.forceCodeSigning) throw new Error("Windows directory helper signing is required.");
        });
      }
    }
    verifyEnginePayload(resources);
    const archive = path.join(resources, "app.asar");
    for (const file of listPackage(archive)) {
      verifyEngineEntry(file, () => extractFile(archive, file.replace(/^[/\\]+/, "")).toString("utf8"));
    }
    for (const file of ["licenses/THIRD_PARTY_NOTICES.txt", "server/THIRD-PARTY-NOTICES.json",
      "ui/licenses/renderer-components.json", "ui/licenses/THIRD_PARTY_NOTICES.txt"]) {
      await requireRegularFile(path.join(resources, file));
    }
    verifyDesktopRuntime(archive, root);
    const metadata = JSON.parse(extractFile(archive, "package.json"));
    verifyDesktopAccountMetadata(metadata, desktopAccountMetadata(process.env, context.packager.config.extraMetadata));
  }
  await validateCloudflared(resources, context.electronPlatformName, Boolean(context.packager));
  if (await lstat(path.join(resources, "browser-engine")).catch(error => { if (error.code !== "ENOENT") throw error; })) {
    throw new Error("The desktop package must use an operator-installed browser");
  }
  const browserRoot = path.join(resources, "browser-automation");
  const hasBrowser = await lstat(browserRoot).then(() => true, (error) => {
    if (error?.code === "ENOENT") return false;
    throw error;
  });
  const arch = { 1: "x64", 3: "arm64" }[context.arch];
  // electron-builder warns and skips missing extraResources. A real package
  // must fail here, before signing, when the required automation executable is absent.
  if (hasBrowser || context.packager) {
    if (!arch) throw new Error(`Unsupported desktop browser package architecture: ${context.arch}`);
    await verifyBrowserBundle(browserRoot, bundledBrowserTarget(context.electronPlatformName, arch), { desktop: true });
  }
  await validateDuckdb(resources, context.electronPlatformName, arch, Boolean(context.packager));

  if (context.packager && context.electronPlatformName === "darwin") {
    const target = { x64: "x86_64", arm64: "arm64" }[arch];
    if (!target) throw new Error("Unsupported Mac account helper architecture");
    const helpers = path.join(resources, "..", "Helpers");
    await mkdir(helpers, { recursive: true });
    await requireRealDirectory(helpers);
    const binary = path.join(helpers, "StartupBotAccountCheck");
    const compile = spawnSync("/usr/bin/xcrun", ["swiftc", "-swift-version", "6", "-warnings-as-errors", "-O", "-target",
      target + "-apple-macos12.0", path.join(root, "scripts/StartupBotAccountCheck.swift"), "-o", binary],
      { stdio: "inherit", timeout: 120_000 });
    if (compile.status !== 0) throw compile.error ?? new Error("Mac account helper compilation failed");
    await requireRegularFile(binary, 0o755);
    for (const file of ["Electron-LICENSE", "Electron-LICENSES.chromium.html"]) {
      await requireRegularFile(path.join(resources, "licenses", file), 0o644);
    }
  }
  if (context.electronPlatformName !== "linux") return;

  const cuaRoot = path.join(resources, "cua-linux-x64");
  const licenses = path.join(cuaRoot, "licenses");
  for (const directory of [context.appOutDir, resources, cuaRoot, licenses]) {
    await requireRealDirectory(directory);
  }
  for (const executable of ["cua-driver", "cua-cursor-theme"]) {
    await requireRegularFile(path.join(cuaRoot, executable), 0o755);
  }
  await requireRegularFile(path.join(cuaRoot, "release.json"), 0o644);
  for (const license of LICENSE_FILES) {
    await requireRegularFile(path.join(licenses, license), 0o644);
  }
}
