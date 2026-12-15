import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { acquireLedger } from "../restore-guard.mjs";
import { commercialLedger, recoveryCommand } from "./checkpoint.mjs";
import { periods } from "./periods.mjs";

const posix = { skip: process.platform === "win32" };
const model = "openai/gpt-4.1-nano";
const service = fileURLToPath(new URL("./service.mjs", import.meta.url));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "commercial-checkpoint-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const paths = (name) => ({
    PADDLE_ENVIRONMENT: "sandbox",
    AI_RECOVERY_DIR: join(root, "independent"),
    AI_AUTHORITY: join(root, name),
    AI_EXPORT: join(root, name + ".sqlite"),
  });
  const env = paths("first");
  const start = Date.now() - 60_000;
  const payment = { payment: "payment", subscription: "sub", plan: "plus",
    start, end: start + 30 * 86400000, tax: 0, invoice: null, fee: null };
  const first = commercialLedger(env, "init-empty");
  const s = periods(first.ledger, "sandbox");
  first.ledger.issue("owner");
  s.run("UPDATE ai_controls SET paused=0");
  s.order("owner", "plus");
  s.run("UPDATE ai_customers SET customer='customer'");
  s.run("UPDATE orders SET session='payment'");
  const grant = s.grant(s.contract("owner"), payment);
  s.run("UPDATE ai_contracts SET state='active'");
  s.reserve("owner", grant, "one", model, 100, 2000);
  s.ledger.settle("owner", "one", "first", 17);
  first.finish();
  const status = () => recoveryCommand(env, "recovery-status");
  return { env, paths, payment, grant, status };
}

test("read-only catalog inspection preserves a bound checkpoint and cannot authorize a writer", posix, (t) => {
  const { env, status } = fixture(t);
  const prior = status().id;
  const inspection = acquireLedger(env.AI_EXPORT, env.AI_AUTHORITY, "inspect");
  try {
    assert.equal(inspection.db.prepare("SELECT environment FROM ai_authority WHERE singleton=1").get().environment, "sandbox");
    assert.throws(() => inspection.db.exec("DELETE FROM ai_catalog"), /readonly/);
    assert.throws(() => acquireLedger(env.AI_EXPORT, env.AI_AUTHORITY, "serve"), /locked/);
  } finally {
    inspection.finish();
  }
  assert.equal(status().id, prior);
  assert.throws(() => acquireLedger(env.AI_EXPORT, env.AI_AUTHORITY, "serve"), /independent_checkpoint_required/);
  commercialLedger(env, "serve").finish();
});

test("restore a clean generation without the old host, require review, preserve debits, holds and revocations", posix, (t) => {
  const { env, paths, payment, grant, status } = fixture(t);
  const prior = status().id;
  const writer = commercialLedger(env, "serve");
  const account = periods(writer.ledger, "sandbox");
  account.reserve("owner", grant, "two", model, 100, 2000);
  account.ledger.settle("owner", "two", "second", 31);
  account.reserve("owner", grant, "pending", model, 500, 2000);
  account.run("INSERT INTO ai_controls VALUES('owner:owner',1)");
  assert.throws(() => recoveryCommand(paths("competitor"), "recover-cold", prior, "old-host-isolated"), /locked/);
  writer.finish();
  const latest = status().id;
  assert.notEqual(latest, prior);
  const replacement = paths("replacement");
  assert.throws(() => recoveryCommand(replacement, "recover-cold", prior, "old-host-isolated"), /checkpoint_generation/);
  assert.throws(() => recoveryCommand(env, "recover-cold", latest, "old-host-isolated"), /refuse_existing_ledger/);
  rmSync(env.AI_AUTHORITY, { recursive: true });
  rmSync(env.AI_EXPORT);
  const restored = recoveryCommand(replacement, "recover-cold", latest, "old-host-isolated");
  assert.equal(restored.phase, "review");
  assert.equal(restored.commercialGo, false);
  assert.notEqual(restored.id, latest);
  assert.throws(() => recoveryCommand(paths("second"), "recover-cold", latest, "old-host-isolated"), /checkpoint_generation/);
  assert.throws(() => commercialLedger(replacement, "serve"), /checkpoint_unavailable/);
  assert.throws(() => commercialLedger({ ...replacement, AI_RECOVERY_DIR: "" }, "serve"), /independent_checkpoint_required/);
  assert.throws(() => recoveryCommand(replacement, "approve-recovery", latest), /checkpoint_generation/);
  assert.equal(recoveryCommand(replacement, "approve-recovery", restored.id).phase, "clean");
  assert.throws(() => recoveryCommand(replacement, "approve-recovery", restored.id), /checkpoint_unavailable/);
  const reopened = commercialLedger(replacement, "serve");
  try {
    const s = periods(reopened.ledger, "sandbox");
    assert.equal(s.current("owner").spent, 548);
    assert.equal(s.current("owner").pending, 500);
    assert.equal(s.get("SELECT sum(cost) n FROM requests WHERE state='settled'").n, 48);
    assert.equal(s.get("SELECT count(*) n FROM ai_controls WHERE paused=1").n, 4);
    assert.equal(s.get("SELECT count(*) n FROM ai_history WHERE action='cold_recovery'").n, 1);
    assert.throws(() => s.active("owner"), /service_paused/);
    assert.equal(s.grant(s.contract("owner"), payment), grant);
    assert.equal(s.get("SELECT count(*) n FROM grants").n, 1);
    s.run("UPDATE ai_controls SET paused=0 WHERE scope='inference'");
    assert.throws(() => s.active("owner"), /service_paused/);
    s.run("UPDATE ai_controls SET paused=0 WHERE scope='owner:owner'");
    assert.throws(() => s.reserve("owner", grant, "pending", model, 500, 2000), /pending_reconciliation/);
  } finally { reopened.finish(); }
});

