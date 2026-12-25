// Modified for StartupBot.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { LICENSE_FILES } from "./cua-linux-release.mjs";
import {
  CLOUDFLARED_ASSETS,
  CLOUDFLARED_VERSION,
  executableTarget,
} from "./prepare-cloudflared.mjs";

const require = createRequire(import.meta.url);
const { validateDriverCandidate } = require("../electron/cua-linux.cjs");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const releaseDir = path.resolve(process.argv[2] ?? path.join(root, "release"));

function fail(message) {
  throw new Error(`[verify-linux-package] ${message}`);
}

function exactlyOne(suffix) {
  const matches = readdirSync(releaseDir)
    .filter((name) => name.endsWith(suffix))
    .map((name) => path.join(releaseDir, name));
  if (matches.length !== 1) fail(`expected exactly one ${suffix} artifact, found ${matches.length}`);
  return matches[0];
}

function requireFile(file) {
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) fail(`missing file: ${file}`);
}

function requireExecutable(file) {
  requireFile(file);
  try {
    accessSync(file, constants.X_OK);
  } catch {
    fail(`not executable: ${file}`);
  }
}

// electron-updater picks its installer from resources/package-type ("deb" →
// DebUpdater, absent → AppImageUpdater), and the app's updater reads the same
// marker; a marker in both artifacts (or neither) silently inverts the routing.
function requirePackageType(resources, label, expected) {
  const marker = path.join(resources, "package-type");
  const found = statSync(marker, { throwIfNoEntry: false })?.isFile()
    ? readFileSync(marker, "utf8").trim()
    : null;
  if (found !== expected) {
    fail(
      `${label} package-type marker is ${JSON.stringify(found)}, expected ${JSON.stringify(expected)}`,
    );
  }
}

function requireUpdaterTarget(resources, label) {
  const updateFile = path.join(resources, "app-update.yml");
  requireFile(updateFile);
  const update = readFileSync(updateFile, "utf8");
  if (!/^owner: tigerthong1102$/m.test(update) || !/^repo: MoonBot$/m.test(update)) {
    fail(`${label} app-update.yml does not point at tigerthong1102/MoonBot`);
  }
}

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function requireRegularMode(file, mode) {
  const details = lstatSync(file, { throwIfNoEntry: false });
  if (!details?.isFile() || details.isSymbolicLink()) fail(`expected a regular file: ${file}`);
  if ((details.mode & 0o777) !== mode) {
    fail(`expected mode ${mode.toString(8)} for ${file}, found ${(details.mode & 0o777).toString(8)}`);
  }
}

function requireDirectoryMode(directory, mode) {
  const details = lstatSync(directory, { throwIfNoEntry: false });
  if (!details?.isDirectory() || details.isSymbolicLink()) {
    fail(`expected a real directory: ${directory}`);
  }
  if ((details.mode & 0o777) !== mode) {
    fail(
      `expected mode ${mode.toString(8)} for ${directory}, found ${(details.mode & 0o777).toString(8)}`,
    );
  }
}

function requireExactEntries(directory, expected) {
  const actual = readdirSync(directory).sort();
  const wanted = [...expected].sort();
  if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
    fail(`${directory} entries differ: expected ${wanted.join(", ")}; found ${actual.join(", ")}`);
  }
}

function requireContained(root, target) {
  const canonicalRoot = realpathSync(root);
  const canonicalTarget = realpathSync(target);
  if (canonicalTarget !== canonicalRoot && !canonicalTarget.startsWith(`${canonicalRoot}${path.sep}`)) {
    fail(`${target} resolves outside ${root}`);
  }
}

const LGPL_COMPONENT = "wayland-protocols-plasma@0.3.12";
const LGPL_COMPONENT_ID = `registry+https://github.com/rust-lang/crates.io-index#${LGPL_COMPONENT}`;
// The crate's own plasma-wayland-protocols/COPYING.LIB, which the license report must reproduce verbatim.
const LGPL_TEXT_SHA256 = "a9bdde5616ecdd1e980b44f360600ee8783b1f99b8cc83a2beb163a0a390e861";

const unescapeHtml = (value) => value
  .replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&amp;", "&");

