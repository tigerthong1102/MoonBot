import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

assert.equal(process.platform, "win32");
const log = message => writeSync(1, `[template-native] ${message}\n`);
if (process.argv[2] !== "--profile") {
  const home = mkdtempSync(join(tmpdir(), "startupbot-helper-profile-"));
  try {
    const env = {
      SystemRoot: process.env.SystemRoot, PATH: join(process.env.SystemRoot, "System32"),
      HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"),
    };
    for (const dir of [env.APPDATA, env.LOCALAPPDATA]) mkdirSync(dir, { recursive: true });
    childProcess.execFileSync(process.execPath, [fileURLToPath(import.meta.url), "--profile"], { env, stdio: "inherit", timeout: 120_000 });
  } finally { rmSync(home, { recursive: true, force: true, maxRetries: 3 }); }
} else {
  const exec = childProcess.execFileSync;
  let compiled;
  childProcess.execFileSync = (program, args, options) => {
    const compiling = basename(program).toLowerCase() === "powershell.exe";
    const operation = compiling ? "compile" : args[0];
    const started = performance.now();
    log(`${operation} started`);
    try {
      const result = exec(program, args, options);
      if (compiling) compiled = result;
      return result;
    } finally { log(`${operation} finished in ${Math.round(performance.now() - started)}ms`); }
  };
  syncBuiltinESMExports();
  const { withWindowsTeamDirectory, readWindowsTeamFiles } = await import("../server/host/team-files-windows.ts");
  const parent = process.env.USERPROFILE, parts = ["workspace", "templates"];
  mkdirSync(join(parent, ...parts), { recursive: true });
  writeFileSync(join(parent, ...parts, "bot.md"), "fixture");
  log(`Node ${process.version} ${process.arch}`);
  for (const phase of ["cold", "warm"]) {
    const started = performance.now();
    withWindowsTeamDirectory(parent, parts, path => {
      assert.equal(readWindowsTeamFiles(path, ["bot.md"], 32)[0].toString(), "fixture");
    });
    log(`${phase} pinned read ${Math.round(performance.now() - started)}ms`);
  }
  assert.equal(typeof compiled, "string");
  const powershell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const metadata = exec(powershell, ["-NoProfile", "-NonInteractive", "-Command", `
    $module = [Reflection.Assembly]::ReflectionOnlyLoadFrom([Console]::In.ReadToEnd()).ManifestModule
    $kind = [Reflection.PortableExecutableKinds]::NotAPortableExecutableImage
    $machine = [Reflection.ImageFileMachine]::I386
    $module.GetPEKind([ref]$kind, [ref]$machine)
    [Console]::Write("$machine $kind")
  `], { input: compiled, encoding: "utf8", windowsHide: true });
  log(`compiled helper: ${metadata}`);
}
