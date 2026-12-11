import { spawn } from "node:child_process";
import { removeZaloLocalDirectory } from "./zalo-owner-local-cleanup.ts";

const runner = process.env.ZALO_LOCAL_RUNNER, model = process.env.ZALO_LOCAL_MODEL;
const socket = process.env.ZALO_LOCAL_SOCKET, dir = process.env.ZALO_LOCAL_DIR;
if (!runner || !model || !socket || !dir) process.exit(1);
const cleanupDir = dir;
const child = spawn(runner, ["--model", model, "--host", socket, "--ctx-size", "4096", "--no-context-shift", "--no-webui",
  ...(process.env.ZALO_LOCAL_TEMPLATE ? ["--jinja", "--chat-template", process.env.ZALO_LOCAL_TEMPLATE] : [])],
  { windowsHide: true, env: { PATH: "/usr/bin:/bin", HOME: process.env.HOME }, stdio: "ignore" });
let stopping = false;
let childClosed = false;
let result = 1;
function finish() {
  if (!stopping || !childClosed) return;
  removeZaloLocalDirectory(cleanupDir);
  process.exit(result);
}
function stop() {
  if (stopping) return;
  stopping = true;
  if (childClosed) return finish();
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 2000);
  timer.unref();
}
process.stdin.on("end", stop);
process.stdin.on("error", stop);
process.stderr.on("error", () => {});
process.stdin.resume();
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
child.once("error", () => { result = 1; });
child.once("close", code => { childClosed = true; result = code ?? 1; process.stderr.write("runner-exited\n"); finish(); });
