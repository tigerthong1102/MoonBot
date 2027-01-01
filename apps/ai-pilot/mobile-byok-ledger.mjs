import { Fault } from "./ledger.mjs";

export function migrateMobileProviders(ledger) {
  ledger.tx(() => {
    const db = ledger.db;
    const has = (table, column) => db.prepare(`PRAGMA table_info(${table})`).all().some(row => row.name === column);
    for (const table of ["mobile_provider_keys", "mobile_byok_threads", "mobile_byok_usage", "mobile_byok_rejections"]) {
      if (!has(table, "provider")) db.exec(`ALTER TABLE ${table} ADD COLUMN provider TEXT NOT NULL DEFAULT 'openrouter'`);
    }
    if (!has("mobile_byok_usage", "policy")) db.exec("ALTER TABLE mobile_byok_usage ADD COLUMN policy TEXT");
    for (const [name,type] of [["streamEvidence","TEXT"],["reviewToken","TEXT"],["reviewUntil","INTEGER"],["streamUSD","TEXT"],["upstreamByok","INTEGER"],["sessionProof","TEXT"],["reconciledAt","INTEGER"],["evidenceSource","TEXT"],["evidenceHash","TEXT"]]) {
      if (!has("mobile_byok_usage",name)) db.exec(`ALTER TABLE mobile_byok_usage ADD COLUMN ${name} ${type}`);
    }
    db.exec(`CREATE INDEX IF NOT EXISTS mobile_byok_generation ON mobile_byok_usage(generation) WHERE generation IS NOT NULL`);
    db.exec(`CREATE INDEX IF NOT EXISTS mobile_byok_unsettled ON mobile_byok_usage(owner,provider,created) WHERE cost IS NULL`);
  });
}

export const personalDailyMicros = 250000;

export function personalUsage(db, owner, provider, now) {
  const start = Math.floor(now / 86400000) * 86400000;
  const usage = db.prepare(`SELECT
    coalesce(sum(cost),0) AS settled,
    coalesce(sum(CASE WHEN cost IS NULL THEN reserved END),0) AS pending,
    (SELECT coalesce(sum(reserved),0) FROM mobile_byok_usage
      WHERE owner=:owner AND provider=:provider AND created<:start AND cost IS NULL) AS carried
    FROM mobile_byok_usage WHERE owner=:owner AND provider=:provider AND created>=:start`)
    .get({owner,provider,start});
  if (![usage.settled,usage.pending,usage.carried].every(n => Number.isSafeInteger(n) && n >= 0) ||
      !Number.isSafeInteger(usage.settled + usage.pending + usage.carried)) throw new Fault(503,"account_unavailable");
  return usage;
}
