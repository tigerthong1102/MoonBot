import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import assert from "node:assert/strict";
import { Ledger } from "../ledger.mjs";
import { plans, scenario } from "./catalog.mjs";
import { periods } from "./periods.mjs";

export function loadFixture(count = 300) {
  const root = mkdtempSync(join(tmpdir(), "commercial-load-"));
  const ledger = new Ledger(join(root, "test.sqlite"));
  const s = periods(ledger, "sandbox");
  const grants = [],
    admission = [],
    payments = [],
    wall = performance.now(),
    cpu = process.cpuUsage();
  const pct = (list, p) => Number(list.sort((a, b) => a - b)[Math.ceil(list.length * p) - 1].toFixed(3));
  try {
    s.run("UPDATE ai_controls SET paused=0");
    for (let i = 0; i < count; i++) {
      const owner = "test" + i,
        plan = plans[i % 3].id;
      const start = Date.now() - 10000;
      ledger.issue(owner);
      const begin = performance.now();
      s.order(owner, plan);
      s.run("UPDATE ai_customers SET customer=? WHERE owner=?", owner, owner);
      s.run("UPDATE orders SET session=? WHERE owner=?", owner, owner);
      s.run("UPDATE ai_contracts SET state='active' WHERE owner=?", owner);
      const grant = s.grant(s.contract(owner), {
        payment: owner,
        subscription: owner,
        plan,
        start,
        end: start + 30 * 86400000,
        fee: null,
        tax: 0,
        invoice: null,
      });
      payments.push(performance.now() - begin);
      grants.push({ owner, grant });
    }
    for (const { owner, grant } of grants) {
      const begin = performance.now();
      s.reserve(owner, grant, "draft", "openai/gpt-4.1-nano", 1000, 1000);
      admission.push(performance.now() - begin);
    }
    assert.equal(s.get("SELECT sum(spent) n FROM grants").n, count * 1000);
    for (const { owner, grant } of grants) {
      assert.throws(
        () => s.reserve(owner, grant, "repeat", "openai/gpt-4.1-nano", 1, 1000),
        /allowance_exhausted/,
      );
      ledger.settle(owner, "draft", "gen-" + owner, 18);
      assert.equal(s.current(owner).spent, 18);
    }
    assert.equal(s.get("SELECT sum(spent) n FROM grants").n, count * 18);
    return {
      accounts: count,
      peakOutstanding: count,
      paymentP95ms: pct(payments, 0.95),
      reserveP95ms: pct(admission, 0.95),
      reserveP99ms: pct(admission, 0.99),
      wallMs: Math.round(performance.now() - wall),
      cpuMicros: process.cpuUsage(cpu),
      rssBytes: process.memoryUsage().rss,
    };
  } finally {
    ledger.db.close();
    rmSync(root, { recursive: true, force: true });
  }
}
if (import.meta.main) {
  for (const use of [25, 50, 75, 100])
    console.log(
      "Contribution cents",
      use,
      plans.map((p) => scenario(p.id, { use }).contribution),
    );
  console.log(loadFixture());
}