/** wayland-protocols-plasma declares MIT but compiles LGPL-2.1-or-later protocol definitions: its LGPL notice must ship. */
function verifyLgplNotice({ components, notices, html, label }) {
  const lgpl = components
    .filter((component) => JSON.stringify(component.licenses).includes("LGPL"))
    .map((component) => ({ key: `${component.name}@${component.version}`, licenses: component.licenses }));
  if (
    lgpl.length !== 2 ||
    !lgpl.some((entry) => entry.key === LGPL_COMPONENT &&
      JSON.stringify(entry.licenses) === JSON.stringify([{ expression: "MIT AND LGPL-2.1-or-later" }])) ||
    !lgpl.some((entry) => entry.key === "keystate.xml@726aaefa9ac39c8f6323d3f0aad142f61cc09a5e")
  ) {
    fail(`${label} SBOM must state MIT AND LGPL-2.1-or-later for ${LGPL_COMPONENT} and LGPL-2.1-or-later for keystate.xml`);
  }
  if (
    !notices.includes("## LGPL-2.1-or-later protocol definitions") ||
    !notices.includes(LGPL_TEXT_SHA256) ||
    !notices.includes("`plasma_window_management`") ||
    !notices.includes(`| wayland-protocols-plasma | 0.3.12 | MIT AND LGPL-2.1-or-later |`)
  ) {
    fail(`${label} notices are missing the LGPL-2.1 notice for ${LGPL_COMPONENT}`);
  }
  const sections = [...html.matchAll(/<section>([\s\S]*?)<\/section>/g)]
    .map((match) => match[1])
    .filter((section) => section.includes("<h4>GNU Lesser General Public License v2.1 or later</h4>"));
  const users = sections.flatMap((section) => [...section.matchAll(/<li data-component-id="([^"]+)">/g)].map((match) => match[1]));
  const text = sections.length === 1 ? /<pre>([\s\S]*)<\/pre>/.exec(sections[0])?.[1] : undefined;
  if (
    sections.length !== 1 ||
    JSON.stringify(users) !== JSON.stringify([LGPL_COMPONENT_ID]) ||
    text === undefined ||
    createHash("sha256").update(unescapeHtml(text)).digest("hex") !== LGPL_TEXT_SHA256
  ) {
    fail(`${label} license report must carry ${LGPL_COMPONENT}'s COPYING.LIB as its LGPL-2.1 text`);
  }
}

function verifyCompliance(licenses, label) {
  const notices = readFileSync(path.join(licenses, "THIRD_PARTY_NOTICES.md"), "utf8");
  const html = readFileSync(path.join(licenses, "THIRD_PARTY_LICENSES.html"), "utf8");
  const sbom = JSON.parse(readFileSync(path.join(licenses, "SBOM.cdx.json"), "utf8"));
  const components = sbom.components ?? [];
  if (components.length !== 377) {
    fail(`${label} SBOM must contain 362 registry packages, 11 Cua packages, 3 Wayland protocols and Inter`);
  }
  const componentRefs = new Set();
  for (const component of components) {
    const reference = component["bom-ref"];
    if (typeof reference !== "string" || reference.length === 0) {
      fail(`${label} SBOM component has no bom-ref: ${component.name ?? "unknown"}`);
    }
    if (componentRefs.has(reference)) fail(`${label} SBOM repeats bom-ref ${reference}`);
    componentRefs.add(reference);
  }
  const registry = components.filter((component) => component.group === "crates.io");
  const trycua = components.filter((component) => component.group === "trycua");
  const fonts = components.filter((component) => component.group === "rsms");
  if (registry.length !== 362 || trycua.length !== 11 || fonts.length !== 1) {
    fail(`${label} SBOM component groups do not match the reviewed runtime graph`);
  }
  const trycuaNames = trycua.map((component) => component.name).sort();
  if (
    JSON.stringify(trycuaNames) !==
    JSON.stringify([
      "cua-agent-setup",
      "cua-cursor-motion",
      "cua-driver",
      "cua-driver-contract",
      "cua-driver-core",
      "cua-driver-sdk",
      "cua-home",
      "cua-telemetry",
      "cursor-overlay",
      "cursor-theme-cli",
      "platform-linux",
    ])
  ) {
    fail(`${label} SBOM Cua workspace allowlist changed`);
  }
  if (fonts[0]?.name !== "Inter" || fonts[0]?.version !== "4.001") {
    fail(`${label} SBOM is missing the reviewed Inter font component`);
  }
  const wayland = components.filter(({ group }) => group === "wayland");
  const protocols = [
    ["keystate.xml", "LGPL-2.1-or-later", "fb04b88e5306f1c3b5294948d5237d6115487ade13572b6c06c9a63f02622f2d"],
    ["virtual-keyboard-unstable-v1.xml", "MIT", "a78529dcf5a9f0d6c8af00e4ea310d7ce98746f596a03d617188685118b05917"],
    ["hyprland-toplevel-export-v1.xml", "BSD-3-Clause", "2b8e16da22df333494b616a2c83394dcc9aac04405da535126d68106786441ad"],
  ];
  for (const [name, license, digest] of protocols) {
    const entry = wayland.find((component) => component.name === name);
    if (
      entry?.type !== "file" ||
      entry.version !== "726aaefa9ac39c8f6323d3f0aad142f61cc09a5e" ||
      JSON.stringify(entry.licenses) !== JSON.stringify([{ license: { id: license } }]) ||
      JSON.stringify(entry.hashes) !== JSON.stringify([{ alg: "SHA-256", content: digest }]) ||
      !notices.includes(digest)
    ) {
      fail(`${label} missing reviewed Wayland input ${name}`);
    }
  }
  const attribution = notices.slice(notices.lastIndexOf("# Third-party notices\n"));
  if (createHash("sha256").update(attribution).digest("hex") !==
    "86c61ad1c9e8067994e6df89e50497dd70b83e8a82fd6d43b2e197814f4bd6fc") {
    fail(`${label} Cua upstream attributions changed`);
  }
  const zstd = registry.find(({ name }) => name === "zstd-sys");
  if (
    zstd?.version !== "2.0.16+zstd.1.5.7" ||
    zstd.licenses?.[0]?.expression !== "(MIT OR Apache-2.0) AND BSD-3-Clause" ||
    !html.includes("The auto-generated bindings are under the 3-clause BSD license:") ||
    !html.includes("Copyright (c) Meta Platforms, Inc. and affiliates. All rights reserved.")
  ) {
    fail(`${label} Zstandard attribution is incomplete`);
  }
  const registryIds = new Set();
  for (const component of registry) {
    const packageId = component.properties?.find(
      (property) => property.name === "openmausbot:cargo:package-id",
    )?.value;
    if (typeof packageId !== "string" || !packageId.startsWith("registry+")) {
      fail(`${label} SBOM registry component has no exact Cargo package ID`);
    }
    if (registryIds.has(packageId)) fail(`${label} SBOM repeats ${packageId}`);
    registryIds.add(packageId);
    if (!component.hashes?.some((hash) => hash.alg === "SHA-256" && /^[a-f0-9]{64}$/.test(hash.content))) {
      fail(`${label} SBOM registry component has no Cargo.lock checksum: ${component.name}`);
    }
    if (!notices.includes(`| ${component.name.replaceAll("|", "\\|")} | ${component.version} |`)) {
      fail(`${label} notices are missing SBOM attribution for ${component.name}@${component.version}`);
    }
  }
  const attributed = new Set(
    [...html.matchAll(/<tr data-package-id="([^"]+)">/g)].map((match) => match[1]),
  );
  if (attributed.size !== 362) {
    fail(`${label} license report does not cover the reviewed 362 registry packages`);
  }
  for (const packageId of attributed) {
    if (!registryIds.has(packageId)) {
      fail(`${label} license report contains an unknown Cargo package: ${packageId}`);
    }
  }
  const mpls = components
    .filter((component) => JSON.stringify(component.licenses).includes("MPL-2.0"))
    .map((component) => `${component.name}@${component.version}`)
    .sort();
  if (
    JSON.stringify(mpls) !==
    JSON.stringify([
      "option-ext@0.2.0",
      "uniffi@0.31.0",
      "uniffi_core@0.31.0",
      "uniffi_internal_macros@0.31.0",
      "uniffi_macros@0.31.0",
      "uniffi_meta@0.31.0",
      "uniffi_pipeline@0.31.0",
    ])
  ) {
    fail(`${label} MPL component set changed`);
  }
  verifyLgplNotice({ components, notices, html, label });
  const rootDependency = sbom.dependencies?.find(
    (dependency) => dependency.ref === "pkg:generic/cua-driver-linux-x64@0.84.0",
  );
  const rootReferences = rootDependency?.dependsOn;
  const uniqueRootReferences = new Set(rootReferences ?? []);
  if (
    !Array.isArray(rootReferences) ||
    rootReferences.length !== componentRefs.size ||
    uniqueRootReferences.size !== rootReferences.length ||
    [...uniqueRootReferences].some((reference) => !componentRefs.has(reference))
  ) {
    fail(`${label} SBOM root must reference every reviewed component`);
  }
  for (const expected of [
    "Mozilla Public License 2.0",
    "SIL Open Font License 1.1",
    "bumpalo@3.20.2",
    "typed-path@0.12.3",
    "zip@8.6.0",
    "zlib-rs@0.6.6",
    "zopfli@0.8.3",
  ]) {
    if (!(html + notices.replaceAll(" | ", "@")).includes(expected)) {
      fail(`${label} compliance records are missing ${expected}`);
    }
  }
}

function verifyCuaResources(resources, label, {
  directoryMode = 0o755,
  validateRuntimePath = true,
} = {}) {
  requireDirectoryMode(resources, directoryMode);
  const cuaRoot = path.join(resources, "cua-linux-x64");
  const licenses = path.join(cuaRoot, "licenses");
  requireDirectoryMode(cuaRoot, directoryMode);
  requireDirectoryMode(licenses, directoryMode);
  requireExactEntries(cuaRoot, ["cua-driver", "cua-cursor-theme", "licenses", "release.json"]);
  requireExactEntries(licenses, [
    "LICENSE.md",
    "Inter-OFL-1.1.txt",
    "THIRD_PARTY_LICENSES.html",
    "THIRD_PARTY_NOTICES.md",
    "SBOM.cdx.json",
  ]);
  requireContained(resources, cuaRoot);
  requireContained(cuaRoot, licenses);
  const driver = path.join(cuaRoot, "cua-driver");
  const cursorTheme = path.join(cuaRoot, "cua-cursor-theme");
  requireRegularMode(driver, 0o755);
  requireRegularMode(cursorTheme, 0o755);
  requireContained(cuaRoot, driver);
  requireContained(cuaRoot, cursorTheme);
  const expectedHashes = new Map([
    [driver, "2152d54fe9c9a470513c7bcf0927ad9bd749ccca1748dec15511e53e8ff0860a"],
    [cursorTheme, "a548869a90f9f88341e44ee709d168613f2e0fcd762106a7d57b8318757168fb"],
  ]);
  for (const [file, expected] of expectedHashes) {
    const actual = sha256(file);
    if (actual !== expected) fail(`${label} has the wrong hash for ${path.basename(file)}: ${actual}`);
  }

  const commandEnvironment = {
    LANG: "C",
    LC_ALL: "C",
    CUA_DRIVER_RS_UPDATE_CHECK: "false",
    CUA_DRIVER_RS_TELEMETRY_ENABLED: "false",
  };
  const version = execFileSync(driver, ["--version"], {
    encoding: "utf8",
    env: commandEnvironment,
    timeout: 5_000,
  }).trim();
  if (version !== "cua-driver 0.84.0") fail(`${label} CUA version is ${JSON.stringify(version)}`);
  const manifest = JSON.parse(
    execFileSync(driver, ["manifest"], {
      encoding: "utf8",
      env: commandEnvironment,
      timeout: 5_000,
      maxBuffer: 256 * 1024,
    }),
  );
  const invocationCommand = manifest.mcp_invocation?.command;
  let invocationPath = null;
  if (typeof invocationCommand === "string" && invocationCommand.length > 0) {
    try {
      invocationPath = realpathSync(invocationCommand);
    } catch {}
  }
  if (
    manifest.schema_version !== "1" ||
    manifest.binary_version !== "0.84.0" ||
    invocationPath !== realpathSync(driver) ||
    JSON.stringify(manifest.mcp_invocation?.args) !== JSON.stringify(["mcp", "--legacy-mcp"])
  ) {
    fail(`${label} CUA manifest does not match the packaged executable`);
  }

  for (const name of LICENSE_FILES) {
    requireRegularMode(path.join(licenses, name), 0o644);
    requireContained(licenses, path.join(licenses, name));
    if (sha256(path.join(licenses, name)) !== sha256(path.join(root, "third_party", "cua-driver", name))) {
      fail(`${label} packaged Cua license resource differs: ${name}`);
    }
  }
  requireRegularMode(path.join(cuaRoot, "release.json"), 0o644);
  const release = JSON.parse(readFileSync(path.join(cuaRoot, "release.json"), "utf8"));
  const expectedRelease = {
    schemaVersion: 1,
    version: "0.84.0",
    platform: "linux",
    arch: "x64",
    archive: {
      name: "cua-driver-rs-0.84.0-linux-x86_64-binary.tar.gz",
      url:
        "https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.84.0/" +
        "cua-driver-rs-0.84.0-linux-x86_64-binary.tar.gz",
      size: 31_488_363,
      sha256: "bff496daa38840a077e5a08ee7e9e6649838386df5ec9ef17f732b71178b5376",
    },
    sourceCommit: "726aaefa9ac39c8f6323d3f0aad142f61cc09a5e",
    files: {
      "cua-driver": { sha256: expectedHashes.get(driver), mode: "0755" },
      "cua-cursor-theme": { sha256: expectedHashes.get(cursorTheme), mode: "0755" },
    },
  };
  if (JSON.stringify(release) !== JSON.stringify(expectedRelease)) {
    fail(`${label} release.json does not match the reviewed Linux CUA release`);
  }
  const sbom = JSON.parse(readFileSync(path.join(licenses, "SBOM.cdx.json"), "utf8"));
  const components = new Set(
    (sbom.components ?? []).map((component) => `${component.name}@${component.version}`),
  );
  for (const expected of ["uniffi_core@0.31.0", "option-ext@0.2.0"]) {
    if (!components.has(expected)) fail(`${label} SBOM is missing ${expected}`);
  }
  verifyCompliance(licenses, label);

  if (validateRuntimePath) {
    const validation = validateDriverCandidate(driver);
    if (validation.status !== "found" || validation.path !== realpathSync(driver)) {
      fail(`${label} packaged CUA path fails the runtime trust policy: ${JSON.stringify(validation)}`);
    }
  }
  return expectedHashes;
}

function verifyCloudflaredResources(resources, label, { directoryMode = 0o755 } = {}) {
  const cloudflaredRoot = path.join(resources, "cloudflared");
  const executable = path.join(cloudflaredRoot, "cloudflared");
  requireDirectoryMode(cloudflaredRoot, directoryMode);
  requireExactEntries(cloudflaredRoot, ["cloudflared"]);
  requireContained(resources, cloudflaredRoot);
  requireRegularMode(executable, 0o755);
  requireContained(cloudflaredRoot, executable);

  const expectedHash = CLOUDFLARED_ASSETS["linux-x64"].binarySha256;
  const actualHash = sha256(executable);
  if (actualHash !== expectedHash) {
    fail(`${label} has the wrong hash for cloudflared: ${actualHash}`);
  }
  if (executableTarget(readFileSync(executable)) !== "linux-x64") {
    fail(`${label} cloudflared does not contain the reviewed Linux x64 executable`);
  }
  const version = execFileSync(executable, ["version"], {
    encoding: "utf8",
    timeout: 5_000,
  }).trim();
  if (!version.startsWith(`cloudflared version ${CLOUDFLARED_VERSION} `)) {
    fail(`${label} cloudflared version is ${JSON.stringify(version)}`);
  }

  const licenses = path.join(resources, "licenses");
  requireDirectoryMode(licenses, directoryMode);
  for (const [name, original] of [
    ["cloudflared-LICENSE.txt", "LICENSE"],
    ["cloudflared-README.md", "README.md"],
    ["cloudflared-components.json", "go-component-notices.json"],
  ]) {
    const installed = path.join(licenses, name);
    requireRegularMode(installed, 0o644);
    requireContained(licenses, installed);
    if (sha256(installed) !== sha256(path.join(root, "third_party", "cloudflared", original))) {
      fail(`${label} ${name} differs from the reviewed cloudflared record`);
    }
  }

  return actualHash;
}

const appImage = exactlyOne(".AppImage");
const deb = exactlyOne(".deb");
const rpm = exactlyOne(".rpm");
const unpacked = path.join(releaseDir, "linux-unpacked");
const executable = path.join(unpacked, "startupbot");
const resources = path.join(unpacked, "resources");

requireExecutable(appImage);
requireExecutable(executable);
requireDirectoryMode(unpacked, 0o755);
for (const relative of ["app.asar", "ui/index.html", "server/index.js", "server/desktop-entry.mjs"]) {
  requireFile(path.join(resources, relative));
}
for (const forbidden of ["speech-helper", "cua-driver", "cua-sdk"]) {
  if (statSync(path.join(resources, forbidden), { throwIfNoEntry: false })) {
    fail(`unsupported Linux resource was bundled: ${forbidden}`);
  }
}
const unpackedCuaHashes = verifyCuaResources(resources, "linux-unpacked");
const unpackedCloudflaredHash = verifyCloudflaredResources(resources, "linux-unpacked");
requireUpdaterTarget(resources, "linux-unpacked");

const fields = execFileSync(
  "dpkg-deb",
  ["--field", deb, "Package", "Version", "Architecture", "Maintainer", "Section", "Priority"],
  { encoding: "utf8" },
);
for (const expected of [
  "Package: startupbot",
  "Architecture: amd64",
  "Maintainer: StartupBot",
  "Section: utils",
  "Priority: optional",
]) {
  if (!fields.includes(expected)) fail(`DEB metadata is missing ${JSON.stringify(expected)}`);
}

// The DEB and RPM install the same tree under /opt; check what each extracted.
function verifySystemPackage(extracted, label, packageType) {
  const appRoot = path.join(extracted, "opt", "StartupBot");
  requireDirectoryMode(appRoot, 0o755);
  const packageResources = path.join(appRoot, "resources");
  // Routes the in-app updater to the package-manager hand-off.
  requirePackageType(packageResources, label, packageType);
  requireUpdaterTarget(packageResources, label);
  const packageHashes = verifyCuaResources(packageResources, label);
  const packageCloudflaredHash = verifyCloudflaredResources(packageResources, label);
  if (packageCloudflaredHash !== unpackedCloudflaredHash) {
    fail(`${label} and linux-unpacked cloudflared hashes differ`);
  }
  for (const [unpackedFile, expected] of unpackedCuaHashes) {
    const packaged = path.join(packageResources, "cua-linux-x64", path.basename(unpackedFile));
    if (packageHashes.get(packaged) !== expected) fail(`${label} and linux-unpacked CUA hashes differ`);
  }
  const desktopDir = path.join(extracted, "usr", "share", "applications");
  const desktopEntries = readdirSync(desktopDir).filter((name) => name.endsWith(".desktop"));
  if (desktopEntries.length !== 1) fail(`expected one desktop entry, found ${desktopEntries.length}`);
  const desktopFile = path.join(desktopDir, desktopEntries[0]);
  requireFile(desktopFile);
  const desktop = readFileSync(desktopFile, "utf8");
  const desktopName = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).desktopName;
  for (const expected of [
    "Name=StartupBot",
    "Exec=/opt/StartupBot/startupbot %U",
    `StartupWMClass=${desktopName.replace(/\.desktop$/, "")}`,
    "Categories=Utility;",
  ]) {
    if (!desktop.includes(expected)) fail(`${label} desktop entry is missing ${JSON.stringify(expected)}`);
  }
  const icon = desktop.match(/^Icon=([A-Za-z0-9._-]+)$/m)?.[1];
  if (!icon) fail("desktop entry has no valid icon name");
  const iconRoot = path.join(extracted, "usr", "share", "icons", "hicolor");
  const installedIcons = readdirSync(iconRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const directory = path.join(iconRoot, entry.name, "apps");
      if (!statSync(directory, { throwIfNoEntry: false })?.isDirectory()) return [];
      return readdirSync(directory)
        .filter((name) => name === `${icon}.png` || name === `${icon}.svg`)
        .map((name) => path.join(directory, name));
    });
  if (installedIcons.length === 0) fail(`desktop icon ${icon} was not installed`);
  for (const installedIcon of installedIcons) requireFile(installedIcon);
  execFileSync("desktop-file-validate", [desktopFile], { stdio: "inherit" });
}

