import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { it, expect } from "vitest";
import { hostTimeout } from "../../server/testing/host-timeout.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const suites = {
  "Adaptive-6M/continuity.test.mjs": ["Ordinary decisions", "the last complete US session", "observations only store"],
  "Adaptive-6M/opportunity.test.mjs": ["stale, crossed", "unknown downside", "independent challenge"],
  "Adaptive-6M/test.mjs": ["policy import and listener"],
  "Recovery-6M/test.mjs": ["Contradictory holds"],
  "Recovery-6M/cross.test.mjs": ["AI totals agree"],
  "Recovery-6M/freshness.test.mjs": ["Recovery excludes", "Recovery reconciles timestamps", "partial provider coverage", "a fresh crypto mark", "early close"],
  "Briefing-6M/brief.test.mjs": [
    "A duplicated endpoint", "Intraday refusals", "Receipt dates", "Duplicate receipts", "A cached news",
    "Daily, seven", "A missing meter", "Calls belong", "No fills inferred", "Triage alone", "Unverified news",
  ],
};

// Only the archived replay needs private portfolios. In CI run the synthetic
// cases from each suite against the checkout and refuse any live dependency.
it("runs Ken paper scenarios without accounts, broker access or archived ledgers", () => {
  const dir = mkdtempSync(join(tmpdir(), "ken-paper-"));
  try {
    const runtime = "Paper-6M-runtime-806269f174";
    const put = (file, content) => {
      const dest = join(dir, file);
      mkdirSync(join(dest, ".."), { recursive: true });
      writeFileSync(dest, content);
    };
    cpSync(join(root, "evals/ken-paper/mac-comparison"), dir, { recursive: true, filter: path => !path.endsWith(".json") });
    for (const module of ["company", "equities", "portfolio", "owner-status", "underwrite", "coinbase", "filings"]) {
      const file = "evals/ken-paper/" + module + ".mjs";
      put(runtime + "/" + file, "export * from " + JSON.stringify(pathToFileURL(join(root, file)).href));
    }
    put(runtime + "/package.json", '{"type":"module"}');
    put("node_modules/zod/index.js", "module.exports = require(" + JSON.stringify(join(root, "node_modules/zod")) + ")");
    const block = (file, names) => put(file + ".mjs", names.split(" ").map(name =>
      'export function ' + name + '(){ throw new Error("Unavailable in offline QA: ' + name + '") }'
    ).join("\n"));
    block(runtime + "/monitor/alpaca", "connect");
    block(runtime + "/monitor/broker", "audit");
    block(runtime + "/monitor/paper", "history reconcile");
    put(runtime + "/monitor/engine.mjs", `
      export const utc = at => new Date(at).toISOString().slice(0,10);
      export function inWindow() { throw new Error("No trading sessions in offline QA"); }
      export { inWindow as openDay, inWindow as valid };
    `);
    for (const [market, folder] of [["us", "US-Equities"], ["crypto", "Crypto-USD"]]) {
      const org = {
        watch: [market === "us" ? "MSFT" : "ETH"], desks: [{}, {}], board: [{}, {}], hourUTC: 16,
        maxNamePct: 15, minCashPct: 20, freezePct: 5, drawdownPct: 8, firstPct: 5, sectorPct: 25, minDollarVolume: 1e6,
      };
      put(folder + "-6M-2026-12/seed.json", JSON.stringify({
        market, capitalUSD: 50000, start: "2026-12-20", end: "2027-06-20", companies: { "strong-both": org },
      }));
    }
    block("Recovery-6M/extended", "xNext");
    block("Recovery-6M/monitor", "next applySession markNow");
    block("Recovery-6M/x-data", "tickers ticker materials books listing guide");
    block("Briefing-6M/research", "withNews");
    block("Briefing-6M/cadence", "anchor due slotAt period previousSlot");
    const { PATH, SystemRoot } = process.env;
    const cases = Object.values(suites).flat();
    const run = spawnSync(process.execPath, [
      "--test", "--test-concurrency=2", "--test-reporter=tap",
      "--test-name-pattern=^(" + cases.join("|") + ")", ...Object.keys(suites).map(file => join(dir, file)),
    ], { cwd: join(dir, runtime), encoding: "utf8", timeout: hostTimeout(45000), env: { PATH, SystemRoot, HOME: dir, TMPDIR: dir } });
    expect(run.error).toBeUndefined();
    expect(run.status, run.stdout + run.stderr).toBe(0);
    for (const title of cases) expect(run.stdout).toContain("# Subtest: " + title);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, hostTimeout(60000));
