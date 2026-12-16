import { heldExposure } from "./cost-risk.mjs";
import { sandboxKeyLimit, sandboxTotalLimit } from "./allowance.mjs";
import { Fault } from "../ledger.mjs";

export function usdMicros(value, up = false) {
  if (!Number.isFinite(value) || value < 0) throw new Fault(503, "funding_unknown");
  const [mantissa, exponent = "0"] = String(value).split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  const digits = BigInt(whole + fraction);
  const shift = 6 + Number(exponent) - fraction.length;
  const scale = 10n ** BigInt(Math.abs(shift));
  const n = Number(shift >= 0 ? digits * scale : (digits + (up ? scale - 1n : 0n)) / scale);
  if (!Number.isSafeInteger(n)) throw new Fault(503, "funding_unknown");
  return n;
}

export function providerAmounts(data) {
  return { credits: usdMicros(data?.total_credits), used: usdMicros(data?.total_usage, true) };
}

export function settled(s) {
  return s.get("SELECT coalesce(sum(cost),0) n FROM requests WHERE state='settled'").n;
}

function commitments(s, now) {
  const pending = s.get(
    "SELECT count(*) n FROM ai_contracts WHERE retired=0 AND subscription IS NULL AND state='pending'",
  ).n;
  const held = heldExposure(s);
  const allocated = s.get("SELECT coalesce(sum(cap),0) n FROM ai_keys").n;
  const paid = s.get(
    `SELECT count(*)-count(k.grantId) unissued,
     coalesce(sum(max(0,min(g.credits,coalesce(k.cap,?))-g.spent)),0) remaining
     FROM grants g JOIN ai_periods p ON p.grantId=g.id LEFT JOIN ai_keys k ON k.grantId=g.id
     WHERE g.end>?`,
    sandboxKeyLimit,
    now,
  );
  return {
    pending,
    held,
    committed: held + paid.remaining + pending * sandboxKeyLimit,
    keyCommitted: allocated + (paid.unissued + pending) * sandboxKeyLimit,
  };
}

function validDeclaration(declaration, now) {
  if (!declaration) return false;
  const { micros, checkedAt, expiresAt, evidence } = declaration;
  return (
    Number.isSafeInteger(micros) &&
    micros > 0 &&
    micros <= sandboxTotalLimit &&
    Number.isSafeInteger(checkedAt) &&
    checkedAt > 0 &&
    checkedAt <= now &&
    Number.isSafeInteger(expiresAt) &&
    now < expiresAt &&
    expiresAt - checkedAt <= 86400000 &&
    typeof evidence === "string" &&
    /^[A-Za-z0-9._-]{1,80}$/.test(evidence)
  );
}

export function fundingHistory(s, workspace) {
  s.db.exec(`CREATE TABLE IF NOT EXISTS ai_funding_history(
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), workspace TEXT NOT NULL,
    external INTEGER NOT NULL, observed INTEGER NOT NULL)`);
  return function remember(used, baseline) {
    return s.ledger.tx(() => {
      // Unverified holds and racing settlements cannot lower this floor.
      const external = Math.max(0, used - baseline);
      const history = s.get(
        `INSERT INTO ai_funding_history VALUES(1,?,?,?)
         ON CONFLICT(singleton) DO UPDATE SET external=max(external,excluded.external),
         observed=max(observed,excluded.observed) WHERE workspace=excluded.workspace
         RETURNING external,observed`, workspace, external, used,
      );
      if (!history) throw new Fault(409, "workspace_budget");
      return history;
    });
  };
}

export function fundingDebit(sample, cost) {
  const debit = Math.max(cost + sample.external, sample.observed, sample.used + (cost - sample.baseline));
  if (!Number.isSafeInteger(debit) || debit < 0) throw new Fault(503, "funding_unknown");
  return debit;
}

export function sandboxFunding(s, read, workspace) {
  if (s.environment !== "sandbox") throw new Fault(409, "sandbox_only");
  s.db.exec("CREATE TABLE IF NOT EXISTS ai_funding_low(singleton INTEGER PRIMARY KEY CHECK(singleton=1), at INTEGER NOT NULL)");
  const remember = fundingHistory(s, workspace);
  let sample, running, previous;
  function snapshot(now = Date.now()) {
    const usage = commitments(s, now);
    const at = sample?.at ?? null;
    const unknown = {
      ...usage,
      at,
      source: "unknown",
      expiresAt: null,
      status: "unknown",
      workspaceRemaining: null,
      capacity: null,
      headroom: null,
      newOrders: 0,
    };
    if (!sample || now < at || now - at > 30000) return unknown;
    const declared = sample.credits === null;
    if (declared) {
      if (!validDeclaration(sample.prepaid, now)) return unknown;
      const low = s.get(
        `SELECT 1 FROM ai_history WHERE action='funding' AND subject='low'
         AND at>=? AND json_extract(detail,'$.source')='provider' LIMIT 1`,
        sample.prepaid.checkedAt,
      );
      if (low || s.get("SELECT 1 FROM ai_funding_low WHERE at>=?", sample.prepaid.checkedAt)) return unknown;
    }
    const cost = settled(s);
    if (!Number.isSafeInteger(cost) || cost < sample.baseline) return unknown;
    const workspaceRemaining = Math.max(0, sample.limitMicros - cost);
    const available = declared ? sample.prepaid.micros - cost : sample.credits - fundingDebit(sample, cost);
    const capacity = Math.max(0, Math.min(workspaceRemaining, available));
    const headroom = Math.max(0, Math.min(capacity - usage.committed, sandboxTotalLimit - usage.keyCommitted));
    return {
      ...usage,
      at,
      source: declared ? "declared" : "provider",
      expiresAt: declared ? sample.prepaid.expiresAt : null,
      status: capacity > 0 && capacity >= usage.committed ? "funded" : "low",
      workspaceRemaining,
      capacity,
      headroom,
      newOrders: Math.floor(headroom / sandboxKeyLimit),
    };
  }
  async function measure() {
    const at = Date.now();
    const baseline = settled(s);
    sample = undefined;
    const { limit, credits, used, prepaid } = await read();
    const limitMicros = usdMicros(limit);
    const balance = credits === null ? null : { used, baseline, ...remember(used, baseline) };
    const status = !balance ? "unknown" : credits - fundingDebit(balance, settled(s)) >= limitMicros ? "funded" : "low";
    if (status === "low")
      s.run("INSERT INTO ai_funding_low VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET at=max(at,excluded.at)", Date.now());
    sample = { at, baseline, limitMicros, credits, prepaid, ...balance };
    const sandbox = snapshot();
    const transition = sandbox.status + ":" + sandbox.source + ":" + status;
    if (previous !== transition) {
      s.audit("funding", status === "low" ? "low" : sandbox.status, {
        coverage: sandbox.status,
        source: sandbox.source,
        committed: sandbox.committed,
        newOrders: sandbox.newOrders,
      });
      previous = transition;
    }
    return { at, limit, status, sandbox };
  }
  function refresh() {
    running ??= measure().finally(() => {
      running = undefined;
    });
    return running;
  }
  function requireCoverage(action) {
    const state = snapshot();
    if (state.status === "unknown") throw new Fault(503, "funding_unknown");
    if (state.status === "low") throw new Fault(409, "funding_low");
    if (action === "checkout" && state.keyCommitted > sandboxTotalLimit) throw new Fault(409, "staging_limit");
  }
  return { refresh, snapshot, requireCoverage, pending: () => running };
}
