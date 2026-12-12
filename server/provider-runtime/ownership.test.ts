import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { assertPrivateAncestors } from "./ownership.ts";

it.skipIf(process.platform !== "win32")("accepts a private SDK path and rejects newly granted write access on its ancestor", () => {
  const fixture = mkdtempSync(join(userInfo().homedir, ".startupbot-sdk-acl-"));
  try {
    const ancestor = join(fixture, "provider"), sdk = join(ancestor, "sdk");
    mkdirSync(sdk, { recursive: true });
    expect(() => assertPrivateAncestors(sdk)).not.toThrow();
    execFileSync(join(process.env.SystemRoot!, "System32", "icacls.exe"), [ancestor, "/grant", "*S-1-1-0:(W)"], { windowsHide: true });
    expect(() => assertPrivateAncestors(sdk)).toThrow(expect.objectContaining({ status: 23 }));
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}, 60_000);
