import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const lease = "electron/data-dir-lease-windows.node-test.mjs";

export function electronBatches(platform, files) {
  if (!files.length) throw new Error("No Electron tests discovered");
  if (platform !== "win32") return [files];
  if (!files.includes(lease)) throw new Error("Windows process identity test missing");
  const rest = files.filter(file => file !== lease);
  return rest.length ? [[lease], rest] : [[lease]];
}

export function runElectronTests(platform, files, run) {
  let failed = false;
  for (const batch of electronBatches(platform, files)) {
    const result = run(batch);
    if (result.error) throw result.error;
    if (result.status !== 0) failed = true;
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = readdirSync("electron").filter(name => name.endsWith(".node-test.mjs")).map(name => "electron/" + name);
  process.exitCode = runElectronTests(process.platform, files, batch =>
    spawnSync(process.execPath, ["--test", ...batch], { stdio: "inherit" }));
}
