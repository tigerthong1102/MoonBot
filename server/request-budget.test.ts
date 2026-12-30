import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createRequestBudgets } from "./request-budget.ts";
import { ledgerCost, measuredSpend } from "./model-prices.ts";
import { appendUsage, readUsage, summarizeUsage } from "./usage-ledger.ts";
import { capStates } from "./usage-caps.ts";

const folders: string[] = [];
afterEach(() => { for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function factory() {
  const directory = mkdtempSync(join(tmpdir(), "request-budget-"));
  folders.push(directory);
  const root = { id: "request", bot: "lead" };
  let linked = false;
  const open = createRequestBudgets({ directory, activeRoots: () => new Set([root.id]),
    config: () => ({ usageCaps: { stops: "everything", run: { tokens: 100 }, server: { dailyTokens: 150 } } }) });
  return { open, root, parent: open("lead", true, () => linked ? root : undefined), link: () => { linked = true; } };
}

it("shares measured usage across delegated work and carries pre-delegation usage into the root", () => {
  const { open, root, parent, link } = factory();
  parent.before(); parent.record(40, 0); link();
  const child = open("child", true, () => root);
  child.before(); child.record(60, 0); child.finish();
  expect(parent.before).toThrow(/cap/);
  expect(open("child2", true, () => root).before).toThrow(/cap/);
  parent.finish();
  expect(open("lead", true, () => ({ ...root, id: "next" })).before).not.toThrow();
});

it.each(["run", "server", "bot"])("honors a decimal %s limit across pending receipts", scope => {
  const directory = mkdtempSync(join(tmpdir(), "request-budget-"));
  folders.push(directory);
  const limit = scope === "run" ? { run: { usd: 0.45 } } : scope === "server"
    ? { server: { dailyUsd: 0.45 } } : { bots: { lead: { monthlyUsd: 0.45 } } };
  const open = createRequestBudgets({ directory, activeRoots: () => new Set(["root"]),
    config: () => ({ usageCaps: { stops: "everything", ...limit } }) });
  const root = () => ({ id: "root", bot: "lead" });
  for (let i = 0; i < 3; i++) {
    const next = open(scope === "bot" ? "lead" : "worker-" + i, true, root);
    next.before();
    next.record(1, 0.15);
  }
  expect(open("lead", true, root).before).toThrow(/cap/);
});

it.each(["run", "server", "bot"])("retains decimal precision across receipts and root binding (%s)", scope => {
  const amounts = [0.12600000000000003, 0.1395, 0.18449999999999997];
  const directory = mkdtempSync(join(tmpdir(), "request-budget-"));
  folders.push(directory);
  for (const first of amounts) {
    const rest = amounts.filter(n => n !== first);
    for (const order of [[first, ...rest], [first, ...rest.reverse()]]) {
      const limit = scope === "run" ? { run: { usd: 0.45 } } : scope === "server"
        ? { server: { dailyUsd: 0.45 } } : { bots: { lead: { monthlyUsd: 0.45 } } };
      const open = createRequestBudgets({ directory, activeRoots: () => new Set(["root"]),
        config: () => ({ usageCaps: { stops: "everything", ...limit } }) });
      let linked = false;
      const root = () => linked ? { id: "root", bot: "lead" } : undefined;
      const a = open("lead", true, root);
      a.record(1, order[0]!);
      a.record(1, order[1]!);
      linked = true;
      const b = open("lead", true, root);
      b.before();
      b.record(1, order[2]!);
      expect(b.before).toThrow(/cap/);
    }
  }
});

it("keeps fractional estimates exact before and after the request settles", async () => {
  const directory = mkdtempSync(join(tmpdir(), "request-budget-"));
  folders.push(directory);
  const prices = { fixture: { inputPerMillion: 0.3333333333333333, outputPerMillion: 0.6666666666666667 } };
  const caps = { server: { dailyUsd: 0.01 }, run: { usd: 0.01 } };
  const open = createRequestBudgets({ directory, activeRoots: () => new Set(), config: () => ({ usageCaps: caps }) });
  const budget = open("lead", true, () => undefined);
  const now = new Date();
  for (const input of [41, 9959]) {
    budget.assertRun();
    const turn = { input, output: 10000 - input, driverKind: "pilot", model: "fixture", costUsd: null };
    const { usd, tokens } = measuredSpend(turn.model, turn.driverKind, { input, output: turn.output }, prices);
    budget.record(tokens!, usd!);
    await appendUsage(directory, { ...turn, ...ledgerCost(turn, prices), at: now.toISOString(),
      botId: "lead", botName: "Lead", instanceId: "fixture", threadId: "turn", trigger: { kind: "owner" } });
  }
  expect(budget.assertRun).toThrow(/cap/);
  budget.finish();
  const rows = readUsage(directory, { from: new Date(now.getTime() - 1), to: new Date(now.getTime() + 1) });
  expect(rows).toHaveLength(2);
  expect(summarizeUsage(rows, "bot", prices).total).toMatchObject({ costUsd: 0.01, billableUsd: 0.01, estimatedUsd: 0.01 });
  expect(capStates(caps, directory, now, {}).some(cap => cap.reached)).toBe(true);
  expect(capStates({ server: { dailyUsd: 0.010000000000000002 } }, directory, now, {}).some(cap => cap.reached)).toBe(false);
});

it("counts concurrent unfinished turns at server scope", () => {
  const { open } = factory();
  const a = open("a", true, () => undefined), b = open("b", true, () => undefined);
  a.record(80, 0); b.record(70, 0);
  expect(open("c", true, () => undefined).before).toThrow(/cap/);
});
