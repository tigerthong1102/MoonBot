import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { it, expect } from "vitest";
import { hostTimeout } from "../../server/testing/host-timeout.ts";

it("runs the billing Worker, ledger and customer journeys with synthetic providers", () => {
  const cwd = fileURLToPath(new URL("../../", import.meta.url));
  const dir = join(cwd, "cloudflare", "billing-live");
  const files = readdirSync(dir).filter(f => f.endsWith(".test.mjs")).sort().map(f => join(dir, f));
  expect(files.length).toBeGreaterThan(0);
  const { PATH, HOME, TEMP, TMPDIR, SystemRoot } = process.env;
  const result = spawnSync(process.execPath, ["--test", "--test-concurrency=2", ...files], {
    cwd, encoding: "utf8", timeout: hostTimeout(90000),
    env: {
      PATH, HOME, TEMP, TMPDIR, SystemRoot,
      MONTHLY_TEST_WRANGLER: createRequire(import.meta.url).resolve("wrangler/package.json"),
      WRANGLER_SEND_METRICS: "false",
    },
  });
  const details = [result.error?.message, result.stdout, result.stderr].join("\n");
  expect(result.error, details).toBeUndefined();
  expect(result.status, details).toBe(0);
}, hostTimeout(95000));
