import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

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
