import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { commercialLedger, recoveryCommand } from "./checkpoint.mjs";
import { periods } from "./periods.mjs";

const posix = { skip: process.platform === "win32" };
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "offline #sổ ?-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = (name) => ({
    PADDLE_ENVIRONMENT: "live",
    AI_RECOVERY_DIR: join(root, "registry"),
    AI_AUTHORITY: join(root, name),
    AI_EXPORT: join(root, name + ".sqlite"),
  });
  return { first: config("first"), next: config("next") };
}
function run(env, ...args) {
  const file = fileURLToPath(new URL("./offline-live.mjs", import.meta.url));
  return spawnSync(process.execPath, [file, ...args], { env, encoding: "utf8", timeout: 15000 });
}
function ok(env, ...args) {
  const p = run(env, ...args);
  assert.equal(p.status, 0, p.stderr);
  const result = JSON.parse(p.stdout);
  assert.equal(result.commercialGo, false);
  return result;
}

test("offline Live requires its own registry and never starts a service", posix, (t) => {
  const { first } = fixture(t);
  for (const bad of [{ ...first, AI_RECOVERY_DIR: "" }, { ...first, PADDLE_ENVIRONMENT: "sandbox" }]) {
    assert.equal(run(bad, "init-empty").status, 1);
  }
  assert.equal(run(first, "serve").status, 1);
  assert.equal(run(first, "init-empty", "extra").status, 1);
  assert.equal(existsSync(first.AI_AUTHORITY), false);
  assert.throws(() => commercialLedger({ ...first, AI_RECOVERY_DIR: "" }, "init-empty"), /checkpoint_configuration/);
  assert.equal(ok(first, "init-empty").spendingPaused, true);
  const status = ok(first, "recovery-status");
  assert.equal(status.phase, "clean");
  assert.throws(() => recoveryCommand({ ...first, PADDLE_ENVIRONMENT: "sandbox" }, "recovery-status"), /checkpoint_state/);
  assert.equal(run(first, "init-empty").status, 1);
  assert.deepEqual(ok(first, "recovery-status"), status);
});

test("a Live cold recovery retains data, pauses all spending and requires the new generation", posix, (t) => {
  const { first, next } = fixture(t);
  const a = commercialLedger(first, "init-empty");
  const s = periods(a.ledger, "live");
  a.ledger.issue("test-owner");
  s.run("UPDATE ai_controls SET paused=0");
  s.run("INSERT INTO ai_controls VALUES('owner:test-owner',1)");
  a.finish();
  const { id } = ok(first, "recovery-status");
  assert.equal(run(next, "recover-cold", id).status, 1);
  const restored = ok(next, "recover-cold", id, "old-host-isolated");
  assert.equal(restored.phase, "review");
  assert.notEqual(restored.id, id);
  assert.equal(run(next, "approve-recovery", id).status, 1);
  assert.equal(run(first, "approve-recovery", restored.id).status, 1);
  assert.equal(ok(next, "approve-recovery", restored.id).spendingPaused, true);
  assert.equal(run(first, "restore-new").status, 1);
  const db = new DatabaseSync(next.AI_EXPORT, { readOnly: true });
  try {
    const scalar = (sql) => Object.values(db.prepare(sql).get())[0];
    assert.equal(scalar("SELECT environment FROM ai_authority"), "live");
    assert.equal(scalar("SELECT count(*) FROM users"), 1);
    assert.equal(scalar("SELECT count(*) FROM ai_controls WHERE paused=1"), 4);
    assert.equal(scalar("SELECT subject FROM ai_history WHERE action='cold_recovery'"), "live");
  } finally { db.close(); }
});

test("a mislabeled sandbox image cannot initialize a Live replacement", posix, (t) => {
  const { first, next } = fixture(t);
  const env = { ...first, PADDLE_ENVIRONMENT: "sandbox" };
  const a = commercialLedger(env, "init-empty");
  periods(a.ledger, "sandbox");
  a.finish();
  const { id } = recoveryCommand(env, "recovery-status");
  const path = join(first.AI_RECOVERY_DIR, "state.json");
  const state = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...state, environment: "live" }));
  assert.throws(() => recoveryCommand(next, "recover-cold", id, "old-host-isolated"), /wrong_environment/);
  assert.equal(existsSync(next.AI_AUTHORITY), false);
  assert.equal(existsSync(next.AI_EXPORT), false);
});

test("a killed Live writer must recover locally before cold recovery, retaining its committed data", posix, (t) => {
  const { first, next } = fixture(t);
  ok(first, "init-empty");
  const module = new URL("./checkpoint.mjs", import.meta.url);
  const crash = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { commercialLedger } from "${module}";
    const a = commercialLedger(process.env, "serve");
    a.ledger.issue("after-start");
    a.ledger.db.exec("UPDATE ai_controls SET paused=0");
    process.kill(process.pid, "SIGKILL");
  `], { env: first, timeout: 15000 });
  assert.equal(crash.signal, "SIGKILL", crash.stderr.toString());
  const active = ok(first, "recovery-status");
  assert.equal(active.phase, "active");
  assert.equal(run(next, "recover-cold", active.id, "old-host-isolated").status, 1);
  assert.equal(run(first, "recover-interrupted").status, 1);
  const rescue = { ...first, AI_EXPORT: first.AI_EXPORT + ".recovered" };
  assert.equal(ok(rescue, "recover-interrupted").spendingPaused, true);
  const replace = { ...rescue, AI_EXPORT: first.AI_EXPORT + ".replacement" };
  assert.equal(ok(replace, "restore-new").spendingPaused, true);
  const db = new DatabaseSync(replace.AI_EXPORT, { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT count(*) AS n FROM users").get().n, 1);
    assert.equal(db.prepare("SELECT count(*) AS n FROM ai_controls WHERE paused=1").get().n, 3);
  } finally { db.close(); }
});
