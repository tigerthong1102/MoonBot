import { DatabaseSync } from "node:sqlite";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const script = fileURLToPath(new URL("../../apps/ai-pilot/server.mjs", import.meta.url));

it.skipIf(process.platform === "win32")("seals a drained server and fences a killed server across CLI processes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pilot-process-"));
  const env = { STARTUPBOT_PILOT_DB: join(dir, "db"), STARTUPBOT_PILOT_AUTHORITY: join(dir, "authority"), PORT: "0" };
  const run = command => spawnSync(process.execPath, [script, command], { env, encoding: "utf8", timeout: 10000 });
  let child;
  try {
    expect(run("budget-status").status).not.toBe(0);
    expect(run("init-empty").status).toBe(0);
    expect(run("init-empty").status).not.toBe(0);
    for (const signal of ["SIGTERM", "SIGKILL"]) {
      child = spawn(process.execPath, [script, "serve"], { env });
      const exit = once(child, "exit");
      await Promise.race([once(child.stdout, "data"), exit.then(() => { throw new Error("server exited before listening"); })]);
      expect(run("budget-status").stderr).toContain("locked");
      child.kill(signal);
      const [code, reason] = await exit;
      if (signal === "SIGTERM") {
        expect(code).toBe(0);
        expect(run("budget-status").status).toBe(0);
      } else {
        expect(reason).toBe(signal);
        expect(run("budget-status").stderr).toContain("interrupted_owner");
        env.STARTUPBOT_PILOT_DB = join(dir, "recovered");
        expect(run("restore-new").stderr).toContain("interrupted_owner");
        expect(run("recover-interrupted").status).toBe(0);
        expect(run("budget-status").status).toBe(0);
      }
    }
  } finally {
    if (child && child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
    rmSync(dir, {recursive:true, force:true});
  }
}, 30000);

it.skipIf(process.platform === "win32")("recovers committed WAL rows and excludes an unfinished SQL transaction after abrupt exit", () => {
  const dir = mkdtempSync(join(tmpdir(), "pilot-wal-"));
  const env = { STARTUPBOT_PILOT_DB: join(dir, "db"), STARTUPBOT_PILOT_AUTHORITY: join(dir, "authority") };
  const run = command => spawnSync(process.execPath, [script, command], { env, encoding: "utf8", timeout: 10000 });
  try {
    expect(run("init-empty").status).toBe(0);
    const module = new URL("../../apps/ai-pilot/restore-guard.mjs", import.meta.url);
    const crash = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { acquireLedger } from ${JSON.stringify(module.href)};
      const {ledger} = acquireLedger(process.env.STARTUPBOT_PILOT_DB, process.env.STARTUPBOT_PILOT_AUTHORITY,"serve");
      ledger.db.exec("PRAGMA wal_autocheckpoint=0");
      ledger.issue("committed");
      ledger.db.exec("BEGIN IMMEDIATE");
      ledger.issue("uncommitted");
      process.kill(process.pid,"SIGKILL");
    `], { env, timeout: 10000 });
    expect(crash.signal).toBe("SIGKILL");
    const stale = env.STARTUPBOT_PILOT_DB;
    env.STARTUPBOT_PILOT_DB = join(dir, "fresh");
    expect(run("recover-interrupted").status).toBe(0);
    const db = new DatabaseSync(env.STARTUPBOT_PILOT_DB, {readOnly:true});
    try {
      expect(db.prepare("SELECT id FROM users").all()).toEqual([{id:"committed"}]);
    } finally { db.close(); }
    env.STARTUPBOT_PILOT_DB = stale;
    expect(run("budget-status").stderr).toContain("ledger_rewind");
  } finally {
    rmSync(dir, {recursive:true, force:true});
  }
}, 30000);
