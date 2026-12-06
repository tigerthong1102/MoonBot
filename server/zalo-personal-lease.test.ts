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
