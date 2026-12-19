import assert from "node:assert/strict";
import { mkdirSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { symbol, variants } from "./company.mjs";

const change = z.strictObject({
  kind: z.enum(["note", "guidance", "clear", "avoid", "allow", "pause", "resume"]),
  subject: z.string().max(96),
  ticker: z.union([symbol, z.literal("")]),
  text: z.string().trim().min(1).max(600),
  version: z.number().int().nonnegative(),
  market: z.enum(["us", "crypto"]),
});
const filename = "owner-status.json";
const record = change.extend({ at: z.number().int().positive() });
export function instructions(store, seed) {
  const changes = store.has(filename) ? z.array(record).parse(store.get(filename)) : [];
  const avoided = new Set();
  let paused = false,
    guidance = "";
  for (const [i, r] of changes.entries()) {
    assert.ok(r.market === seed.market && r.version === i, "Inconsistent owner history");
    if (r.kind === "guidance") guidance = r.text;
    if (r.kind === "clear") guidance = "";
    if (r.kind === "pause") paused = true;
    if (r.kind === "resume") paused = false;
    if (r.kind === "avoid") avoided.add(r.ticker);
    if (r.kind === "allow") avoided.delete(r.ticker);
  }
  return { changes, current: { version: changes.length, paused, avoid: [...avoided], guidance } };
}

export function recordChange(store, input, now = Date.now()) {
  const lock = join(store.root, "review.lock");
  mkdirSync(lock);
  try {
    const seed = store.get("seed.json");
    const row = change.parse(input);
    const { changes, current } = instructions(store, seed);
    assert.ok(row.version === current.version && row.market === seed.market, "Reload Status");
    if (row.subject !== "portfolio") {
      const [day, id, index, ...rest] = row.subject.split("/");
      assert.ok(!rest.length && variants.includes(id));
      const r = store.get("journal.json").history.find((h) => h.day === day);
      assert.ok(
        r?.accounts[id] &&
          (index === "decision" || (String(Number(index)) === index && r.accounts[id].trades[index]?.symbol)),
      );
    }
    if (["avoid", "allow"].includes(row.kind)) {
      assert.ok(Object.values(seed.companies).some((c) => c.watch.includes(row.ticker)));
      assert.equal(current.avoid.includes(row.ticker), row.kind === "allow");
    } else assert.equal(row.ticker, "");
    if (["pause", "resume"].includes(row.kind)) assert.equal(current.paused, row.kind === "resume");
    if (row.kind === "clear") assert.ok(current.guidance);
    changes.push(record.parse({ ...row, at: now }));
    store.put(filename, changes);
  } finally {
    rmdirSync(lock);
  }
}

// All arms of a comparison read the same owner brief, including after a restart.
export function policyForReview(store, seed, day) {
  const file = day + "_instructions.json";
  const { current, changes } = instructions(store, seed);
  if (!store.has(file)) store.put(file, { market: seed.market, ...current });
  const frozen = store.get(file);
  assert.ok(
    frozen.market === seed.market &&
      Number.isInteger(frozen.version) &&
      frozen.version >= 0 &&
      frozen.version <= current.version,
  );
  const result = instructions({ has: () => true, get: () => changes.slice(0, frozen.version) }, seed).current;
  assert.deepEqual(frozen, { market: seed.market, ...result });
  return result;
}

// A restriction made after planning can tighten execution, never reopen a denied buy.
export function executionLimits(store, seed, day, recorded) {
  const { current, changes } = instructions(store, seed);
  const planned = store.has(day + "_instructions.json") ? policyForReview(store, seed, day) : current;
  if (recorded) {
    assert.equal(recorded.planned, planned.version, "Missing decision snapshot");
    assert.ok(recorded.version <= current.version, "Incomplete owner history");
  }
  // A temporary veto invalidates the purchase even if it has already been lifted.
  const later = changes.slice(planned.version);
  return {
    paused: planned.paused || later.some((change) => change.kind === "pause"),
    avoid: [
      ...new Set([
        ...planned.avoid,
        ...later.filter((change) => change.kind === "avoid").map((change) => change.ticker),
      ]),
    ],
    version: current.version,
    planned: planned.version,
  };
}
