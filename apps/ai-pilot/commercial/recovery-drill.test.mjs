import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { recoveryDrill } from "../../../scripts/recovery-drill.mjs";

const posix = { skip: process.platform === "win32" };

test("interrupted V1 ledger preserves debits, pending requests, grant identity and operator pauses", posix, async () => {
  const report = await recoveryDrill();
  assert.equal(report.mode, "offline_fixture");
  assert.equal(report.interrupted, "recovered");
  assert.equal(report.replay, "unchanged");
  assert.equal(report.staleExport, "rejected");
  assert.equal(report.missingExport, "rebuilt_from_authority");
  assert.equal(report.missingAuthority, "quarantined");
  assert.deepEqual(report.prior, { grants: 1, spent: 17, settled: 17, held: 0 });
  assert.deepEqual(report.recovered, { grants: 1, spent: 548, settled: 48, held: 500 });
});

test("the drill never consumes caller ledger paths or starts a service, and cleans up only its fixture", posix, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "drill-isolation-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sentinel = join(dir, "untouched");
  writeFileSync(sentinel, "fixture marker", { mode: 0o600 });
  const env = {
    TMPDIR: dir,
    AI_EXPORT: sentinel,
    AI_AUTHORITY: join(dir, "not-created"),
    AI_CONFIG: sentinel,
    PADDLE_ENVIRONMENT: "live",
  };
  const file = fileURLToPath(new URL("../../../scripts/recovery-drill.mjs", import.meta.url));
  const cli = (...args) => spawnSync(process.execPath, ["--no-warnings", file, ...args], {
    env, cwd: dir, encoding: "utf8", timeout: 30000,
  });
  await assert.rejects(recoveryDrill(sentinel), /fixture_only/);
  const rejected = cli(sentinel);
  assert.equal(rejected.status, 1);
  assert.equal(rejected.stdout, "");
  assert.equal(rejected.stderr.trim(), "fixture_only");
  const success = cli();
  assert.equal(success.status, 0, success.stderr);
  assert.equal(success.stderr, "");
  const report = JSON.parse(success.stdout);
  assert.equal(report.missingAuthority, "quarantined");
  assert.equal(report.recovered.held, 500);
  assert.equal(success.stdout.includes(dir), false);
  assert.deepEqual(readdirSync(dir), ["untouched"]);
  assert.equal(readFileSync(sentinel, "utf8"), "fixture marker");
});
