import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { browserVersion } from "./windows-browser-version.mjs";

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
  await expect(browserVersion(selected, env, run, { desktop: true, platform: "win32" })).resolves.toBe("158.0.8127.108");
  await expect(browserVersion(selected, env, async () => "", { desktop: true, platform: "win32" })).rejects.toThrow(/no numeric product version/);
});

it("executes the pinned Chromium headless shell version command on Windows", async () => {
  const shell = "D:\\browser-engine\\chrome\\chrome-headless-shell-win64\\chrome-headless-shell.exe";
  const env = { SystemRoot: "C:\\Windows" };
  const run = async (program, args, childEnv) => {
    expect(program).toBe(shell);
    expect(args).toEqual(["--version"]);
    expect(childEnv).toBe(env);
    return "Google Chrome for Testing 153.0.8010.47";
  };
  await expect(browserVersion(shell, env, run, { desktop: false, platform: "win32" }))
    .resolves.toBe("Google Chrome for Testing 153.0.8010.47");
});

it.skipIf(process.platform !== "win32")("reads a real Windows version resource and rejects an unversioned file", async () => {
  const run = async (exe, args, env) => (await promisify(execFile)(exe, args, { env, windowsHide: true, timeout: 15_000 })).stdout;
  const version = await browserVersion(process.execPath, process.env, run, { desktop: true });
  expect(version.split(".").slice(0, 3).join(".")).toBe(process.versions.node);
  const folder = mkdtempSync(join(tmpdir(), "browser-version-"));
  try {
    const file = join(folder, "unversioned fixture.exe");
    writeFileSync(file, "fixture");
    await expect(browserVersion(file, process.env, run, { desktop: true })).rejects.toThrow(/no numeric product version/);
  } finally { rmSync(folder, { recursive: true, force: true }); }
}, 35_000);
