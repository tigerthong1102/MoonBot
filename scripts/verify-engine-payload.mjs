// Release payloads may reference these engines. Operators provide their own installations.
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

function rejectRestrictedPath(file) {
  if (file.replaceAll("\\", "/").toLowerCase().split("/").includes("enterprise")) {
    throw new Error(`Restricted module in build: ${file}`);
  }
}

const packages = /^(?:@anthropic-ai\/claude-(?:agent-sdk|code)(?:-|$)|@cursor\/sdk(?:-|$))/i;
const packagePath = /(?:^|[\\/])(?:@cursor[\\/+]sdk(?:$|[-@\\/])|(?:@anthropic-ai[\\/+])?claude-(?:agent-sdk|code)(?:$|[-@\\/]))/i;

export function verifyEngineEntry(file, readManifest, isDirectory = false) {
  rejectRestrictedPath(file);
  const name = basename(file.replaceAll("\\", "/"));
  if (packagePath.test(file) || (!isDirectory && /^(?:claude|cursor-agent)(?:\.exe|\.cmd)?$/i.test(name))) {
    throw new Error(`External engine payload in distribution: ${file}`);
  }
  if (!isDirectory && name === "package.json" && packages.test(JSON.parse(readManifest()).name ?? "")) {
    throw new Error(`External engine package in distribution: ${file}`);
  }
}

export function verifyEngineModule(id) {
  const file = id.split("?")[0];
  rejectRestrictedPath(file);
  if (file.includes("node_modules/") || file.includes("node_modules\\")) {
    verifyEngineEntry(file, () => readFileSync(file, "utf8"));
  }
}

export const engineRendererGuard = {
  name: "external-engine-runtimes",
  apply: "build",
  moduleParsed(info) { verifyEngineModule(info.id); },
};

export function verifyEnginePayload(root) {
  const seen = new Set();
  function visit(file, entry) {
    const directory = statSync(file).isDirectory();
    verifyEngineEntry(entry, () => readFileSync(file, "utf8"), directory);
    if (!directory) return;
    const real = realpathSync(file);
    if (seen.has(real)) return;
    seen.add(real);
    for (const name of readdirSync(file)) visit(join(file, name), join(entry, name));
  }
  visit(root, ".");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  for (const directory of process.argv.slice(2)) verifyEnginePayload(directory);
}
