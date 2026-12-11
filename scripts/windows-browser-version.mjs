import { win32 } from "node:path";

// Windows GUI browsers can remain running when invoked with --version.
export async function browserVersion(file, env, run, { desktop, platform = process.platform }) {
  if (!desktop || platform !== "win32") return run(file, ["--version"], env);
  const powershell = win32.join(env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = "$ErrorActionPreference = 'Stop'; $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($env:STARTUPBOT_SMOKE_BROWSER_FILE); [Console]::Write($info.ProductVersion)";
  const version = (await run(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
    ...env, STARTUPBOT_SMOKE_BROWSER_FILE: file,
  })).trim();
  if (!/^\d+\.\d+\.\d+(?:\.\d+)?(?:\s|$)/.test(version)) throw new Error("Windows browser executable has no numeric product version.");
  return version;
}
