import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { probeMcpServer } from "./mcp-probe.ts";

const modulePath = join(process.cwd(), "skills", "ken-operations", "ledger.mjs");
const folders: string[] = [];
afterEach(() => {
  for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true });
});

function fixture() {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "ken-ledger-")));
  folders.push(folder);
  const file = join(folder, "approved.sqlite");
  const db = new DatabaseSync(file);
  const time = Date.now();
  db.exec(`CREATE TABLE ken_entries(entity TEXT, branch TEXT, period TEXT, currency TEXT, entry_id TEXT, amount_minor INTEGER);
    CREATE TABLE ken_control(entity TEXT, branch TEXT, period TEXT, currency TEXT, observed_ms INTEGER, expected_count INTEGER, expected_net INTEGER);
    INSERT INTO ken_control VALUES ('A','B','2026-12','VND',${time},2,800);
    INSERT INTO ken_entries VALUES ('A','B','2026-12','VND','private-receipt',1000),
      ('A','B','2026-12','VND','private-refund',-200),('A','C','2026-12','VND','private',4000),
      ('X','B','2026-12','VND','private',8000),('A','B','2026-11','VND','private',500),
      ('A','B','2026-12','USD','private',100);`);
  db.close();
  const args = [modulePath, file, "A", "B", "2026-12", "VND", String(time + 3600000), "12"];
  function call(fields = {}) {
    const input = [{ method: "initialize" }, { method: "tools/call", params: { name: "reconcile_ledger", arguments: fields } }]
      .map((item, id) => JSON.stringify({ jsonrpc: "2.0", id, ...item })).join("\n") + "\n";
    const result = spawnSync(process.execPath, args, { input, encoding: "utf8", timeout: 5000 });
    expect(result.status).toBe(0);
    expect(result.stdout).not.toContain(file);
    expect(result.stdout).not.toContain("private");
    return JSON.parse(result.stdout.trim().split("\n").at(-1)!);
  }
  function change(sql: string) {
    const editor = new DatabaseSync(file);
    try { editor.exec(sql); } finally { editor.close(); }
  }
  return { call, file, change, args };
}

describe("Ken ledger over local MCP", () => {
  it("handshakes through StartupBot, nets refunds and exposes only aggregate results", async () => {
    const { call, file, args } = fixture();
    const before = readFileSync(file);
    expect(await probeMcpServer({ command: process.execPath, args, env: {}, enabled: false }, 5000))
      .toMatchObject({ ok: true, tools: [{ name: "reconcile_ledger" }] });
    const report = JSON.parse(call().result.content[0].text);
    expect(report.execution).toMatchObject({ tool: "reconcile_ledger", completedAt: expect.any(String), scope: "this read only" });
    expect(report).toMatchObject({
      evidence: "ledger_export", access: "read_completed", freshness: "within_limit", paymentVerified: false, revenueVerified: false,
      entity: "A", branch: "B", currency: "VND", entries: 2, netMinor: 800, varianceMinor: 0, status: "matched",
    });
    expect(call({ branch: "C" }).error.code).toBe(-32602);
    expect(readFileSync(file).equals(before)).toBe(true);
  });
  it("separates dates from signed amounts and gives the specialist an exact reconciliation to forward", () => {
    const { call, change } = fixture();
    const amount = "UPDATE ken_entries SET amount_minor=12600200 WHERE entry_id='private-receipt';";
    change(amount + "UPDATE ken_control SET expected_net=12900000");
    const report = JSON.parse(call().result.content[0].text);
    expect(report).toMatchObject({ status: "mismatch", netMinor: 12600000, expectedMinor: 12900000,
      varianceMinor: -300000, reconciliation: "VND minor units: ledger 12600000 - control (12900000) = variance -300000" });
    expect(new Date(report.observedAt).toISOString()).toBe(report.observedAt);
    expect(new Date(report.execution.completedAt).toISOString()).toBe(report.execution.completedAt);
    expect(Date.parse(report.observedAt)).toBeLessThanOrEqual(Date.parse(report.execution.completedAt));
    expect(Object.keys(report).filter(key => typeof report[key] === "number").sort()).toEqual(
      ["entries", "expectedEntries", "expectedMinor", "netMinor", "varianceMinor"]);
    change("UPDATE ken_entries SET amount_minor=100 WHERE entry_id='private-receipt'; UPDATE ken_control SET expected_net=-150");
    const reversal = JSON.parse(call().result.content[0].text);
    expect(reversal.reconciliation).toBe("VND minor units: ledger -100 - control (-150) = variance 50");
  });
  it("reports expired approval as a terminal hold without opening the file or encouraging retries", () => {
    const { args, file, call } = fixture();
    args[6] = String(Date.now() - 1);
    rmSync(file);
    const { result } = call();
    expect(result.isError).toBeUndefined();
    const hold = JSON.parse(result.content[0].text);
    expect(hold).toMatchObject({ status: "approval_expired", evidence: "none", retryable: false,
      execution: { tool: "reconcile_ledger", attempted: true, resultReleased: false },
      action: "hold", paymentVerified: false, revenueVerified: false });
    expect(result.content[0].text).not.toMatch(/Minor|observed|entries|read_completed/);
    args[6] = "not a timestamp";
    expect(call().result.isError).toBe(true);
  });
  it("declines live exports and numeric scopes that could merge different company codes", () => {
    const { call, change } = fixture();
    change("DROP TABLE ken_entries; CREATE TABLE ken_entries(entity INTEGER,branch TEXT,period TEXT,currency TEXT,entry_id TEXT,amount_minor INTEGER)");
    expect(call().result.isError).toBe(true);
    const standalone = fixture();
    writeFileSync(standalone.file + "-wal", "");
    expect(standalone.call().result.isError).toBe(true);
  });
  it("holds stale, duplicate or missing evidence and distinguishes amount and count mismatches", () => {
    const { call, change } = fixture();
    change("UPDATE ken_control SET expected_net=850");
    expect(JSON.parse(call().result.content[0].text)).toMatchObject({ status: "mismatch", varianceMinor: -50 });
    change("UPDATE ken_control SET expected_net=800,expected_count=3");
    expect(JSON.parse(call().result.content[0].text)).toMatchObject({ status: "mismatch", varianceMinor: 0 });
    change("INSERT INTO ken_entries SELECT * FROM ken_entries WHERE entry_id='private-refund'");
    expect(call().result.isError).toBe(true);
    change("DELETE FROM ken_entries;UPDATE ken_control SET expected_net=0,expected_count=0");
    expect(JSON.parse(call().result.content[0].text)).toMatchObject({ status: "empty" });
    change("UPDATE ken_control SET observed_ms=1");
    expect(call().result.isError).toBe(true);
    change("DELETE FROM ken_control");
    expect(call().result.isError).toBe(true);
  });
});
