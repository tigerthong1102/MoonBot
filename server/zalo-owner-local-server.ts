import { execFile, spawn } from "node:child_process";
import { createServer } from "node:net";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
let claimed = false;

export async function startZaloLocalServer(signal: AbortSignal) {
  if (claimed) throw new Error("local-server-busy");
  claimed = true;
  let started = false;
  try {
    signal.throwIfAborted();
    const help = await exec("ollama", ["serve", "--help"], { timeout: 5000, maxBuffer: 65_536, signal });
    if (!help.stdout.includes("OLLAMA_NO_CLOUD") || !help.stdout.includes("OLLAMA_NOPRUNE")) throw new Error("local-only-unavailable");
    const reservation = createServer();
    await new Promise<void>((resolve, reject) => {
      reservation.once("error", reject);
      reservation.listen(0, "127.0.0.1", resolve);
    });
    const address = reservation.address();
    if (!address || typeof address === "string") { reservation.close(); throw new Error("local-only-unavailable"); }
    await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
    signal.throwIfAborted();
    const endpoint = `127.0.0.1:${address.port}`;
    const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
    const supervisor = fileURLToPath(new URL(`./zalo-owner-ollama-supervisor.${extension}`, import.meta.url));
    const child = spawn(process.execPath, ["--experimental-strip-types", supervisor], { env: { ...process.env,
      ELECTRON_RUN_AS_NODE: "1", OLLAMA_HOST: endpoint, OLLAMA_NO_CLOUD: "1", OLLAMA_NOPRUNE: "1",
      OLLAMA_KEEP_ALIVE: "0", OLLAMA_DEBUG: "0", OLLAMA_DEBUG_LOG_REQUESTS: "0" },
      stdio: ["pipe", "ignore", "pipe"] });
    started = true;
    let isClosed = false;
    const closed = new Promise<void>(resolve => child.once("close", () => { isClosed = true; claimed = false; resolve(); }));
    const wait = async (duration: number) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([closed, new Promise<void>(resolve => { timer = setTimeout(resolve, duration); })]);
      if (timer) clearTimeout(timer);
    };
    const stop = async () => {
      if (isClosed) return;
      child.stdin.end();
      await wait(4000);
      if (!isClosed) { child.kill("SIGKILL"); await wait(2000); }
    };
    try {
      await new Promise<void>((resolve, reject) => {
        let output = "";
        const deadline = setTimeout(() => done(new Error("local-only-unavailable")), 15_000);
        const aborted = () => done(new Error("cancelled"));
        const exited = () => done(new Error("local-only-unavailable"));
        const errored = () => done(new Error("local-only-unavailable"));
        const data = (chunk: Buffer) => {
          output += chunk.toString("utf8");
          if (output.length > 65_536) return done(new Error("local-only-unavailable"));
          if (output.includes(`Listening on ${endpoint}`)) done();
        };
        function done(error?: Error) {
          clearTimeout(deadline);
          signal.removeEventListener("abort", aborted);
          child.off("exit", exited); child.off("error", errored); child.stderr.off("data", data);
          if (error) reject(error); else resolve();
        }
        signal.addEventListener("abort", aborted, { once: true });
        child.once("exit", exited); child.once("error", errored); child.stderr.on("data", data);
        if (signal.aborted) aborted();
      });
      if (signal.aborted || child.exitCode !== null || child.signalCode !== null) throw new Error("local-only-unavailable");
      child.stderr.resume();
      return { url: `http://${endpoint}/api/generate`, close: stop };
    } catch (error) { await stop(); throw error; }
  } catch (error) {
    if (!started) claimed = false;
    throw error;
  }
}
