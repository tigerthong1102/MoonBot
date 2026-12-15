import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { acquireLedger } from "../apps/ai-pilot/restore-guard.mjs";
import { periods } from "../apps/ai-pilot/commercial/periods.mjs";

const owner = "drill";
const model = "openai/gpt-4.1-nano";

function snapshotTotals(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    assert.equal(db.prepare("PRAGMA foreign_key_check").get(), undefined);
    const row = db.prepare(`
      SELECT (SELECT count(*) FROM grants) grants,
             (SELECT sum(spent) FROM grants) spent,
             (SELECT sum(cost) FROM requests WHERE state='settled') settled,
             (SELECT coalesce(sum(held),0) FROM allocations a JOIN requests r
              ON r.owner=a.owner AND r.id=a.request WHERE r.state='held') held
    `).get();
    assert.equal(row.spent, row.settled + row.held);
    return { ...row };
  } finally {
    db.close();
  }
}

function interruptWriter(root) {
  const guard = new URL("../apps/ai-pilot/restore-guard.mjs", import.meta.url);
  const commercial = new URL("../apps/ai-pilot/commercial/periods.mjs", import.meta.url);
  const code = `
    import { acquireLedger } from ${JSON.stringify(guard.href)};
    import { periods } from ${JSON.stringify(commercial.href)};
    const { ledger } = acquireLedger("initial.sqlite", "authority", "serve");
    const s = periods(ledger, "sandbox");
    const grant = s.active("drill").id;
    s.reserve("drill", grant, "two", "openai/gpt-4.1-nano", 100, 2000);
    ledger.settle("drill", "two", "gen-two", 31);
    s.reserve("drill", grant, "awaiting", "openai/gpt-4.1-nano", 500, 2000);
    s.run("UPDATE ai_controls SET paused=1 WHERE scope='checkout'");
    s.db.exec("BEGIN IMMEDIATE; UPDATE grants SET spent=0; UPDATE ai_controls SET paused=0");
    process.kill(process.pid, "SIGKILL");
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    cwd: root, env: {}, timeout: 15000,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, "SIGKILL");
}

export async function recoveryDrill(...args) {
  assert.equal(args.length, 0, "fixture_only");
  assert.notEqual(process.platform, "win32", "POSIX fixture required");
  const root = mkdtempSync(join(tmpdir(), "startupbot-drill-"));
  const directory = join(root, "authority");
  const stale = join(root, "initial.sqlite");
  const recovered = join(root, "recovered.sqlite");
  const snapshot = join(root, "snapshot.sqlite");
  const rebuilt = join(root, "rebuilt.sqlite");
  const unused = join(root, "unused.sqlite");
  const open = (file, command) => acquireLedger(file, directory, command);
  try {
    const start = Date.now() - 60000;
    const payment = {
      payment: "payment", subscription: "subscription", plan: "plus",
      start, end: start + 30 * 86400000, fee: null, tax: 0, invoice: null,
    };
    const first = open(stale, "init-empty");
    let grant;
    try {
      const s = periods(first.ledger, "sandbox");
      s.ledger.issue(owner);
      s.run("UPDATE ai_controls SET paused=0 WHERE scope IN ('checkout','inference')");
      s.order(owner, payment.plan);
      s.run("UPDATE ai_customers SET customer='customer'");
      s.run("UPDATE orders SET session=?", payment.payment);
      grant = s.grant(s.contract(owner), payment);
      s.run("UPDATE ai_contracts SET state='active'");
      s.reserve(owner, grant, "one", model, 100, 2000);
      s.ledger.settle(owner, "one", "gen-one", 17);
    } finally {
      first.finish();
    }
    const original = readFileSync(stale);
    interruptWriter(root);
    assert.throws(() => open(stale, "serve"), /interrupted_owner/);
    assert.throws(() => open(unused, "restore-new"), /interrupted_owner/);
    const restart = open(recovered, "recover-interrupted");
    try {
      const s = periods(restart.ledger, "sandbox");
      assert.equal(s.current(owner).spent, 548);
      assert.equal(s.current(owner).pending, 500);
      assert.throws(() => s.enabled("checkout", owner), /service_paused/);
      assert.throws(() => s.reserve(owner, grant, "awaiting", model, 500, 2000), /pending_reconciliation/);
      assert.equal(s.grant(s.contract(owner), payment), grant);
      s.ledger.settle(owner, "two", "gen-two", 31);
      assert.throws(() => s.ledger.settle(owner, "two", "gen-two", 32), /cost_conflict/);
      assert.throws(() => s.ledger.settle(owner, "two", "gen-other", 31), /generation_conflict/);
      assert.equal(s.get("SELECT count(*) n FROM requests").n, 3);
      s.run("UPDATE ai_controls SET paused=1");
      await backup(s.db, snapshot);
    } finally {
      restart.finish();
    }
    const totals = snapshotTotals(snapshot);
    assert.deepEqual(totals, { grants: 1, spent: 548, settled: 48, held: 500 });
    assert.throws(() => open(stale, "serve"), /ledger_rewind/);
    assert.throws(() => open(stale, "restore-new"), /refuse_existing_ledger/);
    assert.throws(() => open(unused, "recover-interrupted"), /no_interrupted_owner/);
    assert.deepEqual(readFileSync(stale), original);

    unlinkSync(recovered);
    const replacement = open(rebuilt, "restore-new");
    try {
      const s = periods(replacement.ledger, "sandbox");
      assert.equal(s.current(owner).id, grant);
      assert.equal(s.current(owner).pending, totals.held);
      assert.throws(() => s.active(owner), /service_paused/);
    } finally {
      replacement.finish();
    }
    const check = open(rebuilt, "serve");
    try {
      const s = periods(check.ledger, "sandbox");
      assert.equal(s.current(owner).spent, totals.spent);
      assert.equal(s.get("SELECT count(*) n FROM ai_controls WHERE paused=0").n, 0);
    } finally {
      check.finish();
    }

    // Without the independent authority, even a valid recent export is only audit evidence.
    renameSync(directory, join(root, "isolated-authority"));
    assert.throws(() => open(rebuilt, "serve"), /unsafe_authority/);
    for (const command of ["restore-new", "recover-interrupted"])
      assert.throws(() => open(unused, command), /unsafe_authority/);
    assert.equal(existsSync(unused), false);
    assert.equal(existsSync(directory), false);
    assert.deepEqual(snapshotTotals(rebuilt), totals);
    const prior = snapshotTotals(stale);
    assert.deepEqual(prior, { grants: 1, spent: 17, settled: 17, held: 0 });
    return {
      mode: "offline_fixture",
      interrupted: "recovered",
      staleExport: "rejected",
      missingExport: "rebuilt_from_authority",
      missingAuthority: "quarantined",
      replay: "unchanged",
      prior,
      recovered: totals,
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  if (process.argv.length !== 2) {
    console.error("fixture_only");
    process.exitCode = 1;
  } else {
    try {
      console.log(JSON.stringify(await recoveryDrill()));
    } catch {
      console.error("offline_recovery_drill_failed");
      process.exitCode = 1;
    }
  }
}
