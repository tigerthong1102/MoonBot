import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { existsSync } from "node:fs";
import { nvmBinDirs, terminalLaunch } from "../shared/provider-terminal.mjs";
import { posix, win32 } from "node:path";

const commands = new Map([
  ["open", "claude"], ["login", "claude auth login"], ["status", "claude auth status --text"], ["logout", "claude auth logout"],
]);

export function linuxClaudeTerminalPath(home, inherited = "") {
  const userBins = [".local/bin", ".claude/local", ".npm-global/bin", ".volta/bin", ".asdf/shims", ".local/share/mise/shims", ".bun/bin", "bin"];
  const launchPath = inherited.split(":").filter(dir => posix.isAbsolute(dir) && !dir.split("/").includes("node_modules"));
  return [...new Set(["/usr/local/bin", "/usr/bin", "/bin", ...userBins.map(dir => posix.join(home, dir)), ...launchPath, ...nvmBinDirs(home)])].join(":");
}

// Terminal owns the session. Renderer input selects a fixed command and never becomes shell text.
export async function openClaudeTerminal(action, platform = process.platform, start = spawn, source = process.env) {
  const command = commands.get(action);
  if (!command) return false;
  const env = {};
  for (const key of ["HOME", "USER", "LOGNAME", "USERPROFILE", "SystemRoot", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "LANG"]) {
    if (source[key]) env[key] = source[key];
  }
  const cwd = homedir();
  if (!["win32", "darwin", "linux"].includes(platform)) return false;
  const windows = platform === "win32";
  if (windows && (!env.SystemRoot || !win32.isAbsolute(env.SystemRoot))) return false;
  const line = windows ? "Set-Location -LiteralPath $HOME; " + command : "cd ~ && " + command;
  const launch = terminalLaunch(line, platform, (terminal) => existsSync("/usr/bin/" + terminal));
  if (!launch) return false;
  const exe = windows
    ? win32.join(env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", launch.command)
    : "/usr/bin/" + launch.command;
  if (windows) env.Path = source.Path ?? source.PATH;
  else if (platform === "linux") env.PATH = linuxClaudeTerminalPath(cwd, source.PATH);
  else env.PATH = cwd + "/.local/bin:/usr/local/bin:/usr/bin:/bin";
  return new Promise((resolve) => {
    try {
      const child = start(exe, launch.args, { env, cwd, stdio: "ignore", windowsHide: true, detached: platform === "linux" });
      child.once("error", () => resolve(false));
      if (platform === "linux") child.once("spawn", () => { child.unref(); resolve(true); });
      else child.once("exit", (code) => resolve(code === 0));
    } catch { resolve(false); }
  });
}
