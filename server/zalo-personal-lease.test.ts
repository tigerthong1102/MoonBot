import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { acquireZaloPersonalLease } from "./zalo-personal-lease.ts";

it.skipIf(process.platform === "win32")("permits only one listener per account and releases the lock", () => {
  const home = mkdtempSync(join(tmpdir(), "startupbot-personal-lease-"));
  try {
    const first = acquireZaloPersonalLease(home, "123");
    expect(() => acquireZaloPersonalLease(home, "123")).toThrow("listener-conflict");
    const other = acquireZaloPersonalLease(home, "456"); other(); first();
    const next = acquireZaloPersonalLease(home, "123"); next();
  } finally { rmSync(home, { recursive: true, force: true }); }
});


it.skipIf(process.platform === "win32")("holds the account lease against another process until release", () => {
  const home = mkdtempSync(join(tmpdir(), "startupbot-personal-multiprocess-"));
  const moduleUrl = pathToFileURL(join(process.cwd(), "server/zalo-personal-lease.ts")).href;
  const probe = () => spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e",
    `import { acquireZaloPersonalLease } from ${JSON.stringify(moduleUrl)}; try { const release = acquireZaloPersonalLease(process.argv[1], "123"); release(); process.exit(0); } catch { process.exit(2); }`, home], { encoding: "utf8" });
  try {
    const release = acquireZaloPersonalLease(home, "123");
    try {
      expect(probe().status).toBe(2);
      expect(() => acquireZaloPersonalLease(home, "123")).toThrow("listener-conflict");
      expect(probe().status).toBe(2);
    } finally { release(); release(); }
    expect(probe().status).toBe(0);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
