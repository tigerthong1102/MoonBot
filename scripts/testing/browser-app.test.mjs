import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { it, expect } from "vitest";
import { hostTimeout } from "../../server/testing/host-timeout.ts";

it("runs browser app fixtures without service credentials", () => {
  const cwd = fileURLToPath(new URL("../../", import.meta.url));
  const dir = join(cwd, "cloudflare", "browser-app");
  const files = readdirSync(dir).filter(f => f.endsWith(".test.mjs")).map(f => join(dir, f));
  expect(files.length).toBeGreaterThan(0);
  const { PATH, HOME, TEMP, TMPDIR, SystemRoot } = process.env;
  const result = spawnSync(process.execPath, ["--test", "--test-concurrency=2", ...files], {
    cwd, encoding: "utf8", timeout: hostTimeout(45000), env: { PATH, HOME, TEMP, TMPDIR, SystemRoot },
  });
  const details = [result.error?.message, result.stdout, result.stderr].join("\n");
  expect(result.error, details).toBeUndefined();
  expect(result.status, details).toBe(0);
}, hostTimeout(50000));