test("a whole rolled-back host cannot write, including both a stale authority and its matching export", posix, (t) => {
  const { env, paths, status } = fixture(t);
  const stale = paths("rolled-back");
  cpSync(env.AI_AUTHORITY, stale.AI_AUTHORITY, { recursive: true });
  chmodSync(stale.AI_AUTHORITY, 0o700);
  copyFileSync(env.AI_EXPORT, stale.AI_EXPORT);
  const before = status();
  const live = commercialLedger(env, "serve");
  periods(live.ledger, "sandbox").run("UPDATE ai_controls SET paused=1");
  live.finish();
  assert.notEqual(status().id, before.id);
  assert.throws(() => commercialLedger(stale, "serve"), /checkpoint_generation/);
  assert.throws(() => acquireLedger(stale.AI_EXPORT, stale.AI_AUTHORITY, "serve"), /independent_checkpoint_required/);
  assert.equal(readdirSync(env.AI_RECOVERY_DIR).filter((n) => n.endsWith(".sqlite") && n !== "owner.sqlite").length, 1);
  const id = status().id;
  const image = join(env.AI_RECOVERY_DIR, id + ".sqlite");
  writeFileSync(image, "damaged");
  assert.throws(() => recoveryCommand(paths("bad"), "recover-cold", id, "old-host-isolated"), /checkpoint_image/);
  assert.throws(() => commercialLedger(env, "serve"), /checkpoint_image/);
  assert.equal(existsSync(paths("bad").AI_AUTHORITY), false);
  rmSync(image);
  assert.throws(() => recoveryCommand(paths("missing"), "recover-cold", id, "old-host-isolated"));
});

