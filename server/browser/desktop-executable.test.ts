import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { browserEngineStatus, agentBrowserIntegration, ensureChrome } from "../browser-engine.ts";
import { browserBundlePaths } from "../browser-bundle-release.ts";
import { DESKTOP_BROWSER_SETUP, desktopBrowserExecutable } from "./desktop-executable.ts";

const homes: string[] = [];
function home() {
  const dir = mkdtempSync(join(tmpdir(), "startupbot-browser-"));
  homes.push(dir);
  return dir;
}
afterEach(() => { for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true }); });

it.each([
  ["darwin", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", {}],
  ["linux", "/usr/bin/chromium", {}],
  ["win32", String.raw`C:\Users\test\AppData\Local\Google\Chrome\Application\chrome.exe`, { LOCALAPPDATA: String.raw`C:\Users\test\AppData\Local` }],
] as const)("finds a separately installed browser on %s", (platform, expected, env) => {
  expect(desktopBrowserExecutable(env, platform, path => path === expected)).toBe(expected);
});

it("honors an existing operator cache when standard browsers are absent", () => {
  const dir = home();
  const env = { HOME: dir, USERPROFILE: dir };
  const executable = process.platform === "win32" ? "chrome.exe"
    : process.platform === "darwin" ? "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" : "chrome";
  const path = join(dir, ".agent-browser", "browsers", "chrome-140", executable);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "");
  expect(desktopBrowserExecutable(env, process.platform, candidate => candidate === path)).toBe(path);
});

it.skipIf(process.platform === "win32")("requires an executable, and sends the browser selected by status to the MCP process", async () => {
  const dir = home();
  const selected = join(dir, "selected");
  writeFileSync(selected, "", { mode: 0o600 });
  const env = { HOME: dir, OMB_RESOURCES_PATH: dir, OMB_CHROME_PATH: selected, AGENT_BROWSER_EXECUTABLE_PATH: "/another/chrome", PATH: "" };
  const options = { env, dataDir: dir, platform: "linux" as const, arch: "x64" };
  const bundle = browserBundlePaths(join(dir, "browser-automation"), "linux-x64");
  mkdirSync(bundle.licenses, { recursive: true });
  writeFileSync(bundle.engine, "");
  writeFileSync(bundle.manifest, "{}");
  expect(browserEngineStatus(options)).toMatchObject({ kind: "unavailable", reason: DESKTOP_BROWSER_SETUP });
  await expect(ensureChrome(bundle.engine, options)).rejects.toThrow(DESKTOP_BROWSER_SETUP);
  chmodSync(selected, 0o700);
  expect(browserEngineStatus(options)).toMatchObject({ kind: "ready", binaryPath: bundle.engine });
  const spec = agentBrowserIntegration({ ...options, binaryPath: bundle.engine, session: "test", encryptionKey: "test" });
  expect(spec.env.AGENT_BROWSER_EXECUTABLE_PATH).toBe(selected);
});
