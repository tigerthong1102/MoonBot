import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cancelClaudeSdkInstall, installClaudeSdk } from "./install.ts";
import { managedClaudeDirectory, managedInstallation, providerRuntimeRoot, qualifiedEntry, trustedSdkPath } from "./runtime.ts";
import { runtimeTreeDigest } from "./tree-integrity.ts";

let data: string;
beforeEach(() => { data = mkdtempSync(join(tmpdir(), "provider-runtime-")); });
afterEach(() => { vi.unstubAllEnvs(); rmSync(data, { recursive: true, force: true }); });

describe("provider SDK discovery", () => {
  it("rejects workspace directories and modified code despite the correct package name and version", () => {
    expect(trustedSdkPath(join(data, "task-workspaces", "a", "lib"), data)).toBe(false);
    writeFileSync(join(data, "package.json"), JSON.stringify({ name: "@anthropic-ai/claude-agent-sdk", version: "0.3.321" }));
    writeFileSync(join(data, "sdk.mjs"), "export default null");
    expect(qualifiedEntry("claude", data)).toBeUndefined();
  });
  it("detects a nested dependency change after the first integrity check", () => {
    const modules = join(data, "node_modules", "a");
    mkdirSync(modules, { recursive: true });
    writeFileSync(join(modules, "entry.js"), "a");
    const first = runtimeTreeDigest(data);
    writeFileSync(join(modules, "entry.js"), "b");
    expect(runtimeTreeDigest(data)).not.toBe(first);
  });
  it("ignores a current-generation pointer naming an external path", () => {
    mkdirSync(providerRuntimeRoot(data), { recursive: true });
    writeFileSync(managedInstallation("claude", data) + ".current", "../other");
    expect(managedClaudeDirectory(data)).toBeUndefined();
  });
});

describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)("non-elevated local installation", () => {
  it("rejects a linked or shared destination before it fetches anything", async () => {
    const elsewhere = join(data, "other");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(data, "tools"));
    const fetcher = vi.fn<typeof fetch>();
    await expect(installClaudeSdk(data, fetcher)).rejects.toThrow(/trusted/i);
    expect(readdirSync(elsewhere)).toEqual([]);
    rmSync(join(data, "tools"));
    chmodSync(data, 0o777);
    await expect(installClaudeSdk(data, fetcher)).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("shares concurrent requests, rejects altered archives and leaves a clean retry", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response("wrong archive"));
    const pending = installClaudeSdk(data, fetcher);
    expect(installClaudeSdk(data, fetcher)).toBe(pending);
    await expect(pending).rejects.toThrow(/integrity/);
    expect(readdirSync(providerRuntimeRoot(data))).toEqual([]);
    await expect(installClaudeSdk(data, fetcher)).rejects.toThrow(/integrity/);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0]).toMatchObject(["https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/-/claude-agent-sdk-0.3.321.tgz", { credentials: "omit", redirect: "error" }]);
  });
  it("cancels an interrupted download without exposing an incomplete SDK", async () => {
    let markStarted!: () => void;
    const began = new Promise<void>((resolve) => { markStarted = resolve; });
    const fetcher: typeof fetch = async (_url, options) => {
      markStarted();
      return new Promise<Response>((_resolve, reject) => options?.signal?.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }));
    };
    const pending = installClaudeSdk(data, fetcher);
    await began;
    cancelClaudeSdkInstall(data);
    await expect(pending).rejects.toThrow("cancelled");
    expect(readdirSync(providerRuntimeRoot(data))).toEqual([]);
  });
  it("preserves the explicitly selected operator installation", async () => {
    vi.stubEnv("STARTUPBOT_CLAUDE_AGENT_SDK_DIR", data);
    await expect(installClaudeSdk(data, vi.fn())).rejects.toThrow(/host configuration/);
    expect(existsSync(providerRuntimeRoot(data))).toBe(false);
  });
});
