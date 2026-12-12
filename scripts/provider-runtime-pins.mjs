// The installer only accepts archive integrity values from the qualified workspace lock.
import { readFileSync, writeFileSync } from "node:fs";
import { parse } from "yaml";

const lock = parse(readFileSync(new URL("../pnpm-lock.yaml", import.meta.url), "utf8"));
const pins = {};
for (const [provider, name] of Object.entries({ claude: "@anthropic-ai/claude-agent-sdk" })) {
  const spec = lock.importers["."].devDependencies[name].version;
  const rootVersions = new Map();
  const archives = new Map();
  function visit(name, version, parent = "") {
    const id = name + "@" + version;
    const plainVersion = version.split("(")[0];
    const nested = rootVersions.has(name) && rootVersions.get(name) !== plainVersion;
    const path = nested ? parent + "/node_modules/" + name : name;
    if (archives.has(path)) return;
    if (!nested) rootVersions.set(name, plainVersion);
    const metadata = lock.packages[name + "@" + plainVersion];
    const integrity = metadata.resolution.integrity;
    if (!/^sha512-[A-Za-z0-9+/]+=*$/.test(integrity)) throw new Error("Missing archive integrity for " + name);
    archives.set(path, [path, plainVersion, integrity]);
    const { dependencies, optionalDependencies } = lock.snapshots[id];
    for (const [child, version] of Object.entries({ ...dependencies, ...optionalDependencies })) visit(child, version, path);
  }
  visit(name, spec);
  pins[provider] = [...archives.values()];
}

const json = JSON.stringify(pins, null, 2).replace(/\[\n      ("[^"\n]+"),\n      ("[^"\n]+"),\n      ("[^"\n]+")\n    \]/g, "[$1, $2, $3]") + "\n";
const file = new URL("../server/provider-runtime/pins.json", import.meta.url);
if (process.argv.includes("--check")) {
  if (json !== readFileSync(file, "utf8")) throw new Error("Provider runtime pins differ from pnpm-lock.yaml");
} else writeFileSync(file, json);
