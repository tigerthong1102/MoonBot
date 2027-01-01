import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { prepareElectron } from "./ci-electron.cjs";

const broken = { stdout: "Downloading Electron binary...\n", stderr: "TypeError: terminated\n", status: 1 };
const gateway = {
  ...broken,
  stderr: "HTTPError: Response code 504 (Gateway Timeout) for https://github.com/electron/electron/releases/download/v43.8.13/electron-v43.8.13-win32-x64.zip\r\n    at FetchDownloader.download\r\n",
};
const ok = { stdout: "", stderr: "", status: 0 };

describe("CI Electron preparation", () => {
  it("uses the guarded probe before all three Electron test lanes", () => {
    const { jobs } = parse(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8"));
    for (const name of ["static", "vitest", "electron-smokes"]) {
      const setup = jobs[name].steps.filter(step => step.name === "Prepare Electron test runtime");
      expect(setup.map(step => step.run)).toEqual(["node scripts/ci-electron.cjs"]);
    }
  });

  it("actually runs the workflow entry point and rejects a missing binary", () => {
    const cwd = mkdtempSync(join(tmpdir(), "ci-electron-"));
    try {
      copyFileSync(new URL("./ci-electron.cjs", import.meta.url), join(cwd, "ci-electron.cjs"));
      const fixture = join(cwd, "node_modules", "electron");
      mkdirSync(fixture, { recursive: true });
      writeFileSync(join(fixture, "index.js"), 'module.exports = "missing-electron-binary";');
      const result = spawnSync(process.execPath, [join(cwd, "ci-electron.cjs")], { cwd, encoding: "utf8" });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Electron setup failed (exit 1, attempt 1)");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("accepts a cached runtime immediately", async () => {
    const sleep = vi.fn();
    await prepareElectron(() => ok, sleep, vi.fn());
    expect(sleep).not.toHaveBeenCalled();
  });

  it("recovers from interrupted fetches", async () => {
    const sleep = vi.fn();
    const run = vi.fn().mockReturnValueOnce(broken)
      .mockReturnValueOnce({ ...broken, stderr: "TypeError: fetch failed\r\n" }).mockReturnValue(ok);
    await prepareElectron(run, sleep, vi.fn());
    expect(sleep.mock.calls).toEqual([[5000], [10000]]);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("retries an Electron release download after a gateway timeout", async () => {
    const sleep = vi.fn();
    const run = vi.fn().mockReturnValueOnce(gateway).mockReturnValue(ok);
    await prepareElectron(run, sleep, vi.fn());
    expect(sleep.mock.calls).toEqual([[5000]]);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it.each([broken, gateway])("fails after the third interruption %#", async failure => {
    const run = vi.fn(() => failure);
    await expect(prepareElectron(run, vi.fn(), vi.fn())).rejects.toThrow("attempt 3");
    expect(run).toHaveBeenCalledTimes(3);
  });

  it.each([
    { ...broken, stdout: "" },
    { ...gateway, stdout: "" },
    { ...gateway, stderr: gateway.stderr.replace("504 (Gateway Timeout)", "401 (Unauthorized)") },
    { ...gateway, stderr: gateway.stderr.replace("github.com", "unrelated.example") },
    { ...gateway, stderr: gateway.stderr + "certificate error" },
    { ...gateway, stderr: gateway.stderr + "integrity failure" },
    { ...gateway, stderr: gateway.stderr + "checksum mismatch" },
    { ...broken, stderr: "checksum mismatch" },
    { ...broken, stderr: "TypeError: fetch failed\ncertificate error" },
    { ...broken, signal: "SIGTERM", status: null },
    { ...broken, error: new Error("spawn failed") },
    { ...broken, stderr: "Error: runtime missing" },
  ])("stops on a non-retryable failure %#", async failure => {
    const run = vi.fn(() => failure);
    await expect(prepareElectron(run, vi.fn(), vi.fn())).rejects.toThrow();
    expect(run).toHaveBeenCalledTimes(1);
  });
});
