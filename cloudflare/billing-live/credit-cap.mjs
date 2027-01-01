import { creditOnKey } from "../../apps/ai-pilot/commercial/credit-usage.mjs";
import { micros, RejectedCreditLimit } from "../../apps/ai-pilot/commercial/inference.mjs";
import { policyFor } from "../../apps/ai-pilot/commercial/live-routes.mjs";
import { acceptedTerms } from "../../apps/ai-pilot/commercial/managed-terms.mjs";
import { requireState as check } from "../../apps/ai-pilot/commercial/periods.mjs";
import { sendCreditLimit } from "../../apps/ai-pilot/commercial/provider-credit-limit.mjs";
import { expiresAt } from "./credit-policy.mjs";
import { creditSpend } from "./credit-spend.mjs";

const safe = n => Number.isSafeInteger(n) && n >= 0;
const hash = /^[a-f0-9]{64}$/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const assert = condition => check(condition, "credit_cap_review");

export function installCreditCap(s, { enabled = () => false, api, router, lots }) {
  const { workspace, guardrail } = router;
  assert(s.environment === "live" && !s.prepaidPass && uuid.test(workspace) && uuid.test(guardrail));
  const active = () => (typeof enabled === "function" ? enabled() : enabled) === true;
  const running = new Map(), proofs = new Map();
  const { get, run } = s;
  s.ledger.tx(() => {
    s.db.exec(`CREATE TABLE IF NOT EXISTS credit_caps(
      grantId TEXT PRIMARY KEY REFERENCES ai_keys(grantId),owner TEXT NOT NULL,hash TEXT NOT NULL UNIQUE,
      workspace TEXT NOT NULL,expires INTEGER NOT NULL,cap INTEGER NOT NULL,requested INTEGER,dispatched INTEGER NOT NULL DEFAULT 0,
      checked INTEGER NOT NULL DEFAULT 0)`);
    const columns = s.all("PRAGMA table_info(credit_caps)");
    for (const name of ["generation", "rejections", "retryAt"]) {
      if (!columns.some(column => column.name === name))
        s.db.exec("ALTER TABLE credit_caps ADD COLUMN " + name + " INTEGER NOT NULL DEFAULT 0");
    }
  });

  // Only an explicitly purchased, paid extra-v2 lot authorizes extra spending.
  // An expired/frozen lot contributes its earlier actual spend, never its balance.
  function balance(g) {
    if (!active() || !s.monthlyChat || g.ceiling != null) return 0;
    const plan = s.catalog.read(g.revision).plans.find(p => p.id === g.plan);
    if (plan?.version !== "ai-v2" || plan.weekReset !== "period" || plan.concurrency !== 1 || plan.daily || plan.weekly)
      return 0;
    const summary = lots.summary(g.owner);
    const now = Date.now();
    let amount = 0;
    for (const l of summary.lots) {
      assert(l.start <= now && now < l.end && expiresAt(l.start) === l.end &&
        safe(l.spent) && safe(l.credits) && l.credits > l.spent && l.available === l.credits - l.spent);
      amount += l.available;
    }
    assert(safe(amount) && amount === summary.available);
    return amount;
  }

  function snapshot(owner) {
    const g = s.active(owner), c = s.contract(owner);
    assert(g.owner === owner && g.payment && acceptedTerms(s, owner) && c?.phase === "paid" &&
      c.currency === "USD" && c.subscription && c.orderId === g.orderId && !c.retired);
    const k = get("SELECT grantId,hash,workspace,name,state,cap FROM ai_keys WHERE grantId=?", g.id);
    assert(k?.state === "ready" && k.workspace === workspace && hash.test(k.hash) && k.name &&
      safe(k.cap) && safe(g.spent) && safe(g.credits) && g.credits > 0 && g.spent <= g.credits);
    const prior = get("SELECT * FROM credit_caps WHERE grantId=?", g.id);
    if (prior) assert(prior.owner === owner && prior.hash === k.hash && prior.workspace === workspace &&
      prior.expires === g.end && prior.cap === k.cap);
    else assert(k.cap === g.credits);
    const extra = creditOnKey(s, g);
    const target = g.credits + extra + balance(g);
    const spent = g.spent + extra;
    assert(safe(target) && safe(spent) && spent <= target && spent <= k.cap &&
      micros(target / 1e6) === target);
    return { g, k, prior, spent, target };
  }

  function proven(row) {
    const { g, k, prior, target } = row;
    if (prior?.requested != null || target !== k.cap) return false;
    if (target === g.credits) return true;
    const p = proofs.get(g.owner), age = Date.now() - (p?.at ?? 0);
    return !!p && p.grantId === g.id && p.hash === k.hash && p.cap === target && age >= 0 && age <= 30000;
  }

  function ready(owner) {
    try { return proven(snapshot(owner)); }
    catch { return false; }
  }

  s.creditSpend = creditSpend(s, {
    enabled: active,
    optedIn: (owner, g) => owner === g.owner && balance(g) > 0,
    verifiedCap(g, k) {
      const row = snapshot(g.owner);
      return row.g.id === g.id && row.k.hash === k.hash && proven(row) ? row.k.cap : false;
    },
  });

  async function read({ g, k, spent }) {
    const [{ data }, assignment, policy] = await Promise.all([
      api("keys/" + k.hash),
      api("guardrails/policies/assignments/api-keys/" + k.hash + "?workspace_id=" + workspace + "&policy_type=model_availability"),
      api("guardrails/policies/model-availability/" + guardrail + "?workspace_id=" + workspace),
    ]);
    policyFor(policy.data, guardrail, "live");
    const policies = assignment.data?.policy_ids;
    assert(Array.isArray(policies) && policies.length === 1 && policies[0] === guardrail &&
      data?.hash === k.hash && data.name === k.name && data.workspace_id === workspace &&
      data.disabled === false && data.limit_reset === null && data.include_byok_in_limit === true &&
      Date.parse(data.expires_at) === g.end && micros(data.usage) <= spent);
    const limit = micros(data.limit);
    assert(limit >= spent && Number(data.limit) === limit / 1e6);
    return limit;
  }

  function sameKey(before, after) {
    return before.g.id === after.g.id && before.k.hash === after.k.hash &&
      before.k.name === after.k.name && before.k.cap === after.k.cap && before.g.end === after.g.end;
  }

  function accept(row, limit, generation) {
    return s.ledger.tx(() => {
      const { g, k } = row;
      const current = snapshot(g.owner);
      assert(sameKey(row, current) && current.prior?.requested === limit && limit >= current.spent);
      assert(run(`UPDATE ai_keys SET cap=? WHERE grantId=? AND state='ready' AND cap=? AND hash=?`,
        limit, g.id, k.cap, k.hash).changes === 1);
      assert(run(`UPDATE credit_caps SET cap=?,requested=NULL,dispatched=0,checked=?,rejections=0,retryAt=0
        WHERE grantId=? AND hash=? AND requested=? AND dispatched=1 AND generation=?`,
        limit, Date.now(), g.id, k.hash, limit, generation).changes === 1);
      s.audit("credit_cap_verified", g.id, { cap: limit });
      return snapshot(g.owner);
    });
  }

  function reject({ g, k, prior, target }, generation, error) {
    // The same grant can cycle from A to B to A. A late response belongs
    // only to its own dispatched write, even if the next target also equals B.
    s.ledger.tx(() => {
      const failures = prior?.rejections ?? 0;
      const delay = Math.min(3600000, 15000 * 2 ** Math.min(8, failures));
      // Keep throttled updates recoverable. Stop repeated configuration failures for this grant.
      const exhausted = !error.rateLimited && failures + 1 >= 8;
      const retryAt = Math.max(error.retryAt, exhausted ? g.end : Date.now() + delay);
      assert(run(`UPDATE credit_caps SET requested=NULL,dispatched=0,rejections=rejections+1,retryAt=?
        WHERE grantId=? AND owner=? AND hash=? AND workspace=? AND expires=? AND cap=?
          AND requested=? AND dispatched=1 AND generation=?`,
        retryAt, g.id, g.owner, k.hash, workspace, g.end, k.cap, target, generation).changes === 1);
      s.audit("credit_cap_rejected", g.id, { code: error.message, retryAt });
    });
  }

  async function reconcile(owner, shrinkOnly = false) {
    proofs.delete(owner);
    let row = snapshot(owner);
    if (proven(row)) return true;
    if (row.prior?.requested == null && row.target !== row.k.cap && row.prior?.retryAt > Date.now()) return false;
    let actual = await read(row);
    if (row.prior?.requested != null) {
      // An unacknowledged PATCH stays blocked until readback proves that
      // exact write. A stale pre-write value never authorizes a second send.
      row = accept(row, actual, row.prior.generation);
    }
    assert(actual === row.k.cap);
    if (row.target !== actual) {
      const increase = row.target > actual;
      if (increase) {
        assert(!shrinkOnly);
        await s.funding.refresh();
        const pending = s.funding.pending?.();
        if (pending) await pending;
      }
      const { g, k, target } = row;
      const generation = (row.prior?.generation ?? 0) + 1;
      s.ledger.tx(() => {
        const current = snapshot(owner);
        assert(sameKey(row, current) && current.spent === row.spent && current.target === target &&
          !current.g.pending && current.prior?.requested == null);
        if (increase) {
          assert(!get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='hosted_upgrades'") ||
            !get("SELECT 1 FROM hosted_upgrades WHERE grantId=? AND state='pending'", g.id));
          s.funding.requireCoverage("provision");
        }
        run(`INSERT OR IGNORE INTO credit_caps(grantId,owner,hash,workspace,expires,cap)
          VALUES(?,?,?,?,?,?)`, g.id, owner, k.hash, workspace, g.end, actual);
        assert(run(`UPDATE credit_caps SET requested=?,generation=? WHERE grantId=? AND hash=? AND cap=?
          AND requested IS NULL AND dispatched=0 AND generation=? AND retryAt<=?`,
          target, generation, g.id, k.hash, actual, generation - 1, Date.now()).changes === 1);
        s.audit("credit_cap_requested", g.id, { from: actual, to: target });
      });
      try { await sendCreditLimit(s, api, g.id, k.hash, target); }
      catch (error) {
        if (error instanceof RejectedCreditLimit) {
          reject(row, generation, error);
          return false;
        }
        // Every ambiguous write stays dispatched until exact readback.
      }
      actual = await read(row);
      row = accept(row, actual, generation);
    }
    const current = snapshot(owner);
    // A hold or expiry may have arrived while the provider applied an increase.
    if (!shrinkOnly && sameKey(row, current) && current.target < actual) return reconcile(owner, true);
    assert(sameKey(row, current) && actual === current.target && current.prior?.requested == null);
    remember(current);
    return ready(owner);
  }

  function remember({g,k}) {
    if (!proofs.has(g.owner) && proofs.size >= 512) proofs.delete(proofs.keys().next().value);
    proofs.set(g.owner, {grantId:g.id,hash:k.hash,cap:k.cap,at:Date.now()});
  }

  // A slow route, funding or offer read can outlive the 30s proof. Only
  // refresh by GET. Never resize a key or replay a purchase or generation.
  function pin(owner) {
    const before = snapshot(owner);
    return async function recheck() {
      const row = snapshot(owner);
      assert(sameKey(before,row));
      if (proven(row)) return;
      assert(row.target === row.k.cap && row.prior?.requested == null && !row.g.pending);
      const actual = await read(row);
      const after = snapshot(owner);
      assert(sameKey(row,after) && actual === after.k.cap && actual === after.target &&
        row.spent === after.spent && after.prior?.requested == null && !after.g.pending);
      remember(after);
    };
  }

  function sync(owner) {
    if (!running.has(owner))
      running.set(owner, reconcile(owner).catch(() => false).finally(() => running.delete(owner)));
    return running.get(owner);
  }

  return { sync, ready, pin };
}
