import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { it, expect } from "vitest";
import { hostTimeout } from "../../server/testing/host-timeout.ts";

it("commercial AI financial and account fixtures pass without service credentials", () => {
  const cwd = fileURLToPath(new URL("../../apps/ai-pilot/commercial/", import.meta.url));
  const files = readdirSync(cwd).filter((file) => file.endsWith(".test.mjs"));
  expect(files.length).toBeGreaterThanOrEqual(6);
  const result = spawnSync(process.execPath, ["--test", ...files], {
    encoding: "utf8",
    cwd,
    timeout: hostTimeout(45_000),
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TEMP: process.env.TEMP,
      TMPDIR: process.env.TMPDIR,
      SystemRoot: process.env.SystemRoot,
    },
  });
  if (result.error) throw result.error;
  expect(result.status, [result.stdout, result.stderr].join("\n")).toBe(0);
}, hostTimeout(50_000));
