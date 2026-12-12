import { execFile, spawn } from "node:child_process";
import { homedir } from "node:os";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { nvmBinDirs, terminalLaunch } from "../shared/provider-terminal.mjs";
import { posix, win32 } from "node:path";

const commands = new Map([
  ["open", "claude"], ["login", "claude auth login"], ["status", "claude auth status --text"], ["logout", "claude auth logout"],
]);

function privateHomePath(path, home, file = false) {
  if (path !== home && !path.startsWith(home + "/")) return false;
  try {
    let current = path;
    while (true) {
      const stat = lstatSync(current);
      if (stat.uid !== process.getuid() && stat.uid !== 0) return false;
      if ((stat.mode & 0o022) || stat.isSymbolicLink()) return false;
      const expectFile = current === path && file;
      if (expectFile ? !stat.isFile() : !stat.isDirectory()) return false;
      if (current === home) break;
      current = posix.dirname(current);
    }
    return true;
  } catch { return false; }
}

function configuredNpmBin(home) {
  const config = posix.join(home, ".npmrc");
  if (!privateHomePath(config, home, true) || lstatSync(config).size > 64 * 1024) return [];
  const match = /^\s*prefix\s*=\s*(.+?)\s*$/m.exec(readFileSync(config, "utf8"));
  if (!match) return [];
  const prefix = match[1].replace(/^["'](.*)["']$/, "$1").replace(/^(?:~|\$\{HOME\})(?=\/)/, home);
  return posix.isAbsolute(prefix) ? [posix.resolve(prefix, "bin")] : [];
}

export function linuxClaudeTerminalPath(home) {
  const system = ["/usr/local/bin", "/usr/bin", "/bin"];
  try {
    const base = realpathSync(home);
    const userBins = [".local/bin", ".claude/local", ".npm-global/bin", ".volta/bin", ".asdf/shims", ".local/share/mise/shims", ".bun/bin", "bin"];
    const dirs = [...userBins.map(dir => posix.join(base, dir)), ...nvmBinDirs(base), ...configuredNpmBin(base)];
    return [...new Set([...system, ...dirs.filter(dir => {
      if (!privateHomePath(dir, base)) return false;
      const cli = posix.join(dir, "claude");
      return !existsSync(cli) || privateHomePath(realpathSync(cli), base, true);
    })])].join(":");
  } catch { return system.join(":"); }
}

function terminalEnvironment(source) {
  const env = {};
  for (const key of ["HOME", "USER", "LOGNAME", "USERPROFILE", "SystemRoot", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "LANG"]) {
    if (source[key]) env[key] = source[key];
  }
  return env;
}

export function readClaudeTerminalAccount(run = execFile, platform = process.platform, home = homedir(), source = process.env) {
  const env = terminalEnvironment(source);
  const windows = platform === "win32";
  const path = windows ? win32 : posix;
  const dirs = windows ? [path.join(home, ".local", "bin")]
    : platform === "linux" ? linuxClaudeTerminalPath(home).split(":")
    : [path.join(home, ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];
  const cli = dirs.map(dir => path.join(dir, windows ? "claude.exe" : "claude")).find(existsSync);
  if (!cli) return Promise.resolve(null);
  env.PATH = windows ? source.Path ?? source.PATH : dirs.join(":");
  return new Promise(resolve => {
    run(cli, ["auth", "status", "--json"], { cwd: home, env, windowsHide: true, timeout: 8000, maxBuffer: 65536 }, (error, stdout) => {
      if (error?.killed || error?.signal) return resolve(null);
      try {
        const status = JSON.parse(stdout);
        if (status?.loggedIn === false) return resolve({ authenticated: false });
        if (error || status?.loggedIn !== true) return resolve(null);
        if (status.authMethod === "api_key") return resolve({ authenticated: true, method: "api-key" });
        const email = typeof status.email === "string" && status.email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(status.email)
          && !/[\p{Cc}\p{Cf}]/u.test(status.email) ? status.email : undefined;
        const plan = typeof status.subscriptionType === "string" && /^(free|pro|max|ultra|team|enterprise)$/i.test(status.subscriptionType)
          ? status.subscriptionType : undefined;
        resolve({ authenticated: true, ...(email && { email }), ...(plan && { plan }) });
      } catch { resolve(null); }
    });
  });
}

// Terminal owns the session. Renderer input selects a fixed command and never becomes shell text.
export async function openClaudeTerminal(action, platform = process.platform, start = spawn, source = process.env) {
  const command = commands.get(action);
  if (!command) return false;
  const env = terminalEnvironment(source);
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
  else if (platform === "linux") env.PATH = linuxClaudeTerminalPath(cwd);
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

export function registerClaudeTerminal(ipcMain, localOnly, allowed) {
  ipcMain.handle("engine:claude-native-account", localOnly("engine:claude-native-account", async event => {
    if (!allowed(event)) return null;
    const account = await readClaudeTerminalAccount();
    return allowed(event) ? account : null;
  }));
  ipcMain.handle("engine:claude-native-terminal", localOnly("engine:claude-native-terminal", (event, action) =>
    allowed(event) && openClaudeTerminal(action)));
}
