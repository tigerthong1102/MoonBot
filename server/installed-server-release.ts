import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { startupbotRelease } from "../shared/startupbot-release.ts";

/** Both the public cli.js wrapper and the dist-server entry belong to the same installation. */
export function installedServerRelease(script: string) {
  try {
    const dir = dirname(realpathSync(script));
    const root = basename(dir) === "dist-server" ? dirname(dir) : dir;
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const packageName = pkg.name;
    if (packageName !== "startupbot" && packageName !== "openmausbot") return null;
    if (pkg.bin?.[packageName] !== "cli.js" || pkg.repository?.url !== "https://github.com/tigerthong1102/MoonBot.git") return null;
    const release = startupbotRelease(pkg.version, packageName);
    return release ? { ...release, packageRoot: root, packageName: packageName as "startupbot" | "openmausbot" } : null;
  } catch { /* An unreadable installation cannot select an archive. */ }
  return null;
}

/** npm can update a named archive in the same global package slot even when the manifest name changes. */
export function globalNpmSlot(serverRoot: string) {
  const root = dirname(serverRoot);
  const slot = basename(root);
  const modules = dirname(root);
  const parent = dirname(modules);
  const windows = process.platform === "win32";
  if (basename(serverRoot) !== "dist-server" || basename(modules) !== "node_modules" ||
      (slot !== "openmausbot" && slot !== "startupbot") || (!windows && basename(parent) !== "lib")) return null;
  const installed = installedServerRelease(join(serverRoot, "openmausbot.js"));
  if (!installed || installed.packageRoot !== root) return null;
  const prefix = windows ? parent : dirname(parent);
  try {
    if (realpathSync(join(root, "cli.js")) !== join(root, "cli.js")) return null;
    if (windows) {
      const shim = readFileSync(join(prefix, slot + ".cmd"), "utf8");
      const target = `"%dp0%\\node_modules\\${slot}\\cli.js" %*`;
      if (!shim.split(/\r?\n/).some(line => line.trimEnd().toLowerCase().endsWith(target))) return null;
    } else if (realpathSync(join(prefix, "bin", slot)) !== join(root, "cli.js")) return null;
    return { prefix, slot };
  } catch { return null; }
}

/** npm records the source of an exec install next to its node_modules. A manifest
 * proves the fork and version but cannot tell a local build from a published archive. */
export function installedExecSource(script: string) {
  const release = installedServerRelease(script);
  if (!release) return null;
  const modules = dirname(release.packageRoot);
  const prefix = dirname(modules);
  if (basename(modules) === "node_modules" && basename(dirname(prefix)) === "_npx") {
    try {
      const lock = JSON.parse(readFileSync(join(prefix, "package-lock.json"), "utf8"));
      const entry = lock.packages?.[`node_modules/${release.packageName}`];
      if (entry?.version === release.version && entry.resolved === release.archiveUrl) {
        return { ...release, source: release.archiveUrl, published: true };
      }
    } catch { /* A local or older cache can still use its installed package. */ }
  }
  return { ...release, source: release.packageRoot, published: false };
}
