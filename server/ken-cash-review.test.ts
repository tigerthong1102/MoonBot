import { afterEach, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";

const folders: string[] = [];
afterEach(() => {
  for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true });
});

function plan() {
  return {
    asOf: Date.now(), opening: 1400, floor: 600, capacity: 6,
    required: [200, 0], incoming: [0, 200],
    items: [
      { id: "A1", units: 4, cost: [400, 100], contribution: 800, requires: [], excludes: ["C"] },
      { id: "B", units: 2, cost: [200, 100], contribution: 500, requires: [], excludes: [] },
      { id: "C", units: 3, cost: [300, 200], contribution: 600, requires: [], excludes: [] },
      { id: "D", units: 1, cost: [100, 100], contribution: 200, requires: ["B"], excludes: [] },
    ],
  };
}

function read(input: unknown, { control = 1290, count = 1, enabled = true, expired = false } = {}) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "ken-review-")));
  folders.push(folder);
  const file = join(folder, "qa.sqlite");
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE ken_entries(entity TEXT,branch TEXT,period TEXT,currency TEXT,entry_id TEXT,amount_minor INTEGER);
    CREATE TABLE ken_control(entity TEXT,branch TEXT,period TEXT,currency TEXT,observed_ms INTEGER,expected_count INTEGER,expected_net INTEGER,cash_plan TEXT);
    INSERT INTO ken_entries VALUES ('A','HQ','2026-12','USD','sale',1290);`);
  const insert = db.prepare("INSERT INTO ken_control VALUES (?, 'HQ','2026-12','USD',?,?,?,?)");
  insert.run("X", Date.now(), 1, 1290, "unrelated");
  insert.run("A", Date.now(), count, control, typeof input === "string" ? input : JSON.stringify(input));
  db.close();
  const args = [join(process.cwd(), "skills/ken-operations/ledger.mjs"), file, "A", "HQ", "2026-12", "USD",
    String(Date.now() + (expired ? -1 : 60000)), "1"];
  if (enabled) args.push("--review-cash");
  const frame = { id: 1, jsonrpc: "2.0", method: "tools/call", params: { name: "reconcile_ledger", arguments: {} } };
  const child = spawnSync(process.execPath, args, { input: JSON.stringify(frame) + "\n", encoding: "utf8", timeout: 5000 });
  expect(child.status).toBe(0);
  const { result } = JSON.parse(child.stdout);
  return result.isError ? null : JSON.parse(result.content[0].text);
}

it("compares every payment checkpoint and does not treat the ledger or forecast as cash", () => {
  const a = read(plan());
  expect(a).toMatchObject({ status: "matched", paymentVerified: false, revenueVerified: false,
    cashReview: { action: "review_only", heldMinor: 0,
      onTime: { ids: ["A1", "B"], minimumMinor: 600, expectedContributionMinor: 1300, minimumIfDelayedMinor: 400 },
      delayed: { ids: ["A1"], minimumMinor: 700, expectedContributionMinor: 800 } } });
  for (const control of [1320, 1260]) {
    const b = read(plan(), { control });
    expect(b.cashReview).toMatchObject({ heldMinor: 30, mandatoryMinor: 200,
      alternative: {
        onTime: { ids: ["B", "D"], projectCostMinor: 500, minimumMinor: 870, minimumIfDelayedMinor: 670 },
        delayed: { ids: ["B", "D"], minimumMinor: 670, expectedContributionMinor: 700 },
      },
      onTime: { ids: ["A1"], minimumMinor: 770 },
      delayed: { ids: ["A1"], minimumMinor: 670 } });
  }
});

it("holds when baseline obligations breach the floor, data is incomplete, or approval expired", () => {
  const p = plan();
  p.required = [801, 0];
  expect(read(p).cashReview).toMatchObject({ action: "hold", onTime: null, delayed: null });
  expect(read(plan(), { count: 2 }).cashReview).toEqual({ action: "hold", reason: "incomplete_ledger" });
  expect(read(plan(), { expired: true })).toMatchObject({ status: "approval_expired" });
  expect(read(plan(), { expired: true })).not.toHaveProperty("cashReview");
  expect(read("unapproved", { enabled: false })).not.toHaveProperty("cashReview");
});

it("rejects ambiguous, misaligned, stale and out-of-range plans without releasing projects", () => {
  const p = plan();
  for (const bad of [
    { ...p, asOf: Date.now() - 3600001 }, { ...p, asOf: Date.now() + 60000 },
    { ...p, items: [p.items[0], p.items[0]] }, { ...p, items: [p.items[3]] },
    { ...p, incoming: [200] }, { ...p, required: [-1, 0] }, { ...p, extraCost: 1 },
    { ...p, opening: 2 ** 53 },
  ]) expect(read(bad)).toBeNull();
});

it("rejects a profitable-looking combination that dips below the floor before the last receipt", () => {
  const p = {
    ...plan(), opening: 900, floor: 500, required: [0, 100, 0], incoming: [0, 0, 900],
    items: [
      { id: "TRAIN", cost: [100, 0, 0], units: 1, contribution: -50, requires: [], excludes: [] },
      { id: "RUN", cost: [0, 200, 0], units: 1, contribution: 700, requires: ["TRAIN"], excludes: [] },
      { id: "LARGE", cost: [300, 100, 0], units: 2, contribution: 900, requires: [], excludes: [] },
    ],
  };
  const { cashReview } = read(p);
  expect(cashReview.onTime).toMatchObject({ ids: ["TRAIN", "RUN"], expectedContributionMinor: 650, minimumMinor: 500 });
  expect(cashReview.delayed).toEqual(cashReview.onTime);
  p.required[0] = 1;
  expect(read(p).cashReview.onTime.ids).toEqual([]);
  p.required[0] = 0;
  p.required[2] = 500;
  expect(read(p).cashReview).toMatchObject({ action: "hold", onTime: { ids: ["TRAIN", "RUN"] }, delayed: null });
});

it("rejects duplicate fields and amounts silently rounded to whole units by a JSON parser", () => {
  const raw = JSON.stringify(plan());
  const duplicate = raw.replace('"floor":600', '"floor":0,"floor":600');
  const rounded = raw.replace('"opening":1400', '"opening":1400.000000000000001');
  for (const input of [duplicate, rounded]) {
    expect(JSON.parse(input)).toEqual(JSON.parse(raw));
    expect(read(input)).toBeNull();
  }
});

it("keeps sums exact at the project and checkpoint limits", () => {
  const p = {
    ...plan(), floor: 0, opening: 1e12, capacity: 12,
    required: Array(24).fill(0), incoming: Array(24).fill(1e12),
    items: Array.from({ length: 12 }, (_, i) => ({
      id: "P" + i, cost: Array(24).fill(80000000000), units: 1, contribution: 1e12, requires: [], excludes: [],
    })),
  };
  const { cashReview } = read(p);
  expect(cashReview.onTime).toMatchObject({ units: 12, projectCostMinor: 23040000000000,
    expectedContributionMinor: 12e12, minimumIfDelayedMinor: -22040000000000 });
  expect(cashReview.delayed.ids).toEqual([]);
  expect(read({ ...p, opening: 1e12 + 1 })).toBeNull();
});
