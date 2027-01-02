import { createServer } from "node:net";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export function macUpgradeIsolation(env = process.env, platform = process.platform) {
  if (env.OMB_MAC_UPGRADE_QA !== "1") return { env: {}, args: [] };
  assert(platform === "darwin" && env.GITHUB_ACTIONS === "true" && env.RUNNER_ENVIRONMENT === "github-hosted" && env.CI === "true",
    "The isolated upgrade requires a disposable hosted Mac");
  const root = env.OMB_MAC_UPGRADE_ROOT;
  assert(root && path.isAbsolute(root) && env.HOME === path.join(root, "home") && env.TMPDIR === path.join(root, "tmp"),
    "Expected the isolated upgrade home and temporary directory");
  return {
    stageRoot: env.TMPDIR,
    args: ["--use-mock-keychain", "--disable-background-networking"],
    env: { TMPDIR: env.TMPDIR, CI: "true", DO_NOT_TRACK: "1", OMB_TELEMETRY: "0", OMB_DAILY_CHECKIN: "0",
      OMB_DISABLE_MODEL_MANIFEST_FETCH: "1", OMB_DISABLE_MODEL_CATALOG_FETCH: "1", OMB_DISABLE_GUIDANCE_PRICE_FETCH: "1",
      OMB_DISABLE_ANNOUNCEMENTS: "1", STARTUPBOT_KEN_WELCOME: "0", STARTUPBOT_ANALYTICS_EXCLUDE: "1" },
  };
}

export function createDesktopSmokeFixture(options) {
  const scratch = options["baseline-scratch"];
  if (!scratch) return mkdtempSync(path.join(tmpdir(), "startupbot-package-"));
  assert(process.platform === "win32" && options["baseline-source"] && options["create-upgrade-fixture"],
    "--baseline-scratch requires Windows baseline capture");
  const fixture = path.resolve(scratch);
  mkdirSync(fixture);
  return fixture;
}

export function removeDesktopSmokeFixture(fixture, baselineScratch, report, evidence) {
  try {
    rmSync(fixture, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 });
  } catch (error) {
    const lockedBaselineDirectory = baselineScratch && report.status === "PASS"
      && error.code === "EPERM" && path.resolve(error.path ?? "") === fixture;
    if (!lockedBaselineDirectory || readdirSync(fixture).length !== 0) throw error;
    report.emptyBaselineDirectoryPendingRemoval = fixture;
    writeFileSync(path.join(evidence, "desktop-smoke.json"), JSON.stringify(report, null, 2) + "\n");
    console.warn("The closed baseline profile was copied. Windows still holds its empty temporary directory.", fixture);
  }
}

export async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}
export async function freePortExcept(used) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const port = await freePort();
    if (!used.includes(port)) return port;
  }
  throw new Error("Could not allocate distinct synthetic test ports");
}
