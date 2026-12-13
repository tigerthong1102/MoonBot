import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { acquireLedger } from "../restore-guard.mjs";
import { periods } from "./periods.mjs";
import { loadFixture } from "./qualify.mjs";

test("separate simultaneous outstanding balances", () => assert.equal(loadFixture(12).peakOutstanding, 12));
test(
  "interrupted DDL and committed holds survive abrupt process exit",
  { skip: process.platform === "win32" },
  (t) => {
    const root = mkdtempSync(join(tmpdir(), "sb-interrupt-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const file = join(root, "first"),
      authority = join(root, "authority");
    const result = spawnSync(process.execPath, [
      "--input-type=module",
      "-e",
      `
 import {acquireLedger} from "${new URL("../restore-guard.mjs", import.meta.url).href}";
 import {periods} from "${new URL("./periods.mjs", import.meta.url).href}";
 const {ledger}=acquireLedger(process.argv[1],process.argv[2],"init-empty");
 const s=periods(ledger,"sandbox");
 s.run("UPDATE ai_controls SET paused=0");
 ledger.issue("owner");
 s.order("owner","plus");
 s.run("UPDATE ai_customers SET customer='ctm'");
 s.run("UPDATE orders SET session='payment'");
 s.run("UPDATE ai_contracts SET state='active'");
 const start=Date.now()-60000;
 const grant=s.grant(s.contract("owner"),{payment:"payment",subscription:"sub",plan:"plus",start,end:start+30*86400000,fee:null,invoice:null,tax:0});
 s.reserve("owner",grant,"req","openai/gpt-4.1-nano",500,1000);
 s.db.exec("BEGIN IMMEDIATE; CREATE TABLE partial_migration(id TEXT); UPDATE grants SET spent=0");
 process.kill(process.pid,"SIGKILL");
 `,
      file,
      authority,
    ]);
    assert.equal(result.signal, "SIGKILL", result.stderr.toString());
    const recovered = acquireLedger(join(root, "recovered"), authority, "recover-interrupted");
    const s = periods(recovered.ledger, "sandbox");
    assert.equal(s.current("owner").pending, 500);
    assert.equal(s.current("owner").spent, 500);
    assert.equal(s.get("SELECT 1 FROM sqlite_master WHERE name='partial_migration'"), undefined);
    recovered.finish();
  },
);