const extracted = mkdtempSync(path.join(tmpdir(), "omb-deb-verify-"));
try {
  execFileSync("dpkg-deb", ["--extract", deb, extracted]);
  verifySystemPackage(extracted, "DEB", "deb");
} finally {
  rmSync(extracted, { recursive: true, force: true });
}

const rpmFields = execFileSync(
  "rpm",
  ["-qp", "--queryformat", "Name: %{NAME}\nArch: %{ARCH}\nVersion: %{VERSION}\n", rpm],
  { encoding: "utf8" },
);
for (const expected of [
  "Name: startupbot",
  "Arch: x86_64",
  `Version: ${JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version}`,
]) {
  if (!rpmFields.includes(expected)) fail(`RPM metadata is missing ${JSON.stringify(expected)}`);
}
// rpm runs these as %post and %postun; without them the Chromium sandbox
// stays unprivileged and an upgrade would drop the browser policy.
const rpmScripts = new Map(
  execFileSync("rpm", ["-qp", "--scripts", rpm], { encoding: "utf8" })
    .split(/^(?=\w+ scriptlet)/m)
    .map((section) => [section.slice(0, section.indexOf(" ")), section]),
);
for (const [scriptlet, line] of [
  ["postinstall", "repair_chromium_sandbox \"$APP_ROOT/chrome-sandbox\""],
  ["postuninstall", "profile=$APPARMOR_DIR/startupbot-browser"],
]) {
  if (!rpmScripts.get(scriptlet)?.includes(line)) {
    fail(`RPM ${scriptlet} scriptlet does not run the Linux package hook`);
  }
}

