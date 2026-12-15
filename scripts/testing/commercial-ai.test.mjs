import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { it, expect } from "vitest";
import { hostTimeout } from "../../server/testing/host-timeout.ts";

const cwd = fileURLToPath(new URL("../../apps/ai-pilot/commercial/", import.meta.url));
const files = readdirSync(cwd).filter((file) => file.endsWith(".test.mjs")).sort();
const batchCount = Math.ceil(files.length / 8);

it("discovers the commercial AI financial and account fixtures", () => {
  expect(files.length).toBeGreaterThanOrEqual(6);
});

for (let group = 0; group < batchCount; group++) {
  const batch = files.filter((_, index) => index % batchCount === group);
  it(`runs commercial fixtures without service credentials (group ${group + 1}, ${batch[0]})`, () => {
    const result = spawnSync(process.execPath, ["--test", ...batch], {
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
    const details = [batch.join(", "), result.error?.message, result.stdout, result.stderr].join("\n");
    expect(result.error, details).toBeUndefined();
    expect(result.status, details).toBe(0);
  }, hostTimeout(50_000));
}
