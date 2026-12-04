import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { startZaloLocalServer } from "./zalo-owner-local-server.ts";

afterEach(() => vi.unstubAllEnvs());

it.skipIf(process.platform === "win32")("starts its own loopback process with cloud and model pruning disabled", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zalo-local-process-"));
  const executable = join(dir, "ollama"), output = join(dir, "environment");
  writeFileSync(executable, `#!/bin/sh
if [ "$2" = "--help" ]; then echo 'OLLAMA_NO_CLOUD OLLAMA_NOPRUNE'; exit 0; fi
printf '%s %s %s %s %s' "$OLLAMA_NO_CLOUD" "$OLLAMA_NOPRUNE" "$OLLAMA_DEBUG" "$OLLAMA_DEBUG_LOG_REQUESTS" "$OLLAMA_HOST" > "$ZALO_TEST_ENV_OUT"
echo "Listening on $OLLAMA_HOST" >&2
exec /bin/sleep 30
`);
  chmodSync(executable, 0o700);
  vi.stubEnv("PATH", dir);
  vi.stubEnv("ZALO_TEST_ENV_OUT", output);
  vi.stubEnv("OLLAMA_NO_CLOUD", "0");
  vi.stubEnv("OLLAMA_NOPRUNE", "0");
  vi.stubEnv("OLLAMA_DEBUG", "1");
  vi.stubEnv("OLLAMA_DEBUG_LOG_REQUESTS", "1");
  let server: Awaited<ReturnType<typeof startZaloLocalServer>> | undefined;
  try {
    server = await startZaloLocalServer(new AbortController().signal);
    const endpoint = new URL(server.url);
    expect(endpoint.hostname).toBe("127.0.0.1");
    expect(readFileSync(output, "utf8")).toBe(`1 1 0 0 127.0.0.1:${endpoint.port}`);
  } finally { await server?.close(); rmSync(dir, { recursive: true, force: true }); }
});

it.skipIf(process.platform === "win32")("waits for an unresponsive server to terminate before allowing another", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zalo-local-stop-"));
  const executable = join(dir, "ollama");
  writeFileSync(executable, `#!/bin/sh
if [ "$2" = "--help" ]; then echo 'OLLAMA_NO_CLOUD OLLAMA_NOPRUNE'; exit 0; fi
trap '' TERM
echo "Listening on $OLLAMA_HOST" >&2
exec /bin/sleep 30
`);
  chmodSync(executable, 0o700);
  vi.stubEnv("PATH", dir);
  let server: Awaited<ReturnType<typeof startZaloLocalServer>> | undefined;
  try {
    server = await startZaloLocalServer(new AbortController().signal);
    await expect(startZaloLocalServer(new AbortController().signal)).rejects.toThrow("local-server-busy");
    const started = Date.now();
    await server.close();
    expect(Date.now() - started).toBeGreaterThanOrEqual(1800);
    server = await startZaloLocalServer(new AbortController().signal);
  } finally { await server?.close(); rmSync(dir, { recursive: true, force: true }); }
}, 10_000);

it.skipIf(process.platform === "win32")("stops the isolated server after its owner process is killed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zalo-local-parent-")), executable = join(dir, "ollama"), pidFile = join(dir, "pid");
  writeFileSync(executable, `#!/bin/sh
if [ "$2" = "--help" ]; then echo 'OLLAMA_NO_CLOUD OLLAMA_NOPRUNE'; exit 0; fi
trap '' TERM
echo $$ > "$ZALO_TEST_PID"
echo "Listening on $OLLAMA_HOST" >&2
exec /bin/sleep 30
`);
  chmodSync(executable, 0o700);
  const moduleUrl = pathToFileURL(join(process.cwd(), "server", "zalo-owner-local-server.ts")).href;
  const script = `import { startZaloLocalServer } from ${JSON.stringify(moduleUrl)}; await startZaloLocalServer(new AbortController().signal); console.log('ready'); setInterval(() => {}, 1000);`;
  const parent = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script], {
    env: { ...process.env, PATH: dir, ZALO_TEST_PID: pidFile }, stdio: ["ignore", "pipe", "ignore"],
  });
  let pid = 0;
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("parent-not-ready")), 10_000);
      parent.stdout.once("data", () => { clearTimeout(timeout); resolve(); });
      parent.once("exit", () => { clearTimeout(timeout); reject(new Error("parent-exited")); });
    });
    pid = Number(readFileSync(pidFile, "utf8"));
    expect(pid).toBeGreaterThan(0);
    parent.kill("SIGKILL");
    const deadline = Date.now() + 8000;
    while (alive() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    expect(alive()).toBe(false);
  } finally {
    if (parent.exitCode === null && parent.signalCode === null) parent.kill("SIGKILL");
    if (pid > 0 && alive()) process.kill(pid, "SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);
