import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { windowsBrowserVersion } from "./windows-browser-version.mjs";

it("reads the selected browser's product version without interpreting its path as PowerShell", async () => {
  const selected = "D:\\Browser Builds\\Dũng's Chrome\\chrome.exe";
  const env = { SystemRoot: "C:\\Windows" };
  const run = async (exe, args, childEnv) => {
    expect(exe).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(args.join(" ")).not.toContain(selected);
    expect(args.at(-1)).toContain("$env:STARTUPBOT_SMOKE_BROWSER_FILE");
    expect(childEnv.STARTUPBOT_SMOKE_BROWSER_FILE).toBe(selected);
    return "158.0.8127.108\r\n";
  };
  await expect(windowsBrowserVersion(selected, env, run)).resolves.toBe("158.0.8127.108");
  await expect(windowsBrowserVersion(selected, env, async () => "")).rejects.toThrow(/no numeric product version/);
});

it.skipIf(process.platform !== "win32")("reads a real Windows version resource and rejects an unversioned file", async () => {
  const run = async (exe, args, env) => (await promisify(execFile)(exe, args, { env, windowsHide: true, timeout: 15_000 })).stdout;
  const version = await windowsBrowserVersion(process.execPath, process.env, run);
  expect(version.split(".").slice(0, 3).join(".")).toBe(process.versions.node);
  const folder = mkdtempSync(join(tmpdir(), "browser-version-"));
  try {
    const file = join(folder, "unversioned fixture.exe");
    writeFileSync(file, "fixture");
    await expect(windowsBrowserVersion(file, process.env, run)).rejects.toThrow(/no numeric product version/);
  } finally { rmSync(folder, { recursive: true, force: true }); }
}, 35_000);
