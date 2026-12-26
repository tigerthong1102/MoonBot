import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { registerSimulatorInspector } from "./local-simulator.mjs";
import { commandPath } from "./shell-path.mjs";

async function invoke(args, input) {
  const env = { ...process.env, PATH: await commandPath() };
  return new Promise((done, fail) => {
    const child = execFile("tmux", args, { windowsHide: true, env, timeout: 5000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) { fail(Object.assign(err, { stderr })); return; }
      done(stdout);
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

/** Use the same per-user socket as the installed StartupBot terminal CLI. No shell or user-supplied tmux options. */
export async function localTerminalPane(dataDir, action, target, input, run = invoke) {
  const socket = "startupbot-" + createHash("sha256").update(resolve(dataDir)).digest("hex").slice(0, 24);
  const cmd = (args, value) => run(["-f", "/dev/null", "-L", socket, ...args], value);
  let inventory;
  try { inventory = await cmd(["list-panes", "-a", "-F", "#{pid}/#{session_created}/#{pane_id}:#{session_name}"]); }
  catch (err) {
    if (action === "list" && (err.code === "ENOENT" || /no server running|No such file or directory/.test(err.stderr || ""))) return [];
    throw err;
  }
  const panes = inventory.trim().split("\n").flatMap(line => {
    const [id, name] = line.split(":");
    return /^\d+\/\d+\/%\d+$/.test(id) && /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(name ?? "") ? [{ id, name }] : [];
  });
  if (action === "list") return panes;
  const selected = panes.find(item => item.id === target);
  if (!selected) throw new Error("Terminal session ended.");
  const pane = selected.id.split("/").at(-1);
  if (action === "read") return cmd(["capture-pane", "-p", "-S", "-2000", "-t", pane]);
  const draft = action === "annotation";
  if ((!draft && action !== "send") || typeof input !== "string" || !input || input.length > 4096 || Array.from(input).some(char => { const code = char.codePointAt(0); return code < 32 || (code >= 127 && code <= 159); })) throw new Error("Enter one line of terminal input.");
  const verifyAgent = async () => {
    const state = await cmd(["display-message", "-p", "-t", pane,
      "#{pid}/#{session_created}/#{pane_id}:#{pane_current_command}:#{pane_in_mode}:#{pane_dead}:#{synchronize-panes}"]);
    const [identity, program, mode, dead, sync] = state.trim().split(":");
    if (identity !== selected.id || !["codex","claude","cursor-agent"].includes(program) ||
        mode !== "0" || dead !== "0" || !["0","off"].includes(sync)) throw new Error("Select a running local agent.");
  };
  if (draft) {
    if (!input.startsWith("StartupBot ") || /[\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(input)) throw new Error("Invalid annotation.");
    await verifyAgent();
  }
  const buffer = "startupbot-ui-" + randomUUID();
  await cmd(["load-buffer", "-b", buffer, "-"], draft ? input : input + "\r");
  try {
    if (draft) await verifyAgent();
    await cmd(["paste-buffer", ...(draft ? ["-p"] : []), "-d", "-b", buffer, "-t", pane]);
  } finally { await cmd(["delete-buffer", "-b", buffer]).catch(() => {}); }
}

export function registerLocalDeveloperPanes(ipc, guard, folder) {
  registerSimulatorInspector(ipc, guard, () => Boolean(folder()));
  registerLocalTerminalPane(ipc, guard, folder);
}

export function registerLocalTerminalPane(ipc, guard, folder) {
  ipc.handle("terminal:pane", guard("terminal:pane", (event, action, target, input) => {
    if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) throw new Error("Use the main desktop window.");
    const dataDir = folder();
    if (!dataDir || process.platform === "win32") throw new Error("Choose the local computer.");
    return localTerminalPane(dataDir, action, target, input);
  }));
}
