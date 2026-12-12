// The packaged process must accept the same private operator SDK an end user could select.
// Hosted runners may put the checkout on a shared drive. Copy only the locked SDK closure.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { userInfo } from "node:os";
import { basename, join } from "node:path";
import { assertPrivateAncestors } from "../server/provider-runtime/ownership.ts";
import pins from "../server/provider-runtime/pins.json" with { type: "json" };
import { qualifiedEntry, runtimes } from "../server/provider-runtime/runtime.ts";
import { CLAUDE_TREE_DIGEST, runtimeTreeDigest } from "../server/provider-runtime/tree-integrity.ts";

function installedClosure(root) {
  const packages = new Map();
  const pinnedNames = new Set(pins.claude.map(([path]) => path.split("/node_modules/").at(-1)));
  function visit(directory) {
    const manifest = join(realpathSync(directory), "package.json");
    const { name, version, dependencies, optionalDependencies, peerDependencies } = JSON.parse(readFileSync(manifest, "utf8"));
    const key = name + "@" + version;
    if (packages.has(key)) return;
    packages.set(key, realpathSync(directory));
    const resolver = createRequire(manifest);
    for (const child of Object.keys({ ...dependencies, ...optionalDependencies, ...peerDependencies })) {
      if (!pinnedNames.has(child)) continue;
      const source = resolver.resolve.paths(child)?.map(dir => join(dir, child)).find(dir => existsSync(join(dir, "package.json")));
      if (source) visit(source);
    }
  }
  visit(join(root, "node_modules", runtimes.claude.name));
  return packages;
}

export function desktopSmokeClaudeSdk(root) {
  const spec = runtimes.claude;
  const stage = mkdtempSync(join(userInfo().homedir, ".startupbot-package-sdk-"));
  process.once("exit", () => rmSync(stage, { recursive: true, force: true, maxRetries: 3 }));
  assertPrivateAncestors(stage);
  const packages = installedClosure(root);
  for (const [destination, version] of pins.claude) {
    const name = destination.split("/node_modules/").at(-1);
    const source = packages.get(name + "@" + version);
    assert(source, `Install the frozen pnpm dependencies for ${name}@${version}`);
    cpSync(source, join(stage, "node_modules", destination), {
      recursive: true, filter: source => basename(source) !== "node_modules",
    });
  }
  assert.equal(runtimeTreeDigest(stage), CLAUDE_TREE_DIGEST, "The private smoke SDK must match the qualified closure");
  const directory = join(stage, "node_modules", spec.name);
  assert(qualifiedEntry("claude", directory), "The private smoke SDK must pass operator discovery");
  return directory;
}
