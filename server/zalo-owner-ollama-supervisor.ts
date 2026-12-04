import { spawn } from "node:child_process";
import { removeZaloLocalDirectory } from "./zalo-owner-local-cleanup.ts";

const runner = process.env.ZALO_LOCAL_RUNNER, model = process.env.ZALO_LOCAL_MODEL;
const socket = process.env.ZALO_LOCAL_SOCKET, dir = process.env.ZALO_LOCAL_DIR;
if (!runner || !model || !socket || !dir) process.exit(1);
const child = spawn(runner, ["--model", model, "--host", socket, "--ctx-size", "4096", "--no-context-shift", "--no-webui"],
  { env: { PATH: "/usr/bin:/bin", HOME: process.env.HOME }, stdio: "ignore" });
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 2000);
  timer.unref();
}
process.stdin.on("end", stop);
process.stdin.on("error", stop);
process.stdin.resume();
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
child.once("error", () => process.exit(1));
child.once("close", code => { removeZaloLocalDirectory(dir); process.exit(code ?? 1); });
