import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