test("interrupted writes invalidate cold recovery until the original ledger has been recovered", posix, (t) => {
  const { env, paths, status } = fixture(t);
  const checkpoint = new URL("./checkpoint.mjs", import.meta.url);
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import {commercialLedger} from "${checkpoint.href}";
    const writer = commercialLedger(process.env, "serve");
    writer.ledger.db.exec("UPDATE ai_controls SET paused=1 WHERE scope='inference'");
    process.kill(process.pid,"SIGKILL");
  `], { env, timeout: 30000 });
  assert.equal(child.signal, "SIGKILL", child.stderr.toString());
  const active = status();
  assert.equal(active.phase, "active");
  assert.throws(() => recoveryCommand(paths("lost"), "recover-cold", active.id, "old-host-isolated"), /checkpoint_unavailable/);
  assert.throws(() => commercialLedger(env, "serve"), /checkpoint_unavailable/);
  const recovered = { ...env, AI_EXPORT: paths("new").AI_EXPORT };
  const recoveredWriter = commercialLedger(recovered, "recover-interrupted");
  assert.throws(() => periods(recoveredWriter.ledger, "sandbox").active("owner"), /service_paused/);
  recoveredWriter.finish();
  assert.equal(status().phase, "clean");
  assert.equal(readdirSync(env.AI_RECOVERY_DIR).filter((n) => n.endsWith(".sqlite") && n !== "owner.sqlite").length, 1);
});

test("the CLI requires a separate registry, the right generation and a sandbox", posix, (t) => {
  const { env, paths, status } = fixture(t);
  const cli = (configuration, ...args) => spawnSync(process.execPath, [service, ...args], {
    env: configuration, encoding: "utf8", timeout: 30000,
  });
  const { id } = status();
  assert.equal(cli({ ...env, PADDLE_ENVIRONMENT: "live" }, "recover-cold", id, "old-host-isolated").status, 1);
  assert.throws(() => recoveryCommand(paths("new"), "recover-cold", id), /checkpoint_isolation/);
  assert.equal(cli(paths("target"), "recover-cold").status, 1);
  assert.throws(() => commercialLedger({ ...env, AI_RECOVERY_DIR: env.AI_AUTHORITY }, "serve"), /checkpoint_locations/);
  const result = cli(env, "recovery-status");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { phase: "clean", id, commercialGo: false });
  renameSync(env.AI_RECOVERY_DIR, paths("detached").AI_AUTHORITY);
  assert.throws(() => commercialLedger(env, "serve"));
  assert.equal(existsSync(env.AI_RECOVERY_DIR), false);
});

for (const boundary of ["checkpoint-id", "active", "clean"]) {
  test("a process death at " + boundary + " retains exactly one safe recovery path", posix, (t) => {
    const { env, paths, status, grant } = fixture(t);
    const module = new URL("./checkpoint.mjs", import.meta.url);
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import fs from "node:fs";
      import {syncBuiltinESMExports} from "node:module";
      import {basename} from "node:path";
      import {commercialLedger} from "${module.href}";
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        rename(from, to);
        const step = basename(to) === "state.json"
          ? JSON.parse(fs.readFileSync(to, "utf8")).phase : basename(to);
        if (step === "${boundary}") process.kill(process.pid, "SIGKILL");
      };
      syncBuiltinESMExports();
      const writer = commercialLedger(process.env, "serve");
      writer.ledger.db.exec("INSERT INTO ai_controls VALUES ('owner:owner',1)");
      writer.finish();
    `], { env, timeout: 30000 });
    assert.equal(child.signal, "SIGKILL", child.stderr.toString());
    const record = status();
    const replacement = paths("new-host");
    assert.throws(() => commercialLedger(env, "serve"));
    if (boundary === "active") {
      assert.equal(record.phase, "active");
      assert.throws(() => recoveryCommand(replacement, "recover-cold", record.id, "old-host-isolated"), /checkpoint_unavailable/);
      commercialLedger({ ...env, AI_EXPORT: replacement.AI_EXPORT }, "recover-interrupted").finish();
      assert.equal(status().phase, "clean");
      return;
    }
    assert.equal(record.phase, "clean");
    const staged = recoveryCommand(replacement, "recover-cold", record.id, "old-host-isolated");
    recoveryCommand(replacement, "approve-recovery", staged.id);
    assert.throws(() => commercialLedger(env, "serve"), /checkpoint_generation/);
    const next = commercialLedger(replacement, "serve");
    try {
      const s = periods(next.ledger, "sandbox");
      assert.equal(s.current("owner").id, grant);
      assert.equal(s.current("owner").spent, 17);
      assert.equal(s.get("SELECT paused FROM ai_controls WHERE scope='owner:owner'")?.paused, boundary === "clean" ? 1 : undefined);
    } finally { next.finish(); }
  });
}

test("two replacement hosts cannot both claim the same recovery point", posix, async (t) => {
  const { env, paths, status } = fixture(t);
  const { id } = status();
  const claim = (target) => new Promise((resolve, reject) => {
    const cli = spawn(process.execPath, [service, "recover-cold", id, "old-host-isolated"], {
      env: target, stdio: "ignore", timeout: 30000,
    });
    cli.once("error", reject);
    cli.once("close", (code) => resolve(code));
  });
  const targets = [paths("host-a"), paths("host-b")];
  const results = await Promise.all(targets.map(claim));
  assert.deepEqual([...results].sort(), [0, 1]);
  assert.equal(status().phase, "review");
  const winner = targets[results.indexOf(0)];
  const loser = targets[results.indexOf(1)];
  assert.equal(existsSync(loser.AI_AUTHORITY), false);
  assert.equal(existsSync(loser.AI_EXPORT), false);
  assert.throws(() => commercialLedger(env, "serve"), /checkpoint_unavailable/);
  writeFileSync(winner.AI_EXPORT, "wrong export");
  assert.throws(() => recoveryCommand(winner, "approve-recovery", status().id), /checkpoint_changed/);
  assert.equal(status().phase, "review");
});
