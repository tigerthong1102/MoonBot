import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

it("loads the pinned personal Zalo SDK through Node's native ESM loader", () => {
  expect(() => execFileSync(process.execPath, ["--input-type=module", "-e", "await import('zca-js')"], {
    cwd: process.cwd(), stdio: "pipe", timeout: 20_000,
  })).not.toThrow();
});
