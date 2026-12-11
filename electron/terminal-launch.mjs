import { execFile, spawnSync } from "node:child_process";

function launch(executable, args, options, run = execFile) {
  return new Promise((resolve) => {
    let child;
    try {
      child = run(executable, args, options);
    } catch {
      resolve(false);
      return;
    }

    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      if (ok) child.unref?.();
      resolve(ok);
    };
    child.once("spawn", () => finish(true));
    child.once("error", () => finish(false));
  });
}

/** Installer text is deliberately not accepted, so renderer-controlled input never becomes a process argument. */
export async function openBlankTerminal(platform = process.platform, run = execFile) {
  if (platform === "darwin") {
    return launch(
      "osascript",
      ["-e", 'tell application "Terminal" to activate'],
      undefined,
      run,
    );
  }
  if (platform === "win32") {
    // Launched directly from the windowless app, PowerShell gets piped stdio and no visible window;
    // a hidden PowerShell hands the real one to Start-Process, which gets its own console.
    return launch(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", "Start-Process powershell.exe"],
      { windowsHide: true },
      run,
    );
  }
  if (platform === "linux") {
    for (const terminal of ["x-terminal-emulator", "gnome-terminal", "konsole", "xterm"]) {
      if (await launch(terminal, [], undefined, run)) return true;
    }
  }
  return false;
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
