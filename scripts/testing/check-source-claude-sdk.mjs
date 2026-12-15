import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const store = process.argv[2];
assert(store, "Pass the private pnpm virtual store");
const home = mkdtempSync(join(tmpdir(), "startupbot-claude-sdk-test-"));
try {
  const probe = `
    import assert from "node:assert/strict";
    import { realpathSync } from "node:fs";
    import { isAbsolute, relative, sep } from "node:path";
    import { claudeSdkEntry, loadClaudeSdk } from "./server/drivers/claude-sdk.ts";
    // The loader deliberately returns undefined on ACL errors. Check the store
    // separately so setup failures surface without priming the SDK path cache.
    if (process.platform === "win32") {
      const { assertPrivateAncestors } = await import("./server/provider-runtime/ownership.ts");
      assertPrivateAncestors(process.argv[1]);
    }
    const entry = claudeSdkEntry();
    assert(entry, "The source server must qualify the locked Claude SDK from its fake home");
    const child = relative(realpathSync(process.argv[1]), entry);
    assert(child && child !== ".." && !child.startsWith(".." + sep) && !isAbsolute(child), "The resolved SDK must be inside the private virtual store");
    const sdk = await loadClaudeSdk();
    if (typeof sdk.query !== "function") throw new Error("Missing Claude SDK query interface");
  `;
  const env = { HOME: home, USERPROFILE: home };
  if (process.platform === "win32") {
    assert(process.env.SystemRoot);
    env.SystemRoot = process.env.SystemRoot;
  }
  execFileSync(process.execPath, ["--input-type=module", "-e", probe, store], { env, stdio: "inherit" });
} finally {
  rmSync(home, { recursive: true, force: true });
}
