import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { startupbotRelease } from "../shared/startupbot-release.ts";

/** Both the public cli.js wrapper and the dist-server entry belong to the same installation. */
export function installedServerRelease(script: string) {
  try {
    const dir = dirname(realpathSync(script));
    const root = basename(dir) === "dist-server" ? dirname(dir) : dir;
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    if (pkg.name === "openmausbot" && pkg.bin?.openmausbot === "cli.js" && pkg.repository?.url === "https://github.com/tigerthong1102/MoonBot.git") return startupbotRelease(pkg.version);
  } catch { /* An unreadable installation cannot select an archive. */ }
  return null;
}
