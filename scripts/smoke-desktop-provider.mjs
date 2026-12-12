// The packaged process must accept the same private operator SDK an end user could select.
// Hosted runners may put the checkout on a shared drive. Copy only the locked SDK closure.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, join } from "node:path";
import { assertPrivateAncestors } from "../server/provider-runtime/ownership.ts";
import pins from "../server/provider-runtime/pins.json" with { type: "json" };
import { qualifiedEntry, runtimes } from "../server/provider-runtime/runtime.ts";
import { CLAUDE_TREE_DIGEST, runtimeTreeDigest } from "../server/provider-runtime/tree-integrity.ts";

export function desktopSmokeClaudeSdk(root) {
  const spec = runtimes.claude;
  const stage = mkdtempSync(join(userInfo().homedir, ".startupbot-package-sdk-"));
  process.once("exit", () => rmSync(stage, { recursive: true, force: true, maxRetries: 3 }));
  assertPrivateAncestors(stage);
  const store = join(root, "node_modules", ".pnpm");
  const entries = readdirSync(store);
  for (const [destination, version] of pins.claude) {
    const name = destination.split("/node_modules/").at(-1);
    const key = name.replace("/", "+") + "@" + version;
    const entry = entries.find(dir => (dir === key || dir.startsWith(key + "_"))
      && existsSync(join(store, dir, "node_modules", name, "package.json")));
    assert(entry, `Install the frozen pnpm dependencies for ${name}@${version}`);
    cpSync(join(store, entry, "node_modules", name), join(stage, "node_modules", destination), {
      recursive: true, filter: source => basename(source) !== "node_modules",
    });
  }
  assert.equal(runtimeTreeDigest(stage), CLAUDE_TREE_DIGEST, "The private smoke SDK must match the qualified closure");
  const directory = join(stage, "node_modules", spec.name);
  assert(qualifiedEntry("claude", directory), "The private smoke SDK must pass operator discovery");
  return directory;
}