const rpmExtracted = mkdtempSync(path.join(tmpdir(), "omb-rpm-verify-"));
try {
  const archive = path.join(rpmExtracted, "payload.cpio");
  const archiveFd = openSync(archive, "w");
  try {
    execFileSync("rpm2cpio", [rpm], { stdio: ["ignore", archiveFd, "inherit"] });
  } finally {
    closeSync(archiveFd);
  }
  const payload = path.join(rpmExtracted, "payload");
  mkdirSync(payload);
  execFileSync("cpio", ["-idm", "--quiet", "--no-absolute-filenames", "-F", archive], {
    cwd: payload,
    stdio: ["ignore", "ignore", "inherit"],
  });
  verifySystemPackage(payload, "RPM", "rpm");
} finally {
  rmSync(rpmExtracted, { recursive: true, force: true });
}

const appImageExtracted = mkdtempSync(path.join(tmpdir(), "omb-appimage-verify-"));
try {
  const offset = execFileSync(appImage, ["--appimage-offset"], {
    encoding: "utf8",
    timeout: 10_000,
  }).trim();
  if (!/^\d+$/.test(offset)) fail(`AppImage returned an invalid SquashFS offset: ${offset}`);
  const squashRoot = path.join(appImageExtracted, "squashfs-root");
  execFileSync(
    "unsquashfs",
    ["-no-progress", "-offset", offset, "-d", squashRoot, appImage],
    { stdio: ["ignore", "ignore", "inherit"], timeout: 60_000 },
  );
  const appImageDirectoryMode = lstatSync(squashRoot).mode & 0o777;
  if (![0o755, 0o775].includes(appImageDirectoryMode)) {
    fail(
      `expected AppImage directory mode 755 or 775 for ${squashRoot}, found ${appImageDirectoryMode.toString(8)}`,
    );
  }
  const appImageResources = path.join(squashRoot, "resources");
  // No marker: the AppImage keeps the in-place restart-to-update path.
  requirePackageType(appImageResources, "AppImage", null);
  requireUpdaterTarget(appImageResources, "AppImage");
  // Depending on the pinned appimagetool runtime, SquashFS directories are
  // emitted as root:root 0755 or 0775. Require one mode consistently across
  // the reviewed resource tree. The app never executes through that path:
  // Electron stages and re-hashes the two pinned binaries into a fresh 0700
  // directory first. The AppImage smoke below proves that packaged path,
  // while this extraction verifies inputs.
  const appImageHashes = verifyCuaResources(appImageResources, "AppImage", {
    directoryMode: appImageDirectoryMode,
    validateRuntimePath: false,
  });
  const appImageCloudflaredHash = verifyCloudflaredResources(appImageResources, "AppImage", {
    directoryMode: appImageDirectoryMode,
  });
  if (appImageCloudflaredHash !== unpackedCloudflaredHash) {
    fail(`AppImage and linux-unpacked cloudflared hashes differ`);
  }
  for (const [unpackedFile, expected] of unpackedCuaHashes) {
    const packaged = path.join(appImageResources, "cua-linux-x64", path.basename(unpackedFile));
    if (appImageHashes.get(packaged) !== expected) fail(`AppImage and linux-unpacked CUA hashes differ`);
  }
} finally {
  rmSync(appImageExtracted, { recursive: true, force: true });
}

console.log(
  `[verify-linux-package] OK\n- ${path.basename(appImage)}\n- ${path.basename(deb)}\n- ${path.basename(rpm)}`,
);
