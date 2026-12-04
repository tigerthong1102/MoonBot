import { spawn } from "node:child_process";

const child = spawn("ollama", ["serve"], { env: process.env, stdio: ["ignore", "ignore", "pipe"] });
child.stderr.pipe(process.stderr);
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
process.stderr.on("error", stop);
process.stdin.resume();
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
child.once("error", () => process.exit(1));
child.once("close", code => process.exit(code ?? 1));
