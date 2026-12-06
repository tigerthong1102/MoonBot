import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { resolveZaloLocalModel, startZaloLocalServer } from "./zalo-owner-local-server.ts";
import { removeZaloLocalDirectory } from "./zalo-owner-local-cleanup.ts";

it.skipIf(typeof process.getuid !== "function")("accepts only local model blobs without external configuration", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "zalo-model-fixture-")));
  const root = join(home, ".ollama", "models"), digest = "a".repeat(64);
  const blobs = join(root, "blobs"), manifests = join(root, "manifests", "registry.ollama.ai", "library", "fixture");
  mkdirSync(blobs, { recursive: true, mode: 0o700 }); mkdirSync(manifests, { recursive: true, mode: 0o700 });
  const blob = join(blobs, `sha256-${digest}`), manifest = join(manifests, "latest");
  const layer = { mediaType: "application/vnd.ollama.image.model", digest: `sha256:${digest}` };
  try {
    writeFileSync(blob, "fixture", { mode: 0o600 }); writeFileSync(manifest, JSON.stringify({ layers: [layer] }), { mode: 0o600 });
    expect(await resolveZaloLocalModel(home, "fixture")).toBe(blob);
    for (const extra of ["adapter", "template", "params", "projector", "unknown"]) {
      writeFileSync(manifest, JSON.stringify({ layers: [layer, { mediaType: `application/vnd.ollama.image.${extra}` }] }));
      await expect(resolveZaloLocalModel(home, "fixture")).rejects.toThrow("local-only-unavailable");
    }
    await expect(resolveZaloLocalModel(home, "../fixture")).rejects.toThrow("local-only-unavailable");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

it("rejects an aborted start", async () => {
  const controller = new AbortController(); controller.abort();
  await expect(startZaloLocalServer(controller.signal, "fixture")).rejects.toThrow();
});

it.skipIf(process.platform === "win32")("cleans up read-only copied directories without following symlinks", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "zalo-cleanup-")));
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "zalo-outside-")));
  const nested = join(dir, "nested"); mkdirSync(nested); writeFileSync(join(nested, "file"), "fixture");
  try {
    writeFileSync(join(outside, "file"), "preserved"); chmodSync(outside, 0o755); symlinkSync(outside, join(nested, "link")); chmodSync(nested, 0o555);
    expect(() => removeZaloLocalDirectory(dir)).not.toThrow();
    expect(existsSync(dir)).toBe(false);
    expect(statSync(outside).mode & 0o777).toBe(0o755);
    expect(readFileSync(join(outside, "file"), "utf8")).toBe("preserved");
  } finally { rmSync(outside, { recursive: true, force: true }); }
});

it.skipIf(process.platform === "darwin")("rejects platforms without a private runner", async () => {
  await expect(startZaloLocalServer(new AbortController().signal, "fixture")).rejects.toThrow("local-only-unavailable");
});

it.skipIf(process.platform === "win32")("stops its child after the controlling process disconnects", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "zalo-supervisor-")));
  const runner = join(dir, "runner"), pidFile = join(dir, "pid"), socketDir = join(dir, "socket");
  mkdirSync(socketDir);
  writeFileSync(runner, `#!/bin/sh\necho $$ > '${pidFile}'\nexec /bin/sleep 30\n`); chmodSync(runner, 0o700);
  const child = spawn(process.execPath, ["--experimental-strip-types", join(process.cwd(), "server/zalo-owner-ollama-supervisor.ts")], {
    env: { ...process.env, ZALO_LOCAL_RUNNER: runner, ZALO_LOCAL_MODEL: "fixture", ZALO_LOCAL_SOCKET: join(socketDir, "model.sock"), ZALO_LOCAL_DIR: socketDir },
    stdio: ["pipe", "ignore", "ignore"],
  });
  let pid = 0;
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  try {
    const deadline = Date.now() + 5000;
    while (!pid && Date.now() < deadline) {
      try { pid = Number(readFileSync(pidFile, "utf8")); } catch { await new Promise(resolve => setTimeout(resolve, 25)); }
    }
    expect(pid).toBeGreaterThan(0);
    child.stdin.end();
    while (alive() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
    expect(alive()).toBe(false);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    if (pid && alive()) process.kill(pid, "SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
}, 10_000);

it.skipIf(process.platform === "win32")("keeps the private directory until release after the runner exits", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "zalo-supervisor-exit-")));
  const runner = join(dir, "runner"), socketDir = join(dir, "socket"), marker = join(dir, "exited");
  mkdirSync(socketDir); writeFileSync(runner, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`); chmodSync(runner, 0o700);
  const child = spawn(process.execPath, ["--experimental-strip-types", join(process.cwd(), "server/zalo-owner-ollama-supervisor.ts")], {
    env: { ...process.env, ZALO_LOCAL_RUNNER: runner, ZALO_LOCAL_MODEL: "fixture", ZALO_LOCAL_SOCKET: join(socketDir, "model.sock"), ZALO_LOCAL_DIR: socketDir },
    stdio: ["pipe", "ignore", "pipe"],
  });
  try {
    const deadline = Date.now() + 5000;
    const exited = once(child.stderr, "data");
    while (!existsSync(marker) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
    expect(existsSync(marker)).toBe(true);
    expect(String((await exited)[0])).toBe("runner-exited\n");
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(existsSync(socketDir)).toBe(true);
    expect(child.exitCode).toBeNull();
    child.stdin.end();
    while (existsSync(socketDir) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
    expect(existsSync(socketDir)).toBe(false);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
}, 10_000);
