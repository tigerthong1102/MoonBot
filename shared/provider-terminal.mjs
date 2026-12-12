import { spawnSync } from "node:child_process";

import { readdirSync } from "node:fs";
import { join } from "node:path";

export function nvmBinDirs(home) {
  try {
    const base = join(home, ".nvm", "versions", "node");
    return readdirSync(base)
      .filter((v) => v.startsWith("v"))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map((v) => join(base, v, "bin"));
  } catch {
    return [];
  }
}

/** The command that opens this computer's own terminal running `command`, for this platform; null where none is found. */
export function terminalLaunch(command, platform = process.platform, has = onPath) {
  if (platform === "darwin") {
    const script = `tell application "Terminal"\nactivate\ndo script ${JSON.stringify(command)}\nend tell`;
    return { command: "osascript", args: ["-e", script] };
  }
  if (platform === "win32") {
    // An encoded command carries the PowerShell line with no second layer of quoting.
    const encoded = Buffer.from(command, "utf16le").toString("base64");
    return { command: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-Command", `Start-Process powershell.exe -ArgumentList '-NoExit','-EncodedCommand','${encoded}'`] };
  }
  const shell = ["sh", "-c", `${command}; exec "\${SHELL:-sh}"`];
  for (const [program, flag] of [["x-terminal-emulator", "-e"], ["gnome-terminal", "--"], ["konsole", "-e"], ["xfce4-terminal", "-x"], ["xterm", "-e"]]) {
    if (has(program)) return { command: program, args: [flag, ...shell] };
  }
  return null;
}

function onPath(program) {
  return spawnSync("sh", ["-c", `command -v ${program}`], { stdio: "ignore", windowsHide: true }).status === 0;
}
