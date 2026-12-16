// Bounded scenario analysis of an owner-prepared snapshot. No tool arguments or model-supplied amounts.
const amount = n => Number.isSafeInteger(n) && n >= 0 && n <= 1e12;
function check(ok) {
  if (!ok) throw Error("Invalid cash plan");
}
function fields(obj, keys) {
  check(obj && typeof obj === "object" && !Array.isArray(obj));
  check(Object.keys(obj).length === keys.length && keys.every(key => Object.hasOwn(obj, key)));
}

function parse(raw) {
  check(typeof raw === "string" && raw.length <= 16000);
  const p = JSON.parse(raw);
  // All allowed strings are whitespace-free ASCII. Reject duplicate keys and rounded numbers.
  check(JSON.stringify(p) === raw.replace(/[ \n\r\t]/g, ""));
  fields(p, ["asOf", "opening", "floor", "capacity", "required", "incoming", "items"]);
  check(Number.isSafeInteger(p.asOf) && [p.opening, p.floor, p.capacity].every(amount));
  check(Array.isArray(p.required) && p.required.length >= 1 && p.required.length <= 24);
  const series = v => Array.isArray(v) && v.length === p.required.length && v.every(amount);
  check(series(p.required) && series(p.incoming));
  check(Array.isArray(p.items) && p.items.length <= 12);
  const ids = new Set();
  for (const item of p.items) {
    fields(item, ["id", "cost", "units", "contribution", "requires", "excludes"]);
    check(typeof item.id === "string" && /^[A-Z0-9_-]{1,16}$/.test(item.id) && !ids.has(item.id));
    ids.add(item.id);
    check(series(item.cost) && amount(item.units) && typeof item.contribution === "number" &&
      amount(Math.abs(item.contribution)));
  }
  for (const item of p.items) {
    for (const list of [item.requires, item.excludes]) {
      check(Array.isArray(list) && list.every(id => id !== item.id && ids.has(id)));
    }
    const refs = [...item.requires, ...item.excludes];
    check(new Set(refs).size === refs.length);
  }
  return p;
}

function better(next, prev) {
  if (!prev) return true;
  for (const field of ["expectedContributionMinor", "minimumIfDelayedMinor", "minimumMinor"]) {
    if (next[field] !== prev[field]) return next[field] > prev[field];
  }
  return next.ids.length < prev.ids.length;
}

function rank(list, next) {
  if (better(next, list[0])) list.unshift(next);
  else if (better(next, list[1])) list[1] = next;
  if (list.length > 2) list.pop();
}

export function reviewCash(raw, { variance, complete, observed, oldest }) {
  if (!complete) return { action: "hold", reason: "incomplete_ledger" };
  const p = parse(raw);
  check(p.asOf >= oldest && p.asOf <= observed);
  const heldMinor = Math.abs(variance);
  const opening = p.opening - heldMinor;
  const mandatory = p.required.reduce((a, b) => a + b, 0);
  const early = [], late = [];
  // At most 12 projects × 24 checkpoints with amounts <= 10^12 keeps every sum exact.
  for (let mask = 0; opening >= p.floor && mask < 2 ** p.items.length; mask++) {
    const selected = p.items.filter((_, i) => mask & (1 << i));
    const units = selected.reduce((sum, item) => sum + item.units, 0);
    if (units > p.capacity) continue;
    const ids = selected.map(item => item.id);
    const has = id => ids.includes(id);
    if (selected.some(item => !item.requires.every(has) || item.excludes.some(has))) continue;
    const expectedContributionMinor = selected.reduce((sum, item) => sum + item.contribution, 0);
    let cash = opening, withoutReceipts = opening;
    let minimumMinor = opening, minimumIfDelayedMinor = opening;
    for (let i = 0; i < p.required.length; i++) {
      const due = selected.reduce((sum, item) => sum + item.cost[i], p.required[i]);
      cash += p.incoming[i] - due;
      withoutReceipts -= due;
      minimumMinor = Math.min(minimumMinor, cash);
      minimumIfDelayedMinor = Math.min(minimumIfDelayedMinor, withoutReceipts);
    }
    if (minimumMinor < p.floor) continue;
    const projectCostMinor = opening - withoutReceipts - mandatory;
    const candidate = { ids, units, projectCostMinor, expectedContributionMinor, minimumMinor, minimumIfDelayedMinor };
    rank(early, candidate);
    if (minimumIfDelayedMinor < p.floor) continue;
    rank(late, { ...candidate, minimumMinor: minimumIfDelayedMinor });
  }
  return {
    action: late.length ? "review_only" : "hold", asOf: new Date(p.asOf).toISOString(),
    openingMinor: p.opening, mandatoryMinor: mandatory, floorMinor: p.floor, heldMinor, capacity: p.capacity,
    onTime: early[0] ?? null, delayed: late[0] ?? null,
    alternative: { onTime: early[1] ?? null, delayed: late[1] ?? null },
  };
}
