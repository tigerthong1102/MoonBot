// Desktop releases carry agent-browser. Chrome/Chromium belongs to the operator.
import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";

export const DESKTOP_BROWSER_SETUP = "Install Chrome or Chromium, or set OMB_CHROME_PATH to your browser executable, then reopen StartupBot.";

function executable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch { return false; }
}

export function desktopBrowserExecutable(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform, available = executable): string | null {
  const path = platform === "win32" ? win32 : posix;
  const named = env.OMB_CHROME_PATH?.trim() || env.AGENT_BROWSER_EXECUTABLE_PATH?.trim();
  if (named) return path.isAbsolute(named) && available(named) ? named : null;
  const candidates: string[] = [];
  if (platform === "darwin") {
    for (const root of ["/Applications", path.join(env.HOME || homedir(), "Applications")]) {
      for (const name of ["Google Chrome", "Chromium"]) candidates.push(path.join(root, name + ".app", "Contents/MacOS", name));
    }
  } else if (platform === "win32") {
    for (const root of [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA]) {
      if (!root) continue;
      candidates.push(path.join(root, "Google", "Chrome", "Application", "chrome.exe"), path.join(root, "Chromium", "Application", "chrome.exe"));
    }
  } else if (platform === "linux") candidates.push("/opt/google/chrome/chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome");
  const names = platform === "win32" ? ["chromium.exe", "chrome.exe"] : ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable"];
  for (const directory of (env.PATH || env.Path || "").split(path.delimiter).filter(directory => path.isAbsolute(directory))) {
    for (const name of names) candidates.push(path.join(directory, name));
  }
  const installed = candidates.find(available);
  if (installed) return installed;
  // Preserve an existing agent-browser installation when the operator has already provisioned its browser.
  const home = (platform === "win32" ? env.USERPROFILE : env.HOME) || homedir();
  const cache = path.join(home, ".agent-browser", "browsers");
  const executableName = platform === "win32" ? "chrome.exe" : platform === "darwin" ? "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" : "chrome";
  try {
    const releases = readdirSync(cache).filter(name => name.startsWith("chrome-")).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    return releases.map(name => path.join(cache, name, executableName)).find(available) ?? null;
  } catch { return null; }
}
