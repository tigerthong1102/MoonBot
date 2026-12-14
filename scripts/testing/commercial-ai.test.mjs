import { commercialTest } from "../ci-discovery.mjs";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { it, expect } from "vitest";

it("commercial AI financial and account fixtures pass without service credentials", () => {
  const cwd = fileURLToPath(new URL("../../apps/ai-pilot/commercial/", import.meta.url));
  const files = readdirSync(cwd, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && commercialTest(entry.name))
    .map(entry => join(entry.parentPath, entry.name)).sort();
  expect(files.length).toBeGreaterThanOrEqual(6);
  execFileSync(process.execPath, ["--test", ...files], {
    cwd,
    timeout: 45000,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TEMP: process.env.TEMP,
      TMPDIR: process.env.TMPDIR,
      SystemRoot: process.env.SystemRoot,
    },
  });
}, 50000);
